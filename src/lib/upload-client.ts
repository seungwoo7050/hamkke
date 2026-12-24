import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import ky from "ky";
import pRetry, { AbortError } from "p-retry";
import { yieldToMain } from "./media-thumbnail";
import {
  MAX_UPLOAD_BYTES,
  MAX_UPLOAD_MB,
  mediaKindOf,
  type ImageType,
  type VideoType,
} from "./upload-limits";

export type ValidatedMedia =
  | { ok: true; kind: "image"; contentType: ImageType }
  | { ok: true; kind: "video"; contentType: VideoType }
  | { ok: false; reason: "type" }
  | { ok: false; reason: "size"; kind: "image" | "video"; maxMb: number };

/** 선택한 파일이 허용된 사진·영상 형식이고 크기 상한 이내인지 검사한다. */
export function validateMediaFile(file: { type: string; size: number }): ValidatedMedia {
  const kind = mediaKindOf(file.type);
  if (!kind) return { ok: false, reason: "type" };
  if (file.size > MAX_UPLOAD_BYTES[kind]) {
    return { ok: false, reason: "size", kind, maxMb: MAX_UPLOAD_MB[kind] };
  }
  return kind === "video"
    ? { ok: true, kind: "video", contentType: file.type as VideoType }
    : { ok: true, kind: "image", contentType: file.type as ImageType };
}

/**
 * 발급받은 R2 presigned PUT 주소로 바이트를 올린다. 모바일 네트워크의 일시적 오류나
 * 5xx에 대비해 ky와 p-retry로 재시도하되, 403(서명 불일치 등) 같은 4xx는 즉시 중단한다.
 */
export async function putToPresignedUrl(
  uploadUrl: string,
  body: Blob,
  contentType: string,
  { retries = 1 }: { retries?: number } = {},
) {
  await pRetry(
    async () => {
      const res = await ky.put(uploadUrl, {
        headers: { "Content-Type": contentType },
        body,
        retry: 0,
        throwHttpErrors: false,
      });
      if (!res.ok) {
        const err = new Error(`R2 업로드 실패: ${res.status}`);
        if (res.status !== 429 && res.status < 500) throw new AbortError(err);
        throw err;
      }
    },
    { retries, minTimeout: 100 },
  );
}

const STREAM_HASH_THRESHOLD_BYTES = 25 * 1024 * 1024;
const STREAM_HASH_CHUNK_BYTES = 4 * 1024 * 1024;

/** 대용량 파일을 chunkBytes 단위로 스트리밍 해시해 모바일 Safari 100MB 힙 스파이크를 막는다. */
export async function computeChunkedSha256(
  file: Blob,
  chunkBytes = STREAM_HASH_CHUNK_BYTES,
): Promise<string | null> {
  try {
    const hasher = sha256.create();
    for (let offset = 0; offset < file.size; offset += chunkBytes) {
      const end = Math.min(file.size, offset + chunkBytes);
      const buf = await file.slice(offset, end).arrayBuffer();
      hasher.update(new Uint8Array(buf));
      if (end < file.size) {
        await yieldToMain();
      }
    }
    return bytesToHex(hasher.digest());
  } catch {
    return null;
  }
}

/**
 * Web Crypto API로 파일의 SHA-256 소문자 64자 hex 해시를 계산한다.
 * 25MB 초과 대용량 영상은 4MB 청크 스트리밍 해시로 OOM을 방지하고,
 * 비-HTTPS 로컬 LAN 등 crypto.subtle 미지원 환경에서는 null로 안전하게 폴백한다.
 */
export async function computeFileSha256(file: Blob): Promise<string | null> {
  if (typeof crypto === "undefined" || !crypto.subtle) return null;
  if (file.size > STREAM_HASH_THRESHOLD_BYTES) {
    return computeChunkedSha256(file);
  }
  try {
    const buffer = await file.arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", buffer);
    const bytes = new Uint8Array(digest);
    let hex = "";
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i]!.toString(16).padStart(2, "0");
    }
    return hex;
  } catch {
    return null;
  }
}

type WakeLockSentinelLike = {
  released?: boolean;
  release(): Promise<void>;
};

type NavigatorWithWakeLock = Navigator & {
  wakeLock?: {
    request(type: "screen"): Promise<WakeLockSentinelLike>;
  };
};

/**
 * 대량 업로드 중 모바일 브라우저 화면이 자동으로 꺼져 전송이 중단되는 것을 완화하기 위해
 * Screen Wake Lock API를 최선 노력으로 획득하고, 종료 시 정리하는 해제 함수를 반환한다.
 * 미지원 브라우저·절전 모드 등에서는 예외 없이 no-op 해제 함수를 반환한다.
 */
export async function acquireScreenWakeLock(): Promise<() => Promise<void>> {
  const nav = typeof navigator !== "undefined" ? (navigator as NavigatorWithWakeLock) : undefined;
  const request = nav?.wakeLock?.request?.bind(nav.wakeLock);
  if (!request) return async () => {};

  let sentinel: WakeLockSentinelLike | null = null;
  let active = true;

  async function tryAcquire() {
    if (!active || !request) return;
    try {
      sentinel = await request("screen");
    } catch {
      sentinel = null;
    }
  }

  await tryAcquire();

  const onVisibilityChange = () => {
    if (
      active &&
      typeof document !== "undefined" &&
      document.visibilityState === "visible" &&
      (!sentinel || sentinel.released)
    ) {
      void tryAcquire();
    }
  };

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }

  return async () => {
    if (!active) return;
    active = false;
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
    const current = sentinel;
    sentinel = null;
    if (current && !current.released) {
      try {
        await current.release();
      } catch {
        // 이미 OS가 해제한 경우 무시한다.
      }
    }
  };
}
