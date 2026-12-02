import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { type Db, FREE_TIER_LIMITS, isPremiumOpen, isPremiumSpace } from "@/lib/plan";
import { createDownloadUrl, createUploadUrl, deleteUpload, promoteUpload } from "@/lib/r2";
import { IMAGE_TYPES, MAX_UPLOAD_BYTES, VIDEO_TYPES, mediaKindOf } from "@/lib/upload-limits";
import { consumeOrThrow } from "@/server/rate-limit";
import { uploadUrlCheck } from "@/server/request-limits";
import { assertStorageAvailable } from "@/server/storage-quota";
import { newUploadKey, verifyUpload, withUploadRegistrationLock } from "@/server/uploads";
import { assertNotDemoUser } from "@/server/demo";
import { router, spaceProcedure } from "../init";
import { translator } from "@/i18n/server";

const ALLOWED_TYPES = [...IMAGE_TYPES, ...VIDEO_TYPES] as const;

// 무료 티어 사진 개수 한도. 업로드 주소 발급과 등록 두 곳에서 본다 - 발급 때만
// 보면 주소만 여러 개 받아 두고 나중에 한꺼번에 등록하는 식으로 넘길 수 있다.
async function assertMomentQuota(
  spaceId: string,
  locale: string | null | undefined,
  db: Db = prisma,
) {
  if (await isPremiumSpace(spaceId, db)) return;
  const count = await db.moment.count({ where: { spaceId } });
  if (count >= FREE_TIER_LIMITS.moments) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: translator(locale)(
        isPremiumOpen() ? "errors.momentLimit" : "errors.momentLimitSoon",
        {
          limit: FREE_TIER_LIMITS.moments,
        },
      ),
    });
  }
}

export const momentRouter = router({
  // R2에 직접 업로드할 presigned PUT URL 발급 - chat.createImageUploadUrl과
  // 동일한 패턴(서버는 파일 바이트를 거치지 않는다). 무료 티어는 사진·영상을 합친
  // 개수를 제한한다(PRD.md §3.5 "무제한 사진/영상 저장"이 프리미엄 혜택) - 업로드
  // 자체를 여기서 막아야 "업로드는 됐는데 저장은 안 됨" 혼란이 없다.
  createUploadUrl: spaceProcedure
    .input(
      z
        .object({
          contentType: z.enum(ALLOWED_TYPES),
          size: z.number().int().positive(),
        })
        // 상한은 종류마다 다르다(사진 10MB, 영상 100MB).
        .refine((v) => v.size <= MAX_UPLOAD_BYTES[mediaKindOf(v.contentType)!], {
          path: ["size"],
        }),
    )
    .mutation(async ({ ctx, input }) => {
      assertNotDemoUser(ctx.session.user.email, ctx.locale);
      await assertMomentQuota(ctx.space.id, ctx.locale);
      await assertStorageAvailable(ctx.space.id, input.size, ctx.locale);
      await consumeOrThrow(uploadUrlCheck(ctx.session.user.id), ctx.locale);

      const key = newUploadKey("moments", ctx.space.id);
      const uploadUrl = await createUploadUrl(key, input.contentType, input.size);
      return { uploadUrl, key };
    }),

  create: spaceProcedure
    .input(z.object({ key: z.string().min(1), caption: z.string().max(300).optional() }))
    .mutation(async ({ ctx, input }) => {
      const moment = await withUploadRegistrationLock(ctx.space.id, async (tx) => {
        await assertMomentQuota(ctx.space.id, ctx.locale, tx);
        const { size, contentType, finalKey } = await verifyUpload(input.key, {
          folder: "moments",
          spaceId: ctx.space.id,
          allowedTypes: ALLOWED_TYPES,
          locale: ctx.locale,
        });
        await assertStorageAvailable(ctx.space.id, size, ctx.locale, tx);
        // 신고한 형식이 아니라 실제로 올라간 형식으로 정한다 - verifyUpload가 허용
        // 목록 안인 것을 확인했으므로 null이 아니다.
        const mediaKind = mediaKindOf(contentType)!;
        await promoteUpload(input.key, finalKey);

        return tx.moment.create({
          data: {
            spaceId: ctx.space.id,
            uploaderId: ctx.session.user.id,
            mediaUrl: finalKey,
            mediaKind,
            mediaSize: size,
            caption: input.caption,
          },
        });
      });
      return { ...moment, mediaUrl: await createDownloadUrl(moment.mediaUrl) };
    }),

  list: spaceProcedure
    .input(
      z.object({
        cursor: z.string().nullish(),
        limit: z.number().min(1).max(50).default(20),
      }),
    )
    .query(async ({ ctx, input }) => {
      const rows = await prisma.moment.findMany({
        where: { spaceId: ctx.space.id },
        // createdAt이 같은 밀리초에 여러 개 생성되면 커서 페이지네이션이
        // 불안정해지므로 id(cuid, 생성 순 오름차순)를 tie-breaker로 둔다.
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: input.limit + 1,
        ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
      });

      // take(limit+1)개를 가져와 초과분이 있으면 그건 버리고, "마지막으로
      // 반환하는 항목"의 id를 다음 cursor로 쓴다. 초과분(아직 안 보여준
      // 다음 페이지의 첫 항목)의 id를 cursor로 쓰면 skip:1이 그 항목 자체를
      // 건너뛰어버려서 페이지마다 1개씩 유실된다.
      let nextCursor: string | undefined;
      if (rows.length > input.limit) {
        rows.pop();
        nextCursor = rows[rows.length - 1]?.id;
      }

      const moments = await Promise.all(
        rows.map(async (row) => ({ ...row, mediaUrl: await createDownloadUrl(row.mediaUrl) })),
      );

      return { moments, nextCursor };
    }),

  // R2 파일을 먼저 지운다 - 행만 지우면 파일은 계속 요금이 나가고, 지우고 다시
  // 올리는 식으로 한도도 넘길 수 있었다. R2 삭제가 실패하면 행이 남아 다시 지울 수 있다.
  delete: spaceProcedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {
    // 올린 사람만 지운다 - 화면이 삭제 버튼을 올린 사람에게만 보이는 것과 같은 규칙.
    const moment = await prisma.moment.findFirst({
      where: { id: input.id, spaceId: ctx.space.id, uploaderId: ctx.session.user.id },
      select: { id: true, mediaUrl: true },
    });
    if (!moment) return { ok: true };

    await deleteUpload(moment.mediaUrl);
    await prisma.moment.delete({ where: { id: moment.id } });
    return { ok: true };
  }),
});
