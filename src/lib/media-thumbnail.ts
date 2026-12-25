import { computeDHashFromCanvasSource } from "./media-fingerprint";
import { MAX_THUMB_BYTES, THUMB_MAX_EDGE, type ThumbImageType } from "./upload-limits";

export type GeneratedThumbnail = {
  blob: Blob;
  contentType: ThumbImageType;
  width: number;
  height: number;
};

export type VideoPosterWithHashes = {
  poster: GeneratedThumbnail | null;
  visualHashes: string[];
};

const THUMB_QUALITY_PRIMARY = 0.78;
const THUMB_QUALITY_FALLBACK = 0.62;
const VIDEO_POSTER_TIMEOUT_MS = 4_000;

let cachedThumbMime: ThumbImageType | null = null;
let decodeChain: Promise<unknown> = Promise.resolve();

/**
 * 긴 변 maxEdge를 넘기지 않도록 원본 비율을 유지한 썸네일 크기를 계산한다.
 * 이미 maxEdge 이하인 작은 이미지는 업스케일하지 않는다.
 */
export function computeThumbDimensions(
  width: number,
  height: number,
  maxEdge = THUMB_MAX_EDGE,
): { width: number; height: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { width: 1, height: 1 };
  }
  const longest = Math.max(width, height);
  if (longest <= maxEdge) {
    return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
  }
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** 대량 파일 처리 중 UI/스크롤 프레임이 막히지 않게 메인 스레드에 양보한다. */
export async function yieldToMain(): Promise<void> {
  const sched = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (typeof sched?.yield === "function") {
    await sched.yield();
    return;
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/** 모바일 메모리 피크를 1건 분량으로 묶기 위한 동시성 1 캔버스 디코딩 세마포어. */
export async function withThumbDecodeLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = decodeChain;
  let release!: () => void;
  decodeChain = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
  }
}

async function canvasToBlob(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  type: ThumbImageType,
  quality: number,
): Promise<Blob | null> {
  if (typeof OffscreenCanvas !== "undefined" && canvas instanceof OffscreenCanvas) {
    try {
      return await canvas.convertToBlob({ type, quality });
    } catch {
      return null;
    }
  }
  if (typeof HTMLCanvasElement !== "undefined" && canvas instanceof HTMLCanvasElement) {
    return new Promise((resolve) => {
      canvas.toBlob((blob) => resolve(blob), type, quality);
    });
  }
  return null;
}

/**
 * WebKit 구형 버전은 canvas.toBlob(..., "image/webp") 호출 시 조용히 거대 PNG를
 * 반환하므로, 1x1 캔버스로 실제 MIME 지원 여부를 1회 판별해 미지원 시 JPEG로 폴백한다.
 */
export async function detectThumbMimeType(): Promise<ThumbImageType> {
  if (cachedThumbMime) return cachedThumbMime;
  if (typeof document === "undefined" && typeof OffscreenCanvas === "undefined") {
    return "image/jpeg";
  }
  try {
    const canvas =
      typeof OffscreenCanvas !== "undefined"
        ? new OffscreenCanvas(1, 1)
        : document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d");
    if (ctx && "fillRect" in ctx) {
      ctx.fillRect(0, 0, 1, 1);
    }
    const blob = await canvasToBlob(canvas, "image/webp", 0.8);
    canvas.width = 0;
    canvas.height = 0;
    cachedThumbMime = blob?.type === "image/webp" ? "image/webp" : "image/jpeg";
  } catch {
    cachedThumbMime = "image/jpeg";
  }
  return cachedThumbMime;
}

async function encodeSourceToThumb(
  draw: (
    ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    w: number,
    h: number,
  ) => void,
  srcWidth: number,
  srcHeight: number,
  maxEdge: number,
): Promise<GeneratedThumbnail | null> {
  const { width, height } = computeThumbDimensions(srcWidth, srcHeight, maxEdge);
  const contentType = await detectThumbMimeType();
  const canvas =
    typeof OffscreenCanvas !== "undefined"
      ? new OffscreenCanvas(width, height)
      : document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d") as
    CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!ctx) {
    canvas.width = 0;
    canvas.height = 0;
    return null;
  }

  try {
    draw(ctx, width, height);
    let blob = await canvasToBlob(canvas, contentType, THUMB_QUALITY_PRIMARY);
    if (blob && blob.size > MAX_THUMB_BYTES) {
      blob = await canvasToBlob(canvas, contentType, THUMB_QUALITY_FALLBACK);
    }
    if (!blob || blob.size === 0 || blob.size > MAX_THUMB_BYTES) return null;
    const resolvedType: ThumbImageType =
      blob.type === "image/webp" || blob.type === "image/jpeg" ? blob.type : contentType;
    return { blob, contentType: resolvedType, width, height };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

async function decodeImageDimensions(source: Blob): Promise<HTMLImageElement | null> {
  if (typeof window === "undefined" || typeof URL === "undefined") return null;
  const url = URL.createObjectURL(source);
  try {
    return await new Promise<HTMLImageElement | null>((resolve) => {
      const img = new window.Image();
      img.onload = () => resolve(img.naturalWidth > 0 && img.naturalHeight > 0 ? img : null);
      img.onerror = () => resolve(null);
      img.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * 이미지 파일/Blob에서 긴 변 640px 이하 경량 WebP/JPEG 썸네일을 생성한다.
 * createImageBitmap resize 옵션을 우선 사용해 48MP 전체 RGBA 힙 할당을 피한다.
 */
export async function generateImageThumbnail(
  source: Blob,
  maxEdge = THUMB_MAX_EDGE,
): Promise<GeneratedThumbnail | null> {
  if (typeof window === "undefined" && typeof OffscreenCanvas === "undefined") return null;
  return withThumbDecodeLock(async () => {
    try {
      if (typeof createImageBitmap === "function") {
        let probe: ImageBitmap | null = null;
        let resized: ImageBitmap | null = null;
        try {
          probe = await createImageBitmap(source, { imageOrientation: "from-image" });
          const target = computeThumbDimensions(probe.width, probe.height, maxEdge);
          probe.close();
          probe = null;
          resized = await createImageBitmap(source, {
            resizeWidth: target.width,
            resizeHeight: target.height,
            resizeQuality: "high",
            imageOrientation: "from-image",
          });
          const thumb = await encodeSourceToThumb(
            (ctx, w, h) => ctx.drawImage(resized!, 0, 0, w, h),
            target.width,
            target.height,
            maxEdge,
          );
          if (thumb) return thumb;
        } catch {
          // 일부 브라우저/코덱에서 createImageBitmap 옵션이 실패하면 <img> 폴백으로 진행한다.
        } finally {
          probe?.close();
          resized?.close();
        }
      }

      const img = await decodeImageDimensions(source);
      if (!img) return null;
      return encodeSourceToThumb(
        (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
        img.naturalWidth,
        img.naturalHeight,
        maxEdge,
      );
    } catch {
      return null;
    }
  });
}

/**
 * 영상 Blob 또는 CORS-enabled URL에서 0.1s 포스터(640px)와 최대 3개의 키프레임(20%/50%/80%)
 * 64-bit dHash를 단일 디코더 세션에서 추출한다. 시킹 실패 시 포스터 프레임 해시로 폴백한다.
 */
export async function extractVideoPosterAndHashes(
  source: Blob | string,
  maxEdge = THUMB_MAX_EDGE,
  timeoutMs = VIDEO_POSTER_TIMEOUT_MS,
): Promise<VideoPosterWithHashes> {
  if (typeof document === "undefined" || typeof URL === "undefined") {
    return { poster: null, visualHashes: [] };
  }
  return withThumbDecodeLock(async () => {
    const isBlob = typeof source !== "string";
    const srcUrl = isBlob ? URL.createObjectURL(source) : source;
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    if (!isBlob) {
      video.crossOrigin = "anonymous";
    }

    const cleanup = () => {
      video.onloadedmetadata = null;
      video.onseeked = null;
      video.onerror = null;
      video.pause();
      video.removeAttribute("src");
      video.load();
      if (isBlob) URL.revokeObjectURL(srcUrl);
    };

    const seekTo = (sec: number, perSeekMs = 1500): Promise<boolean> =>
      new Promise((resolve) => {
        if (Math.abs(video.currentTime - sec) <= 0.02 && video.readyState >= 2) {
          resolve(true);
          return;
        }
        const timer = setTimeout(() => {
          video.onseeked = null;
          resolve(false);
        }, perSeekMs);
        video.onseeked = () => {
          clearTimeout(timer);
          video.onseeked = null;
          resolve(true);
        };
        try {
          video.currentTime = sec;
        } catch {
          clearTimeout(timer);
          video.onseeked = null;
          resolve(false);
        }
      });

    try {
      const ready = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), timeoutMs);
        const finish = (ok: boolean) => {
          clearTimeout(timer);
          resolve(ok);
        };

        video.onerror = () => finish(false);
        video.onloadedmetadata = () => {
          if (video.videoWidth <= 0 || video.videoHeight <= 0) {
            finish(false);
            return;
          }
          const seekTarget =
            Number.isFinite(video.duration) && video.duration > 0
              ? Math.min(0.1, video.duration / 2)
              : 0;
          if (seekTarget <= 0.01 && video.readyState >= 2) {
            finish(true);
            return;
          }
          video.onseeked = () => finish(true);
          try {
            video.currentTime = seekTarget;
          } catch {
            finish(video.readyState >= 2);
          }
        };
        video.src = srcUrl;
      });

      if (!ready || video.videoWidth <= 0 || video.videoHeight <= 0) {
        return { poster: null, visualHashes: [] };
      }

      const poster = await encodeSourceToThumb(
        (ctx, w, h) => ctx.drawImage(video, 0, 0, w, h),
        video.videoWidth,
        video.videoHeight,
        maxEdge,
      );

      const hashes: string[] = [];
      const dur = Number.isFinite(video.duration) && video.duration > 0.5 ? video.duration : 0;
      if (dur > 0) {
        for (const ratio of [0.2, 0.5, 0.8]) {
          const ok = await seekTo(dur * ratio);
          if (!ok) continue;
          const h = computeDHashFromCanvasSource(video);
          if (h && !hashes.includes(h)) hashes.push(h);
        }
      }
      if (hashes.length === 0) {
        const fallbackHash = computeDHashFromCanvasSource(video);
        if (fallbackHash) hashes.push(fallbackHash);
      }

      return { poster, visualHashes: hashes.slice(0, 3) };
    } catch {
      return { poster: null, visualHashes: [] };
    } finally {
      cleanup();
    }
  });
}

/**
 * 영상 Blob 또는 CORS-enabled URL에서 0.1s 지점 첫 프레임 포스터(640px WebP/JPEG)를 추출한다.
 * 4초 하드 타임아웃과 즉시 디코더 해제를 보장해 업로드·스크롤을 절대 막지 않는다.
 */
export async function extractVideoPoster(
  source: Blob | string,
  maxEdge = THUMB_MAX_EDGE,
  timeoutMs = VIDEO_POSTER_TIMEOUT_MS,
): Promise<GeneratedThumbnail | null> {
  const { poster } = await extractVideoPosterAndHashes(source, maxEdge, timeoutMs);
  return poster;
}
