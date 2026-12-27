import { describe, expect, it } from "vitest";
import {
  buildMomentShareDeepLink,
  buildTripShareDeepLink,
  buildTripShareSnapshotFromTrip,
  collectShareMomentIds,
  momentShareSnapshotSchema,
  pickTripAnchorMomentId,
  pickTripCoverMoments,
  tripShareSnapshotSchema,
  truncateShareText,
} from "./chat-share";
import type { RewindMomentInput, TravelTrip } from "./travel-rewind";

function makeMoment(id: string, overrides: Partial<RewindMomentInput> = {}): RewindMomentInput {
  return {
    id,
    lat: 37.5665,
    lng: 126.978,
    takenAt: "2026-05-01T03:00:00.000Z",
    createdAt: "2026-05-01T03:00:00.000Z",
    placeName: "서울",
    uploaderId: "user-1",
    mediaKind: "image",
    mediaUrl: `moments/s/${id}`,
    thumbUrl: `moments/s/t/${id}`,
    caption: null,
    ...overrides,
  };
}

function makeTrip(stopCount: number): TravelTrip {
  const stops = Array.from({ length: stopCount }, (_, idx) => {
    const cover = makeMoment(`m-${idx + 1}-a`, { placeName: `장소 ${idx + 1}` });
    const second = makeMoment(`m-${idx + 1}-b`, { placeName: `장소 ${idx + 1}` });
    return {
      id: `stop-${idx}-${cover.id}`,
      lat: 37.5 + idx * 0.02,
      lng: 127.0 + idx * 0.02,
      placeName: `장소 ${idx + 1}`,
      startAt: Date.UTC(2026, 4, 1, idx * 2, 0),
      endAt: Date.UTC(2026, 4, 1, idx * 2 + 1, 0),
      skyMood: "day" as const,
      isTogether: false,
      coverMoment: cover,
      moments: [cover, second],
    };
  });

  return {
    id: `trip-0-${stops[0]!.coverMoment.id}`,
    title: "서울 여행",
    startAt: stops[0]!.startAt,
    endAt: stops[stops.length - 1]!.endAt,
    totalDistanceKm: 12.34,
    momentCount: stopCount * 2,
    stops,
    legs: [],
  };
}

describe("chat-share 순수 헬퍼", () => {
  it("truncateShareText는 공백을 정리하고 길이를 제한한다", () => {
    expect(truncateShareText(null)).toBeNull();
    expect(truncateShareText("   ")).toBeNull();
    expect(truncateShareText("  짧은 글  ", 20)).toBe("짧은 글");
    expect(truncateShareText("가나다라마바사", 5)).toBe("가나다라…");
  });

  it("pickTripCoverMoments는 스팟 수에 따라 첫/중간/마지막 대표 사진을 최대 3장 고른다", () => {
    const trip5 = makeTrip(5);
    expect(pickTripAnchorMomentId(trip5)).toBe("m-1-a");
    expect(pickTripCoverMoments(trip5, 3).map((m) => m.id)).toEqual(["m-1-a", "m-3-a", "m-5-a"]);

    const trip1 = makeTrip(1);
    expect(pickTripCoverMoments(trip1, 3).map((m) => m.id)).toEqual(["m-1-a", "m-1-b"]);
  });

  it("buildTripShareSnapshotFromTrip은 tripIdx 없이 anchorMomentId 기반 스냅샷을 만든다", () => {
    const trip = makeTrip(4);
    const snapshot = buildTripShareSnapshotFromTrip(trip);
    expect(tripShareSnapshotSchema.parse(snapshot)).toEqual({
      anchorMomentId: "m-1-a",
      title: "서울 여행",
      startAt: new Date(trip.startAt).toISOString(),
      endAt: new Date(trip.endAt).toISOString(),
      momentCount: 8,
      stopCount: 4,
      totalDistanceKm: 12.3,
      coverMomentIds: ["m-1-a", "m-2-a", "m-4-a"],
    });
  });

  it("딥링크 URL을 인코딩해 생성한다", () => {
    expect(buildMomentShareDeepLink("mom_123")).toBe("/home/memories?moment=mom_123&view=map");
    expect(buildMomentShareDeepLink("mom_123", true)).toBe(
      "/home/memories?moment=mom_123&view=map",
    );
    expect(buildMomentShareDeepLink("mom_123", false)).toBe(
      "/home/memories?tab=past&moment=mom_123",
    );
    expect(buildTripShareDeepLink("anc_456")).toBe("/home/memories?rewind=anc_456");
  });

  it("momentShareSnapshotSchema는 hasLocation을 선택적으로 파싱한다", () => {
    const withLoc = momentShareSnapshotSchema.parse({
      momentId: "m1",
      placeName: "남산",
      takenAt: null,
      takenAtPrecision: "exact",
      caption: null,
      mediaKind: "image",
      hasLocation: true,
    });
    expect(withLoc.hasLocation).toBe(true);

    const legacy = momentShareSnapshotSchema.parse({
      momentId: "m2",
      placeName: null,
      takenAt: null,
      takenAtPrecision: "exact",
      caption: null,
      mediaKind: "video",
    });
    expect(legacy.hasLocation).toBeUndefined();
  });

  it("collectShareMomentIds는 유효한 스냅샷에서 중복 없이 momentId를 수집한다", () => {
    const mSnap = momentShareSnapshotSchema.parse({
      momentId: "m1",
      placeName: "남산",
      takenAt: null,
      takenAtPrecision: "exact",
      caption: null,
      mediaKind: "image",
    });
    const tSnap = buildTripShareSnapshotFromTrip(makeTrip(2));

    const ids = collectShareMomentIds([
      { type: "text", sharePayload: null },
      { type: "moment_share", sharePayload: mSnap },
      { type: "trip_share", sharePayload: tSnap },
      { type: "moment_share", sharePayload: { invalid: true } },
    ]);

    expect(ids).toEqual(["m1", "m-1-a", "m-2-a", "m-1-b"]);
  });
});
