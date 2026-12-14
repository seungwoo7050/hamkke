import "server-only";
import { TRPCError } from "@trpc/server";
import { Prisma } from "@/generated/prisma/client";
import { translator } from "@/i18n/server";
import { type Db, getSpaceEntitlement, isPremiumOpen, STORAGE_LIMIT_BYTES } from "@/lib/plan";
import { prisma } from "@/lib/prisma";
import { deleteUploads } from "@/lib/r2";

const GB = 1024 * 1024 * 1024;

type StorageUsageRow = {
  total: bigint | number;
  photos: bigint | number;
  chat_only: bigint | number;
};

/**
 * 스페이스가 R2에 올려 둔 첨부 파일의 고유 키 기준 총 바이트를 집계한다.
 * 추억(Moment)과 채팅(Message)이 동일한 R2 오브젝트 키를 공유할 때 이중 계산하지 않으며,
 * 추억 보호 용량(photos)과 채팅 전용 회수 가능 용량(chatOnly)을 함께 돌려준다.
 */
export async function storageUsage(spaceId: string, db: Db = prisma) {
  const [row] = await db.$queryRaw<StorageUsageRow[]>(Prisma.sql`
    SELECT
      COALESCE(SUM(key_size), 0)::bigint AS total,
      COALESCE(SUM(CASE WHEN in_moment THEN key_size ELSE 0 END), 0)::bigint AS photos,
      COALESCE(SUM(CASE WHEN in_message AND NOT in_moment THEN key_size ELSE 0 END), 0)::bigint AS chat_only
    FROM (
      SELECT
        k AS key,
        MAX(sz) AS key_size,
        BOOL_OR(src = 'moment') AS in_moment,
        BOOL_OR(src = 'message') AS in_message
      FROM (
        SELECT "mediaUrl" AS k, COALESCE("mediaSize", 0)::bigint AS sz, 'moment' AS src
        FROM "Moment"
        WHERE "spaceId" = ${spaceId}
        UNION ALL
        SELECT "content" AS k, COALESCE("mediaSize", 0)::bigint AS sz, 'message' AS src
        FROM "Message"
        WHERE "spaceId" = ${spaceId}
          AND "type" IN ('image', 'video', 'voice')
          AND "mediaSize" IS NOT NULL
      ) all_media
      GROUP BY k
    ) deduped
  `);

  return {
    total: Number(row?.total ?? 0),
    photos: Number(row?.photos ?? 0),
    chatOnly: Number(row?.chat_only ?? 0),
  };
}

export async function storageUsedBytes(spaceId: string, db: Db = prisma) {
  return (await storageUsage(spaceId, db)).total;
}

function throwStorageLimitError(
  premium: boolean,
  photos: number,
  limit: number,
  locale: string | null | undefined,
): never {
  // 안내는 실제로 할 수 있는 일만 말한다. 기존 무료/프리미엄 안내 키와 테스트 호환을 유지한다.
  const t = translator(locale);
  const args = { gb: limit / GB, premiumGb: STORAGE_LIMIT_BYTES.premium / GB };
  const key = premium
    ? photos > 0
      ? "storageLimitPremiumPhotos"
      : "storageLimitPremium"
    : (`${photos > 0 ? "storageLimitFreePhotos" : "storageLimitFree"}${isPremiumOpen() ? "" : "Soon"}` as const);
  throw new TRPCError({ code: "FORBIDDEN", message: t(`errors.${key}`, args) });
}

// 스페이스별 총 저장 용량 상한(무료·프리미엄 모두). 업로드 주소 발급(신고한
// 크기)과 등록(실제 크기) 두 곳에서 본다 - 사진 개수 한도와 같은 이유.
export async function assertStorageAvailable(
  spaceId: string,
  addBytes: number,
  locale: string | null | undefined,
  db: Db = prisma,
  opts?: { allowAutoPrunePrecheck?: boolean },
) {
  const { premium, unlimited } = await getSpaceEntitlement(spaceId, db);
  if (unlimited) return;

  const limit = premium ? STORAGE_LIMIT_BYTES.premium : STORAGE_LIMIT_BYTES.free;
  const { total, photos } = await storageUsage(spaceId, db);
  if (total + addBytes <= limit) return;

  // presigned URL 발급 단계에서는 아무것도 미리 지우지 않고, 추억(photos)을
  // 건드리지 않은 채 채팅 미디어만 정리했을 때 새 파일이 들어갈 수 있는지만 사전 검사한다.
  if (opts?.allowAutoPrunePrecheck) {
    const space = await db.space.findUnique({
      where: { id: spaceId },
      select: { autoPruneChatMedia: true },
    });
    if (space?.autoPruneChatMedia && photos + addBytes <= limit) return;
  }

  throwStorageLimitError(premium, photos, limit, locale);
}

type ReplaceCandidateRow = {
  old_key: string;
  old_size: bigint | number;
  moment_key: string;
  moment_size: number | null;
  oldest_at: Date;
  oldest_id: string;
};

type PruneCandidateRow = {
  key: string;
  key_size: bigint | number;
  oldest_at: Date;
  oldest_id: string;
};

/**
 * 등록 잠금(withUploadRegistrationLock) 안에서 실제 업로드가 R2에 도착한 뒤에만 호출한다.
 * Space.autoPruneChatMedia가 켜져 있고 용량이 모자라면 2단계로 안전하게 공간을 회수한다:
 *   1단계(무손실): 채팅 미디어 중 같은 SHA-256의 Moment가 이미 있는 항목은 Moment의 R2 키로
 *                 대체하고 중복된 채팅 R2 파일만 삭제한다(채팅 사진은 유지, 용량만 회수).
 *   2단계(FIFO):  그래도 부족하면 Moment가 참조하지 않는 순수 채팅 미디어만 오래된 순으로 삭제.
 * 어떤 경우에도 Moment(기억)와 텍스트 메시지는 절대 건드리지 않는다.
 */
export async function reclaimStorageIfNeeded(
  spaceId: string,
  addBytes: number,
  locale: string | null | undefined,
  tx: Db,
  deleteKeysFn: (keys: string[]) => Promise<number> = deleteUploads,
): Promise<{ dedupedCount: number; prunedMessageIds: string[] }> {
  const { premium, unlimited } = await getSpaceEntitlement(spaceId, tx);
  if (unlimited) return { dedupedCount: 0, prunedMessageIds: [] };

  const limit = premium ? STORAGE_LIMIT_BYTES.premium : STORAGE_LIMIT_BYTES.free;
  const { total, photos } = await storageUsage(spaceId, tx);
  if (total + addBytes <= limit) return { dedupedCount: 0, prunedMessageIds: [] };

  const space = await tx.space.findUnique({
    where: { id: spaceId },
    select: { autoPruneChatMedia: true },
  });
  if (!space?.autoPruneChatMedia || photos + addBytes > limit) {
    throwStorageLimitError(premium, photos, limit, locale);
  }

  let needed = total + addBytes - limit;
  let dedupedCount = 0;

  // 1단계: 무손실 SHA-256 추억 원본 대체(채팅 전용 R2 키 -> 같은 해시의 Moment R2 키로 교체).
  const replaceCandidates = await tx.$queryRaw<ReplaceCandidateRow[]>(Prisma.sql`
    SELECT
      msg."content" AS old_key,
      MAX(COALESCE(msg."mediaSize", 0))::bigint AS old_size,
      MIN(m."mediaUrl") AS moment_key,
      MAX(m."mediaSize") AS moment_size,
      MIN(msg."createdAt") AS oldest_at,
      MIN(msg."id") AS oldest_id
    FROM "Message" msg
    INNER JOIN "Moment" m
      ON m."spaceId" = msg."spaceId"
      AND m."fileHash" = msg."fileHash"
      AND m."mediaUrl" <> msg."content"
    WHERE msg."spaceId" = ${spaceId}
      AND msg."type" IN ('image', 'video', 'voice')
      AND msg."fileHash" IS NOT NULL
      AND msg."mediaSize" IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM "Moment" m2
        WHERE m2."spaceId" = msg."spaceId" AND m2."mediaUrl" = msg."content"
      )
    GROUP BY msg."content"
    ORDER BY oldest_at ASC, oldest_id ASC
  `);

  const toReplace: ReplaceCandidateRow[] = [];
  for (const cand of replaceCandidates) {
    if (needed <= 0) break;
    const sz = Number(cand.old_size);
    if (sz <= 0) continue;
    toReplace.push(cand);
    needed -= sz;
  }

  if (toReplace.length > 0) {
    await deleteKeysFn(toReplace.map((r) => r.old_key));
    for (const r of toReplace) {
      const updated = await tx.message.updateMany({
        where: {
          spaceId,
          content: r.old_key,
          type: { in: ["image", "video", "voice"] },
        },
        data: {
          content: r.moment_key,
          mediaSize: r.moment_size ?? Number(r.old_size),
        },
      });
      dedupedCount += updated.count;
    }
  }

  // 2단계: 1단계로 부족하면 Moment가 참조하지 않는 순수 채팅 미디어만 오래된 순(FIFO) 삭제.
  const prunedMessageIds: string[] = [];
  if (needed > 0) {
    const pruneCandidates = await tx.$queryRaw<PruneCandidateRow[]>(Prisma.sql`
      SELECT
        msg."content" AS key,
        MAX(COALESCE(msg."mediaSize", 0))::bigint AS key_size,
        MIN(msg."createdAt") AS oldest_at,
        MIN(msg."id") AS oldest_id
      FROM "Message" msg
      WHERE msg."spaceId" = ${spaceId}
        AND msg."type" IN ('image', 'video', 'voice')
        AND msg."mediaSize" IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM "Moment" m
          WHERE m."spaceId" = msg."spaceId" AND m."mediaUrl" = msg."content"
        )
      GROUP BY msg."content"
      ORDER BY oldest_at ASC, oldest_id ASC
    `);

    const keysToDelete: string[] = [];
    for (const cand of pruneCandidates) {
      if (needed <= 0) break;
      const sz = Number(cand.key_size);
      if (sz <= 0) continue;
      keysToDelete.push(cand.key);
      needed -= sz;
    }

    if (keysToDelete.length > 0) {
      const targetMessages = await tx.message.findMany({
        where: {
          spaceId,
          type: { in: ["image", "video", "voice"] },
          content: { in: keysToDelete },
        },
        select: { id: true },
      });
      for (const m of targetMessages) prunedMessageIds.push(m.id);

      // R2 파일 선삭제 불변식: R2 삭제가 실패하면 트랜잭션이 롤백되어 DB 행이 보존된다.
      await deleteKeysFn(keysToDelete);
      if (prunedMessageIds.length > 0) {
        await tx.message.deleteMany({ where: { id: { in: prunedMessageIds } } });
      }
    }
  }

  const after = await storageUsage(spaceId, tx);
  if (after.total + addBytes > limit) {
    throwStorageLimitError(premium, after.photos, limit, locale);
  }

  return { dedupedCount, prunedMessageIds };
}
