import { describe, expect, it } from "vitest";
import { buildCurvedRouteSegments, compressRoutePoints } from "./map-route";

describe("map-route 동선 압축 및 곡선 보간", () => {
  it("20m 이내 연속 동일 좌표는 하나의 정점으로 압축한다", () => {
    const pts = [
      { lat: 37.5446, lng: 127.056 },
      { lat: 37.54461, lng: 127.05601 }, // 약 1.4m
      { lat: 37.5512, lng: 126.9882 }, // 남산 (~6km)
    ];
    const compressed = compressRoutePoints(pts);
    expect(compressed).toHaveLength(2);
    expect(compressed[0]).toEqual(pts[0]);
    expect(compressed[1]).toEqual(pts[2]);
  });

  it("서로 다른 두 지점 사이에 부드러운 곡선 세그먼트를 생성한다", () => {
    const segs = buildCurvedRouteSegments(
      [
        { lat: 37.5665, lng: 126.978 },
        { lat: 35.6762, lng: 139.6503 },
      ],
      10,
    );
    expect(segs).toHaveLength(1);
    expect(segs[0]).toHaveLength(11);
    expect(segs[0]![0]).toEqual([37.5665, 126.978]);
    expect(segs[0]![10]).toEqual([35.6762, 139.6503]);
    // 중간점은 직선 중점과 다른 곡선 오프셋을 가져야 한다
    const mid = segs[0]![5]!;
    expect(mid[0]).not.toBeCloseTo((37.5665 + 35.6762) / 2, 4);
  });
});
