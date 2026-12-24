import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computeThumbDimensions,
  extractVideoPoster,
  generateImageThumbnail,
  yieldToMain,
} from "./media-thumbnail";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("computeThumbDimensions", () => {
  it("가로/세로 중 긴 변을 640px로 비율 유지 축소한다", () => {
    expect(computeThumbDimensions(4032, 3024)).toEqual({ width: 640, height: 480 });
    expect(computeThumbDimensions(1080, 1920)).toEqual({ width: 360, height: 640 });
    expect(computeThumbDimensions(1200, 1200)).toEqual({ width: 640, height: 640 });
  });

  it("이미 maxEdge 이하인 작은 이미지는 업스케일하지 않는다", () => {
    expect(computeThumbDimensions(480, 320)).toEqual({ width: 480, height: 320 });
    expect(computeThumbDimensions(640, 480)).toEqual({ width: 640, height: 480 });
  });

  it("비정상 크기 입력도 최소 1x1 정수로 안전 보정한다", () => {
    expect(computeThumbDimensions(0, -10)).toEqual({ width: 1, height: 1 });
    expect(computeThumbDimensions(10000, 1)).toEqual({ width: 640, height: 1 });
  });
});

describe("브라우저 비지원 환경 폴백", () => {
  it("Node/DOM 없는 환경에서 예외 없이 null을 반환한다", async () => {
    await expect(
      generateImageThumbnail(new Blob(["abc"], { type: "image/jpeg" })),
    ).resolves.toBeNull();
    await expect(extractVideoPoster(new Blob(["vid"], { type: "video/mp4" }))).resolves.toBeNull();
  });

  it("yieldToMain은 scheduler.yield가 없어도 안전하게 해결된다", async () => {
    await expect(yieldToMain()).resolves.toBeUndefined();
  });
});
