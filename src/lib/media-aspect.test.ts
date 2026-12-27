import { describe, expect, it } from "vitest";
import { classifyMediaOrientation } from "./media-aspect";

describe("classifyMediaOrientation", () => {
  it("세로(3:4, 9:16) 비율을 portrait로 판별한다", () => {
    expect(classifyMediaOrientation(900, 1200)).toBe("portrait");
    expect(classifyMediaOrientation(1080, 1920)).toBe("portrait");
  });

  it("가로(4:3, 16:9) 비율을 landscape로 판별한다", () => {
    expect(classifyMediaOrientation(1200, 900)).toBe("landscape");
    expect(classifyMediaOrientation(1920, 1080)).toBe("landscape");
  });

  it("정방형(1:1) 비율을 square로 판별한다", () => {
    expect(classifyMediaOrientation(1000, 1000)).toBe("square");
    expect(classifyMediaOrientation(10, 10)).toBe("square");
  });

  it("유효하지 않거나 누락된 치수는 null을 반환한다", () => {
    expect(classifyMediaOrientation(null, null)).toBeNull();
    expect(classifyMediaOrientation(undefined, 100)).toBeNull();
    expect(classifyMediaOrientation(0, 100)).toBeNull();
    expect(classifyMediaOrientation(-400, 300)).toBeNull();
    expect(classifyMediaOrientation(Number.NaN, 300)).toBeNull();
  });
});
