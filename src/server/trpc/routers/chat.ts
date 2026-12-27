import { TRPCError } from "@trpc/server";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { translator } from "@/i18n/server";
import { chatReactionEmojiSchema, type ChatMessageReaction } from "@/lib/chat-reactions";
import {
  buildTripShareSnapshotFromTrip,
  collectShareMomentIds,
  momentShareSnapshotSchema,
  SHARE_COMMENT_MAX_LENGTH,
  tripShareSnapshotSchema,
  truncateShareText,
  type MomentShareSnapshot,
  type ResolvedChatShare,
  type ResolvedTripShareThumb,
  type TripShareSnapshot,
} from "@/lib/chat-share";
import { prisma } from "@/lib/prisma";
import { sendPushToSpacePartner } from "@/lib/push";
import { createDownloadUrl, createUploadUrl, promoteUpload } from "@/lib/r2";
import { buildMomentToTripStopMap, segmentTravelTrips } from "@/lib/travel-rewind";
import {
  FILE_HASH_REGEX,
  IMAGE_TYPES,
  MAX_BATCH_UPLOAD_COUNT,
  MAX_UPLOAD_BYTES,
  VIDEO_TYPES,
} from "@/lib/upload-limits";
import { consumeOrThrow } from "@/server/rate-limit";
import { chatMessageCheck, uploadUrlCheck } from "@/server/request-limits";
import { assertStorageAvailable, reclaimStorageIfNeeded } from "@/server/storage-quota";
import {
  deleteUploadIfUnreferenced,
  newUploadKey,
  verifyUpload,
  withUploadRegistrationLock,
} from "@/server/uploads";
import { broadcastToSpace } from "@/lib/supabase/broadcast";
import { runAfterResponse } from "@/server/after-response";
import { assertNotDemoUser, isDemoEmail, replyAsDemoBotToChat } from "@/server/demo";
import { router, spaceProcedure } from "../init";
import type { TRPCContext } from "../context";
import { reportError } from "@/lib/report-error";

const ALLOWED_AUDIO_TYPES = ["audio/webm", "audio/mp4", "audio/ogg", "audio/mpeg"] as const;
const fileHashSchema = z.string().regex(FILE_HASH_REGEX);

type MediaType = "image" | "voice" | "video";
type ShareableMessageType = "text" | MediaType | "moment_share" | "trip_share";

function isDirectMediaType(type: string): type is MediaType {
  return type === "image" || type === "video" || type === "voice";
}

// 메시지 종류마다 받는 형식과 푸시 문구. 등록할 때 R2에 실제로 올라간 형식이 이 목록에
// 있어야 한다 - 사진 주소를 받아 영상을 올리는 식으로 종류를 속일 수 없다.
const MEDIA: Record<MediaType, { types: readonly string[]; push: `push.${MediaType}` }> = {
  image: { types: IMAGE_TYPES, push: "push.image" },
  voice: { types: ALLOWED_AUDIO_TYPES, push: "push.voice" },
  video: { types: VIDEO_TYPES, push: "push.video" },
};

// image/voice/video 메시지는 content에 R2 오브젝트 키를 저장하고, 표시할 때만
// 짧게 유효한 signed URL로 즉석 변환한다(ARCHITECTURE.md §10 - 영구 public
// URL 금지). text·moment_share·trip_share는 그대로 반환한다.
async function resolveContent(message: { type: string; content: string }) {
  if (!isDirectMediaType(message.type)) return message.content;
  return createDownloadUrl(message.content);
}

type LiveMomentRow = {
  id: string;
  mediaUrl: string;
  thumbUrl: string | null;
  mediaKind: "image" | "video";
  caption: string | null;
  takenAt: Date | null;
  takenAtPrecision: "exact" | "dateOnly";
  createdAt: Date;
  placeName: string | null;
  lat: number | null;
  lng: number | null;
  width: number | null;
  height: number | null;
};

async function fetchLiveMomentMap(
  spaceId: string,
  momentIds: string[],
): Promise<Map<string, LiveMomentRow>> {
  if (momentIds.length === 0) return new Map();
  const rows = await prisma.moment.findMany({
    where: { spaceId, id: { in: momentIds } },
    select: {
      id: true,
      mediaUrl: true,
      thumbUrl: true,
      mediaKind: true,
      caption: true,
      takenAt: true,
      takenAtPrecision: true,
      createdAt: true,
      placeName: true,
      lat: true,
      lng: true,
      width: true,
      height: true,
    },
  });
  return new Map(rows.map((r) => [r.id, r]));
}

async function resolveShareForRow(
  row: { type: string; content: string; sharePayload?: unknown },
  liveMomentMap: ReadonlyMap<string, LiveMomentRow>,
): Promise<ResolvedChatShare | null> {
  const comment = row.content.trim() || null;

  if (row.type === "moment_share") {
    const parsed = momentShareSnapshotSchema.safeParse(row.sharePayload);
    if (!parsed.success) return null;
    const snap = parsed.data;
    const live = liveMomentMap.get(snap.momentId);
    if (!live) {
      return {
        kind: "moment",
        momentId: snap.momentId,
        comment,
        placeName: snap.placeName,
        takenAt: snap.takenAt,
        takenAtPrecision: snap.takenAtPrecision,
        caption: snap.caption,
        mediaKind: snap.mediaKind,
        thumbUrl: null,
        thumbIsVideo: false,
        hasLocation: snap.hasLocation ?? Boolean(snap.placeName?.trim()),
        width: null,
        height: null,
        isDeleted: true,
      };
    }

    const thumbUrl = await createDownloadUrl(live.thumbUrl ?? live.mediaUrl);
    return {
      kind: "moment",
      momentId: live.id,
      comment,
      placeName: live.placeName,
      takenAt: (live.takenAt ?? live.createdAt).toISOString(),
      takenAtPrecision: live.takenAt ? live.takenAtPrecision : "exact",
      caption: truncateShareText(live.caption, 120),
      mediaKind: live.mediaKind,
      thumbUrl,
      thumbIsVideo: !live.thumbUrl && live.mediaKind === "video",
      hasLocation: live.lat !== null && live.lng !== null,
      width: live.width,
      height: live.height,
      isDeleted: false,
    };
  }

  if (row.type === "trip_share") {
    const parsed = tripShareSnapshotSchema.safeParse(row.sharePayload);
    if (!parsed.success) return null;
    const snap = parsed.data;
    const anchorLive = liveMomentMap.get(snap.anchorMomentId);

    const coverRows: LiveMomentRow[] = [];
    for (const id of snap.coverMomentIds) {
      const hit = liveMomentMap.get(id);
      if (hit) coverRows.push(hit);
    }

    const effectiveAnchor = anchorLive ?? coverRows[0] ?? null;
    if (!effectiveAnchor) {
      return {
        kind: "trip",
        anchorMomentId: snap.anchorMomentId,
        comment,
        title: snap.title,
        startAt: snap.startAt,
        endAt: snap.endAt,
        momentCount: snap.momentCount,
        stopCount: snap.stopCount,
        totalDistanceKm: snap.totalDistanceKm,
        coverMomentIds: snap.coverMomentIds,
        thumbs: [],
        isDeleted: true,
      };
    }

    if (coverRows.length === 0) coverRows.push(effectiveAnchor);

    const thumbs: ResolvedTripShareThumb[] = await Promise.all(
      coverRows.map(async (m) => ({
        momentId: m.id,
        url: await createDownloadUrl(m.thumbUrl ?? m.mediaUrl),
        isVideo: !m.thumbUrl && m.mediaKind === "video",
        mediaKind: m.mediaKind,
        width: m.width,
        height: m.height,
      })),
    );

    return {
      kind: "trip",
      anchorMomentId: effectiveAnchor.id,
      comment,
      title: snap.title,
      startAt: snap.startAt,
      endAt: snap.endAt,
      momentCount: snap.momentCount,
      stopCount: snap.stopCount,
      totalDistanceKm: snap.totalDistanceKm,
      coverMomentIds: snap.coverMomentIds,
      thumbs,
      isDeleted: false,
    };
  }

  return null;
}

type ReplyToRow = {
  id: string;
  senderId: string;
  type: ShareableMessageType;
  content: string;
  sharePayload?: unknown;
};

export type ReplyPreview = {
  id: string;
  senderId: string;
  type: ShareableMessageType;
  previewText: string | null;
  previewThumbUrl: string | null;
};

async function formatReplyPreview(
  replyTo: ReplyToRow | null,
  liveMomentMap: ReadonlyMap<string, LiveMomentRow> = new Map(),
): Promise<ReplyPreview | null> {
  if (!replyTo) return null;
  if (replyTo.type === "text") {
    return {
      id: replyTo.id,
      senderId: replyTo.senderId,
      type: replyTo.type,
      previewText: replyTo.content.slice(0, 120),
      previewThumbUrl: null,
    };
  }
  if (replyTo.type === "image") {
    return {
      id: replyTo.id,
      senderId: replyTo.senderId,
      type: replyTo.type,
      previewText: null,
      previewThumbUrl: await createDownloadUrl(replyTo.content),
    };
  }
  if (replyTo.type === "moment_share") {
    const parsed = momentShareSnapshotSchema.safeParse(replyTo.sharePayload);
    const snap = parsed.success ? parsed.data : null;
    const live = snap ? liveMomentMap.get(snap.momentId) : undefined;
    const previewText = truncateShareText(
      replyTo.content.trim() ||
        live?.placeName ||
        snap?.placeName ||
        live?.caption ||
        snap?.caption,
      120,
    );
    const thumbKey = live
      ? (live.thumbUrl ?? (live.mediaKind === "image" ? live.mediaUrl : null))
      : null;
    return {
      id: replyTo.id,
      senderId: replyTo.senderId,
      type: replyTo.type,
      previewText,
      previewThumbUrl: thumbKey ? await createDownloadUrl(thumbKey) : null,
    };
  }
  if (replyTo.type === "trip_share") {
    const parsed = tripShareSnapshotSchema.safeParse(replyTo.sharePayload);
    const snap = parsed.success ? parsed.data : null;
    const previewText = truncateShareText(replyTo.content.trim() || snap?.title, 120);
    let thumbKey: string | null = null;
    if (snap) {
      for (const id of [...snap.coverMomentIds, snap.anchorMomentId]) {
        const live = liveMomentMap.get(id);
        if (!live) continue;
        const candidate = live.thumbUrl ?? (live.mediaKind === "image" ? live.mediaUrl : null);
        if (candidate) {
          thumbKey = candidate;
          break;
        }
      }
    }
    return {
      id: replyTo.id,
      senderId: replyTo.senderId,
      type: replyTo.type,
      previewText,
      previewThumbUrl: thumbKey ? await createDownloadUrl(thumbKey) : null,
    };
  }
  return {
    id: replyTo.id,
    senderId: replyTo.senderId,
    type: replyTo.type,
    previewText: null,
    previewThumbUrl: null,
  };
}

type SpaceCtx = {
  space: { id: string };
  session: NonNullable<TRPCContext["session"]>;
  locale: TRPCContext["locale"];
};

async function createAndBroadcastMediaMessage(
  ctx: SpaceCtx,
  type: MediaType,
  key: string,
  fileHash?: string,
) {
  // 확인·옮기기·행 생성은 잠금 아래에서, 브로드캐스트·푸시는 잠금 밖에서.
  const { message, prunedMessageIds, dedupedCount } = await withUploadRegistrationLock(
    ctx.space.id,
    async (tx) => {
      const { size, finalKey } = await verifyUpload(key, {
        folder: "messages",
        spaceId: ctx.space.id,
        allowedTypes: MEDIA[type].types,
        locale: ctx.locale,
      });
      const { dedupedCount, prunedMessageIds } = await reclaimStorageIfNeeded(
        ctx.space.id,
        size,
        ctx.locale,
        tx,
      );
      await promoteUpload(key, finalKey);

      const created = await tx.message.create({
        data: {
          spaceId: ctx.space.id,
          senderId: ctx.session.user.id,
          type,
          content: finalKey,
          mediaSize: size,
          fileHash: fileHash ?? null,
        },
      });
      return { message: created, prunedMessageIds, dedupedCount };
    },
  );
  const content = await resolveContent(message);

  const payload = {
    ...message,
    content,
    replyTo: null as ReplyPreview | null,
    reactions: [] as ChatMessageReaction[],
    share: null as ResolvedChatShare | null,
  };

  if (prunedMessageIds.length > 0) {
    await broadcastToSpace(ctx.space.id, "messages-deleted", { ids: prunedMessageIds });
  }
  await broadcastToSpace(ctx.space.id, "message", payload);

  // 상대가 탭을 닫아뒀거나 백그라운드에 있어도 받을 수 있도록 푸시도 시도한다.
  await sendPushToSpacePartner(ctx.space.id, ctx.session.user.id, (t) => ({
    title: "Hamkke",
    body: t(MEDIA[type].push),
  })).catch(reportError("push.chat"));

  return {
    ...payload,
    prunedChatMediaCount: prunedMessageIds.length,
    dedupedChatMediaCount: dedupedCount,
  };
}

export const chatRouter = router({
  send: spaceProcedure
    .input(
      z.object({
        content: z.string().min(1).max(4000),
        replyToId: z.string().min(1).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await consumeOrThrow(chatMessageCheck(ctx.session.user.id), ctx.locale);
      if (input.replyToId) {
        const target = await prisma.message.findFirst({
          where: { id: input.replyToId, spaceId: ctx.space.id },
          select: { id: true },
        });
        if (!target) throw new TRPCError({ code: "NOT_FOUND" });
      }

      const row = await prisma.message.create({
        data: {
          spaceId: ctx.space.id,
          senderId: ctx.session.user.id,
          type: "text",
          content: input.content,
          replyToId: input.replyToId ?? null,
        },
        include: {
          replyTo: {
            select: { id: true, senderId: true, type: true, content: true, sharePayload: true },
          },
        },
      });

      const replyMomentIds = row.replyTo ? collectShareMomentIds([row.replyTo]) : [];
      const liveMomentMap = await fetchLiveMomentMap(ctx.space.id, replyMomentIds);

      const message = {
        ...row,
        replyTo: await formatReplyPreview(row.replyTo, liveMomentMap),
        reactions: [] as ChatMessageReaction[],
        share: null as ResolvedChatShare | null,
      };

      await broadcastToSpace(ctx.space.id, "message", message);

      // 푸시 발송과 데모 봇 답장은 응답 반환 뒤 백그라운드(after)로 처리해 전송 지연을 줄인다.
      await runAfterResponse(() =>
        Promise.all([
          sendPushToSpacePartner(ctx.space.id, ctx.session.user.id, () => ({
            title: "Hamkke",
            body: input.content.length > 40 ? `${input.content.slice(0, 40)}…` : input.content,
          })).catch(reportError("push.chat")),
          replyAsDemoBotToChat({
            spaceId: ctx.space.id,
            senderId: ctx.session.user.id,
            content: input.content,
            locale: ctx.locale,
          }).catch(reportError("demo.chat")),
        ]),
      );

      return message;
    }),

  // 다중 선택 전송 전 채팅 내 기존 중복 및 추억에서 0바이트 공유 가능한 해시를 조회한다.
  checkDuplicates: spaceProcedure
    .input(z.object({ hashes: z.array(fileHashSchema).max(MAX_BATCH_UPLOAD_COUNT) }))
    .query(async ({ ctx, input }) => {
      const unique = [...new Set(input.hashes)];
      if (unique.length === 0) return { inChat: [] as string[], inMoments: [] as string[] };
      const [chatHits, momentHits] = await Promise.all([
        prisma.message.findMany({
          where: {
            spaceId: ctx.space.id,
            type: { in: ["image", "video"] },
            fileHash: { in: unique },
          },
          select: { fileHash: true },
        }),
        prisma.moment.findMany({
          where: { spaceId: ctx.space.id, fileHash: { in: unique } },
          select: { fileHash: true },
        }),
      ]);
      return {
        inChat: [...new Set(chatHits.flatMap((m) => (m.fileHash ? [m.fileHash] : [])))],
        inMoments: [...new Set(momentHits.flatMap((m) => (m.fileHash ? [m.fileHash] : [])))],
      };
    }),

  // R2에 직접 업로드할 presigned PUT URL 발급. 서버는 파일 바이트를
  // 거치지 않는다 - 클라이언트가 이 URL로 R2에 바로 PUT한다.
  createImageUploadUrl: spaceProcedure
    .input(
      z.object({
        contentType: z.enum(IMAGE_TYPES),
        size: z.number().int().positive().max(MAX_UPLOAD_BYTES.image),
        fileHash: fileHashSchema.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      assertNotDemoUser(ctx.session.user.email, ctx.locale);
      await assertStorageAvailable(ctx.space.id, input.size, ctx.locale, prisma, {
        allowAutoPrunePrecheck: true,
      });
      await consumeOrThrow(uploadUrlCheck(ctx.session.user.id), ctx.locale);
      const key = newUploadKey("messages", ctx.space.id);
      const uploadUrl = await createUploadUrl(key, input.contentType, input.size);
      return { uploadUrl, key };
    }),

  sendImage: spaceProcedure
    .input(z.object({ key: z.string().min(1), fileHash: fileHashSchema.optional() }))
    .mutation(({ ctx, input }) =>
      createAndBroadcastMediaMessage(ctx, "image", input.key, input.fileHash),
    ),

  createVoiceUploadUrl: spaceProcedure
    .input(
      z.object({
        contentType: z.enum(ALLOWED_AUDIO_TYPES),
        size: z.number().int().positive().max(MAX_UPLOAD_BYTES.voice),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      assertNotDemoUser(ctx.session.user.email, ctx.locale);
      await assertStorageAvailable(ctx.space.id, input.size, ctx.locale, prisma, {
        allowAutoPrunePrecheck: true,
      });
      await consumeOrThrow(uploadUrlCheck(ctx.session.user.id), ctx.locale);
      const key = newUploadKey("messages", ctx.space.id);
      const uploadUrl = await createUploadUrl(key, input.contentType, input.size);
      return { uploadUrl, key };
    }),

  sendVoice: spaceProcedure
    .input(z.object({ key: z.string().min(1) }))
    .mutation(({ ctx, input }) => createAndBroadcastMediaMessage(ctx, "voice", input.key)),

  // 영상도 사진과 같은 경로(임시 키 → 등록 때 확인 후 이동). 크기 상한만 다르다.
  createVideoUploadUrl: spaceProcedure
    .input(
      z.object({
        contentType: z.enum(VIDEO_TYPES),
        size: z.number().int().positive().max(MAX_UPLOAD_BYTES.video),
        fileHash: fileHashSchema.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      assertNotDemoUser(ctx.session.user.email, ctx.locale);
      await assertStorageAvailable(ctx.space.id, input.size, ctx.locale, prisma, {
        allowAutoPrunePrecheck: true,
      });
      await consumeOrThrow(uploadUrlCheck(ctx.session.user.id), ctx.locale);
      const key = newUploadKey("messages", ctx.space.id);
      const uploadUrl = await createUploadUrl(key, input.contentType, input.size);
      return { uploadUrl, key };
    }),

  sendVideo: spaceProcedure
    .input(z.object({ key: z.string().min(1), fileHash: fileHashSchema.optional() }))
    .mutation(({ ctx, input }) =>
      createAndBroadcastMediaMessage(ctx, "video", input.key, input.fileHash),
    ),

  // 스페이스 내 추억 또는 채팅에 이미 올라간 동일 SHA-256 미디어를 0바이트로 공유 전송한다.
  sendSharedMedia: spaceProcedure
    .input(z.object({ type: z.enum(["image", "video"]), fileHash: fileHashSchema }))
    .mutation(async ({ ctx, input }) => {
      assertNotDemoUser(ctx.session.user.email, ctx.locale);
      await consumeOrThrow(chatMessageCheck(ctx.session.user.id), ctx.locale);

      const message = await withUploadRegistrationLock(ctx.space.id, async (tx) => {
        // 추억(Moment) 키를 우선 공유해 향후 채팅 정리 시에도 보호되는 원본을 참조하게 한다.
        const momentSource = await tx.moment.findFirst({
          where: { spaceId: ctx.space.id, fileHash: input.fileHash, mediaKind: input.type },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          select: { mediaUrl: true, mediaSize: true },
        });
        const source = momentSource
          ? { key: momentSource.mediaUrl, size: momentSource.mediaSize }
          : await tx.message
              .findFirst({
                where: { spaceId: ctx.space.id, fileHash: input.fileHash, type: input.type },
                orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                select: { content: true, mediaSize: true },
              })
              .then((m) => (m ? { key: m.content, size: m.mediaSize } : null));

        if (!source) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: translator(ctx.locale)("errors.uploadNotFound"),
          });
        }

        return tx.message.create({
          data: {
            spaceId: ctx.space.id,
            senderId: ctx.session.user.id,
            type: input.type,
            content: source.key,
            mediaSize: source.size,
            fileHash: input.fileHash,
          },
        });
      });

      const content = await resolveContent(message);
      const payload = {
        ...message,
        content,
        replyTo: null as ReplyPreview | null,
        reactions: [] as ChatMessageReaction[],
        share: null as ResolvedChatShare | null,
      };
      await broadcastToSpace(ctx.space.id, "message", payload);
      await sendPushToSpacePartner(ctx.space.id, ctx.session.user.id, (t) => ({
        title: "Hamkke",
        body: t(MEDIA[input.type].push),
      })).catch(reportError("push.chat"));

      return { ...payload, prunedChatMediaCount: 0, dedupedChatMediaCount: 0 };
    }),

  toggleReaction: spaceProcedure
    .input(z.object({ messageId: z.string().min(1), emoji: chatReactionEmojiSchema }))
    .mutation(async ({ ctx, input }) => {
      const target = await prisma.message.findFirst({
        where: { id: input.messageId, spaceId: ctx.space.id },
        select: { id: true },
      });
      if (!target) throw new TRPCError({ code: "NOT_FOUND" });

      const existing = await prisma.messageReaction.findUnique({
        where: {
          messageId_userId: { messageId: input.messageId, userId: ctx.session.user.id },
        },
        select: { id: true, emoji: true },
      });

      if (existing?.emoji === input.emoji) {
        await prisma.messageReaction.delete({ where: { id: existing.id } });
      } else if (existing) {
        await prisma.messageReaction.update({
          where: { id: existing.id },
          data: { emoji: input.emoji },
        });
      } else {
        await prisma.messageReaction.create({
          data: {
            messageId: input.messageId,
            userId: ctx.session.user.id,
            emoji: input.emoji,
          },
        });
      }

      const reactions = await prisma.messageReaction.findMany({
        where: { messageId: input.messageId },
        orderBy: { createdAt: "asc" },
        select: { userId: true, emoji: true },
      });

      await broadcastToSpace(ctx.space.id, "message-reaction", {
        messageId: input.messageId,
        reactions,
      });

      return { messageId: input.messageId, reactions };
    }),

  // 채팅에 올라간 사진·영상을 R2 재업로드·추가 용량 없이(0B) 추억(Moment)으로 승격한다.
  promoteToMoment: spaceProcedure
    .input(
      z.object({ messageId: z.string().min(1), caption: z.string().trim().max(300).optional() }),
    )
    .mutation(async ({ ctx, input }) => {
      assertNotDemoUser(ctx.session.user.email, ctx.locale);

      return withUploadRegistrationLock(ctx.space.id, async (tx) => {
        const message = await tx.message.findFirst({
          where: {
            id: input.messageId,
            spaceId: ctx.space.id,
            type: { in: ["image", "video"] },
          },
          select: {
            id: true,
            type: true,
            content: true,
            mediaSize: true,
            fileHash: true,
            createdAt: true,
          },
        });
        if (!message) {
          throw new TRPCError({ code: "NOT_FOUND" });
        }

        const existing = await tx.moment.findFirst({
          where: {
            spaceId: ctx.space.id,
            OR: [
              ...(message.fileHash ? [{ fileHash: message.fileHash }] : []),
              { mediaUrl: message.content },
            ],
          },
          select: { id: true },
        });
        if (existing) {
          return { alreadyExists: true as const, momentId: existing.id };
        }

        const created = await tx.moment.create({
          data: {
            spaceId: ctx.space.id,
            uploaderId: ctx.session.user.id,
            mediaUrl: message.content,
            mediaKind: message.type === "video" ? "video" : "image",
            mediaSize: message.mediaSize,
            fileHash: message.fileHash,
            caption: input.caption || null,
            takenAt: message.createdAt,
            takenAtPrecision: "exact",
            takenAtSource: "inferred",
            metadataScannedAt: new Date(),
          },
          select: { id: true },
        });

        return { alreadyExists: false as const, momentId: created.id };
      });
    }),

  // 지도·갤러리의 순간(Moment)을 경량 스냅샷과 함께 채팅 카드로 공유한다(추가 용량 0B).
  shareMoment: spaceProcedure
    .input(
      z.object({
        momentId: z.string().min(1),
        comment: z.string().trim().max(SHARE_COMMENT_MAX_LENGTH).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await consumeOrThrow(chatMessageCheck(ctx.session.user.id), ctx.locale);

      const moment = await prisma.moment.findFirst({
        where: { id: input.momentId, spaceId: ctx.space.id },
        select: {
          id: true,
          mediaUrl: true,
          thumbUrl: true,
          mediaKind: true,
          caption: true,
          takenAt: true,
          takenAtPrecision: true,
          createdAt: true,
          placeName: true,
          lat: true,
          lng: true,
          width: true,
          height: true,
        },
      });
      if (!moment) throw new TRPCError({ code: "NOT_FOUND" });

      const hasLocation = moment.lat !== null && moment.lng !== null;
      const snapshot: MomentShareSnapshot = {
        momentId: moment.id,
        placeName: moment.placeName,
        takenAt: (moment.takenAt ?? moment.createdAt).toISOString(),
        takenAtPrecision: moment.takenAt ? moment.takenAtPrecision : "exact",
        caption: truncateShareText(moment.caption, 120),
        mediaKind: moment.mediaKind,
        hasLocation,
      };

      const row = await prisma.message.create({
        data: {
          spaceId: ctx.space.id,
          senderId: ctx.session.user.id,
          type: "moment_share",
          content: input.comment ?? "",
          mediaSize: null,
          fileHash: null,
          sharePayload: snapshot as Prisma.InputJsonValue,
        },
      });

      const liveMap = new Map<string, LiveMomentRow>([[moment.id, moment]]);
      const message = {
        ...row,
        replyTo: null as ReplyPreview | null,
        reactions: [] as ChatMessageReaction[],
        share: await resolveShareForRow(row, liveMap),
      };

      await broadcastToSpace(ctx.space.id, "message", message);

      await runAfterResponse(() =>
        Promise.all([
          sendPushToSpacePartner(ctx.space.id, ctx.session.user.id, (t) => ({
            title: "Hamkke",
            body: t("push.momentShare"),
          })).catch(reportError("push.chat")),
          replyAsDemoBotToChat({
            spaceId: ctx.space.id,
            senderId: ctx.session.user.id,
            content: input.comment ?? "",
            locale: ctx.locale,
            kind: "moment_share",
          }).catch(reportError("demo.chat")),
        ]),
      );

      return message;
    }),

  // 여행 리와인드(TravelTrip)를 anchorMomentId 기반 경량 스냅샷으로 채팅에 공유한다(추가 용량 0B).
  shareTrip: spaceProcedure
    .input(
      z.object({
        anchorMomentId: z.string().min(1),
        comment: z.string().trim().max(SHARE_COMMENT_MAX_LENGTH).optional(),
        title: z.string().trim().max(120).nullable().optional(),
        startAt: z.string().datetime().optional(),
        endAt: z.string().datetime().optional(),
        momentCount: z.number().int().positive().max(10_000).optional(),
        stopCount: z.number().int().positive().max(10_000).optional(),
        totalDistanceKm: z.number().min(0).max(1_000_000).optional(),
        coverMomentIds: z.array(z.string().min(1)).min(1).max(3).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await consumeOrThrow(chatMessageCheck(ctx.session.user.id), ctx.locale);

      const requestedIds = [...new Set([input.anchorMomentId, ...(input.coverMomentIds ?? [])])];
      const liveRows = await prisma.moment.findMany({
        where: { spaceId: ctx.space.id, id: { in: requestedIds } },
        select: {
          id: true,
          mediaUrl: true,
          thumbUrl: true,
          mediaKind: true,
          caption: true,
          takenAt: true,
          takenAtPrecision: true,
          createdAt: true,
          placeName: true,
          lat: true,
          lng: true,
          width: true,
          height: true,
        },
      });
      if (liveRows.length !== requestedIds.length) {
        throw new TRPCError({ code: "NOT_FOUND" });
      }
      const liveMap = new Map<string, LiveMomentRow>(liveRows.map((r) => [r.id, r]));

      let snapshot: TripShareSnapshot;
      if (
        input.startAt !== undefined &&
        input.endAt !== undefined &&
        input.momentCount !== undefined &&
        input.stopCount !== undefined &&
        input.totalDistanceKm !== undefined &&
        input.coverMomentIds !== undefined
      ) {
        snapshot = {
          anchorMomentId: input.anchorMomentId,
          title: input.title ?? null,
          startAt: input.startAt,
          endAt: input.endAt,
          momentCount: input.momentCount,
          stopCount: input.stopCount,
          totalDistanceKm: Number(input.totalDistanceKm.toFixed(1)),
          coverMomentIds: [...new Set(input.coverMomentIds)].slice(0, 3),
        };
      } else {
        const located = await prisma.moment.findMany({
          where: { spaceId: ctx.space.id, lat: { not: null }, lng: { not: null } },
          select: {
            id: true,
            lat: true,
            lng: true,
            takenAt: true,
            takenAtPrecision: true,
            createdAt: true,
            placeName: true,
            uploaderId: true,
            mediaKind: true,
            mediaUrl: true,
            thumbUrl: true,
            caption: true,
          },
        });
        const trips = segmentTravelTrips(
          located.filter((m): m is typeof m & { lat: number; lng: number } =>
            Boolean(m.lat !== null && m.lng !== null),
          ),
        );
        const match = buildMomentToTripStopMap(trips).get(input.anchorMomentId);
        const matchedTrip = match ? trips[match.tripIndex] : undefined;
        if (matchedTrip) {
          snapshot = buildTripShareSnapshotFromTrip(matchedTrip);
          const extraIds = snapshot.coverMomentIds.filter((id) => !liveMap.has(id));
          if (extraIds.length > 0) {
            const extraMap = await fetchLiveMomentMap(ctx.space.id, extraIds);
            for (const [k, v] of extraMap) liveMap.set(k, v);
          }
        } else {
          const anchor = liveMap.get(input.anchorMomentId)!;
          const iso = (anchor.takenAt ?? anchor.createdAt).toISOString();
          snapshot = {
            anchorMomentId: anchor.id,
            title: input.title ?? anchor.placeName,
            startAt: iso,
            endAt: iso,
            momentCount: 1,
            stopCount: 1,
            totalDistanceKm: 0,
            coverMomentIds: [anchor.id],
          };
        }
      }

      const row = await prisma.message.create({
        data: {
          spaceId: ctx.space.id,
          senderId: ctx.session.user.id,
          type: "trip_share",
          content: input.comment ?? "",
          mediaSize: null,
          fileHash: null,
          sharePayload: snapshot as Prisma.InputJsonValue,
        },
      });

      const message = {
        ...row,
        replyTo: null as ReplyPreview | null,
        reactions: [] as ChatMessageReaction[],
        share: await resolveShareForRow(row, liveMap),
      };

      await broadcastToSpace(ctx.space.id, "message", message);

      await runAfterResponse(() =>
        Promise.all([
          sendPushToSpacePartner(ctx.space.id, ctx.session.user.id, (t) => ({
            title: "Hamkke",
            body: t("push.tripShare"),
          })).catch(reportError("push.chat")),
          replyAsDemoBotToChat({
            spaceId: ctx.space.id,
            senderId: ctx.session.user.id,
            content: input.comment ?? "",
            locale: ctx.locale,
            kind: "trip_share",
          }).catch(reportError("demo.chat")),
        ]),
      );

      return message;
    }),

  // 본인 메시지·첨부 삭제. 미디어는 다른 메시지·추억 참조가 0일 때만 R2 선삭제 후 DB 삭제.
  // moment_share/trip_share는 원본 R2 파일을 건드리지 않는다.
  delete: spaceProcedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {
    const deletedId = await withUploadRegistrationLock(ctx.space.id, async (tx) => {
      const message = await tx.message.findFirst({
        where: { id: input.id, spaceId: ctx.space.id, senderId: ctx.session.user.id },
        select: { id: true, type: true, content: true },
      });
      if (!message) return null;

      if (isDirectMediaType(message.type) && !isDemoEmail(ctx.session.user.email)) {
        await deleteUploadIfUnreferenced(
          message.content,
          ctx.space.id,
          { messageIds: [message.id] },
          tx,
        );
      }
      await tx.message.delete({ where: { id: message.id } });
      return message.id;
    });

    if (deletedId) {
      await broadcastToSpace(ctx.space.id, "message-deleted", { id: deletedId });
      return { ok: true, deleted: true };
    }
    return { ok: true, deleted: false };
  }),

  list: spaceProcedure
    .input(
      z.object({
        cursor: z.string().nullish(),
        limit: z.number().min(1).max(100).default(30),
      }),
    )
    .query(async ({ ctx, input }) => {
      const rows = await prisma.message.findMany({
        where: { spaceId: ctx.space.id },
        // createdAt이 같은 밀리초에 여러 개 생성되면 커서 페이지네이션이
        // 불안정해지므로 id(cuid, 생성 순 오름차순)를 tie-breaker로 둔다.
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: input.limit + 1,
        ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
        include: {
          reactions: {
            orderBy: { createdAt: "asc" },
            select: { userId: true, emoji: true },
          },
          replyTo: {
            select: { id: true, senderId: true, type: true, content: true, sharePayload: true },
          },
        },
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

      const shareTargets: Array<{ type: string; sharePayload?: unknown }> = [];
      for (const row of rows) {
        shareTargets.push(row);
        if (row.replyTo) shareTargets.push(row.replyTo);
      }
      const momentIds = collectShareMomentIds(shareTargets);
      const liveMomentMap = await fetchLiveMomentMap(ctx.space.id, momentIds);

      const messages = await Promise.all(
        rows.map(async (row) => ({
          ...row,
          content: await resolveContent(row),
          replyTo: await formatReplyPreview(row.replyTo, liveMomentMap),
          share: await resolveShareForRow(row, liveMomentMap),
        })),
      );

      // 화면에는 오래된 → 최신 순으로 표시.
      return { messages: messages.reverse(), nextCursor };
    }),

  // "대화" 탭 배지용 - 상대가 보낸 메시지 중 아직 안 읽은 개수.
  unreadCount: spaceProcedure.query(({ ctx }) =>
    prisma.message.count({
      where: { spaceId: ctx.space.id, senderId: { not: ctx.session.user.id }, readAt: null },
    }),
  ),

  // 상대가 보낸, 아직 안 읽은 메시지를 전부 읽음 처리하고 상대 화면에
  // "읽음" 표시가 즉시 뜨도록 브로드캐스트한다.
  markRead: spaceProcedure.mutation(async ({ ctx }) => {
    const readAt = new Date();
    await prisma.message.updateMany({
      where: { spaceId: ctx.space.id, senderId: { not: ctx.session.user.id }, readAt: null },
      data: { readAt },
    });

    await broadcastToSpace(ctx.space.id, "read", {
      readAt: readAt.toISOString(),
      readBy: ctx.session.user.id,
    });

    return { readAt };
  }),
});
