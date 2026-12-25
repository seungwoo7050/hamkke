import { describe, expect, it } from "vitest";
import {
  VISUAL_HASH_REGEX,
  bestVisualMatchDistance,
  computeDHashFromLuma,
  computeDHashFromRgba,
  hammingDistance64,
} from "./media-fingerprint";

describe("media-fingerprint (64-bit dHash)", () => {
  it("동일한 9x8 루미넌스는 해밍 거리 0을 내고, 밝기 반전은 거리 64를 낸다", () => {
    const grad = Array.from({ length: 72 }, (_, idx) => (idx % 9) * 28);
    const inv = grad.map((v) => 255 - v);

    const h1 = computeDHashFromLuma(grad);
    const h2 = computeDHashFromLuma(inv);

    expect(h1).toMatch(VISUAL_HASH_REGEX);
    expect(h2).toMatch(VISUAL_HASH_REGEX);
    expect(hammingDistance64(h1, h1)).toBe(0);
    expect(hammingDistance64(h1, h2)).toBe(64);
  });

  it("RGBA 버퍼에서 해상도와 무관하게 유사한 장면은 작은 해밍 거리를 유지한다", () => {
    const makeScene = (w: number, h: number, brightnessShift = 0) => {
      const rgba = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const idx = (y * w + x) * 4;
          const val = Math.min(
            255,
            Math.max(0, Math.round((x / w) * 180 + (y / h) * 60 + brightnessShift)),
          );
          rgba[idx] = val;
          rgba[idx + 1] = val;
          rgba[idx + 2] = val;
          rgba[idx + 3] = 255;
        }
      }
      return rgba;
    };

    const hSmall = computeDHashFromRgba(makeScene(18, 16, 0), 18, 16)!;
    const hLarge = computeDHashFromRgba(makeScene(90, 80, 12), 90, 80)!;
    expect(hSmall).toMatch(VISUAL_HASH_REGEX);
    expect(hammingDistance64(hSmall, hLarge)).toBeLessThanOrEqual(4);
  });

  it("bestVisualMatchDistance는 다중 키프레임(비디오 최대 3개) 중 최소 거리를 반환하고 잘못된 해시를 무시한다", () => {
    expect(bestVisualMatchDistance([], ["0000000000000000"])).toBeNull();
    expect(bestVisualMatchDistance(["invalid"], ["0000000000000000"])).toBeNull();
    expect(
      bestVisualMatchDistance(
        ["0000000000000000", "ffffffffffffffff"],
        ["fffffffffffffffe", "1234567890abcdef"],
      ),
    ).toBe(1);
  });
});
