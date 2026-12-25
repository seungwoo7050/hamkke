// 외부 의존성 없는 64-bit dHash(9x8 그레이스케일 수평 그래디언트 지각 해시) 및
// Phase 2 시맨틱 임베딩 확장용 인터페이스.

export const VISUAL_HASH_REGEX = /^[0-9a-f]{16}$/;

/** Phase 2: pgvector + Multimodal Embedding API 결과를 동일 k-NN 투표 단계에 꽂기 위한 인터페이스. */
export type VisualEmbeddingMatch = {
  anchorId: string;
  /** 코사인 유사도 [0, 1] */
  similarity: number;
};

const POPCOUNT_NIBBLE = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4] as const;

/**
 * 9x8(72픽셀) 루미넌스 배열로부터 64-bit dHash(16자리 소문자 hex)를 계산한다.
 * 각 행에서 인접한 두 픽셀(x, x+1)의 밝기를 비교해 luma[x] < luma[x+1]이면 1비트를 세팅한다.
 */
export function computeDHashFromLuma(luma9x8: ArrayLike<number>): string {
  if (luma9x8.length < 72) {
    throw new Error("computeDHashFromLuma requires at least 72 luma samples (9x8)");
  }
  let hex = "";
  for (let row = 0; row < 8; row++) {
    const base = row * 9;
    let byte = 0;
    for (let col = 0; col < 8; col++) {
      const bit = luma9x8[base + col]! < luma9x8[base + col + 1]! ? 1 : 0;
      byte = (byte << 1) | bit;
    }
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

/**
 * 임의 크기의 RGBA 픽셀 버퍼를 9x8 그레이스케일로 다운샘플해 64-bit dHash를 계산한다.
 * 순수 JS로 동작해 Node 단위 테스트와 브라우저 모두에서 결정적이다.
 */
export function computeDHashFromRgba(
  rgba: ArrayLike<number>,
  width: number,
  height: number,
): string | null {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) return null;
  const luma = new Float64Array(72);
  for (let y = 0; y < 8; y++) {
    const sy = Math.min(height - 1, Math.floor(((y + 0.5) * height) / 8));
    for (let x = 0; x < 9; x++) {
      const sx = Math.min(width - 1, Math.floor(((x + 0.5) * width) / 9));
      const idx = (sy * width + sx) * 4;
      const r = rgba[idx] ?? 0;
      const g = rgba[idx + 1] ?? 0;
      const b = rgba[idx + 2] ?? 0;
      luma[y * 9 + x] = 0.299 * r + 0.587 * g + 0.114 * b;
    }
  }
  return computeDHashFromLuma(luma);
}

/** 두 16자리 64-bit hex 해시 사이의 해밍 거리(0..64)를 반환한다. */
export function hammingDistance64(hexA: string, hexB: string): number {
  const a = hexA.trim().toLowerCase();
  const b = hexB.trim().toLowerCase();
  if (!VISUAL_HASH_REGEX.test(a) || !VISUAL_HASH_REGEX.test(b)) {
    return 64;
  }
  let dist = 0;
  for (let i = 0; i < 16; i++) {
    const na = Number.parseInt(a[i]!, 16);
    const nb = Number.parseInt(b[i]!, 16);
    dist += POPCOUNT_NIBBLE[na ^ nb]!;
  }
  return dist;
}

/** 두 시각 해시 목록(이미지 1개 또는 비디오 키프레임 최대 3개) 사이의 최소 해밍 거리를 반환한다. */
export function bestVisualMatchDistance(
  hashesA: readonly string[],
  hashesB: readonly string[],
): number | null {
  if (hashesA.length === 0 || hashesB.length === 0) return null;
  let best = Number.POSITIVE_INFINITY;
  for (const a of hashesA) {
    if (!VISUAL_HASH_REGEX.test(a)) continue;
    for (const b of hashesB) {
      if (!VISUAL_HASH_REGEX.test(b)) continue;
      const d = hammingDistance64(a, b);
      if (d < best) best = d;
    }
  }
  return Number.isFinite(best) ? best : null;
}

/** 브라우저 캔버스 소스(Image/ImageBitmap/Video)에서 9x8 다운샘플 dHash를 추출한다. */
export function computeDHashFromCanvasSource(source: CanvasImageSource): string | null {
  if (typeof document === "undefined" && typeof OffscreenCanvas === "undefined") {
    return null;
  }
  const canvas =
    typeof OffscreenCanvas !== "undefined"
      ? new OffscreenCanvas(9, 8)
      : document.createElement("canvas");
  canvas.width = 9;
  canvas.height = 8;
  const ctx = canvas.getContext("2d") as
    CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!ctx) {
    canvas.width = 0;
    canvas.height = 0;
    return null;
  }
  try {
    ctx.drawImage(source, 0, 0, 9, 8);
    const imgData = ctx.getImageData(0, 0, 9, 8);
    return computeDHashFromRgba(imgData.data, 9, 8);
  } catch {
    return null;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/** 이미지 Blob에서 1개의 64-bit dHash 배열을 추출한다(업로드 준비 단계에서 사용). */
export async function computeImageVisualHashes(source: Blob): Promise<string[]> {
  if (typeof window === "undefined" && typeof OffscreenCanvas === "undefined") return [];
  try {
    if (typeof createImageBitmap === "function") {
      let bmp: ImageBitmap | null = null;
      try {
        bmp = await createImageBitmap(source, {
          resizeWidth: 9,
          resizeHeight: 8,
          resizeQuality: "medium",
          imageOrientation: "from-image",
        });
        const hash = computeDHashFromCanvasSource(bmp);
        if (hash) return [hash];
      } catch {
        // fallback to HTMLImageElement below
      } finally {
        bmp?.close();
      }
    }

    if (typeof window === "undefined" || typeof URL === "undefined") return [];
    const url = URL.createObjectURL(source);
    try {
      const img = await new Promise<HTMLImageElement | null>((resolve) => {
        const el = new window.Image();
        el.onload = () => resolve(el.naturalWidth > 0 ? el : null);
        el.onerror = () => resolve(null);
        el.src = url;
      });
      if (!img) return [];
      const hash = computeDHashFromCanvasSource(img);
      return hash ? [hash] : [];
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return [];
  }
}
