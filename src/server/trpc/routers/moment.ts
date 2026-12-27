import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { Prisma, type Moment as MomentRow } from "@/generated/prisma/client";
import { getAirport } from "@/lib/airports";
import { momentYmd, todayIn } from "@/lib/datetime";
import { VISUAL_HASH_REGEX } from "@/lib/media-fingerprint";
import { prisma } from "@/lib/prisma";
import { type Db, FREE_TIER_LIMITS, getSpaceEntitlement, isPremiumOpen } from "@/lib/plan";
import {
  DEFAULT_LOCATION_SYNC_WINDOW_MINUTES,
  computeLocationSuggestions,
  computeMetadataSuggestions,
} from "@/lib/moment-location-sync";
import { detectMetadataAnomalies } from "@/lib/moment-meta-anomaly";
import { createDownloadUrl, createUploadUrl, promoteUpload } from "@/lib/r2";
import {
  FILE_HASH_REGEX,
  IMAGE_TYPES,
  MAX_BATCH_UPLOAD_COUNT,
  MAX_THUMB_BYTES,
  MAX_UPLOAD_BYTES,
  THUMB_IMAGE_TYPES,
  VIDEO_TYPES,
  mediaKindOf,
} from "@/lib/upload-limits";
import { broadcastToSpace } from "@/lib/supabase/broadcast";
import { consumeOrThrow } from "@/server/rate-limit";
import { momentScanCheck, momentThumbBackfillCheck, uploadUrlCheck } from "@/server/request-limits";
import { UNSCANNED_MISSING_WHERE, scanSpaceMissingMoments } from "@/server/moment-backfill";
import { assertStorageAvailable, reclaimStorageIfNeeded } from "@/server/storage-quota";
import {
  deleteThumbIfUnreferenced,
  deleteUploadIfUnreferenced,
  newThumbUploadKey,
  newUploadKey,
  verifyThumbUpload,
  verifyUpload,
  withUploadRegistrationLock,
} from "@/server/uploads";
import { assertNotDemoUser } from "@/server/demo";
import { router, spaceProcedure } from "../init";
import { translator } from "@/i18n/server";

const ALLOWED_TYPES = [...IMAGE_TYPES, ...VIDEO_TYPES] as const;

const takenAtPrecisionSchema = z.enum(["exact", "dateOnly"]);
const metaFieldSourceSchema = z.enum(["exif", "manual", "synced", "inferred"]);
const visualHashesSchema = z.array(z.string().regex(VISUAL_HASH_REGEX)).max(3);

const momentMetaFields = {
  takenAt: z.coerce.date().nullish(),
  takenAtPrecision: takenAtPrecisionSchema.optional(),
  lat: z.number().min(-90).max(90).nullish(),
  lng: z.number().min(-180).max(180).nullish(),
  placeName: z.string().trim().max(100).nullish(),
};

const latLngPaired = (v: { lat?: number | null; lng?: number | null }) =>
  (v.lat == null) === (v.lng == null);

const fileHashSchema = z.string().regex(FILE_HASH_REGEX);

const createMomentInput = z
  .object({
    key: z.string().min(1),
    thumbKey: z.string().min(1).optional(),
    fileHash: fileHashSchema.optional(),
    caption: z.string().trim().max(300).optional(),
    ...momentMetaFields,
    takenAtSource: metaFieldSourceSchema.optional(),
    locationSource: metaFieldSourceSchema.optional(),
    visualHashes: visualHashesSchema.optional(),
    width: z.number().int().positive().max(20_000).nullish(),
    height: z.number().int().positive().max(20_000).nullish(),
    durationSec: z.number().int().min(0).max(36_000).nullish(),
  })
  .refine(latLngPaired, { message: "위도와 경도는 함께 입력해야 해요", path: ["lat"] });

const createFromSharedHashInput = z
  .object({
    fileHash: fileHashSchema,
    thumbKey: z.string().min(1).optional(),
    caption: z.string().trim().max(300).optional(),
    ...momentMetaFields,
    takenAtSource: metaFieldSourceSchema.optional(),
    locationSource: metaFieldSourceSchema.optional(),
    visualHashes: visualHashesSchema.optional(),
    width: z.number().int().positive().max(20_000).nullish(),
    height: z.number().int().positive().max(20_000).nullish(),
    durationSec: z.number().int().min(0).max(36_000).nullish(),
  })
  .refine(latLngPaired, { message: "위도와 경도는 함께 입력해야 해요", path: ["lat"] });

const updateMomentInput = z
  .object({
    id: z.string(),
    caption: z.string().trim().max(300).nullish(),
    ...momentMetaFields,
  })
  .refine(latLngPaired, { message: "위도와 경도는 함께 입력해야 해요", path: ["lat"] });

// 무료 티어 사진 개수 한도. 업로드 주소 발급과 등록 두 곳에서 본다 - 발급 때만
// 보면 주소만 여러 개 받아 두고 나중에 한꺼번에 등록하는 식으로 넘길 수 있다.
async function assertMomentQuota(
  spaceId: string,
  locale: string | null | undefined,
  db: Db = prisma,
) {
  const { premium, unlimited } = await getSpaceEntitlement(spaceId, db);
  if (premium || unlimited) return;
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

async function withDownloadUrls<T extends { mediaUrl: string; thumbUrl: string | null }>(
  rows: T[],
) {
  return Promise.all(
    rows.map(async (row) => ({
      ...row,
      mediaUrl: await createDownloadUrl(row.mediaUrl),
      thumbUrl: row.thumbUrl ? await createDownloadUrl(row.thumbUrl) : null,
    })),
  );
}

export const momentRouter = router({
  // 다중 선택 업로드 전 스페이스 내 중복(추억) 및 채팅에서 0바이트 재사용 가능한 해시를 조회한다.
  checkDuplicates: spaceProcedure
    .input(z.object({ hashes: z.array(fileHashSchema).max(MAX_BATCH_UPLOAD_COUNT) }))
    .query(async ({ ctx, input }) => {
      const unique = [...new Set(input.hashes)];
      if (unique.length === 0)
        return { inMoments: [] as string[], reusableFromChat: [] as string[] };
      const [momentHits, chatHits] = await Promise.all([
        prisma.moment.findMany({
          where: { spaceId: ctx.space.id, fileHash: { in: unique } },
          select: { fileHash: true },
        }),
        prisma.message.findMany({
          where: {
            spaceId: ctx.space.id,
            type: { in: ["image", "video"] },
            fileHash: { in: unique },
          },
          select: { fileHash: true },
        }),
      ]);
      const inMomentsSet = new Set(momentHits.flatMap((m) => (m.fileHash ? [m.fileHash] : [])));
      const reusableSet = new Set(
        chatHits.flatMap((m) => (m.fileHash && !inMomentsSet.has(m.fileHash) ? [m.fileHash] : [])),
      );
      return {
        inMoments: [...inMomentsSet],
        reusableFromChat: [...reusableSet],
      };
    }),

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
          fileHash: fileHashSchema.optional(),
          thumb: z
            .object({
              contentType: z.enum(THUMB_IMAGE_TYPES),
              size: z.number().int().positive().max(MAX_THUMB_BYTES),
            })
            .optional(),
        })
        // 상한은 종류마다 다르다(사진 10MB, 영상 100MB).
        .refine((v) => v.size <= MAX_UPLOAD_BYTES[mediaKindOf(v.contentType)!], {
          path: ["size"],
        }),
    )
    .mutation(async ({ ctx, input }) => {
      assertNotDemoUser(ctx.session.user.email, ctx.locale);
      if (input.fileHash) {
        const dup = await prisma.moment.findFirst({
          where: { spaceId: ctx.space.id, fileHash: input.fileHash },
          select: { id: true },
        });
        if (dup) {
          throw new TRPCError({
            code: "CONFLICT",
            message: translator(ctx.locale)("errors.duplicateMedia"),
          });
        }
      }
      await assertMomentQuota(ctx.space.id, ctx.locale);
      await assertStorageAvailable(ctx.space.id, input.size, ctx.locale, prisma, {
        allowAutoPrunePrecheck: true,
      });
      await consumeOrThrow(uploadUrlCheck(ctx.session.user.id), ctx.locale);

      const key = newUploadKey("moments", ctx.space.id);
      const uploadUrl = await createUploadUrl(key, input.contentType, input.size);
      if (input.thumb) {
        const thumbKey = newThumbUploadKey(ctx.space.id);
        const thumbUploadUrl = await createUploadUrl(
          thumbKey,
          input.thumb.contentType,
          input.thumb.size,
        );
        return { uploadUrl, key, thumbUploadUrl, thumbKey };
      }
      return { uploadUrl, key };
    }),

  create: spaceProcedure.input(createMomentInput).mutation(async ({ ctx, input }) => {
    const { moment, prunedMessageIds, dedupedCount } = await withUploadRegistrationLock(
      ctx.space.id,
      async (tx) => {
        await assertMomentQuota(ctx.space.id, ctx.locale, tx);
        if (input.fileHash) {
          const dup = await tx.moment.findFirst({
            where: { spaceId: ctx.space.id, fileHash: input.fileHash },
            select: { id: true },
          });
          if (dup) {
            throw new TRPCError({
              code: "CONFLICT",
              message: translator(ctx.locale)("errors.duplicateMedia"),
            });
          }
        }
        const { size, contentType, finalKey } = await verifyUpload(input.key, {
          folder: "moments",
          spaceId: ctx.space.id,
          allowedTypes: ALLOWED_TYPES,
          locale: ctx.locale,
        });
        const verifiedThumb = input.thumbKey
          ? await verifyThumbUpload(input.thumbKey, {
              spaceId: ctx.space.id,
              locale: ctx.locale,
            })
          : null;
        const { dedupedCount, prunedMessageIds } = await reclaimStorageIfNeeded(
          ctx.space.id,
          size,
          ctx.locale,
          tx,
        );
        // 신고한 형식이 아니라 실제로 올라간 형식으로 정한다 - verifyUpload가 허용
        // 목록 안인 것을 확인했으므로 null이 아니다.
        const mediaKind = mediaKindOf(contentType)!;
        await promoteUpload(input.key, finalKey);
        if (input.thumbKey && verifiedThumb) {
          await promoteUpload(input.thumbKey, verifiedThumb.finalKey);
        }

        const created = await tx.moment.create({
          data: {
            spaceId: ctx.space.id,
            uploaderId: ctx.session.user.id,
            mediaUrl: finalKey,
            thumbUrl: verifiedThumb?.finalKey ?? null,
            thumbSize: verifiedThumb?.size ?? null,
            mediaKind,
            mediaSize: size,
            fileHash: input.fileHash ?? null,
            caption: input.caption || null,
            takenAt: input.takenAt ?? null,
            takenAtPrecision: input.takenAtPrecision ?? "exact",
            takenAtSource: input.takenAt ? (input.takenAtSource ?? "exif") : null,
            lat: input.lat ?? null,
            lng: input.lng ?? null,
            placeName: input.placeName || null,
            locationSource:
              input.lat != null && input.lng != null ? (input.locationSource ?? "exif") : null,
            visualHashes: input.visualHashes ?? [],
            width: input.width ?? null,
            height: input.height ?? null,
            durationSec: input.durationSec ?? null,
            // 신규 업로드는 직전에 클라이언트에서 EXIF/MP4를 이미 읽었으므로 재스캔 대상에서 제외.
            metadataScannedAt: new Date(),
          },
        });
        return { moment: created, prunedMessageIds, dedupedCount };
      },
    );
    if (prunedMessageIds.length > 0) {
      await broadcastToSpace(ctx.space.id, "messages-deleted", { ids: prunedMessageIds });
    }
    return {
      ...moment,
      mediaUrl: await createDownloadUrl(moment.mediaUrl),
      thumbUrl: moment.thumbUrl ? await createDownloadUrl(moment.thumbUrl) : null,
      prunedChatMediaCount: prunedMessageIds.length,
      dedupedChatMediaCount: dedupedCount,
    };
  }),

  // 채팅에 이미 올라간 동일 SHA-256 미디어를 R2 재업로드·추가 용량 없이 추억으로 등록한다.
  createFromSharedHash: spaceProcedure
    .input(createFromSharedHashInput)
    .mutation(async ({ ctx, input }) => {
      assertNotDemoUser(ctx.session.user.email, ctx.locale);
      const moment = await withUploadRegistrationLock(ctx.space.id, async (tx) => {
        await assertMomentQuota(ctx.space.id, ctx.locale, tx);
        const dup = await tx.moment.findFirst({
          where: { spaceId: ctx.space.id, fileHash: input.fileHash },
          select: { id: true },
        });
        if (dup) {
          throw new TRPCError({
            code: "CONFLICT",
            message: translator(ctx.locale)("errors.duplicateMedia"),
          });
        }
        const source = await tx.message.findFirst({
          where: {
            spaceId: ctx.space.id,
            fileHash: input.fileHash,
            type: { in: ["image", "video"] },
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          select: { content: true, type: true, mediaSize: true },
        });
        if (!source) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: translator(ctx.locale)("errors.uploadNotFound"),
          });
        }
        const verifiedThumb = input.thumbKey
          ? await verifyThumbUpload(input.thumbKey, {
              spaceId: ctx.space.id,
              locale: ctx.locale,
            })
          : null;
        if (input.thumbKey && verifiedThumb) {
          await promoteUpload(input.thumbKey, verifiedThumb.finalKey);
        }
        return tx.moment.create({
          data: {
            spaceId: ctx.space.id,
            uploaderId: ctx.session.user.id,
            mediaUrl: source.content,
            thumbUrl: verifiedThumb?.finalKey ?? null,
            thumbSize: verifiedThumb?.size ?? null,
            mediaKind: source.type === "video" ? "video" : "image",
            mediaSize: source.mediaSize,
            fileHash: input.fileHash,
            caption: input.caption || null,
            takenAt: input.takenAt ?? null,
            takenAtPrecision: input.takenAtPrecision ?? "exact",
            takenAtSource: input.takenAt ? (input.takenAtSource ?? "exif") : null,
            lat: input.lat ?? null,
            lng: input.lng ?? null,
            placeName: input.placeName || null,
            locationSource:
              input.lat != null && input.lng != null ? (input.locationSource ?? "exif") : null,
            visualHashes: input.visualHashes ?? [],
            width: input.width ?? null,
            height: input.height ?? null,
            durationSec: input.durationSec ?? null,
            metadataScannedAt: new Date(),
          },
        });
      });
      return {
        ...moment,
        mediaUrl: await createDownloadUrl(moment.mediaUrl),
        thumbUrl: moment.thumbUrl ? await createDownloadUrl(moment.thumbUrl) : null,
        prunedChatMediaCount: 0,
        dedupedChatMediaCount: 0,
      };
    }),

  // 같은 스페이스의 두 사람 모두 추억 메타데이터(촬영일·위치·캡션)를 보완할 수 있다.
  // 삭제는 여전히 올린 사람 본인만 허용한다.
  update: spaceProcedure.input(updateMomentInput).mutation(async ({ ctx, input }) => {
    const existing = await prisma.moment.findFirst({
      where: { id: input.id, spaceId: ctx.space.id },
      select: { id: true, metaStatus: true, metaFlaggedFields: true },
    });
    if (!existing) throw new TRPCError({ code: "NOT_FOUND" });

    const data: Prisma.MomentUpdateInput = {};
    const clearedFields = new Set<string>();
    if (input.caption !== undefined) data.caption = input.caption || null;
    if (input.takenAt !== undefined) {
      data.takenAt = input.takenAt;
      data.takenAtSource = input.takenAt ? "manual" : null;
      clearedFields.add("takenAt");
    }
    if (input.takenAtPrecision !== undefined) {
      data.takenAtPrecision = input.takenAtPrecision;
    }
    if (input.lat !== undefined || input.lng !== undefined) {
      data.lat = input.lat ?? null;
      data.lng = input.lng ?? null;
      data.locationSource = input.lat != null && input.lng != null ? "manual" : null;
      clearedFields.add("location");
    }
    if (input.placeName !== undefined) data.placeName = input.placeName || null;

    if (existing.metaStatus === "suspect" && clearedFields.size > 0) {
      const remainingFlags = existing.metaFlaggedFields.filter((f) => !clearedFields.has(f));
      data.metaFlaggedFields = remainingFlags;
      if (remainingFlags.length === 0) {
        data.metaStatus = "verified";
        data.metaVerifiedAt = new Date();
        data.metaFlaggedReason = null;
      }
    }

    const updated = await prisma.moment.update({ where: { id: existing.id }, data });
    return {
      ...updated,
      mediaUrl: await createDownloadUrl(updated.mediaUrl),
      thumbUrl: updated.thumbUrl ? await createDownloadUrl(updated.thumbUrl) : null,
    };
  }),

  list: spaceProcedure
    .input(
      z.object({
        cursor: z.string().nullish(),
        limit: z.number().min(1).max(50).default(20),
        sort: z.enum(["takenAt", "createdAt"]).default("takenAt"),
        filter: z
          .enum(["all", "missingMeta", "needsReview", "suspect", "withLocation"])
          .default("all"),
      }),
    )
    .query(async ({ ctx, input }) => {
      const missingMetaCountPromise = prisma.moment.count({
        where: {
          spaceId: ctx.space.id,
          OR: [{ takenAt: null }, { lat: null }, { lng: null }],
        },
      });
      const suspectMetaCountPromise = prisma.moment.count({
        where: { spaceId: ctx.space.id, metaStatus: "suspect" },
      });
      const needsReviewCountPromise = prisma.moment.count({
        where: {
          spaceId: ctx.space.id,
          OR: [{ takenAt: null }, { lat: null }, { lng: null }, { metaStatus: "suspect" }],
        },
      });
      const unscannedMissingCountPromise = prisma.moment.count({
        where: UNSCANNED_MISSING_WHERE(ctx.space.id),
      });
      const attentionSummaryPromise = !input.cursor
        ? Promise.all([
            prisma.moment.findMany({
              where: { spaceId: ctx.space.id },
              select: {
                id: true,
                uploaderId: true,
                takenAt: true,
                takenAtPrecision: true,
                lat: true,
                lng: true,
                createdAt: true,
                metaStatus: true,
                metaVerifiedAt: true,
              },
            }),
            prisma.flight.findMany({
              where: { spaceId: ctx.space.id, status: { not: "cancelled" } },
              select: {
                travelerId: true,
                scheduledDepartureAt: true,
                scheduledArrivalAt: true,
                actualDepartureAt: true,
                actualArrivalAt: true,
              },
            }),
          ])
        : Promise.resolve(null);

      let rows: MomentRow[];

      if (input.sort === "createdAt") {
        const where: Prisma.MomentWhereInput = {
          spaceId: ctx.space.id,
          ...(input.filter === "missingMeta"
            ? { OR: [{ takenAt: null }, { lat: null }, { lng: null }] }
            : input.filter === "suspect"
              ? { metaStatus: "suspect" }
              : input.filter === "needsReview"
                ? {
                    OR: [
                      { takenAt: null },
                      { lat: null },
                      { lng: null },
                      { metaStatus: "suspect" },
                    ],
                  }
                : input.filter === "withLocation"
                  ? { lat: { not: null }, lng: { not: null } }
                  : {}),
        };
        rows = await prisma.moment.findMany({
          where,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: input.limit + 1,
          ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
        });
      } else {
        // 촬영일 우선 정렬(COALESCE("takenAt", "createdAt") DESC, "id" DESC) + keyset 커서.
        let cursorClause = Prisma.empty;
        if (input.cursor) {
          const cursorRow = await prisma.moment.findFirst({
            where: { id: input.cursor, spaceId: ctx.space.id },
            select: { id: true, takenAt: true, createdAt: true },
          });
          if (cursorRow) {
            const sortDate = cursorRow.takenAt ?? cursorRow.createdAt;
            cursorClause = Prisma.sql`
              AND (
                COALESCE("takenAt", "createdAt") < ${sortDate}
                OR (COALESCE("takenAt", "createdAt") = ${sortDate} AND "id" < ${cursorRow.id})
              )
            `;
          }
        }

        const filterClause =
          input.filter === "missingMeta"
            ? Prisma.sql`AND ("takenAt" IS NULL OR "lat" IS NULL OR "lng" IS NULL)`
            : input.filter === "suspect"
              ? Prisma.sql`AND "metaStatus" = 'suspect'`
              : input.filter === "needsReview"
                ? Prisma.sql`AND ("takenAt" IS NULL OR "lat" IS NULL OR "lng" IS NULL OR "metaStatus" = 'suspect')`
                : input.filter === "withLocation"
                  ? Prisma.sql`AND ("lat" IS NOT NULL AND "lng" IS NOT NULL)`
                  : Prisma.empty;

        rows = await prisma.$queryRaw<MomentRow[]>(Prisma.sql`
          SELECT "id", "spaceId", "uploaderId", "mediaUrl", "thumbUrl", "thumbSize", "mediaKind",
                 "mediaSize", "fileHash", "caption", "takenAt", "takenAtPrecision", "takenAtSource",
                 "lat", "lng", "placeName", "locationSource", "width", "height", "durationSec",
                 "metaStatus", "metaFlaggedFields", "metaFlaggedReason", "metaVerifiedAt",
                 "metadataScannedAt", "metadataScanFailedAt", "thumbAttemptedAt", "visualHashes",
                 "createdAt"
          FROM "Moment"
          WHERE "spaceId" = ${ctx.space.id}
          ${filterClause}
          ${cursorClause}
          ORDER BY COALESCE("takenAt", "createdAt") DESC, "id" DESC
          LIMIT ${input.limit + 1}
        `);
      }

      // take(limit+1)개를 가져와 초과분이 있으면 그건 버리고, "마지막으로
      // 반환하는 항목"의 id를 다음 cursor로 쓴다.
      let nextCursor: string | undefined;
      if (rows.length > input.limit) {
        rows.pop();
        nextCursor = rows[rows.length - 1]?.id;
      }

      const [
        moments,
        missingMetaCount,
        suspectMetaCount,
        needsReviewCount,
        unscannedMissingCount,
        attentionSummary,
      ] = await Promise.all([
        withDownloadUrls(rows),
        missingMetaCountPromise,
        suspectMetaCountPromise,
        needsReviewCountPromise,
        unscannedMissingCountPromise,
        attentionSummaryPromise,
      ]);

      let anomalyCount = 0;
      let quickCheckCount = suspectMetaCount;
      let totalAttentionCount = needsReviewCount;

      if (attentionSummary) {
        const [allMoments, flightRows] = attentionSummary;
        const anomalyMap = detectMetadataAnomalies({
          moments: allMoments,
          flights: flightRows.map((f) => ({
            travelerId: f.travelerId,
            departureAt: f.actualDepartureAt ?? f.scheduledDepartureAt,
            arrivalAt: f.actualArrivalAt ?? f.scheduledArrivalAt,
          })),
        });
        anomalyCount = anomalyMap.size;

        const quickCheckIds = new Set<string>(anomalyMap.keys());
        const attentionIds = new Set<string>(anomalyMap.keys());
        for (const m of allMoments) {
          if (m.metaStatus === "suspect") {
            quickCheckIds.add(m.id);
            attentionIds.add(m.id);
          } else if (m.takenAt === null || m.lat === null || m.lng === null) {
            attentionIds.add(m.id);
          }
        }
        quickCheckCount = quickCheckIds.size;
        totalAttentionCount = attentionIds.size;
      }

      return {
        moments,
        nextCursor,
        missingMetaCount,
        suspectMetaCount,
        needsReviewCount,
        unscannedMissingCount,
        anomalyCount,
        quickCheckCount,
        totalAttentionCount,
      };
    }),

  flagMetadata: spaceProcedure
    .input(
      z.object({
        id: z.string().min(1),
        fields: z
          .array(z.enum(["takenAt", "location"]))
          .min(1)
          .max(2),
        reason: z.string().trim().max(200).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      assertNotDemoUser(ctx.session.user.email, ctx.locale);
      const existing = await prisma.moment.findFirst({
        where: { id: input.id, spaceId: ctx.space.id },
        select: { id: true },
      });
      if (!existing) throw new TRPCError({ code: "NOT_FOUND" });

      const uniqueFields = [...new Set(input.fields)];
      return prisma.moment.update({
        where: { id: existing.id },
        data: {
          metaStatus: "suspect",
          metaFlaggedFields: uniqueFields,
          metaFlaggedReason: input.reason || null,
          metaVerifiedAt: null,
        },
        select: {
          id: true,
          metaStatus: true,
          metaFlaggedFields: true,
          metaFlaggedReason: true,
        },
      });
    }),

  verifyMetadata: spaceProcedure
    .input(z.object({ ids: z.array(z.string().min(1)).min(1).max(100) }))
    .mutation(async ({ ctx, input }) => {
      assertNotDemoUser(ctx.session.user.email, ctx.locale);
      const uniqueIds = [...new Set(input.ids)];
      const res = await prisma.moment.updateMany({
        where: { spaceId: ctx.space.id, id: { in: uniqueIds } },
        data: {
          metaStatus: "verified",
          metaFlaggedFields: [],
          metaFlaggedReason: null,
          metaVerifiedAt: new Date(),
        },
      });
      return { updated: res.count };
    }),

  bulkUpdate: spaceProcedure
    .input(
      z
        .object({
          ids: z.array(z.string().min(1)).min(1).max(100),
          takenAt: z.coerce.date().nullish(),
          takenAtPrecision: takenAtPrecisionSchema.optional(),
          lat: z.number().min(-90).max(90).nullish(),
          lng: z.number().min(-180).max(180).nullish(),
          placeName: z.string().trim().max(100).nullish(),
        })
        .refine(latLngPaired, { message: "위도와 경도는 함께 입력해야 해요", path: ["lat"] }),
    )
    .mutation(async ({ ctx, input }) => {
      assertNotDemoUser(ctx.session.user.email, ctx.locale);
      const uniqueIds = [...new Set(input.ids)];
      const isClearing = input.takenAt === null || (input.lat === null && input.lng === null);

      const data: Prisma.MomentUpdateManyMutationInput = isClearing
        ? {
            metaStatus: "normal",
            metaVerifiedAt: null,
            metaFlaggedFields: [],
            metaFlaggedReason: null,
          }
        : {
            metaStatus: "verified",
            metaVerifiedAt: new Date(),
            metaFlaggedFields: [],
            metaFlaggedReason: null,
          };
      if (input.takenAt !== undefined) {
        data.takenAt = input.takenAt;
        data.takenAtSource = input.takenAt ? "manual" : null;
        if (input.takenAt === null) {
          data.takenAtPrecision = "exact";
        }
      }
      if (input.takenAtPrecision !== undefined && input.takenAt !== null) {
        data.takenAtPrecision = input.takenAtPrecision;
      }
      if (input.lat !== undefined || input.lng !== undefined) {
        data.lat = input.lat ?? null;
        data.lng = input.lng ?? null;
        data.locationSource = input.lat != null && input.lng != null ? "manual" : null;
      }
      if (input.placeName !== undefined) {
        data.placeName = input.placeName || null;
      }

      const res = await prisma.$transaction((tx) =>
        tx.moment.updateMany({
          where: { spaceId: ctx.space.id, id: { in: uniqueIds } },
          data,
        }),
      );
      return { updated: res.count };
    }),

  bulkFlagMetadata: spaceProcedure
    .input(
      z.object({
        ids: z.array(z.string().min(1)).min(1).max(100),
        fields: z
          .array(z.enum(["takenAt", "location"]))
          .min(1)
          .max(2),
        reason: z.string().trim().max(200).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      assertNotDemoUser(ctx.session.user.email, ctx.locale);
      const uniqueIds = [...new Set(input.ids)];
      const uniqueFields = [...new Set(input.fields)];
      const res = await prisma.moment.updateMany({
        where: { spaceId: ctx.space.id, id: { in: uniqueIds } },
        data: {
          metaStatus: "suspect",
          metaFlaggedFields: uniqueFields,
          metaFlaggedReason: input.reason || null,
          metaVerifiedAt: null,
        },
      });
      return { updated: res.count };
    }),

  bulkShiftTime: spaceProcedure
    .input(
      z.object({
        ids: z.array(z.string().min(1)).min(1).max(100),
        offsetMinutes: z
          .number()
          .int()
          .min(-525_600)
          .max(525_600)
          .refine((n) => n !== 0, { message: "시간 보정 값은 0이 아니어야 해요" }),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      assertNotDemoUser(ctx.session.user.email, ctx.locale);
      const uniqueIds = [...new Set(input.ids)];
      const deltaMs = input.offsetMinutes * 60_000;
      const now = new Date();

      return prisma.$transaction(async (tx) => {
        const rows = await tx.moment.findMany({
          where: { spaceId: ctx.space.id, id: { in: uniqueIds }, takenAt: { not: null } },
          select: { id: true, takenAt: true },
        });
        for (const row of rows) {
          if (!row.takenAt) continue;
          await tx.moment.update({
            where: { id: row.id },
            data: {
              takenAt: new Date(row.takenAt.getTime() + deltaMs),
              takenAtSource: "manual",
              metaStatus: "verified",
              metaVerifiedAt: now,
              metaFlaggedFields: [],
              metaFlaggedReason: null,
            },
          });
        }
        return { updated: rows.length };
      });
    }),

  // 기존 R2 원본에서 EXIF/MP4 메타데이터를 Range 읽기로 1회 추출해 빈 필드를 채운다.
  scanMissingMetadata: spaceProcedure.mutation(async ({ ctx }) => {
    assertNotDemoUser(ctx.session.user.email, ctx.locale);
    await consumeOrThrow(momentScanCheck(ctx.space.id), ctx.locale);
    return scanSpaceMissingMoments({ spaceId: ctx.space.id });
  }),

  // 비슷한 시각에 찍은 같은 스페이스의 위치 기록 사진(파트너 또는 본인)으로부터
  // 위치가 비어 있는 사진·영상의 권장 위치를 계산해 반환한다.
  locationSuggestions: spaceProcedure
    .input(
      z
        .object({
          windowMinutes: z
            .union([z.literal(30), z.literal(60), z.literal(180)])
            .default(DEFAULT_LOCATION_SYNC_WINDOW_MINUTES),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      const windowMinutes = input?.windowMinutes ?? DEFAULT_LOCATION_SYNC_WINDOW_MINUTES;
      const rows = await prisma.moment.findMany({
        where: { spaceId: ctx.space.id, takenAt: { not: null } },
        select: {
          id: true,
          uploaderId: true,
          mediaUrl: true,
          thumbUrl: true,
          mediaKind: true,
          takenAt: true,
          lat: true,
          lng: true,
          placeName: true,
          createdAt: true,
        },
      });
      const hasAnyLocatedMoments = rows.some((r) => r.lat !== null && r.lng !== null);
      const matched = computeLocationSuggestions(rows, windowMinutes);
      if (matched.length === 0) {
        return {
          windowMinutes,
          hasAnyLocatedMoments,
          suggestions: [] as Array<{
            momentId: string;
            momentThumbUrl: string;
            momentKind: "image" | "video";
            momentTakenAt: Date;
            momentUploaderId: string;
            anchorId: string;
            anchorThumbUrl: string;
            anchorKind: "image" | "video";
            anchorTakenAt: Date;
            anchorUploaderId: string;
            isFromPartner: boolean;
            diffMinutes: number;
            lat: number;
            lng: number;
            placeName: string | null;
          }>,
        };
      }

      const rowById = new Map(rows.map((r) => [r.id, r]));
      const uniqueKeys = new Set<string>();
      for (const s of matched) {
        const target = rowById.get(s.momentId);
        const anchor = rowById.get(s.anchorId);
        if (target) uniqueKeys.add(target.thumbUrl ?? target.mediaUrl);
        if (anchor) uniqueKeys.add(anchor.thumbUrl ?? anchor.mediaUrl);
      }
      const signedMap = new Map<string, string>();
      await Promise.all(
        [...uniqueKeys].map(async (key) => {
          signedMap.set(key, await createDownloadUrl(key));
        }),
      );

      const suggestions = matched.flatMap((s) => {
        const target = rowById.get(s.momentId);
        const anchor = rowById.get(s.anchorId);
        if (!target || !anchor || !target.takenAt || !anchor.takenAt) return [];
        return [
          {
            momentId: s.momentId,
            momentThumbUrl: signedMap.get(target.thumbUrl ?? target.mediaUrl) ?? "",
            momentKind: target.mediaKind,
            momentTakenAt: target.takenAt,
            momentUploaderId: target.uploaderId,
            anchorId: s.anchorId,
            anchorThumbUrl: signedMap.get(anchor.thumbUrl ?? anchor.mediaUrl) ?? "",
            anchorKind: anchor.mediaKind,
            anchorTakenAt: anchor.takenAt,
            anchorUploaderId: s.anchorUploaderId,
            isFromPartner: s.isFromPartner,
            diffMinutes: s.diffMinutes,
            lat: s.lat,
            lng: s.lng,
            placeName: s.placeName,
          },
        ];
      });

      return { windowMinutes, hasAnyLocatedMoments, suggestions };
    }),

  // 사용자가 확인한 권장 위치 항목만 비파괴적으로 적용한다(이미 위치가 있는 항목은 절대 덮어쓰지 않음).
  applyLocationSuggestions: spaceProcedure
    .input(
      z.object({
        items: z
          .array(z.object({ momentId: z.string().min(1), anchorId: z.string().min(1) }))
          .min(1)
          .max(100),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      assertNotDemoUser(ctx.session.user.email, ctx.locale);

      const deduped = new Map<string, string>();
      for (const item of input.items) {
        if (!deduped.has(item.momentId)) {
          deduped.set(item.momentId, item.anchorId);
        }
      }

      const allIds = [...new Set([...deduped.keys(), ...deduped.values()])];

      return prisma.$transaction(async (tx) => {
        const rows = await tx.moment.findMany({
          where: { spaceId: ctx.space.id, id: { in: allIds } },
          select: { id: true, lat: true, lng: true, placeName: true },
        });
        const byId = new Map(rows.map((r) => [r.id, r]));

        let applied = 0;
        let skipped = 0;

        for (const [momentId, anchorId] of deduped) {
          if (momentId === anchorId) {
            skipped++;
            continue;
          }
          const target = byId.get(momentId);
          const anchor = byId.get(anchorId);
          if (
            !target ||
            !anchor ||
            target.lat !== null ||
            target.lng !== null ||
            anchor.lat === null ||
            anchor.lng === null
          ) {
            skipped++;
            continue;
          }

          await tx.moment.update({
            where: { id: target.id },
            data: {
              lat: anchor.lat,
              lng: anchor.lng,
              ...(target.placeName ? {} : { placeName: anchor.placeName }),
            },
          });
          applied++;
        }

        return { applied, skipped };
      });
    }),

  // 통합 메타데이터 정리함: 이상치 탐지 + 양방향 위치·날짜·시각 해시 추천.
  reviewOverview: spaceProcedure
    .input(
      z
        .object({
          windowMinutes: z
            .union([z.literal(30), z.literal(60), z.literal(180)])
            .default(DEFAULT_LOCATION_SYNC_WINDOW_MINUTES),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      const windowMinutes = input?.windowMinutes ?? DEFAULT_LOCATION_SYNC_WINDOW_MINUTES;
      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60_000);

      const [rows, flightRows, meetupPins, members] = await Promise.all([
        prisma.moment.findMany({
          where: { spaceId: ctx.space.id },
          select: {
            id: true,
            uploaderId: true,
            mediaUrl: true,
            thumbUrl: true,
            mediaKind: true,
            caption: true,
            takenAt: true,
            takenAtPrecision: true,
            lat: true,
            lng: true,
            placeName: true,
            createdAt: true,
            metaStatus: true,
            metaFlaggedFields: true,
            metaFlaggedReason: true,
            metaVerifiedAt: true,
            visualHashes: true,
          },
        }),
        prisma.flight.findMany({
          where: { spaceId: ctx.space.id, status: { not: "cancelled" } },
          select: {
            travelerId: true,
            fromIata: true,
            toIata: true,
            scheduledDepartureAt: true,
            scheduledArrivalAt: true,
            actualDepartureAt: true,
            actualArrivalAt: true,
          },
        }),
        prisma.meetupPin.findMany({
          where: { spaceId: ctx.space.id },
          select: { id: true, lat: true, lng: true, label: true, date: true },
        }),
        prisma.user.findMany({
          where: { spaceId: ctx.space.id },
          select: { id: true, timezone: true },
        }),
      ]);

      const memberIds = members.map((m) => m.id);
      const pings =
        memberIds.length > 0
          ? await prisma.locationPing.findMany({
              where: { userId: { in: memberIds }, capturedAt: { gte: sevenDaysAgo } },
              select: { userId: true, lat: true, lng: true, accuracy: true, capturedAt: true },
            })
          : [];

      const timeZone =
        members.find((m) => m.id === ctx.session.user.id)?.timezone?.trim() || "Asia/Seoul";
      const hasAnyLocatedMoments = rows.some((r) => r.lat !== null && r.lng !== null);

      const flightsForAnomaly = flightRows.map((f) => ({
        travelerId: f.travelerId,
        departureAt: f.actualDepartureAt ?? f.scheduledDepartureAt,
        arrivalAt: f.actualArrivalAt ?? f.scheduledArrivalAt,
      }));
      const flightsForSuggestion = flightRows.flatMap((f) => {
        const from = getAirport(f.fromIata, ctx.locale ?? "ko");
        const to = getAirport(f.toIata, ctx.locale ?? "ko");
        if (!from || !to) return [];
        return [
          {
            travelerId: f.travelerId,
            departureAt: f.actualDepartureAt ?? f.scheduledDepartureAt,
            arrivalAt: f.actualArrivalAt ?? f.scheduledArrivalAt,
            fromLat: from.lat,
            fromLng: from.lng,
            toLat: to.lat,
            toLng: to.lng,
          },
        ];
      });

      const anomalyMap = detectMetadataAnomalies({
        moments: rows,
        flights: flightsForAnomaly,
      });

      const matchedSuggestions = computeMetadataSuggestions({
        moments: rows,
        pings,
        meetupPins,
        flights: flightsForSuggestion,
        windowMinutes,
        timeZone,
      });

      const rowById = new Map(rows.map((r) => [r.id, r]));
      const keysToSign = new Set<string>();
      for (const momentId of anomalyMap.keys()) {
        const r = rowById.get(momentId);
        if (r) {
          keysToSign.add(r.mediaUrl);
          if (r.thumbUrl) keysToSign.add(r.thumbUrl);
        }
      }
      for (const s of matchedSuggestions) {
        const target = rowById.get(s.momentId);
        if (target) keysToSign.add(target.thumbUrl ?? target.mediaUrl);
        if (s.anchorId) {
          const anchor = rowById.get(s.anchorId);
          if (anchor) keysToSign.add(anchor.thumbUrl ?? anchor.mediaUrl);
        }
      }

      const signedMap = new Map<string, string>();
      await Promise.all(
        [...keysToSign].map(async (key) => {
          signedMap.set(key, await createDownloadUrl(key));
        }),
      );

      const anomalies = [...anomalyMap.entries()].flatMap(([momentId, items]) => {
        const row = rowById.get(momentId);
        if (!row) return [];
        const mediaUrl = signedMap.get(row.mediaUrl) ?? "";
        const thumbUrl = row.thumbUrl ? (signedMap.get(row.thumbUrl) ?? null) : null;
        return [
          {
            momentId,
            momentThumbUrl: thumbUrl ?? mediaUrl,
            momentKind: row.mediaKind,
            momentTakenAt: row.takenAt,
            momentTakenAtPrecision: row.takenAtPrecision,
            momentLat: row.lat,
            momentLng: row.lng,
            momentPlaceName: row.placeName,
            momentUploaderId: row.uploaderId,
            items,
            moment: {
              id: row.id,
              mediaUrl,
              thumbUrl,
              mediaKind: row.mediaKind,
              caption: row.caption,
              takenAt: row.takenAt,
              takenAtPrecision: row.takenAtPrecision,
              createdAt: row.createdAt,
              lat: row.lat,
              lng: row.lng,
              placeName: row.placeName,
              metaStatus: row.metaStatus,
              metaFlaggedFields: row.metaFlaggedFields,
              metaFlaggedReason: row.metaFlaggedReason,
              uploaderId: row.uploaderId,
            },
          },
        ];
      });

      const suggestions = matchedSuggestions.flatMap((s) => {
        const target = rowById.get(s.momentId);
        if (!target) return [];
        const anchor = s.anchorId ? rowById.get(s.anchorId) : undefined;
        return [
          {
            ...s,
            momentThumbUrl: signedMap.get(target.thumbUrl ?? target.mediaUrl) ?? "",
            momentKind: target.mediaKind,
            momentTakenAt: target.takenAt,
            momentTakenAtPrecision: target.takenAtPrecision,
            momentLat: target.lat,
            momentLng: target.lng,
            momentPlaceName: target.placeName,
            momentUploaderId: target.uploaderId,
            anchorThumbUrl: anchor
              ? (signedMap.get(anchor.thumbUrl ?? anchor.mediaUrl) ?? "")
              : null,
            anchorKind: anchor ? anchor.mediaKind : null,
            anchorTakenAt: anchor ? anchor.takenAt : null,
          },
        ];
      });

      return { windowMinutes, hasAnyLocatedMoments, anomalies, suggestions };
    }),

  // 단건 편집 Drawer용 경량 추천: 대상 항목이 정상 메타데이터면 즉시 null 반환(전체 스페이스·R2 서명 폭주 방지).
  suggestionsForOne: spaceProcedure
    .input(
      z.object({
        momentId: z.string().min(1),
        windowMinutes: z
          .union([z.literal(30), z.literal(60), z.literal(180)])
          .default(DEFAULT_LOCATION_SYNC_WINDOW_MINUTES),
      }),
    )
    .query(async ({ ctx, input }) => {
      const target = await prisma.moment.findFirst({
        where: { id: input.momentId, spaceId: ctx.space.id },
        select: {
          id: true,
          uploaderId: true,
          takenAt: true,
          takenAtPrecision: true,
          lat: true,
          lng: true,
          placeName: true,
          createdAt: true,
          metaStatus: true,
          metaFlaggedFields: true,
          visualHashes: true,
        },
      });
      if (!target) return { suggestion: null };

      const needsReview =
        target.takenAt === null ||
        target.lat === null ||
        target.lng === null ||
        target.metaStatus === "suspect";
      if (!needsReview) return { suggestion: null };

      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60_000);
      const [rows, flightRows, meetupPins, members, pings] = await Promise.all([
        prisma.moment.findMany({
          where: { spaceId: ctx.space.id, metaStatus: { not: "suspect" } },
          select: {
            id: true,
            uploaderId: true,
            mediaUrl: true,
            thumbUrl: true,
            mediaKind: true,
            takenAt: true,
            takenAtPrecision: true,
            lat: true,
            lng: true,
            placeName: true,
            createdAt: true,
            metaStatus: true,
            metaFlaggedFields: true,
            visualHashes: true,
          },
        }),
        prisma.flight.findMany({
          where: { spaceId: ctx.space.id, status: { not: "cancelled" } },
          select: {
            travelerId: true,
            fromIata: true,
            toIata: true,
            scheduledDepartureAt: true,
            scheduledArrivalAt: true,
            actualDepartureAt: true,
            actualArrivalAt: true,
          },
        }),
        prisma.meetupPin.findMany({
          where: { spaceId: ctx.space.id },
          select: { id: true, lat: true, lng: true, label: true, date: true },
        }),
        prisma.user.findMany({
          where: { spaceId: ctx.space.id },
          select: { id: true, timezone: true },
        }),
        prisma.locationPing.findMany({
          where: { userId: target.uploaderId, capturedAt: { gte: sevenDaysAgo } },
          select: { userId: true, lat: true, lng: true, accuracy: true, capturedAt: true },
        }),
      ]);

      const timeZone =
        members.find((m) => m.id === ctx.session.user.id)?.timezone?.trim() || "Asia/Seoul";
      const flightsForSuggestion = flightRows.flatMap((f) => {
        const from = getAirport(f.fromIata, ctx.locale ?? "ko");
        const to = getAirport(f.toIata, ctx.locale ?? "ko");
        if (!from || !to) return [];
        return [
          {
            travelerId: f.travelerId,
            departureAt: f.actualDepartureAt ?? f.scheduledDepartureAt,
            arrivalAt: f.actualArrivalAt ?? f.scheduledArrivalAt,
            fromLat: from.lat,
            fromLng: from.lng,
            toLat: to.lat,
            toLng: to.lng,
          },
        ];
      });

      const allMoments = rows.some((r) => r.id === target.id) ? rows : [...rows, target];
      const matched = computeMetadataSuggestions({
        moments: allMoments,
        pings,
        meetupPins,
        flights: flightsForSuggestion,
        windowMinutes: input.windowMinutes,
        timeZone,
        targetMomentIds: new Set([target.id]),
      });

      const top = matched[0];
      if (!top) return { suggestion: null };

      const anchor = top.anchorId ? rows.find((r) => r.id === top.anchorId) : undefined;
      const anchorThumbUrl = anchor
        ? await createDownloadUrl(anchor.thumbUrl ?? anchor.mediaUrl)
        : null;

      return {
        suggestion: {
          ...top,
          anchorThumbUrl,
          anchorKind: anchor ? anchor.mediaKind : null,
          anchorTakenAt: anchor ? anchor.takenAt : null,
        },
      };
    }),

  applyMetadataSuggestions: spaceProcedure
    .input(
      z.object({
        items: z
          .array(
            z
              .object({
                momentId: z.string().min(1),
                anchorId: z.string().min(1).nullish(),
                suggestedTakenAt: z.coerce.date().nullish(),
                suggestedTakenAtPrecision: takenAtPrecisionSchema.optional(),
                suggestedLat: z.number().min(-90).max(90).nullish(),
                suggestedLng: z.number().min(-180).max(180).nullish(),
                suggestedPlaceName: z.string().trim().max(100).nullish(),
                source: z.enum(["synced", "inferred"]).default("synced"),
                allowOverwrite: z.boolean().default(false),
              })
              .refine((v) => (v.suggestedLat == null) === (v.suggestedLng == null), {
                message: "위도와 경도는 함께 입력해야 해요",
                path: ["suggestedLat"],
              }),
          )
          .min(1)
          .max(100),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      assertNotDemoUser(ctx.session.user.email, ctx.locale);

      const deduped = new Map<string, (typeof input.items)[number]>();
      for (const item of input.items) {
        if (!deduped.has(item.momentId)) deduped.set(item.momentId, item);
      }

      const targetIds = [...deduped.keys()];
      const anchorIds = [
        ...new Set([...deduped.values()].flatMap((it) => (it.anchorId ? [it.anchorId] : []))),
      ];

      return prisma.$transaction(async (tx) => {
        const [targets, anchors] = await Promise.all([
          tx.moment.findMany({
            where: { spaceId: ctx.space.id, id: { in: targetIds } },
            select: {
              id: true,
              takenAt: true,
              lat: true,
              lng: true,
              placeName: true,
              metaStatus: true,
              metaFlaggedFields: true,
            },
          }),
          anchorIds.length > 0
            ? tx.moment.findMany({
                where: { spaceId: ctx.space.id, id: { in: anchorIds } },
                select: { id: true, takenAt: true, lat: true, lng: true, placeName: true },
              })
            : Promise.resolve([]),
        ]);

        const targetById = new Map(targets.map((t) => [t.id, t]));
        const anchorById = new Map(anchors.map((a) => [a.id, a]));

        let applied = 0;
        let skipped = 0;

        for (const [momentId, item] of deduped) {
          if (item.anchorId && item.anchorId === momentId) {
            skipped++;
            continue;
          }
          const target = targetById.get(momentId);
          if (!target) {
            skipped++;
            continue;
          }
          if (item.anchorId && !anchorById.has(item.anchorId)) {
            // anchorId가 명시됐는데 같은 스페이스에 없으면 타 스페이스 차단
            const isMeetupPin = await tx.meetupPin.findFirst({
              where: { id: item.anchorId, spaceId: ctx.space.id },
              select: { id: true },
            });
            if (!isMeetupPin) {
              skipped++;
              continue;
            }
          }

          const anchor = item.anchorId ? anchorById.get(item.anchorId) : undefined;
          const nextLat = item.suggestedLat ?? anchor?.lat ?? null;
          const nextLng = item.suggestedLng ?? anchor?.lng ?? null;
          const nextPlace = item.suggestedPlaceName ?? anchor?.placeName ?? null;
          const nextTakenAt = item.suggestedTakenAt ?? null;

          const canOverwrite = item.allowOverwrite && target.metaStatus === "suspect";
          const data: Prisma.MomentUpdateInput = {};
          const clearedFlags = new Set<string>();

          if (nextLat !== null && nextLng !== null && (target.lat === null || canOverwrite)) {
            data.lat = nextLat;
            data.lng = nextLng;
            data.locationSource = item.source;
            if (!target.placeName || canOverwrite) {
              data.placeName = nextPlace || null;
            }
            clearedFlags.add("location");
          }

          if (nextTakenAt !== null && (target.takenAt === null || canOverwrite)) {
            data.takenAt = nextTakenAt;
            data.takenAtPrecision = item.suggestedTakenAtPrecision ?? "exact";
            data.takenAtSource = item.source;
            clearedFlags.add("takenAt");
          }

          if (clearedFlags.size === 0) {
            skipped++;
            continue;
          }

          if (target.metaStatus === "suspect") {
            const remaining = target.metaFlaggedFields.filter((f) => !clearedFlags.has(f));
            data.metaFlaggedFields = remaining;
            if (remaining.length === 0) {
              data.metaStatus = "verified";
              data.metaVerifiedAt = new Date();
              data.metaFlaggedReason = null;
            }
          }

          await tx.moment.update({ where: { id: target.id }, data });
          applied++;
        }

        return { applied, skipped };
      });
    }),

  // 미디어맵 및 촬영일 순 동선 표시용 - 지도에 필요한 경량 컬럼만 시간 오름차순으로 돌려준다.
  mapPoints: spaceProcedure.query(async ({ ctx }) => {
    type MapMomentRow = Pick<
      MomentRow,
      | "id"
      | "uploaderId"
      | "mediaUrl"
      | "thumbUrl"
      | "mediaKind"
      | "caption"
      | "takenAt"
      | "takenAtPrecision"
      | "lat"
      | "lng"
      | "placeName"
      | "width"
      | "height"
      | "metaStatus"
      | "metaFlaggedFields"
      | "metaFlaggedReason"
      | "createdAt"
    >;
    const rows = await prisma.$queryRaw<MapMomentRow[]>(Prisma.sql`
      SELECT "id", "uploaderId", "mediaUrl", "thumbUrl", "mediaKind",
             "caption", "takenAt", "takenAtPrecision", "lat", "lng", "placeName",
             "width", "height",
             "metaStatus", "metaFlaggedFields", "metaFlaggedReason", "createdAt"
      FROM "Moment"
      WHERE "spaceId" = ${ctx.space.id}
        AND "lat" IS NOT NULL
        AND "lng" IS NOT NULL
      ORDER BY COALESCE("takenAt", "createdAt") ASC, "id" ASC
      LIMIT 3000
    `);
    return withDownloadUrls(rows);
  }),

  // 딥링크(?tab=past&moment=<id>)로 첫 페이지 밖의 옛날 추억을 열 때 1건만 단건 조회한다.
  byId: spaceProcedure.input(z.object({ id: z.string().min(1) })).query(async ({ ctx, input }) => {
    const row = await prisma.moment.findFirst({
      where: { id: input.id, spaceId: ctx.space.id },
    });
    if (!row) return null;
    const [signed] = await withDownloadUrls([row]);
    return signed ?? null;
  }),

  // 레거시 추억(thumbUrl = null)에 대한 클라이언트 유휴 자가치유 백필용 썸네일 URL 발급.
  createThumbBackfillUrl: spaceProcedure
    .input(
      z.object({
        id: z.string().min(1),
        contentType: z.enum(THUMB_IMAGE_TYPES),
        size: z.number().int().positive().max(MAX_THUMB_BYTES),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      assertNotDemoUser(ctx.session.user.email, ctx.locale);
      const existing = await prisma.moment.findFirst({
        where: { id: input.id, spaceId: ctx.space.id },
        select: { id: true, thumbUrl: true },
      });
      if (!existing) throw new TRPCError({ code: "NOT_FOUND" });
      if (existing.thumbUrl !== null) {
        throw new TRPCError({ code: "CONFLICT" });
      }
      await consumeOrThrow(momentThumbBackfillCheck(ctx.space.id), ctx.locale);
      const thumbKey = newThumbUploadKey(ctx.space.id);
      const thumbUploadUrl = await createUploadUrl(thumbKey, input.contentType, input.size);
      return { thumbUploadUrl, thumbKey };
    }),

  // 레거시 추억에 백필 썸네일을 연결한다(이미 thumbUrl이 있으면 덮어쓰지 않고 기존 URL 반환).
  attachThumbnail: spaceProcedure
    .input(z.object({ id: z.string().min(1), thumbKey: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      assertNotDemoUser(ctx.session.user.email, ctx.locale);
      await consumeOrThrow(momentThumbBackfillCheck(ctx.space.id), ctx.locale);
      return withUploadRegistrationLock(ctx.space.id, async (tx) => {
        const existing = await tx.moment.findFirst({
          where: { id: input.id, spaceId: ctx.space.id },
          select: { id: true, thumbUrl: true },
        });
        if (!existing) throw new TRPCError({ code: "NOT_FOUND" });
        if (existing.thumbUrl !== null) {
          return {
            id: existing.id,
            thumbUrl: await createDownloadUrl(existing.thumbUrl),
          };
        }
        const verified = await verifyThumbUpload(input.thumbKey, {
          spaceId: ctx.space.id,
          locale: ctx.locale,
        });
        await promoteUpload(input.thumbKey, verified.finalKey);
        const updated = await tx.moment.update({
          where: { id: existing.id },
          data: {
            thumbUrl: verified.finalKey,
            thumbSize: verified.size,
            thumbAttemptedAt: new Date(),
          },
          select: { id: true, thumbUrl: true },
        });
        return {
          id: updated.id,
          thumbUrl: updated.thumbUrl ? await createDownloadUrl(updated.thumbUrl) : null,
        };
      });
    }),

  // 미지원 코덱 등으로 썸네일 추출에 영구 실패한 레거시 추억을 표시해 재시도를 멈춘다.
  markThumbnailFailed: spaceProcedure
    .input(z.object({ id: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      assertNotDemoUser(ctx.session.user.email, ctx.locale);
      await prisma.moment.updateMany({
        where: { id: input.id, spaceId: ctx.space.id, thumbUrl: null },
        data: { thumbAttemptedAt: new Date() },
      });
      return { ok: true };
    }),

  // R2 파일을 먼저 지운다 - 채팅과 키를 공유 중이면 남은 참조가 0일 때만 삭제해
  // 한쪽 삭제가 다른 쪽 원본을 깨뜨리지 않게 보호한다.
  delete: spaceProcedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {
    await withUploadRegistrationLock(ctx.space.id, async (tx) => {
      // 올린 사람만 지운다 - 화면이 삭제 버튼을 올린 사람에게만 보이는 것과 같은 규칙.
      const moment = await tx.moment.findFirst({
        where: { id: input.id, spaceId: ctx.space.id, uploaderId: ctx.session.user.id },
        select: { id: true, mediaUrl: true, thumbUrl: true },
      });
      if (!moment) return;

      await deleteUploadIfUnreferenced(moment.mediaUrl, ctx.space.id, { momentId: moment.id }, tx);
      if (moment.thumbUrl) {
        await deleteThumbIfUnreferenced(moment.thumbUrl, ctx.space.id, moment.id, tx);
      }
      await tx.moment.delete({ where: { id: moment.id } });
    });
    return { ok: true };
  }),

  // 홈("우리") 탭 상황 카드용: 올해 이전 같은 달·날짜에 남긴 추억 요약(커버 1장만 서명).
  onThisDay: spaceProcedure.query(async ({ ctx }) => {
    const user = await prisma.user.findUnique({
      where: { id: ctx.session.user.id },
      select: { timezone: true },
    });
    const myTz = user?.timezone?.trim() || "Asia/Seoul";
    const now = new Date();
    const today = todayIn(myTz, now);

    const rows = await prisma.moment.findMany({
      where: { spaceId: ctx.space.id },
      select: {
        id: true,
        mediaUrl: true,
        thumbUrl: true,
        takenAt: true,
        takenAtPrecision: true,
        createdAt: true,
      },
      orderBy: [{ takenAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    });

    const matches: Array<{
      id: string;
      key: string;
      year: number;
      ts: number;
    }> = [];

    for (const r of rows) {
      const refDate = r.takenAt ?? r.createdAt;
      const precision = r.takenAt ? r.takenAtPrecision : "exact";
      const ymd = momentYmd(refDate, precision, myTz);
      if (ymd.y < today.y && ymd.m === today.m && ymd.d === today.d) {
        matches.push({
          id: r.id,
          key: r.thumbUrl ?? r.mediaUrl,
          year: ymd.y,
          ts: refDate.getTime(),
        });
      }
    }

    if (matches.length === 0) return null;

    matches.sort((a, b) => {
      if (b.year !== a.year) return b.year - a.year;
      return b.ts - a.ts;
    });

    const latest = matches[0]!;
    const thumbUrl = await createDownloadUrl(latest.key);

    return {
      count: matches.length,
      yearsAgo: today.y - latest.year,
      latestMomentId: latest.id,
      thumbUrl,
    };
  }),
});
