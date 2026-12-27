export type MediaOrientation = "landscape" | "portrait" | "square";

export const LANDSCAPE_RATIO_THRESHOLD = 1.15;
export const PORTRAIT_RATIO_THRESHOLD = 0.92;

/**
 * 원본 width/height 비율로 미디어 방향을 판별한다.
 * 유효한 해상도가 없으면 null을 반환해 호출부에서 기본 폴백 비율을 선택하게 한다.
 */
export function classifyMediaOrientation(
  width?: number | null,
  height?: number | null,
): MediaOrientation | null {
  if (
    width == null ||
    height == null ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  const ratio = width / height;
  if (ratio >= LANDSCAPE_RATIO_THRESHOLD) return "landscape";
  if (ratio < PORTRAIT_RATIO_THRESHOLD) return "portrait";
  return "square";
}
