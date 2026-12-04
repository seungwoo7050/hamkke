"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { TRPCClientError } from "@trpc/client";
import type { inferRouterOutputs } from "@trpc/server";
import { ArrowUp, Heart, ImagePlus, Mic, Square } from "lucide-react";
import { cn } from "cn";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { EmptyState } from "@/components/brand/empty-state";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useFormat } from "@/i18n/use-format";
import { groupPositions } from "@/lib/chat-grouping";
import { daysBetween, todayIn } from "@/lib/datetime";
import { useNow } from "@/lib/use-now";
import { putToPresignedUrl, validateMediaFile } from "@/lib/upload-client";
import {
  IMAGE_TYPES,
  MAX_UPLOAD_BYTES,
  MAX_VOICE_SECONDS,
  VIDEO_TYPES,
  VOICE_BITS_PER_SECOND,
} from "@/lib/upload-limits";
import type { AppRouter } from "@/server/trpc/routers/_app";
import { useTRPC, useTRPCClient } from "@/trpc/client";
import { ChatHeader } from "./chat-header";
import { VoiceMessage } from "./voice-message";
import { useTypingChannel } from "./presence-context";
import { useSpaceBroadcast, useSpaceRealtime } from "./realtime-context";
import { useMyTimeZone, usePartnerName, useSpace } from "./space-context";

type ChatMessage = inferRouterOutputs<AppRouter>["chat"]["list"]["messages"][number];
type Touch = inferRouterOutputs<AppRouter>["touch"]["list"][number];
type TimelineItem =
  { kind: "message"; at: Date; message: ChatMessage } | { kind: "touch"; at: Date; touch: Touch };

// 메시지가 하나도 없을 때 터치를 얼마나 거슬러 보여줄지.
const EMPTY_CHAT_TOUCH_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const TYPING_THROTTLE_MS = 2000;
const TYPING_CLEAR_MS = 3000;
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

export function ChatView({
  initialMessages,
  initialNextCursor,
}: {
  initialMessages: ChatMessage[];
  initialNextCursor?: string;
}) {
  const trpc = useTRPC();
  const trpcClient = useTRPCClient();
  const queryClient = useQueryClient();
  const { currentUserId } = useSpace();
  const { connected: realtimeConnected } = useSpaceRealtime();
  const { sendTyping, listenTyping } = useTypingChannel();
  const myTz = useMyTimeZone();
  const now = useNow();
  const t = useTranslations("chat");
  const fmt = useFormat();
  const partnerName = usePartnerName();
  const names = fmt.particles(partnerName);
  const [messages, setMessages] = useState(initialMessages);
  const [olderCursor, setOlderCursor] = useState(initialNextCursor);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [draft, setDraft] = useState("");
  const [partnerTyping, setPartnerTyping] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordingLimitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const lastTypingSentAt = useRef(0);
  const typingClearTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const markReadMutation = useMutation(
    trpc.chat.markRead.mutationOptions({
      // 대화 탭 배지(bottom-nav)가 바로 0으로 떨어지게 한다.
      onSuccess: () => queryClient.invalidateQueries(trpc.chat.unreadCount.queryFilter()),
    }),
  );

  // 받은/보낸 터치를 대화 흐름 안에 끼워 넣는다(승인 목업 ②). 불러온 메시지
  // 범위와 같은 구간만 조회한다.
  const [touchSince] = useState(() =>
    initialMessages[0]
      ? new Date(initialMessages[0].createdAt)
      : new Date(Date.now() - EMPTY_CHAT_TOUCH_WINDOW_MS),
  );
  const touchQuery = useQuery(trpc.touch.list.queryOptions({ since: touchSince }));
  const [liveTouches, setLiveTouches] = useState<Touch[]>([]);

  // Realtime 구독 성공(SUBSCRIBED)만 기다리면 소켓이 막힌 환경에서 영영 읽음
  // 처리가 안 된다 - 대화 탭을 연 것 자체를 "읽음"으로 본다.
  useEffect(() => {
    markReadMutation.mutate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useSpaceBroadcast<ChatMessage>("message", (payload) => {
    const message = normalizeBroadcastMessage(payload);
    setMessages((prev) => mergeById(prev, [message]));
    if (message.senderId !== currentUserId) markReadMutation.mutate();
  });

  // 상대가 읽었을 때만 내 메시지에 "읽음"을 단다. 읽음 이벤트는 서버가 REST로
  // 보내서 읽은 본인에게도 도착하는데, 전에는 readBy를 보지 않아 내가 대화를
  // 열기만 해도(markRead) 내가 보낸 메시지까지 "읽음"으로 바뀌었다.
  useSpaceBroadcast<{ readAt: string; readBy: string }>("read", ({ readAt, readBy }) => {
    if (readBy === currentUserId) return;
    const readAtDate = new Date(readAt);
    setMessages((prev) =>
      prev.map((m) =>
        m.senderId === currentUserId && new Date(m.createdAt) <= readAtDate && !m.readAt
          ? { ...m, readAt: readAtDate }
          : m,
      ),
    );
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

  // 끊겼다 다시 연결됐을 때(false→true 전이)만 그사이 온 메시지를 다시 읽음 처리한다.
  // 이미 연결된 상태로 탭에 들어온 첫 마운트는 위 useEffect가 한 번만 처리한다.
  const prevConnectedRef = useRef(realtimeConnected);
  useEffect(() => {
    const wasConnected = prevConnectedRef.current;
    prevConnectedRef.current = realtimeConnected;
    if (!wasConnected && realtimeConnected) markReadMutation.mutate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [realtimeConnected]);

  useEffect(
    () => () => {
      if (typingClearTimer.current) clearTimeout(typingClearTimer.current);
    },
    [],
  );

  const timeline = useMemo(() => {
    const touches = new Map<string, Touch>();
    for (const t of [...(touchQuery.data ?? []), ...liveTouches]) touches.set(t.id, t);
    const items: TimelineItem[] = [
      ...messages.map((m) => ({ kind: "message" as const, at: new Date(m.createdAt), message: m })),
      ...[...touches.values()].map((t) => ({
        kind: "touch" as const,
        at: new Date(t.createdAt),
        touch: t,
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

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [timeline.length]);

  const sendMutation = useMutation(
    trpc.chat.send.mutationOptions({
      onSuccess: (message) => {
        setMessages((prev) => mergeById(prev, [message]));
        setDraft("");
        // Realtime이 연결되지 않은 환경(로컬·데모)에서도 봇 답장 등 최신 메시지를 바로 반영한다.
        if (!realtimeConnected) {
          void trpcClient.chat.list
            .query({ limit: 10 })
            .then((res) => setMessages((prev) => mergeById(prev, res.messages)))
            .catch(() => {});
        }
      },
      // 보내기 횟수 한도에 걸리면 남은 시간을 안내한다(입력한 글은 그대로 남는다).
      onError: (err) => {
        if (err.data?.code === "TOO_MANY_REQUESTS") toast.error(err.message);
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
      onSuccess: (message) => setMessages((prev) => mergeById(prev, [message])),
    }),
  );
  const createVideoUploadUrlMutation = useMutation(
    trpc.chat.createVideoUploadUrl.mutationOptions(),
  );
  const sendVideoMutation = useMutation(
    trpc.chat.sendVideo.mutationOptions({
      onSuccess: (message) => setMessages((prev) => mergeById(prev, [message])),
    }),
  );
  const [uploadingImage, setUploadingImage] = useState(false);

  // 사진과 영상은 같은 버튼으로 고른다. 형식으로 종류를 가르고, 종류마다 크기 상한과
  // 업로드 주소·등록 API가 다르다.
  async function handleMediaSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    const checked = validateMediaFile(file);
    if (!checked.ok) {
      toast.error(
        checked.reason === "type"
          ? t("imageTypes")
          : t(checked.kind === "video" ? "videoTooLarge" : "imageTooLarge", { mb: checked.maxMb }),
      );
      return;
    }

    setUploadingImage(true);
    try {
      const { uploadUrl, key } =
        checked.kind === "video"
          ? await createVideoUploadUrlMutation.mutateAsync({
              contentType: checked.contentType,
              size: file.size,
            })
          : await createImageUploadUrlMutation.mutateAsync({
              contentType: checked.contentType,
              size: file.size,
            });
      await putToPresignedUrl(uploadUrl, file, file.type);
      if (checked.kind === "video") await sendVideoMutation.mutateAsync({ key });
      else await sendImageMutation.mutateAsync({ key });
    } catch (err) {
      // 저장 공간 한도 같은 서버 안내는 그대로, 업로드 자체의 실패는 사람이 읽을 문구로.
      const failed = checked.kind === "video" ? t("videoFailed") : t("imageFailed");
      toast.error(err instanceof TRPCClientError ? err.message : failed);
    } finally {
      setUploadingImage(false);
    }
  }

  const createVoiceUploadUrlMutation = useMutation(
    trpc.chat.createVoiceUploadUrl.mutationOptions(),
  );
  const sendVoiceMutation = useMutation(
    trpc.chat.sendVoice.mutationOptions({
      onSuccess: (message) => setMessages((prev) => mergeById(prev, [message])),
    }),
  );
  const [isRecording, setIsRecording] = useState(false);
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
      await sendVoiceMutation.mutateAsync({ key });
    } catch (err) {
      toast.error(err instanceof TRPCClientError ? err.message : t("voiceFailed"));
    } finally {
      setUploadingVoice(false);
    }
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

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) audioChunksRef.current.push(e.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        const blob = new Blob(audioChunksRef.current, { type: recorder.mimeType });
        void handleVoiceRecorded(blob);
      };

      recorder.start();
      mediaRecorderRef.current = recorder;
      setIsRecording(true);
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
    if (recordingLimitTimer.current) clearTimeout(recordingLimitTimer.current);
    recordingLimitTimer.current = null;
    if (mediaRecorderRef.current?.state === "recording") mediaRecorderRef.current.stop();
    setIsRecording(false);
  }

  function handleDraftChange(value: string) {
    setDraft(value);
    const now = Date.now();
    if (now - lastTypingSentAt.current > TYPING_THROTTLE_MS) {
      lastTypingSentAt.current = now;
      sendTyping();
    }
  }

  async function loadOlder() {
    if (!olderCursor) return;
    setLoadingOlder(true);
    try {
      const result = await trpcClient.chat.list.query({ cursor: olderCursor });
      setMessages((prev) => mergeById(prev, result.messages));
      setOlderCursor(result.nextCursor);
    } finally {
      setLoadingOlder(false);
    }
  }

  const lastReadMineId = [...messages]
    .reverse()
    .find((m) => m.senderId === currentUserId && m.readAt)?.id;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ChatHeader />
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pt-1 pb-4">
        {timeline.length === 0 && <EmptyState art="chat" caption={t("empty")} className="flex-1" />}
        {olderCursor && (
          <Button
            variant="ghost"
            size="sm"
            className="mx-auto w-fit"
            onClick={loadOlder}
            disabled={loadingOlder}
          >
            {loadingOlder ? t("loadingOlder") : t("loadOlder")}
          </Button>
        )}
        {timeline.map((item, i) => {
          const prev = timeline[i - 1];
          const position = positions[i];
          const newDay = !prev || daysBetween(todayIn(myTz, prev.at), todayIn(myTz, item.at)) !== 0;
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
          return (
            <div key={message.id} className="contents">
              {divider}
              <div
                className={cn(
                  "flex flex-col gap-1",
                  position.first ? "mt-3" : "mt-1",
                  isMine ? "items-end" : "items-start",
                )}
              >
                <div
                  className={cn("flex max-w-[85%] items-end gap-1.5", isMine && "flex-row-reverse")}
                >
                  {message.type === "image" ? (
                    <div
                      className={cn(
                        "bg-muted relative h-60 w-60 overflow-hidden rounded-lg after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-black/8 after:ring-inset dark:after:ring-white/12",
                        corners,
                      )}
                    >
                      <Image
                        src={message.content}
                        alt={t("photoAlt")}
                        width={240}
                        height={240}
                        unoptimized
                        className="size-full object-cover"
                      />
                    </div>
                  ) : message.type === "video" ? (
                    // 첫 프레임만 받아 두고(preload=metadata) 누르면 말풍선 안에서 재생한다.
                    <div
                      className={cn(
                        "relative h-60 w-60 overflow-hidden rounded-lg bg-zinc-900 after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-black/8 after:ring-inset dark:after:ring-white/12",
                        corners,
                      )}
                    >
                      <video
                        src={message.content}
                        aria-label={t("videoLabel")}
                        controls
                        playsInline
                        preload="metadata"
                        className="size-full object-cover"
                      />
                    </div>
                  ) : message.type === "voice" ? (
                    <VoiceMessage src={message.content} mine={isMine} className={corners} />
                  ) : (
                    <div
                      className={cn(
                        "rounded-lg px-3 py-2",
                        corners,
                        isMine ? "bg-primary text-primary-foreground" : "bg-muted text-foreground",
                      )}
                    >
                      <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">
                        {message.content}
                      </p>
                    </div>
                  )}
                  {time}
                </div>
                {isMine && message.id === lastReadMineId && (
                  <span className="text-muted-foreground text-xs">{t("read")}</span>
                )}
              </div>
            </div>
          );
        })}
        {partnerTyping && <p className="text-muted-foreground text-xs">{t("typing", names)}</p>}
        <div ref={bottomRef} />
      </div>

      <form
        className="border-border flex items-center gap-1 border-t px-3 py-2.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (!draft.trim()) return;
          sendMutation.mutate({ content: draft.trim() });
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept={[...IMAGE_TYPES, ...VIDEO_TYPES].join(",")}
          className="hidden"
          onChange={handleMediaSelect}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={t("sendPhoto")}
          className="text-muted-foreground"
          disabled={uploadingImage}
          onClick={() => fileInputRef.current?.click()}
        >
          <ImagePlus className="size-5" />
        </Button>
        <Button
          type="button"
          variant={isRecording ? "default" : "ghost"}
          size="icon"
          aria-label={isRecording ? t("stopRecording") : t("recordVoice")}
          className={isRecording ? undefined : "text-muted-foreground"}
          disabled={uploadingVoice}
          onClick={() => (isRecording ? stopRecording() : startRecording())}
        >
          {isRecording ? <Square className="size-5" /> : <Mic className="size-5" />}
        </Button>
        <Input
          value={draft}
          onChange={(e) => handleDraftChange(e.target.value)}
          placeholder={t("placeholder")}
          className="mx-1"
        />
        {/* 입력 중이 아닐 땐 전송 버튼 자리를 터치가 차지한다 - 대화 중에도
            한 번에 "생각하고 있어요"를 보낼 수 있게(DESIGN.md §2 Kaye). */}
        {draft.trim() ? (
          <Button
            type="submit"
            size="icon"
            aria-label={t("send")}
            disabled={sendMutation.isPending}
          >
            <ArrowUp className="size-5" />
          </Button>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("sendTouch")}
            className="text-primary"
            disabled={sendTouchMutation.isPending}
            onClick={() => sendTouchMutation.mutate()}
          >
            <Heart className="size-5" />
          </Button>
        )}
      </form>
    </div>
  );
}
