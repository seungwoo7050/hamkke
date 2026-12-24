"use client";

import { useEffect, useRef } from "react";
import { useMutation } from "@tanstack/react-query";
import { extractVideoPoster, generateImageThumbnail } from "@/lib/media-thumbnail";
import { putToPresignedUrl } from "@/lib/upload-client";
import { useTRPC } from "@/trpc/client";

export type BackfillCandidate = {
  id: string;
  mediaUrl: string;
  thumbUrl: string | null;
  thumbAttemptedAt: Date | string | null;
  mediaKind: "image" | "video";
};

const MAX_BACKFILL_PER_SESSION = 12;

/**
 * 레거시 추억(thumbUrl = null && thumbAttemptedAt = null)을 유휴 시간에
 * 브라우저 ↔ R2 직접 경로로 조용히 썸네일/비디오 포스터로 승격한다.
 * R2 CORS GET이 허용되지 않은 환경에서는 실패를 마킹하지 않고 조용히 건너뛴다.
 */
export function useThumbnailBackfill({
  moments,
  enabled = true,
  onBackfilled,
}: {
  moments: BackfillCandidate[];
  enabled?: boolean;
  onBackfilled: (id: string, thumbUrl: string) => void;
}) {
  const trpc = useTRPC();
  const createBackfillUrl = useMutation(trpc.moment.createThumbBackfillUrl.mutationOptions());
  const attachThumbnail = useMutation(trpc.moment.attachThumbnail.mutationOptions());
  const markFailed = useMutation(trpc.moment.markThumbnailFailed.mutationOptions());

  const attemptedInSessionRef = useRef<Set<string>>(new Set());
  const runningRef = useRef(false);
  const completedInSessionRef = useRef(0);
  const onBackfilledRef = useRef(onBackfilled);

  useEffect(() => {
    onBackfilledRef.current = onBackfilled;
  }, [onBackfilled]);

  useEffect(() => {
    if (!enabled) return;
    if (completedInSessionRef.current >= MAX_BACKFILL_PER_SESSION) return;

    const pending = moments.filter(
      (m) =>
        m.thumbUrl === null &&
        m.thumbAttemptedAt === null &&
        !attemptedInSessionRef.current.has(m.id),
    );
    if (pending.length === 0 || runningRef.current) return;

    let cancelled = false;
    let idleId: number | null = null;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const run = async () => {
      if (cancelled || runningRef.current) return;
      runningRef.current = true;
      try {
        for (const item of pending) {
          if (cancelled || completedInSessionRef.current >= MAX_BACKFILL_PER_SESSION) break;
          if (attemptedInSessionRef.current.has(item.id)) continue;
          attemptedInSessionRef.current.add(item.id);

          try {
            let thumb = null;
            if (item.mediaKind === "image") {
              let res: Response;
              try {
                res = await fetch(item.mediaUrl, { mode: "cors", cache: "no-store" });
              } catch {
                // CORS GET 미허용 또는 일시적 네트워크 끊김: 영구 실패로 마킹하지 않고 건너뛴다.
                continue;
              }
              if (!res.ok) continue;
              const blob = await res.blob();
              thumb = await generateImageThumbnail(blob);
            } else {
              thumb = await extractVideoPoster(item.mediaUrl);
            }

            if (cancelled) break;

            if (!thumb) {
              // 디코딩 실패 시 영구 재시도 루프를 막는다.
              await markFailed.mutateAsync({ id: item.id }).catch(() => {});
              continue;
            }

            const { thumbUploadUrl, thumbKey } = await createBackfillUrl.mutateAsync({
              id: item.id,
              contentType: thumb.contentType,
              size: thumb.blob.size,
            });
            await putToPresignedUrl(thumbUploadUrl, thumb.blob, thumb.contentType);
            const attached = await attachThumbnail.mutateAsync({ id: item.id, thumbKey });
            completedInSessionRef.current += 1;
            if (attached.thumbUrl) {
              onBackfilledRef.current(item.id, attached.thumbUrl);
            }
          } catch {
            // 레이트리밋·네트워크 오류는 조용히 다음 기회에 재시도한다.
          }
        }
      } finally {
        runningRef.current = false;
      }
    };

    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };

    if (typeof win.requestIdleCallback === "function") {
      idleId = win.requestIdleCallback(() => void run(), { timeout: 2500 });
    } else {
      timeoutId = setTimeout(() => void run(), 1500);
    }

    return () => {
      cancelled = true;
      if (idleId !== null && typeof win.cancelIdleCallback === "function") {
        win.cancelIdleCallback(idleId);
      }
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
    };
  }, [moments, enabled, createBackfillUrl, attachThumbnail, markFailed]);
}
