"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { TRPCClientError } from "@trpc/client";
import type { inferRouterOutputs } from "@trpc/server";
import {
  ArrowDown,
  ArrowUp,
  Heart,
  ImagePlus,
  Loader2,
  Mic,
  Play,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { motion } from "motion/react";
import { cn } from "cn";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { EmptyState } from "@/components/brand/empty-state";
import { MediaLightbox, type LightboxItem } from "@/components/media-lightbox";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useFormat } from "@/i18n/use-format";
import { groupPositions } from "@/lib/chat-grouping";
import { daysBetween, todayIn } from "@/lib/datetime";
import { SPRING_SNAPPY, useReducedMotionSafe } from "@/lib/motion";
import { useNow } from "@/lib/use-now";
import { computeFileSha256, putToPresignedUrl, validateMediaFile } from "@/lib/upload-client";
import { runUploadQueue } from "@/lib/upload-queue";
import {
  IMAGE_TYPES,
  MAX_BATCH_UPLOAD_COUNT,
  MAX_UPLOAD_BYTES,
  MAX_VOICE_SECONDS,
  VIDEO_TYPES,
  VOICE_BITS_PER_SECOND,
  type ImageType,
  type VideoType,
} from "@/lib/upload-limits";
import type { AppRouter } from "@/server/trpc/routers/_app";
import { useTRPC, useTRPCClient } from "@/trpc/client";
import { ChatHeader } from "./chat-header";
import { VoiceMessage } from "./voice-message";
import { useTypingChannel } from "./presence-context";
import { useSpaceBroadcast, useSpaceRealtime } from "./realtime-context";
import { useMyTimeZone, usePartnerName, useSpace } from "./space-context";

type ChatListOutput = inferRouterOutputs<AppRouter>["chat"]["list"];
type ChatMessage = ChatListOutput["messages"][number];
type Touch = inferRouterOutputs<AppRouter>["touch"]["list"][number];
type TimelineItem =
  { kind: "message"; at: Date; message: ChatMessage } | { kind: "touch"; at: Date; touch: Touch };

type ChatUploadStatus = "queued" | "uploading" | "registering" | "done" | "duplicate" | "error";

type ChatUploadItem = {
  id: string;
  file: File;
  kind: "image" | "video";
  contentType: ImageType | VideoType;
  fileHash: string | null;
  sharedInMoments: boolean;
  status: ChatUploadStatus;
  error?: string;
};

// 메시지가 하나도 없을 때 터치를 얼마나 거슬러 보여줄지.
const EMPTY_CHAT_TOUCH_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const TYPING_THROTTLE_MS = 2000;
const TYPING_CLEAR_MS = 3000;
const MAX_TEXTAREA_PX = 128;
const ALLOWED_AUDIO_TYPES = ["audio/webm", "audio/mp4", "audio/ogg", "audio/mpeg"] as const;
type AllowedAudioType = (typeof ALLOWED_AUDIO_TYPES)[number];
// 브라우저마다 지원하는 녹음 포맷이 달라 우선순위대로 확인한다(Chrome은 webm,
// Safari는 mp4 계열을 주로 지원).
const AUDIO_MIME_CANDIDATES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/mp4",
  "audio/ogg;codecs=opus",
];

function pickSupportedAudioMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  return AUDIO_MIME_CANDIDATES.find((type) => MediaRecorder.isTypeSupported(type));
}

function mergeById(existing: ChatMessage[], incoming: ChatMessage[]) {
  const map = new Map(existing.map((m) => [m.id, m]));
  for (const m of incoming) map.set(m.id, m);
  return [...map.values()].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );
}

// Realtime 브로드캐스트 payload는 JSON을 타고 오므로 Date가 문자열로 온다.
function normalizeBroadcastMessage(payload: ChatMessage): ChatMessage {
  return {
    ...payload,
    createdAt: new Date(payload.createdAt),
    readAt: payload.readAt ? new Date(payload.readAt) : null,
  };
}

function formatDuration(sec: number) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function ChatView() {
  const trpc = useTRPC();
  const trpcClient = useTRPCClient();
  const queryClient = useQueryClient();
  const { currentUserId } = useSpace();
  const { connected: realtimeConnected } = useSpaceRealtime();
  const { sendTyping, listenTyping } = useTypingChannel();
  const myTz = useMyTimeZone();
  const now = useNow();
  const reduced = useReducedMotionSafe();
  const t = useTranslations("chat");
  const tc = useTranslations("common");
  const fmt = useFormat();
  const partnerName = usePartnerName();
  const names = fmt.particles(partnerName);

  const chatQueryOptions = trpc.chat.list.infiniteQueryOptions(
    { limit: 30 },
    { getNextPageParam: (last) => last.nextCursor },
  );
  const chatQuery = useInfiniteQuery(chatQueryOptions);

  const messages = useMemo(() => {
    const pages = chatQuery.data?.pages ?? [];
    if (pages.length === 0) return [];
    const all: ChatMessage[] = [];
    for (const page of pages) all.push(...page.messages);
    return mergeById([], all);
  }, [chatQuery.data]);

  function upsertCachedMessages(incoming: ChatMessage[]) {
    if (incoming.length === 0) return;
    queryClient.setQueryData(chatQueryOptions.queryKey, (old) => {
      if (!old || old.pages.length === 0) {
        return {
          pages: [{ messages: mergeById([], incoming), nextCursor: undefined }],
          pageParams: [null],
        };
      }
      const [first, ...rest] = old.pages;
      return {
        ...old,
        pages: [{ ...first, messages: mergeById(first.messages, incoming) }, ...rest],
      };
    });
  }

  function removeCachedMessages(ids: string[]) {
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    queryClient.setQueryData(chatQueryOptions.queryKey, (old) => {
      if (!old) return old;
      return {
        ...old,
        pages: old.pages.map((page) => ({
          ...page,
          messages: page.messages.filter((m) => !idSet.has(m.id)),
        })),
      };
    });
  }

  const [draft, setDraft] = useState("");
  const [textareaScrollable, setTextareaScrollable] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [partnerTyping, setPartnerTyping] = useState(false);
  const [hasNewBelow, setHasNewBelow] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [activeMessageId, setActiveMessageId] = useState<string | null>(null);
  const [animatedMessageIds, setAnimatedMessageIds] = useState<Set<string>>(() => new Set());
  const [deletingMessage, setDeletingMessage] = useState<{ id: string; isMedia: boolean } | null>(
    null,
  );
  const [uploadQueue, setUploadQueue] = useState<ChatUploadItem[]>([]);
  const [preparingMedia, setPreparingMedia] = useState(false);
  const [pendingBatchOverflow, setPendingBatchOverflow] = useState<{
    files: File[];
    totalPicked: number;
  } | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordingLimitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recordingTickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const cancelledRecordingRef = useRef(false);
  const audioChunksRef = useRef<Blob[]>([]);
  const lastTypingSentAt = useRef(0);
  const typingClearTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 스크롤 위치 보존(loadOlder) 및 자동 스크롤 제어용 ref.
  const isNearBottomRef = useRef(true);
  const didInitialScrollRef = useRef(false);
  const pendingScrollRestoreRef = useRef<{ height: number; top: number } | null>(null);
  const lastTimelineKeyRef = useRef<string | null>(null);

  const markReadMutation = useMutation(
    trpc.chat.markRead.mutationOptions({
      // 대화 탭 배지(bottom-nav)가 바로 0으로 떨어지게 한다.
      onSuccess: () => queryClient.invalidateQueries(trpc.chat.unreadCount.queryFilter()),
    }),
  );

  // 불러온 가장 오래된 메시지 시각(없으면 최근 7일)부터의 터치를 함께 조회한다.
  const [defaultTouchSince] = useState(() => new Date(Date.now() - EMPTY_CHAT_TOUCH_WINDOW_MS));
  const oldestMessageId = messages[0]?.id ?? null;
  const oldestMessageAt = messages[0]?.createdAt ?? null;
  const touchSince = useMemo(
    () => (oldestMessageId && oldestMessageAt ? new Date(oldestMessageAt) : defaultTouchSince),
    [oldestMessageId, oldestMessageAt, defaultTouchSince],
  );
  const touchQuery = useQuery(trpc.touch.list.queryOptions({ since: touchSince }));
  const [liveTouches, setLiveTouches] = useState<Touch[]>([]);

  // 대화 탭을 연 것 자체를 "읽음"으로 본다.
  useEffect(() => {
    markReadMutation.mutate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useSpaceBroadcast<ChatMessage>("message", (payload) => {
    const message = normalizeBroadcastMessage(payload);
    setAnimatedMessageIds((prev) => {
      if (prev.has(message.id)) return prev;
      const next = new Set(prev);
      next.add(message.id);
      return next;
    });
    upsertCachedMessages([message]);
    if (message.senderId !== currentUserId) markReadMutation.mutate();
  });

  // 상대가 읽었을 때만 내 메시지에 "읽음"을 단다.
  useSpaceBroadcast<{ readAt: string; readBy: string }>("read", ({ readAt, readBy }) => {
    if (readBy === currentUserId) return;
    const readAtDate = new Date(readAt);
    queryClient.setQueryData(chatQueryOptions.queryKey, (old) => {
      if (!old) return old;
      return {
        ...old,
        pages: old.pages.map((page) => ({
          ...page,
          messages: page.messages.map((m) =>
            m.senderId === currentUserId && new Date(m.createdAt) <= readAtDate && !m.readAt
              ? { ...m, readAt: readAtDate }
              : m,
          ),
        })),
      };
    });
  });

  useSpaceBroadcast<{ id: string }>("message-deleted", ({ id }) => {
    removeCachedMessages([id]);
    void queryClient.invalidateQueries(trpc.chat.unreadCount.queryFilter());
    void queryClient.invalidateQueries(trpc.billing.usage.queryFilter());
  });

  useSpaceBroadcast<{ ids: string[] }>("messages-deleted", ({ ids }) => {
    removeCachedMessages(ids);
    void queryClient.invalidateQueries(trpc.chat.unreadCount.queryFilter());
    void queryClient.invalidateQueries(trpc.billing.usage.queryFilter());
  });

  useSpaceBroadcast<Touch>("touch", (touch) => {
    setLiveTouches((prev) => [...prev, { ...touch, createdAt: new Date(touch.createdAt) }]);
  });

  useEffect(
    () =>
      listenTyping((userId) => {
        if (userId === currentUserId) return;
        setPartnerTyping(true);
        if (typingClearTimer.current) clearTimeout(typingClearTimer.current);
        typingClearTimer.current = setTimeout(() => setPartnerTyping(false), TYPING_CLEAR_MS);
      }),
    [listenTyping, currentUserId],
  );

  // 끊겼다 다시 연결됐을 때(false→true 전이) 놓친 메시지·터치를 다시 맞추고 읽음 처리한다.
  const prevConnectedRef = useRef(realtimeConnected);
  useEffect(() => {
    const wasConnected = prevConnectedRef.current;
    prevConnectedRef.current = realtimeConnected;
    if (!wasConnected && realtimeConnected) {
      markReadMutation.mutate();
      void chatQuery.refetch();
      void touchQuery.refetch();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [realtimeConnected]);

  useEffect(
    () => () => {
      if (typingClearTimer.current) clearTimeout(typingClearTimer.current);
      if (recordingLimitTimer.current) clearTimeout(recordingLimitTimer.current);
      if (recordingTickRef.current) clearInterval(recordingTickRef.current);
    },
    [],
  );

  const timeline = useMemo(() => {
    const touches = new Map<string, Touch>();
    for (const item of [...(touchQuery.data ?? []), ...liveTouches]) touches.set(item.id, item);
    const items: TimelineItem[] = [
      ...messages.map((m) => ({ kind: "message" as const, at: new Date(m.createdAt), message: m })),
      ...[...touches.values()].map((touch) => ({
        kind: "touch" as const,
        at: new Date(touch.createdAt),
        touch,
      })),
    ];
    return items.sort((a, b) => a.at.getTime() - b.at.getTime());
  }, [messages, touchQuery.data, liveTouches]);

  const positions = useMemo(
    () =>
      groupPositions(
        timeline.map((item) =>
          item.kind === "message"
            ? { kind: "message" as const, senderId: item.message.senderId, at: item.at }
            : { kind: "touch" as const, at: item.at },
        ),
        myTz,
      ),
    [timeline, myTz],
  );

  // 채팅 내 사진·영상만 모아 Lightbox에서 좌우 탐색할 수 있게 한다.
  const mediaItems = useMemo<LightboxItem[]>(
    () =>
      messages
        .filter(
          (m): m is ChatMessage & { type: "image" | "video" } =>
            m.type === "image" || m.type === "video",
        )
        .map((m) => ({
          id: m.id,
          url: m.content,
          kind: m.type,
          uploaderLabel: m.senderId === currentUserId ? tc("me") : partnerName,
          createdAt: m.createdAt,
          canDelete: m.senderId === currentUserId,
        })),
    [messages, currentUserId, tc, partnerName],
  );

  // 삭제 등으로 미디어 목록이 줄어들면 열린 Lightbox 인덱스를 안전하게 보정한다.
  const safeLightboxIndex =
    lightboxIndex === null || mediaItems.length === 0
      ? null
      : Math.min(lightboxIndex, mediaItems.length - 1);

  function openMedia(messageId: string) {
    const idx = mediaItems.findIndex((item) => item.id === messageId);
    if (idx >= 0) setLightboxIndex(idx);
  }

  function scrollToBottom(smooth = false) {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
    isNearBottomRef.current = true;
    setHasNewBelow(false);
  }

  function handleScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    isNearBottomRef.current = near;
    if (near) setHasNewBelow(false);
  }

  // 1) 이전 메시지 로드 후 스크롤 위치 보존, 2) 첫 진입 바닥 이동, 3) 새 메시지 처리.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    if (pendingScrollRestoreRef.current) {
      const { height, top } = pendingScrollRestoreRef.current;
      pendingScrollRestoreRef.current = null;
      el.scrollTop = top + (el.scrollHeight - height);
      return;
    }

    if (chatQuery.isPending) return;

    const last = timeline[timeline.length - 1];
    const lastKey = last
      ? last.kind === "message"
        ? `m:${last.message.id}`
        : `t:${last.touch.id}`
      : null;

    if (!didInitialScrollRef.current) {
      el.scrollTop = el.scrollHeight;
      didInitialScrollRef.current = true;
      lastTimelineKeyRef.current = lastKey;
      return;
    }

    if (lastKey && lastKey !== lastTimelineKeyRef.current) {
      lastTimelineKeyRef.current = lastKey;
      const fromMe =
        last.kind === "message"
          ? last.message.senderId === currentUserId
          : last.touch.senderId === currentUserId;
      if (fromMe || isNearBottomRef.current) {
        el.scrollTop = el.scrollHeight;
        setHasNewBelow(false);
      } else {
        setHasNewBelow(true);
      }
    }
  }, [timeline, chatQuery.isPending, currentUserId]);

  function resizeTextarea() {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const overflows = el.scrollHeight > MAX_TEXTAREA_PX;
    el.style.height = `${Math.min(el.scrollHeight, MAX_TEXTAREA_PX)}px`;
    el.style.overflowY = overflows ? "auto" : "hidden";
    setTextareaScrollable(overflows);
  }

  const sendMutation = useMutation(
    trpc.chat.send.mutationOptions({
      onSuccess: (message) => {
        setAnimatedMessageIds((prev) => new Set(prev).add(message.id));
        upsertCachedMessages([message]);
        setDraft("");
        if (textareaRef.current) {
          textareaRef.current.style.height = "auto";
          textareaRef.current.style.overflowY = "hidden";
        }
        setTextareaScrollable(false);
        // Realtime이 연결되지 않은 환경(로컬·데모)에서도 봇 답장 등 최신 메시지를 바로 반영한다.
        if (!realtimeConnected) {
          void trpcClient.chat.list
            .query({ limit: 10 })
            .then((res) => upsertCachedMessages(res.messages))
            .catch(() => {});
        }
      },
      // 보내기 횟수 한도에 걸리면 남은 시간을 안내한다(입력한 글은 그대로 남는다).
      onError: (err) => {
        if (err.data?.code === "TOO_MANY_REQUESTS") toast.error(err.message);
      },
    }),
  );

  const deleteMessageMutation = useMutation(
    trpc.chat.delete.mutationOptions({
      onSuccess: (_res, vars) => {
        removeCachedMessages([vars.id]);
        setActiveMessageId(null);
        setDeletingMessage(null);
        void queryClient.invalidateQueries(trpc.chat.unreadCount.queryFilter());
        void queryClient.invalidateQueries(trpc.billing.usage.queryFilter());
      },
      onError: (err) => {
        toast.error(err.message || t("deleteFailed"));
      },
    }),
  );

  const sendTouchMutation = useMutation(
    trpc.touch.send.mutationOptions({
      onSuccess: (touch) => {
        setLiveTouches((prev) => [...prev, touch]);
        if (!realtimeConnected) {
          void queryClient.invalidateQueries(trpc.touch.list.queryFilter());
        }
      },
    }),
  );

  const createImageUploadUrlMutation = useMutation(
    trpc.chat.createImageUploadUrl.mutationOptions(),
  );
  const sendImageMutation = useMutation(
    trpc.chat.sendImage.mutationOptions({
      onSuccess: (message) => {
        setAnimatedMessageIds((prev) => new Set(prev).add(message.id));
        upsertCachedMessages([message]);
      },
    }),
  );
  const createVideoUploadUrlMutation = useMutation(
    trpc.chat.createVideoUploadUrl.mutationOptions(),
  );
  const sendVideoMutation = useMutation(
    trpc.chat.sendVideo.mutationOptions({
      onSuccess: (message) => {
        setAnimatedMessageIds((prev) => new Set(prev).add(message.id));
        upsertCachedMessages([message]);
      },
    }),
  );
  const sendSharedMediaMutation = useMutation(
    trpc.chat.sendSharedMedia.mutationOptions({
      onSuccess: (message) => {
        setAnimatedMessageIds((prev) => new Set(prev).add(message.id));
        upsertCachedMessages([message]);
      },
    }),
  );
  const [uploadingImage, setUploadingImage] = useState(false);

  async function processChatUploadItems(targets: ChatUploadItem[], forceShared = false) {
    if (targets.length === 0) return;
    setUploadingImage(true);
    let totalPruned = 0;
    let totalDeduped = 0;

    try {
      const results = await runUploadQueue(targets, {
        concurrency: 3,
        onStatus: (idx, phase, err) => {
          const id = targets[idx]!.id;
          setUploadQueue((prev) =>
            prev.map((item) =>
              item.id === id
                ? {
                    ...item,
                    status: phase,
                    error:
                      phase === "error"
                        ? err instanceof TRPCClientError
                          ? err.message
                          : item.kind === "video"
                            ? t("videoFailed")
                            : t("imageFailed")
                        : undefined,
                  }
                : item,
            ),
          );
        },
        upload: async (item) => {
          // 추억에 이미 있거나 사용자가 중복 재전송을 선택한 경우 0바이트 공유 경로를 시도한다.
          if ((item.sharedInMoments || forceShared) && item.fileHash) {
            return { shared: true as const, fileHash: item.fileHash };
          }
          const { uploadUrl, key } =
            item.kind === "video"
              ? await createVideoUploadUrlMutation.mutateAsync({
                  contentType: item.contentType as VideoType,
                  size: item.file.size,
                  fileHash: item.fileHash ?? undefined,
                })
              : await createImageUploadUrlMutation.mutateAsync({
                  contentType: item.contentType as ImageType,
                  size: item.file.size,
                  fileHash: item.fileHash ?? undefined,
                });
          await putToPresignedUrl(uploadUrl, item.file, item.file.type);
          return { shared: false as const, key, fileHash: item.fileHash };
        },
        register: async (item, uploaded) => {
          if (uploaded.shared) {
            try {
              return await sendSharedMediaMutation.mutateAsync({
                type: item.kind,
                fileHash: uploaded.fileHash,
              });
            } catch (err) {
              // 공유 원본이 직전에 삭제된 경우 일반 업로드 경로로 자동 폴백한다.
              if (err instanceof TRPCClientError && err.data?.code === "NOT_FOUND") {
                const { uploadUrl, key } =
                  item.kind === "video"
                    ? await createVideoUploadUrlMutation.mutateAsync({
                        contentType: item.contentType as VideoType,
                        size: item.file.size,
                        fileHash: item.fileHash ?? undefined,
                      })
                    : await createImageUploadUrlMutation.mutateAsync({
                        contentType: item.contentType as ImageType,
                        size: item.file.size,
                        fileHash: item.fileHash ?? undefined,
                      });
                await putToPresignedUrl(uploadUrl, item.file, item.file.type);
                return item.kind === "video"
                  ? sendVideoMutation.mutateAsync({ key, fileHash: item.fileHash ?? undefined })
                  : sendImageMutation.mutateAsync({ key, fileHash: item.fileHash ?? undefined });
              }
              throw err;
            }
          }
          return item.kind === "video"
            ? sendVideoMutation.mutateAsync({
                key: uploaded.key,
                fileHash: uploaded.fileHash ?? undefined,
              })
            : sendImageMutation.mutateAsync({
                key: uploaded.key,
                fileHash: uploaded.fileHash ?? undefined,
              });
        },
      });

      let failedCount = 0;
      for (const r of results) {
        if (r.ok) {
          totalPruned += r.value.prunedChatMediaCount ?? 0;
          totalDeduped += r.value.dedupedChatMediaCount ?? 0;
        } else {
          failedCount++;
        }
      }

      if (totalPruned > 0) {
        toast(t("autoPrunedNotice", { count: totalPruned }));
      } else if (totalDeduped > 0) {
        toast(t("autoDedupedNotice", { count: totalDeduped }));
      }
      if (failedCount > 0) {
        toast.error(t("batchPartialFailed", { count: failedCount }));
      }
      void queryClient.invalidateQueries(trpc.billing.usage.queryFilter());
    } finally {
      setUploadingImage(false);
      // 실패·중복 항목이 남아 있지 않으면 큐 바를 깔끔히 닫는다.
      setUploadQueue((prev) => {
        const hasPendingAttention = prev.some(
          (item) => item.status === "error" || item.status === "duplicate",
        );
        return hasPendingAttention ? prev : [];
      });
    }
  }

  async function handleMediaSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (picked.length === 0) return;

    if (picked.length > MAX_BATCH_UPLOAD_COUNT) {
      setPendingBatchOverflow({
        files: picked.slice(0, MAX_BATCH_UPLOAD_COUNT),
        totalPicked: picked.length,
      });
      return;
    }

    await processSelectedMediaFiles(picked);
  }

  async function processSelectedMediaFiles(files: File[]) {
    const validEntries: Array<{
      file: File;
      kind: "image" | "video";
      contentType: ImageType | VideoType;
    }> = [];
    for (const file of files) {
      const checked = validateMediaFile(file);
      if (!checked.ok) {
        toast.error(
          checked.reason === "type"
            ? t("imageTypes")
            : t(checked.kind === "video" ? "videoTooLarge" : "imageTooLarge", {
                mb: checked.maxMb,
              }),
        );
        continue;
      }
      validEntries.push({ file, kind: checked.kind, contentType: checked.contentType });
    }
    if (validEntries.length === 0) return;

    setPreparingMedia(true);
    try {
      // 모바일 Safari OOM 방지를 위해 1개씩 순차 SHA-256 해싱한다.
      const seenBatchHashes = new Set<string>();
      const hashed: Array<{
        file: File;
        kind: "image" | "video";
        contentType: ImageType | VideoType;
        fileHash: string | null;
      }> = [];
      let intraBatchSkipped = 0;

      for (const entry of validEntries) {
        const fileHash = await computeFileSha256(entry.file);
        if (fileHash && seenBatchHashes.has(fileHash)) {
          intraBatchSkipped++;
          continue;
        }
        if (fileHash) seenBatchHashes.add(fileHash);
        hashed.push({ ...entry, fileHash });
      }

      if (intraBatchSkipped > 0) {
        toast(t("intraBatchSkipped", { count: intraBatchSkipped }));
      }

      const hashesToCheck = hashed.flatMap((h) => (h.fileHash ? [h.fileHash] : []));
      let inChatSet = new Set<string>();
      let inMomentsSet = new Set<string>();
      if (hashesToCheck.length > 0) {
        try {
          const dup = await trpcClient.chat.checkDuplicates.query({ hashes: hashesToCheck });
          inChatSet = new Set(dup.inChat);
          inMomentsSet = new Set(dup.inMoments);
        } catch {
          // 중복 사전 조회 실패 시에도 업로드를 막지 않는다.
        }
      }

      const items: ChatUploadItem[] = hashed.map((h, i) => {
        const isChatDup = Boolean(h.fileHash && inChatSet.has(h.fileHash));
        const sharedInMoments = Boolean(h.fileHash && inMomentsSet.has(h.fileHash));
        return {
          id: `${Date.now()}-${i}-${h.file.name}`,
          file: h.file,
          kind: h.kind,
          contentType: h.contentType,
          fileHash: h.fileHash,
          sharedInMoments,
          status: isChatDup ? "duplicate" : "queued",
        };
      });

      setUploadQueue(items);
      const toSend = items.filter((item) => item.status === "queued");
      if (toSend.length > 0) {
        await processChatUploadItems(toSend);
      }
    } finally {
      setPreparingMedia(false);
    }
  }

  async function retryFailedUploads() {
    const failed = uploadQueue.filter((item) => item.status === "error");
    if (failed.length === 0 || uploadingImage) return;
    setUploadQueue((prev) =>
      prev.map((item) =>
        item.status === "error" ? { ...item, status: "queued", error: undefined } : item,
      ),
    );
    await processChatUploadItems(failed);
  }

  async function sendDuplicateUploads() {
    const dups = uploadQueue.filter((item) => item.status === "duplicate");
    if (dups.length === 0 || uploadingImage) return;
    setUploadQueue((prev) =>
      prev.map((item) => (item.status === "duplicate" ? { ...item, status: "queued" } : item)),
    );
    await processChatUploadItems(dups, true);
  }

  const createVoiceUploadUrlMutation = useMutation(
    trpc.chat.createVoiceUploadUrl.mutationOptions(),
  );
  const sendVoiceMutation = useMutation(
    trpc.chat.sendVoice.mutationOptions({
      onSuccess: (message) => {
        setAnimatedMessageIds((prev) => new Set(prev).add(message.id));
        upsertCachedMessages([message]);
      },
    }),
  );
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSec, setRecordingSec] = useState(0);
  const [uploadingVoice, setUploadingVoice] = useState(false);

  async function handleVoiceRecorded(blob: Blob) {
    if (blob.size > MAX_UPLOAD_BYTES.voice) {
      toast.error(t("voiceTooLarge"));
      return;
    }
    setUploadingVoice(true);
    try {
      const contentType = blob.type.split(";")[0] as AllowedAudioType;
      if (!ALLOWED_AUDIO_TYPES.includes(contentType)) {
        throw new Error(`지원하지 않는 오디오 형식: ${blob.type}`);
      }
      const { uploadUrl, key } = await createVoiceUploadUrlMutation.mutateAsync({
        contentType,
        size: blob.size,
      });
      await putToPresignedUrl(uploadUrl, blob, contentType);
      const sent = await sendVoiceMutation.mutateAsync({ key });
      if (sent.prunedChatMediaCount > 0) {
        toast(t("autoPrunedNotice", { count: sent.prunedChatMediaCount }));
      }
      void queryClient.invalidateQueries(trpc.billing.usage.queryFilter());
    } catch (err) {
      toast.error(err instanceof TRPCClientError ? err.message : t("voiceFailed"));
    } finally {
      setUploadingVoice(false);
    }
  }

  function clearRecordingTimers() {
    if (recordingLimitTimer.current) clearTimeout(recordingLimitTimer.current);
    recordingLimitTimer.current = null;
    if (recordingTickRef.current) clearInterval(recordingTickRef.current);
    recordingTickRef.current = null;
  }

  async function startRecording() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = pickSupportedAudioMimeType();
      const recorder = new MediaRecorder(stream, {
        ...(mimeType ? { mimeType } : {}),
        audioBitsPerSecond: VOICE_BITS_PER_SECOND,
      });
      audioChunksRef.current = [];
      cancelledRecordingRef.current = false;

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) audioChunksRef.current.push(e.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        if (cancelledRecordingRef.current) {
          audioChunksRef.current = [];
          return;
        }
        const blob = new Blob(audioChunksRef.current, { type: recorder.mimeType });
        void handleVoiceRecorded(blob);
      };

      recorder.start();
      mediaRecorderRef.current = recorder;
      setRecordingSec(0);
      setIsRecording(true);
      recordingTickRef.current = setInterval(() => {
        setRecordingSec((prev) => prev + 1);
      }, 1000);
      // 길이 상한에 이르면 버리지 않고 거기까지 보낸다.
      recordingLimitTimer.current = setTimeout(() => {
        toast(t("voiceMaxReached", { minutes: MAX_VOICE_SECONDS / 60 }));
        stopRecording();
      }, MAX_VOICE_SECONDS * 1000);
    } catch {
      toast.error(t("micPermission"));
    }
  }

  function stopRecording() {
    clearRecordingTimers();
    if (mediaRecorderRef.current?.state === "recording") mediaRecorderRef.current.stop();
    setIsRecording(false);
  }

  function cancelRecording() {
    cancelledRecordingRef.current = true;
    clearRecordingTimers();
    if (mediaRecorderRef.current?.state === "recording") mediaRecorderRef.current.stop();
    setIsRecording(false);
    setRecordingSec(0);
  }

  function handleDraftChange(value: string) {
    setDraft(value);
    resizeTextarea();
    const ts = Date.now();
    if (ts - lastTypingSentAt.current > TYPING_THROTTLE_MS) {
      lastTypingSentAt.current = ts;
      sendTyping();
    }
  }

  function submitDraft() {
    const trimmed = draft.trim();
    if (!trimmed || sendMutation.isPending) return;
    sendMutation.mutate({ content: trimmed });
  }

  function handleTextareaKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key !== "Enter") return;
    // 한글 등 IME 조합 중 Enter는 전송하지 않는다.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    // 모바일(coarse pointer)은 카카오톡·왓츠앱처럼 Enter=줄바꿈, 데스크톱은 Enter=전송 / Shift+Enter=줄바꿈.
    const isTouchDevice =
      typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;
    if (isTouchDevice || e.shiftKey) return;
    e.preventDefault();
    submitDraft();
  }

  async function loadOlder() {
    if (!chatQuery.hasNextPage || chatQuery.isFetchingNextPage) return;
    const el = scrollRef.current;
    if (el) {
      pendingScrollRestoreRef.current = { height: el.scrollHeight, top: el.scrollTop };
    }
    await chatQuery.fetchNextPage();
  }

  const lastReadMineId = [...messages]
    .reverse()
    .find((m) => m.senderId === currentUserId && m.readAt)?.id;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <ChatHeader />
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="chat-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pt-1 pb-4"
      >
        {chatQuery.isPending ? (
          <div aria-busy="true" className="mt-4 flex flex-col gap-3">
            <div className="bg-muted h-10 w-44 animate-pulse rounded-lg" />
            <div className="bg-muted h-10 w-52 animate-pulse self-end rounded-lg" />
            <div className="bg-muted h-10 w-36 animate-pulse rounded-lg opacity-70" />
          </div>
        ) : (
          <>
            {timeline.length === 0 && (
              <EmptyState art="chat" caption={t("empty")} className="flex-1" />
            )}
            {chatQuery.hasNextPage && (
              <Button
                variant="ghost"
                size="sm"
                className="mx-auto w-fit"
                onClick={() => void loadOlder()}
                disabled={chatQuery.isFetchingNextPage}
              >
                {chatQuery.isFetchingNextPage ? t("loadingOlder") : t("loadOlder")}
              </Button>
            )}
            {timeline.map((item, i) => {
              const prev = timeline[i - 1];
              const position = positions[i];
              const newDay =
                !prev || daysBetween(todayIn(myTz, prev.at), todayIn(myTz, item.at)) !== 0;
              const divider = newDay && (
                <p className="text-muted-foreground mt-4 mb-1 text-center text-xs">
                  {fmt.dayLabel(item.at, myTz, now)}
                </p>
              );

              if (item.kind === "touch") {
                const fromMe = item.touch.senderId === currentUserId;
                return (
                  <div key={`touch-${item.touch.id}`} className="contents">
                    {divider}
                    <p className="bg-glow/30 text-dusk-ink font-handwritten mt-3 flex items-center gap-1.5 self-center rounded-full px-3 py-1 text-lg">
                      <Heart className="size-4" />
                      {fromMe ? t("touchSent") : t("touchReceived", names)}
                      <span className="text-base">· {fmt.time(item.at, myTz)}</span>
                    </p>
                  </div>
                );
              }

              const message = item.message;
              const isMine = message.senderId === currentUserId;
              // 묶음 안쪽(이어지는 쪽) 모서리만 줄여 한 덩어리로 보이게.
              const corners = cn(
                isMine
                  ? [!position.first && "rounded-tr-sm", !position.last && "rounded-br-sm"]
                  : [!position.first && "rounded-tl-sm", !position.last && "rounded-bl-sm"],
              );
              const time = position.last && (
                <time
                  dateTime={item.at.toISOString()}
                  className="text-muted-foreground shrink-0 pb-0.5 text-xs"
                >
                  {fmt.time(item.at, myTz)}
                </time>
              );
              const shouldAnimate = !reduced && animatedMessageIds.has(message.id);
              const RowWrapper = shouldAnimate ? motion.div : "div";
              const rowMotionProps = shouldAnimate
                ? {
                    initial: { opacity: 0, y: 10, scale: 0.98 },
                    animate: { opacity: 1, y: 0, scale: 1 },
                    transition: SPRING_SNAPPY,
                  }
                : {};

              return (
                <div key={message.id} className="contents">
                  {divider}
                  <RowWrapper
                    {...rowMotionProps}
                    className={cn(
                      "flex flex-col gap-1",
                      position.first ? "mt-3" : "mt-1",
                      isMine ? "items-end" : "items-start",
                    )}
                  >
                    <div
                      className={cn(
                        "group flex max-w-[85%] items-end gap-1.5",
                        isMine && "flex-row-reverse",
                      )}
                    >
                      {message.type === "image" ? (
                        <button
                          type="button"
                          aria-label={t("viewPhoto")}
                          onClick={() => openMedia(message.id)}
                          className={cn(
                            "bg-muted relative max-h-72 max-w-60 overflow-hidden rounded-lg text-left after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-black/8 after:ring-inset dark:after:ring-white/12",
                            corners,
                          )}
                        >
                          <Image
                            src={message.content}
                            alt={t("photoAlt")}
                            width={240}
                            height={240}
                            unoptimized
                            className="max-h-72 w-auto object-cover"
                          />
                        </button>
                      ) : message.type === "video" ? (
                        <button
                          type="button"
                          aria-label={t("viewVideo")}
                          onClick={() => openMedia(message.id)}
                          className={cn(
                            "relative flex max-h-72 max-w-60 items-center justify-center overflow-hidden rounded-lg bg-zinc-900 after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-black/8 after:ring-inset dark:after:ring-white/12",
                            corners,
                          )}
                        >
                          <video
                            src={message.content}
                            aria-label={t("videoLabel")}
                            muted
                            playsInline
                            preload="metadata"
                            className="pointer-events-none max-h-72 w-auto object-contain"
                          />
                          <span
                            aria-hidden
                            className="absolute grid size-11 place-items-center rounded-full bg-zinc-900/65 text-zinc-50"
                          >
                            <Play className="ml-0.5 size-5 fill-current" />
                          </span>
                        </button>
                      ) : message.type === "voice" ? (
                        <div
                          onClick={() =>
                            isMine &&
                            setActiveMessageId((prev) => (prev === message.id ? null : message.id))
                          }
                        >
                          <VoiceMessage src={message.content} mine={isMine} className={corners} />
                        </div>
                      ) : (
                        <div
                          onClick={() =>
                            isMine &&
                            setActiveMessageId((prev) => (prev === message.id ? null : message.id))
                          }
                          className={cn(
                            "rounded-lg px-3 py-2",
                            corners,
                            isMine
                              ? "bg-primary text-primary-foreground cursor-pointer"
                              : "bg-muted text-foreground",
                          )}
                        >
                          <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">
                            {message.content}
                          </p>
                        </div>
                      )}
                      <div
                        className={cn(
                          "flex shrink-0 items-center gap-1",
                          isMine && "flex-row-reverse",
                        )}
                      >
                        {time}
                        {isMine && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            aria-label={t("deleteMessage")}
                            onClick={() =>
                              setDeletingMessage({
                                id: message.id,
                                isMedia: message.type !== "text",
                              })
                            }
                            className={cn(
                              "text-muted-foreground hover:text-destructive duration-fast ease-standard transition-opacity",
                              activeMessageId === message.id
                                ? "opacity-100"
                                : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
                            )}
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        )}
                      </div>
                    </div>
                    {isMine && message.id === lastReadMineId && (
                      <span className="text-muted-foreground text-xs">{t("read")}</span>
                    )}
                  </RowWrapper>
                </div>
              );
            })}
            {partnerTyping && (
              <p className="text-muted-foreground mt-2 text-xs">{t("typing", names)}</p>
            )}
          </>
        )}
      </div>

      {hasNewBelow && (
        <div className="pointer-events-none absolute right-0 bottom-20 left-0 flex justify-center">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="shadow-elevated pointer-events-auto rounded-full"
            onClick={() => scrollToBottom(true)}
          >
            <ArrowDown className="size-4" />
            {t("newMessages")}
          </Button>
        </div>
      )}

      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={[...IMAGE_TYPES, ...VIDEO_TYPES].join(",")}
        className="hidden"
        onChange={(e) => void handleMediaSelect(e)}
      />

      {(preparingMedia || uploadQueue.length > 0) && (
        <div className="border-border bg-muted/50 flex flex-col gap-1.5 border-t px-3.5 py-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-foreground flex items-center gap-1.5 font-medium">
              {(preparingMedia || uploadingImage) && <Loader2 className="size-3.5 animate-spin" />}
              {preparingMedia
                ? t("preparingMedia")
                : uploadingImage
                  ? t("batchProgress", {
                      done: uploadQueue.filter((i) => i.status === "done").length,
                      total: uploadQueue.filter((i) => i.status !== "duplicate").length,
                    })
                  : t("batchAttention")}
            </span>
            {!uploadingImage && !preparingMedia && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t("dismissQueue")}
                onClick={() => setUploadQueue([])}
              >
                <X className="size-3.5" />
              </Button>
            )}
          </div>
          {uploadQueue.some((i) => i.status === "duplicate") && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-muted-foreground">
                {t("duplicateSkipped", {
                  count: uploadQueue.filter((i) => i.status === "duplicate").length,
                })}
              </span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={uploadingImage}
                onClick={() => void sendDuplicateUploads()}
              >
                {t("sendDuplicatesAnyway")}
              </Button>
            </div>
          )}
          {uploadQueue.some((i) => i.status === "error") && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-destructive">
                {t("batchFailedCount", {
                  count: uploadQueue.filter((i) => i.status === "error").length,
                })}
              </span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={uploadingImage}
                onClick={() => void retryFailedUploads()}
              >
                <RotateCcw className="size-3" />
                {t("retryFailed")}
              </Button>
            </div>
          )}
        </div>
      )}

      {isRecording ? (
        <div className="border-border flex items-center gap-2 border-t px-3 py-2.5">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("cancelRecording")}
            className="text-destructive"
            onClick={cancelRecording}
          >
            <Trash2 className="size-5" />
          </Button>
          <div className="bg-muted flex h-11 flex-1 items-center gap-2 rounded-xl px-3.5 text-sm">
            <span aria-hidden className="bg-destructive size-2.5 animate-pulse rounded-full" />
            <span className="text-foreground font-medium tabular-nums">
              {formatDuration(recordingSec)}
            </span>
            <span className="text-muted-foreground text-xs">{t("recording")}</span>
          </div>
          <Button
            type="button"
            size="icon"
            aria-label={t("stopRecording")}
            disabled={uploadingVoice}
            onClick={stopRecording}
          >
            <ArrowUp className="size-5" />
          </Button>
        </div>
      ) : (
        <form
          className="border-border flex items-end gap-1.5 border-t px-3 py-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            submitDraft();
          }}
        >
          <Popover open={actionsOpen} onOpenChange={setActionsOpen}>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("moreActions")}
                className="text-muted-foreground shrink-0"
                disabled={uploadingImage || uploadingVoice}
              >
                <Plus
                  className={cn(
                    "duration-fast ease-standard size-5 transition-transform",
                    actionsOpen && "rotate-45",
                  )}
                />
              </Button>
            </PopoverTrigger>
            <PopoverContent side="top" align="start" sideOffset={8} className="w-56">
              <div className="flex flex-col gap-0.5">
                <button
                  type="button"
                  disabled={uploadingImage}
                  onClick={() => {
                    setActionsOpen(false);
                    fileInputRef.current?.click();
                  }}
                  className="hover:bg-muted text-foreground duration-fast ease-standard flex h-11 w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm font-medium transition-colors disabled:opacity-50"
                >
                  <ImagePlus className="text-dusk-ink size-5 shrink-0" />
                  <span>{t("sendPhoto")}</span>
                  <span className="text-muted-foreground ml-auto text-xs font-normal">
                    {t("sendPhotoMaxHint", { max: MAX_BATCH_UPLOAD_COUNT })}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={uploadingVoice}
                  onClick={() => {
                    setActionsOpen(false);
                    void startRecording();
                  }}
                  className="hover:bg-muted text-foreground duration-fast ease-standard flex h-11 w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm font-medium transition-colors disabled:opacity-50"
                >
                  <Mic className="text-dusk-ink size-5 shrink-0" />
                  {t("recordVoice")}
                </button>
                <button
                  type="button"
                  disabled={sendTouchMutation.isPending}
                  onClick={() => {
                    setActionsOpen(false);
                    sendTouchMutation.mutate();
                  }}
                  className="hover:bg-muted text-foreground duration-fast ease-standard flex h-11 w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm font-medium transition-colors disabled:opacity-50"
                >
                  <Heart className="text-primary size-5 shrink-0" />
                  {t("sendTouch")}
                </button>
              </div>
            </PopoverContent>
          </Popover>

          <div className="border-input dark:bg-input/30 focus-within:border-ring focus-within:ring-ring/50 duration-base ease-standard flex min-h-11 flex-1 items-center rounded-xl border bg-transparent px-3.5 py-2 transition-colors focus-within:ring-3">
            <textarea
              ref={textareaRef}
              rows={1}
              value={draft}
              onChange={(e) => handleDraftChange(e.target.value)}
              onKeyDown={handleTextareaKeyDown}
              placeholder={t("placeholder")}
              className={cn(
                "chat-scrollbar placeholder:text-muted-foreground max-h-32 w-full resize-none border-0 bg-transparent p-0 text-base leading-snug outline-none focus-visible:ring-0",
                textareaScrollable ? "overflow-y-auto pr-1.5" : "overflow-y-hidden",
              )}
            />
          </div>

          <Button
            type="submit"
            size="icon"
            aria-label={t("send")}
            className="shrink-0"
            disabled={!draft.trim() || sendMutation.isPending}
          >
            <ArrowUp className="size-5" />
          </Button>
        </form>
      )}

      <MediaLightbox
        items={mediaItems}
        index={safeLightboxIndex}
        onIndexChange={setLightboxIndex}
        onClose={() => setLightboxIndex(null)}
        onDelete={(item) => setDeletingMessage({ id: item.id, isMedia: true })}
      />

      <Dialog
        open={pendingBatchOverflow !== null}
        onOpenChange={(open) => !open && setPendingBatchOverflow(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("batchOverflowTitle", { max: MAX_BATCH_UPLOAD_COUNT })}</DialogTitle>
            <DialogDescription>
              {pendingBatchOverflow
                ? t("batchOverflowDesc", {
                    total: pendingBatchOverflow.totalPicked,
                    max: MAX_BATCH_UPLOAD_COUNT,
                    excluded: pendingBatchOverflow.totalPicked - MAX_BATCH_UPLOAD_COUNT,
                  })
                : ""}
            </DialogDescription>
          </DialogHeader>
          <div className="mt-4 flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setPendingBatchOverflow(null);
                fileInputRef.current?.click();
              }}
            >
              {t("batchOverflowReselect")}
            </Button>
            <Button
              type="button"
              onClick={() => {
                const batch = pendingBatchOverflow?.files;
                setPendingBatchOverflow(null);
                if (batch && batch.length > 0) void processSelectedMediaFiles(batch);
              }}
            >
              {t("batchOverflowProceed", { max: MAX_BATCH_UPLOAD_COUNT })}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={deletingMessage !== null}
        onOpenChange={(open) =>
          !open && !deleteMessageMutation.isPending && setDeletingMessage(null)
        }
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("deleteConfirmTitle")}</DialogTitle>
            <DialogDescription>
              {deletingMessage?.isMedia ? t("deleteConfirmMediaDesc") : t("deleteConfirmTextDesc")}
            </DialogDescription>
          </DialogHeader>
          <div className="mt-4 flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={deleteMessageMutation.isPending}
              onClick={() => setDeletingMessage(null)}
            >
              {t("deleteConfirmCancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deleteMessageMutation.isPending}
              onClick={() => {
                if (deletingMessage) deleteMessageMutation.mutate({ id: deletingMessage.id });
              }}
            >
              {t("deleteConfirmAction")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
