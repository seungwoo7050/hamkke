import { describe, expect, it } from "vitest";
import {
  buildMomentToTripStopMap,
  clampRewindIndices,
  classifyTransportMode,
  computeBearingDeg,
  formatDwellDurationMinutes,
  interpolatePathAt,
  segmentTravelTrips,
  selectStopHighlights,
  skyMoodForHour,
  type RewindMomentInput,
} from "./travel-rewind";

function makeMoment(id: string, overrides: Partial<RewindMomentInput> = {}): RewindMomentInput {
  return {
    id,
    lat: 37.5665,
    lng: 126.978,
    takenAt: "2026-05-01T10:00:00.000Z",
    createdAt: "2026-05-01T10:00:00.000Z",
    placeName: null,
    uploaderId: "user-a",
    mediaKind: "image",
    mediaUrl: `https://example.com/${id}.jpg`,
    thumbUrl: null,
    caption: null,
    ...overrides,
  };
}

describe("travel-rewind 세그멘테이션·경로 엔진", () => {
  it("빈 배열과 1개 순간을 안전하게 처리한다", () => {
    expect(segmentTravelTrips([])).toEqual([]);

    const single = segmentTravelTrips([makeMoment("m1", { placeName: "서울숲" })]);
    expect(single).toHaveLength(1);
    expect(single[0]!.title).toBe("서울숲");
    expect(single[0]!.stops).toHaveLength(1);
    expect(single[0]!.legs).toHaveLength(0);
    expect(single[0]!.totalDistanceKm).toBe(0);
    expect(single[0]!.momentCount).toBe(1);
  });

  it("takenAt ?? createdAt 오름차순 및 id 타이브레이크로 정렬한다", () => {
    const trips = segmentTravelTrips([
      makeMoment("b", { takenAt: "2026-05-01T10:00:00.000Z", placeName: "두번째" }),
      makeMoment("a", { takenAt: "2026-05-01T10:00:00.000Z", placeName: "첫번째" }),
      makeMoment("c", {
        takenAt: null,
        createdAt: "2026-05-01T09:00:00.000Z",
        placeName: "가장먼저",
      }),
    ]);

    expect(trips).toHaveLength(1);
    expect(trips[0]!.stops[0]!.moments.map((m) => m.id)).toEqual(["c", "a", "b"]);
  });

  it("48시간 이상 공백이거나 100km 이상 점프하면 새 여정으로 분리한다", () => {
    const t0 = new Date("2026-05-01T10:00:00.000Z").getTime();
    const moments = [
      makeMoment("1", { takenAt: new Date(t0), lat: 37.5665, lng: 126.978, placeName: "서울" }),
      // 47시간 뒤, 근거리 -> 같은 여정
      makeMoment("2", {
        takenAt: new Date(t0 + 47 * 3_600_000),
        lat: 37.57,
        lng: 126.98,
        placeName: "종로",
      }),
      // +48시간 뒤 -> 시간 공백으로 새 여정
      makeMoment("3", {
        takenAt: new Date(t0 + 47 * 3_600_000 + 48 * 3_600_000),
        lat: 37.571,
        lng: 126.981,
        placeName: "강남",
      }),
      // 1시간 뒤 부산(약 325km) -> 거리 점프로 새 여정
      makeMoment("4", {
        takenAt: new Date(t0 + 47 * 3_600_000 + 49 * 3_600_000),
        lat: 35.1796,
        lng: 129.0756,
        placeName: "부산",
      }),
    ];

    const trips = segmentTravelTrips(moments);
    expect(trips).toHaveLength(3);
    expect(trips[0]!.momentCount).toBe(2);
    expect(trips[1]!.stops[0]!.placeName).toBe("강남");
    expect(trips[2]!.stops[0]!.placeName).toBe("부산");
  });

  it("같은 여정 내 300m 이내·2시간 이내 순간은 하나의 스팟으로 병합하고 중심좌표·isTogether를 계산한다", () => {
    const t0 = new Date("2026-05-01T10:00:00.000Z").getTime();
    const trips = segmentTravelTrips([
      makeMoment("1", {
        takenAt: new Date(t0),
        lat: 37.5446,
        lng: 127.056,
        uploaderId: "user-a",
        placeName: null,
      }),
      makeMoment("2", {
        takenAt: new Date(t0 + 30 * 60_000),
        lat: 37.545,
        lng: 127.0564, // ~56m
        uploaderId: "user-b",
        placeName: "성수동 카페",
      }),
      // 2시간 1분 뒤 -> 같은 위치여도 새 스팟
      makeMoment("3", {
        takenAt: new Date(t0 + 151 * 60_000),
        lat: 37.545,
        lng: 127.0564,
        uploaderId: "user-b",
        placeName: "성수동 저녁",
      }),
    ]);

    expect(trips).toHaveLength(1);
    const trip = trips[0]!;
    expect(trip.stops).toHaveLength(2);
    expect(trip.stops[0]!.moments).toHaveLength(2);
    expect(trip.stops[0]!.isTogether).toBe(true);
    expect(trip.stops[0]!.placeName).toBe("성수동 카페");
    expect(trip.stops[0]!.lat).toBeCloseTo((37.5446 + 37.545) / 2, 5);
    expect(trip.stops[1]!.isTogether).toBe(false);
    expect(trip.legs).toHaveLength(1);
    expect(trip.legs[0]!.mode).toBe("walk");
  });

  it("이동 수단 임계값(<30 walk, 30..500 transit, >=500 flight)과 경로 포인트 수를 정확히 생성한다", () => {
    expect(classifyTransportMode(0)).toBe("walk");
    expect(classifyTransportMode(29.99)).toBe("walk");
    expect(classifyTransportMode(30)).toBe("transit");
    expect(classifyTransportMode(499.99)).toBe("transit");
    expect(classifyTransportMode(500)).toBe("flight");

    // 50km 이동(서울 -> 수원/천안권 근교) vs 동일 좌표
    const t0 = new Date("2026-05-01T10:00:00.000Z").getTime();
    const trips = segmentTravelTrips([
      makeMoment("a", { takenAt: new Date(t0), lat: 37.5665, lng: 126.978 }),
      makeMoment("b", { takenAt: new Date(t0 + 3 * 3_600_000), lat: 37.0, lng: 127.1 }), // ~64km (transit)
    ]);
    expect(trips[0]!.legs[0]!.mode).toBe("transit");
    expect(trips[0]!.legs[0]!.path).toHaveLength(24);
  });

  it("skyMood 시간 경계(day 07-17, dusk 05-07·17-20, night 20-05)를 판별한다", () => {
    expect(skyMoodForHour(4)).toBe("night");
    expect(skyMoodForHour(5)).toBe("dusk");
    expect(skyMoodForHour(6)).toBe("dusk");
    expect(skyMoodForHour(7)).toBe("day");
    expect(skyMoodForHour(16)).toBe("day");
    expect(skyMoodForHour(17)).toBe("dusk");
    expect(skyMoodForHour(19)).toBe("dusk");
    expect(skyMoodForHour(20)).toBe("night");
  });

  it("동일 좌표에서 NaN 없이 0 거리·0 방위각을 반환하고 경로 보간을 수행한다", () => {
    const t0 = new Date("2026-05-01T10:00:00.000Z").getTime();
    const trips = segmentTravelTrips([
      makeMoment("a", { takenAt: new Date(t0), lat: 37.5, lng: 127.0 }),
      makeMoment("b", { takenAt: new Date(t0 + 3 * 3_600_000), lat: 37.5, lng: 127.0 }),
    ]);

    expect(trips).toHaveLength(1);
    const leg = trips[0]!.legs[0]!;
    expect(leg.distanceKm).toBe(0);
    expect(leg.bearingDeg).toBe(0);
    expect(Number.isNaN(leg.bearingDeg)).toBe(false);
    expect(leg.path).toHaveLength(24);

    expect(computeBearingDeg({ lat: 37.5, lng: 127 }, { lat: 38.5, lng: 127 })).toBeCloseTo(0, 1);
    expect(computeBearingDeg({ lat: 37.5, lng: 127 }, { lat: 37.5, lng: 128 })).toBeCloseTo(90, 0);

    const path: [number, number][] = [
      [37.0, 127.0],
      [38.0, 128.0],
    ];
    expect(interpolatePathAt(path, 0).latLng).toEqual([37.0, 127.0]);
    expect(interpolatePathAt(path, 0.5).latLng).toEqual([37.5, 127.5]);
    expect(interpolatePathAt(path, 1).latLng).toEqual([38.0, 128.0]);
  });

  it("selectStopHighlights: maxCount 이하이면 그대로, 초과 시 첫/끝·영상·업로더 교차를 반영해 시간순 샘플링한다", () => {
    const base = Array.from({ length: 4 }, (_, i) => makeMoment(`s-${i}`));
    expect(selectStopHighlights(base, 5).map((m) => m.id)).toEqual(["s-0", "s-1", "s-2", "s-3"]);

    const t0 = new Date("2026-05-01T10:00:00.000Z").getTime();
    const fifteen = Array.from({ length: 15 }, (_, i) =>
      makeMoment(`m-${String(i).padStart(2, "0")}`, {
        takenAt: new Date(t0 + i * 60_000),
        uploaderId: i % 2 === 0 ? "user-a" : "user-b",
        mediaKind: i === 6 ? "video" : "image",
      }),
    );

    const sampled = selectStopHighlights(fifteen, 5);
    expect(sampled).toHaveLength(5);
    expect(sampled[0]!.id).toBe("m-00");
    expect(sampled[4]!.id).toBe("m-14");
    expect(sampled.some((m) => m.mediaKind === "video")).toBe(true);
    expect(new Set(sampled.map((m) => m.id)).size).toBe(5);
    expect(new Set(sampled.map((m) => m.uploaderId)).size).toBe(2);
    // 시간순(인덱스 오름차순) 유지 확인
    for (let i = 1; i < sampled.length; i++) {
      expect(sampled[i - 1]!.id.localeCompare(sampled[i]!.id)).toBeLessThan(0);
    }
  });

  it("formatDwellDurationMinutes: 0ms·음수·90분을 정확히 반올림한다", () => {
    const t0 = new Date("2026-05-01T10:00:00.000Z").getTime();
    expect(formatDwellDurationMinutes(t0, t0)).toBe(0);
    expect(formatDwellDurationMinutes(t0, t0 - 5000)).toBe(0);
    expect(formatDwellDurationMinutes(t0, t0 + 90 * 60_000)).toBe(90);
  });

  it("buildMomentToTripStopMap 및 clampRewindIndices: 다중 여정 매핑과 인덱스 클램프를 수행한다", () => {
    const t0 = new Date("2026-05-01T10:00:00.000Z").getTime();
    const trips = segmentTravelTrips([
      makeMoment("m1", { takenAt: new Date(t0), lat: 37.5665, lng: 126.978, placeName: "서울" }),
      makeMoment("m2", {
        takenAt: new Date(t0 + 4 * 3_600_000),
        lat: 37.52,
        lng: 127.02,
        placeName: "강남",
      }),
      makeMoment("m3", {
        takenAt: new Date(t0 + 72 * 3_600_000),
        lat: 35.1796,
        lng: 129.0756,
        placeName: "부산",
      }),
    ]);

    const lookup = buildMomentToTripStopMap(trips);
    expect(lookup.get("m1")).toEqual({ tripIndex: 0, stopIndex: 0 });
    expect(lookup.get("m2")).toEqual({ tripIndex: 0, stopIndex: 1 });
    expect(lookup.get("m3")).toEqual({ tripIndex: 1, stopIndex: 0 });
    expect(lookup.get("missing")).toBeUndefined();

    expect(clampRewindIndices([], 5, 3)).toEqual({ tripIndex: 0, stopIndex: 0 });
    expect(clampRewindIndices(trips, -2, -1)).toEqual({ tripIndex: 0, stopIndex: 0 });
    expect(clampRewindIndices(trips, 99, 99)).toEqual({ tripIndex: 1, stopIndex: 0 });
    expect(clampRewindIndices(trips, 0, 5)).toEqual({ tripIndex: 0, stopIndex: 1 });
  });

  it("clampRewindIndices: NaN·Infinity·비숫자 입력을 0으로 안전하게 폴백한다", () => {
    const t0 = new Date("2026-05-01T10:00:00.000Z").getTime();
    const trips = segmentTravelTrips([
      makeMoment("m1", { takenAt: new Date(t0), lat: 37.5665, lng: 126.978, placeName: "서울" }),
      makeMoment("m2", {
        takenAt: new Date(t0 + 4 * 3_600_000),
        lat: 37.52,
        lng: 127.02,
        placeName: "강남",
      }),
    ]);

    expect(clampRewindIndices(trips, Number.NaN, 1)).toEqual({ tripIndex: 0, stopIndex: 1 });
    expect(clampRewindIndices(trips, 0, Number.NaN)).toEqual({ tripIndex: 0, stopIndex: 0 });
    expect(clampRewindIndices(trips, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY)).toEqual({
      tripIndex: 0,
      stopIndex: 0,
    });
    const mouseEventLike = { type: "click" } as unknown as number;
    expect(clampRewindIndices(trips, mouseEventLike, mouseEventLike)).toEqual({
      tripIndex: 0,
      stopIndex: 0,
    });
  });
});
