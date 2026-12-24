"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useTranslations } from "next-intl";
import { cn } from "cn";
import { SPRING_SNAPPY, triggerLightHaptic, useReducedMotionSafe } from "@/lib/motion";

function formatSeconds(total: number) {
  const s = Math.max(0, Math.floor(total));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// 음성 메시지 - 브라우저 기본 <audio controls>는 플랫폼마다 모양이 다르고 앱에서
// 가장 이질적인 요소였다. 텍스트 말풍선과 같은 면·모서리 규칙 안에 재생 버튼,
// 진행 막대, 길이만 둔다. MediaRecorder로 만든 webm은 재생 전까지 길이가
// Infinity로 나오는 브라우저가 있어, 그땐 재생하면서 알게 된 길이를 쓴다.
export function VoiceMessage({
  src,
  mine,
  className,
}: {
  src: string;
  mine: boolean;
  className?: string;
}) {
  const t = useTranslations("chat");
  const reduced = useReducedMotionSafe();
  const audioRef = useRef<HTMLAudioElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState<number | null>(null);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const readDuration = () => {
      if (Number.isFinite(audio.duration)) setDuration(audio.duration);
    };
    const onTime = () => {
      setCurrent(audio.currentTime);
      readDuration();
    };
    const onEnd = () => {
      setPlaying(false);
      setCurrent(0);
      readDuration();
    };
    const onPause = () => setPlaying(false);
    const onPlay = () => setPlaying(true);

    audio.addEventListener("loadedmetadata", readDuration);
    audio.addEventListener("durationchange", readDuration);
    audio.addEventListener("timeupdate", onTime);
    audio.addEventListener("ended", onEnd);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("play", onPlay);
    return () => {
      audio.removeEventListener("loadedmetadata", readDuration);
      audio.removeEventListener("durationchange", readDuration);
      audio.removeEventListener("timeupdate", onTime);
      audio.removeEventListener("ended", onEnd);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("play", onPlay);
    };
  }, []);

  function toggle() {
    const audio = audioRef.current;
    if (!audio) return;
    triggerLightHaptic();
    if (audio.paused) void audio.play();
    else audio.pause();
  }

  const seekAtClientX = useCallback(
    (clientX: number) => {
      const audio = audioRef.current;
      const track = trackRef.current;
      if (!audio || !track || !duration || !Number.isFinite(duration) || duration <= 0) return;
      const rect = track.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      audio.currentTime = ratio * duration;
      setCurrent(audio.currentTime);
    },
    [duration],
  );

  const progress = duration ? Math.min(1, current / duration) : 0;

  return (
    <div
      className={cn(
        "flex w-52 items-center gap-2.5 rounded-lg py-2 pr-3 pl-2",
        mine ? "bg-primary text-primary-foreground" : "bg-muted text-foreground",
        className,
      )}
    >
      <audio ref={audioRef} src={src} preload="metadata" />
      <button
        type="button"
        onClick={toggle}
        aria-label={playing ? t("voicePause") : t("voicePlay")}
        className={cn(
          "duration-fast ease-standard grid size-9 shrink-0 touch-manipulation place-items-center rounded-full transition-[background-color,transform] active:scale-[0.94]",
          mine ? "bg-zinc-900/10 hover:bg-zinc-900/15" : "bg-background hover:bg-background/80",
        )}
      >
        <AnimatePresence mode="wait" initial={false}>
          <motion.span
            key={playing ? "pause" : "play"}
            initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.75 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.75 }}
            transition={reduced ? { duration: 0.08 } : SPRING_SNAPPY}
            className="inline-flex"
          >
            {playing ? <Pause className="size-4" /> : <Play className="ml-0.5 size-4" />}
          </motion.span>
        </AnimatePresence>
      </button>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div
          ref={trackRef}
          className="flex h-4 cursor-pointer touch-none items-center"
          role="progressbar"
          aria-label={t("voicePosition")}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
          onPointerDown={(e) => {
            e.stopPropagation();
            e.currentTarget.setPointerCapture(e.pointerId);
            triggerLightHaptic();
            seekAtClientX(e.clientX);
          }}
          onPointerMove={(e) => {
            if (e.buttons > 0 || e.currentTarget.hasPointerCapture(e.pointerId)) {
              seekAtClientX(e.clientX);
            }
          }}
          onPointerUp={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
          }}
        >
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-current/20">
            <div
              className="h-full rounded-full bg-current transition-[width] duration-75"
              style={{ width: `${progress * 100}%` }}
            />
          </div>
        </div>
        <span className="text-xs tabular-nums opacity-80">
          {playing || current > 0
            ? formatSeconds(current)
            : duration !== null
              ? formatSeconds(duration)
              : t("voiceMessage")}
        </span>
      </div>
    </div>
  );
}
