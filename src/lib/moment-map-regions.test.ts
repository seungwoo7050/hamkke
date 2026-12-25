import { describe, expect, it } from "vitest";
import {
  extractTogetherMomentIds,
  filterMomentsInViewport,
  groupMomentsIntoRegions,
  resolveClusterTapDecision,
  resolveDefaultTripIndex,
  resolveFitAllCameraTarget,
  resolveInitialMapTarget,
  resolvePreferredRegion,
  resolveRegionCameraTarget,
  type MapPointLike,
  type TripLikeForSelection,
} from "./moment-map-regions";

function makePoint(
  overrides: Partial<MapPointLike> & { id: string; lat: number; lng: number },
): MapPointLike {
  return {
    placeName: null,
    takenAt: "2026-05-01T12:00:00.000Z",
    createdAt: "2026-05-01T12:00:00.000Z",
    ...overrides,
  };
}

describe("moment-map-regions", () => {
  describe("groupMomentsIntoRegions", () => {
    it("빈 배열이면 빈 배열을 반환한다", () => {
      expect(groupMomentsIntoRegions([])).toEqual([]);
    });

    it("서로 다른 달에 찍힌 80km 이내 좌표는 하나의 지역으로 병합한다", () => {
      const seoulJan = makePoint({
        id: "seoul-jan",
        lat: 37.5665,
        lng: 126.978,
        placeName: "서울",
        takenAt: "2026-01-10T10:00:00.000Z",
      });
      const seongnamOct = makePoint({
        id: "seongnam-oct",
        lat: 37.4201,
        lng: 127.1265,
        placeName: "성남",
        takenAt: "2026-10-15T10:00:00.000Z",
      });

      const regions = groupMomentsIntoRegions([seoulJan, seongnamOct]);
      expect(regions).toHaveLength(1);
      expect(regions[0]!.count).toBe(2);
      expect(regions[0]!.moments.map((m) => m.id)).toEqual(["seongnam-oct", "seoul-jan"]);
    });

    it("서울·뉴욕·도쿄처럼 먼 LDR 도시는 별개 지역으로 분리하고 최신 순으로 정렬한다", () => {
      const seoulOld = makePoint({
        id: "seoul-1",
        lat: 37.5665,
        lng: 126.978,
        placeName: "Seoul",
        takenAt: "2026-03-01T10:00:00.000Z",
      });
      const tokyoMid = makePoint({
        id: "tokyo-1",
        lat: 35.6762,
        lng: 139.6503,
        placeName: "Tokyo",
        takenAt: "2026-06-01T10:00:00.000Z",
      });
      const nycNew = makePoint({
        id: "nyc-1",
        lat: 40.7128,
        lng: -74.006,
        placeName: "New York",
        takenAt: "2026-09-01T10:00:00.000Z",
      });

      const regions = groupMomentsIntoRegions([seoulOld, tokyoMid, nycNew]);
      expect(regions.map((r) => r.label)).toEqual(["New York", "Tokyo", "Seoul"]);
      expect(regions[0]!.id).toBe("region-nyc-1");
    });

    it("가장 많이 등장한 placeName을 label로 선택하고, 동률이면 최신 순간을 우선하며, 없으면 null을 반환한다", () => {
      const p1 = makePoint({
        id: "p1",
        lat: 37.55,
        lng: 126.98,
        placeName: "성수동",
        takenAt: "2026-05-01T10:00:00.000Z",
      });
      const p2 = makePoint({
        id: "p2",
        lat: 37.551,
        lng: 126.981,
        placeName: "  연남동 ",
        takenAt: "2026-05-03T10:00:00.000Z",
      });
      const p3 = makePoint({
        id: "p3",
        lat: 37.552,
        lng: 126.982,
        placeName: "성수동",
        takenAt: "2026-05-02T10:00:00.000Z",
      });
      const [dominantRegion] = groupMomentsIntoRegions([p1, p2, p3]);
      expect(dominantRegion!.label).toBe("성수동");

      // 동률일 때는 최신 순간(p2) 우선
      const [tieRegion] = groupMomentsIntoRegions([p1, p2]);
      expect(tieRegion!.label).toBe("연남동");

      // 모두 비어 있으면 null
      const unnamed = groupMomentsIntoRegions([
        makePoint({ id: "u1", lat: 37.5, lng: 127.0, placeName: "   " }),
        makePoint({ id: "u2", lat: 37.501, lng: 127.001, placeName: null }),
      ]);
      expect(unnamed[0]!.label).toBeNull();
    });
  });

  describe("resolveRegionCameraTarget & resolveInitialMapTarget", () => {
    it("단일 포인트이거나 200m 이하로 밀집한 지역은 point 타깃(zoom 13)을 반환한다", () => {
      const single = groupMomentsIntoRegions([
        makePoint({ id: "s1", lat: 37.5665, lng: 126.978, placeName: "Seoul" }),
      ])[0]!;
      expect(resolveRegionCameraTarget(single)).toEqual({
        kind: "point",
        center: [37.5665, 126.978],
        zoom: 13,
      });

      const tight = groupMomentsIntoRegions([
        makePoint({ id: "t1", lat: 37.5665, lng: 126.978 }),
        makePoint({ id: "t2", lat: 37.5666, lng: 126.9781 }),
      ])[0]!;
      expect(tight.spanMeters).toBeLessThanOrEqual(200);
      expect(resolveRegionCameraTarget(tight).kind).toBe("point");
    });

    it("200m를 초과하는 다중 포인트 지역은 bounds 타깃(maxZoom 13)을 반환한다", () => {
      const spread = groupMomentsIntoRegions([
        makePoint({ id: "a1", lat: 37.55, lng: 126.98 }),
        makePoint({ id: "a2", lat: 37.58, lng: 127.02 }),
      ])[0]!;
      expect(spread.spanMeters).toBeGreaterThan(200);
      expect(resolveRegionCameraTarget(spread)).toEqual({
        kind: "bounds",
        bounds: spread.bounds,
        maxZoom: 13,
      });
    });

    it("다지역 LDR 데이터셋에서는 전체가 아닌 가장 최근 활성 지역(regions[0])에 포커스한다", () => {
      const seoulOld = makePoint({
        id: "seoul",
        lat: 37.5665,
        lng: 126.978,
        takenAt: "2026-01-01T00:00:00.000Z",
      });
      const nycRecent1 = makePoint({
        id: "nyc-1",
        lat: 40.7128,
        lng: -74.006,
        takenAt: "2026-09-01T00:00:00.000Z",
      });
      const nycRecent2 = makePoint({
        id: "nyc-2",
        lat: 40.758,
        lng: -73.9855,
        takenAt: "2026-09-02T00:00:00.000Z",
      });

      const regions = groupMomentsIntoRegions([seoulOld, nycRecent1, nycRecent2]);
      const target = resolveInitialMapTarget(regions, [seoulOld, nycRecent1, nycRecent2]);
      expect(target).toEqual({
        kind: "bounds",
        bounds: [
          [40.7128, -74.006],
          [40.758, -73.9855],
        ],
        maxZoom: 13,
      });

      expect(resolveInitialMapTarget([], [seoulOld])).toEqual({
        kind: "point",
        center: [37.5665, 126.978],
        zoom: 13,
      });
      expect(resolveInitialMapTarget([], [])).toBeNull();
    });

    it("resolveFitAllCameraTarget은 전체 포인트 범위를 계산한다", () => {
      expect(resolveFitAllCameraTarget([])).toBeNull();
      expect(resolveFitAllCameraTarget([makePoint({ id: "1", lat: 10, lng: 20 })])).toEqual({
        kind: "point",
        center: [10, 20],
        zoom: 13,
      });
      expect(
        resolveFitAllCameraTarget([
          makePoint({ id: "1", lat: 37.5, lng: 127.0 }),
          makePoint({ id: "2", lat: 40.7, lng: -74.0 }),
        ]),
      ).toEqual({
        kind: "bounds",
        bounds: [
          [37.5, -74.0],
          [40.7, 127.0],
        ],
        maxZoom: 15,
      });
    });
  });

  describe("resolveClusterTapDecision", () => {
    it("빈 리프면 openCarousel을 반환한다", () => {
      expect(resolveClusterTapDecision({ leafCoords: [], currentZoom: 5 })).toEqual({
        action: "openCarousel",
      });
    });

    it("currentZoom < 16이고 리프 범위가 150m를 넘으면 fitBounds(maxZoom 16)를 반환한다", () => {
      const decision = resolveClusterTapDecision({
        leafCoords: [
          [37.55, 126.98],
          [37.56, 126.99],
        ],
        currentZoom: 8,
      });
      expect(decision).toEqual({
        action: "fitBounds",
        bounds: [
          [37.55, 126.98],
          [37.56, 126.99],
        ],
        maxZoom: 16,
      });
    });

    it("currentZoom >= 16이면 openCarousel을 반환한다", () => {
      expect(
        resolveClusterTapDecision({
          leafCoords: [
            [37.55, 126.98],
            [37.56, 126.99],
          ],
          currentZoom: 16,
        }),
      ).toEqual({ action: "openCarousel" });
    });

    it("낮은 줌(zoom=3)이라도 모든 리프가 150m 이내로 밀집해 있으면 즉시 openCarousel을 반환한다", () => {
      expect(
        resolveClusterTapDecision({
          leafCoords: [
            [37.5665, 126.978],
            [37.5667, 126.9782],
          ],
          currentZoom: 3,
        }),
      ).toEqual({ action: "openCarousel" });
    });
  });

  describe("filterMomentsInViewport", () => {
    it("bbox가 null이면 원본을 변경하지 않고 최신순 복사본을 반환한다", () => {
      const older = makePoint({
        id: "old",
        lat: 37.5,
        lng: 127.0,
        takenAt: "2026-01-01T00:00:00.000Z",
      });
      const newer = makePoint({
        id: "new",
        lat: 37.6,
        lng: 127.1,
        takenAt: "2026-02-01T00:00:00.000Z",
      });
      const input = [older, newer];
      const result = filterMomentsInViewport(input, null);
      expect(result.map((p) => p.id)).toEqual(["new", "old"]);
      expect(input.map((p) => p.id)).toEqual(["old", "new"]);
    });

    it("표준 bbox 내부 좌표만 필터링하고 최신순으로 정렬한다", () => {
      const insideOld = makePoint({
        id: "in-old",
        lat: 37.55,
        lng: 126.98,
        takenAt: "2026-04-01T00:00:00.000Z",
      });
      const insideNew = makePoint({
        id: "in-new",
        lat: 37.56,
        lng: 127.0,
        takenAt: "2026-05-01T00:00:00.000Z",
      });
      const outside = makePoint({
        id: "out",
        lat: 35.1796,
        lng: 129.0756,
        takenAt: "2026-06-01T00:00:00.000Z",
      });

      const filtered = filterMomentsInViewport(
        [insideOld, outside, insideNew],
        [126.9, 37.4, 127.1, 37.7],
      );
      expect(filtered.map((p) => p.id)).toEqual(["in-new", "in-old"]);
    });

    it("날짜변경선(±180°)을 걸친 뷰포트 래핑을 정확히 처리한다", () => {
      const fiji = makePoint({ id: "fiji", lat: -18, lng: 178 });
      const samoa = makePoint({ id: "samoa", lat: -14, lng: -172 });
      const seoul = makePoint({ id: "seoul", lat: 37.5, lng: 127 });

      // 정규화된 wrap bbox (west > east)
      expect(
        filterMomentsInViewport([fiji, samoa, seoul], [170, -50, -170, 50]).map((p) => p.id),
      ).toEqual(["fiji", "samoa"]);

      // Leaflet 연속 경도 표기 (east = 190)
      expect(
        filterMomentsInViewport([fiji, samoa, seoul], [170, -50, 190, 50]).map((p) => p.id),
      ).toEqual(["fiji", "samoa"]);
    });

    it("전 세계 줌(east - west >= 360)에서는 위도 범위 내 모든 경도를 포함한다", () => {
      const seoul = makePoint({ id: "seoul", lat: 37.5, lng: 127 });
      const nyc = makePoint({ id: "nyc", lat: 40.7, lng: -74 });
      const antarctica = makePoint({ id: "south", lat: -88, lng: 0 });

      expect(
        filterMomentsInViewport([seoul, nyc, antarctica], [-180, -85, 180, 85]).map((p) => p.id),
      ).toEqual(["nyc", "seoul"]);

      expect(
        filterMomentsInViewport([seoul, nyc, antarctica], [-220, -85, 220, 85]).map((p) => p.id),
      ).toEqual(["nyc", "seoul"]);
    });
  });

  describe("extractTogetherMomentIds", () => {
    it("isTogether가 true인 스팟에 속한 순간 ID만 추출한다", () => {
      const ids = extractTogetherMomentIds([
        {
          stops: [
            { isTogether: false, moments: [{ id: "solo-1" }] },
            { isTogether: true, moments: [{ id: "together-1" }, { id: "together-2" }] },
          ],
        },
        {
          stops: [{ isTogether: true, moments: [{ id: "together-3" }] }],
        },
      ]);

      expect([...ids].sort()).toEqual(["together-1", "together-2", "together-3"]);
    });
  });

  describe("resolvePreferredRegion", () => {
    it("빈 지역 배열이면 null을 반환한다", () => {
      expect(resolvePreferredRegion([], { myLocation: { lat: 37.5665, lng: 126.978 } })).toBeNull();
    });

    it("Tier 1: 먼 지역에 더 최신 순간이 있어도 myLocation 반경 80km 이내의 가장 가까운 지역을 선택한다", () => {
      const seoulOld = makePoint({
        id: "seoul-1",
        lat: 37.5665,
        lng: 126.978,
        placeName: "Seoul",
        takenAt: "2026-01-01T00:00:00.000Z",
        uploaderId: "partner",
      });
      const incheonMid = makePoint({
        id: "incheon-1",
        lat: 37.4563,
        lng: 126.7052,
        placeName: "Incheon",
        takenAt: "2026-02-01T00:00:00.000Z",
        uploaderId: "partner",
      });
      const nycNew = makePoint({
        id: "nyc-1",
        lat: 40.7128,
        lng: -74.006,
        placeName: "New York",
        takenAt: "2026-09-01T00:00:00.000Z",
        uploaderId: "partner",
      });

      const regions = groupMomentsIntoRegions([seoulOld, incheonMid, nycNew], { radiusKm: 10 });
      const preferred = resolvePreferredRegion(regions, {
        myLocation: { lat: 37.566, lng: 126.977 },
        currentUserId: "me",
      });
      expect(preferred?.id).toBe("region-seoul-1");
    });

    it("Tier 1 동률 거리일 때는 latestAt이 더 최신인 지역을 우선한다", () => {
      const r1 = groupMomentsIntoRegions([
        makePoint({
          id: "r1",
          lat: 37.5665,
          lng: 126.978,
          takenAt: "2026-01-01T00:00:00.000Z",
        }),
      ])[0]!;
      const r2 = groupMomentsIntoRegions([
        makePoint({
          id: "r2",
          lat: 37.5665,
          lng: 126.978,
          takenAt: "2026-05-01T00:00:00.000Z",
        }),
      ])[0]!;

      const preferred = resolvePreferredRegion([r1, r2], {
        myLocation: { lat: 37.5665, lng: 126.978 },
      });
      expect(preferred?.id).toBe("region-r2");
    });

    it("Tier 1 미스 → Tier 2: myLocation이 없거나 80km 밖이면 파트너가 더 최신 사진을 올렸더라도 내가 가장 최근 올린 지역을 선택한다", () => {
      const seoulMineOlder = makePoint({
        id: "seoul-me",
        lat: 37.5665,
        lng: 126.978,
        placeName: "Seoul",
        takenAt: "2026-05-01T00:00:00.000Z",
        uploaderId: "me",
      });
      const tokyoMineOldest = makePoint({
        id: "tokyo-me",
        lat: 35.6762,
        lng: 139.6503,
        placeName: "Tokyo",
        takenAt: "2026-03-01T00:00:00.000Z",
        uploaderId: "me",
      });
      const nycPartnerNewest = makePoint({
        id: "nyc-partner",
        lat: 40.7128,
        lng: -74.006,
        placeName: "New York",
        takenAt: "2026-09-01T00:00:00.000Z",
        uploaderId: "partner",
      });

      const regions = groupMomentsIntoRegions([seoulMineOlder, tokyoMineOldest, nycPartnerNewest]);

      // myLocation이 null인 경우
      expect(resolvePreferredRegion(regions, { myLocation: null, currentUserId: "me" })?.id).toBe(
        "region-seoul-me",
      );

      // myLocation이 모든 지역에서 80km 밖(런던)인 경우
      expect(
        resolvePreferredRegion(regions, {
          myLocation: { lat: 51.5072, lng: -0.1276 },
          currentUserId: "me",
        })?.id,
      ).toBe("region-seoul-me");
    });

    it("Tier 3: myLocation과 currentUserId 모두 매칭되지 않거나 anchor가 없으면 전역 최신 지역(regions[0])으로 폴백한다", () => {
      const seoul = makePoint({
        id: "seoul",
        lat: 37.5665,
        lng: 126.978,
        takenAt: "2026-01-01T00:00:00.000Z",
        uploaderId: "partner",
      });
      const nyc = makePoint({
        id: "nyc",
        lat: 40.7128,
        lng: -74.006,
        takenAt: "2026-09-01T00:00:00.000Z",
        uploaderId: "partner",
      });
      const regions = groupMomentsIntoRegions([seoul, nyc]);

      expect(resolvePreferredRegion(regions)?.id).toBe("region-nyc");
      expect(
        resolvePreferredRegion(regions, {
          myLocation: { lat: 51.5072, lng: -0.1276 },
          currentUserId: "me",
        })?.id,
      ).toBe("region-nyc");
    });

    it("resolveInitialMapTarget은 anchor가 있으면 파트너의 더 최신 지역이 아닌 내 선호 지역에 포커스한다", () => {
      const seoul = makePoint({
        id: "seoul",
        lat: 37.5665,
        lng: 126.978,
        takenAt: "2026-01-01T00:00:00.000Z",
        uploaderId: "me",
      });
      const nyc1 = makePoint({
        id: "nyc-1",
        lat: 40.7128,
        lng: -74.006,
        takenAt: "2026-09-01T00:00:00.000Z",
        uploaderId: "partner",
      });
      const nyc2 = makePoint({
        id: "nyc-2",
        lat: 40.758,
        lng: -73.9855,
        takenAt: "2026-09-02T00:00:00.000Z",
        uploaderId: "partner",
      });
      const regions = groupMomentsIntoRegions([seoul, nyc1, nyc2]);
      const target = resolveInitialMapTarget(regions, [seoul, nyc1, nyc2], {
        myLocation: { lat: 37.55, lng: 126.99 },
        currentUserId: "me",
      });

      expect(target).toEqual({
        kind: "point",
        center: [37.5665, 126.978],
        zoom: 13,
      });
    });
  });

  describe("resolveDefaultTripIndex", () => {
    const trips: TripLikeForSelection[] = [
      // index 0: 가장 오래된 서울 여행 (me)
      {
        stops: [
          {
            lat: 37.5665,
            lng: 126.978,
            moments: [{ id: "m-seoul-old", uploaderId: "me" }],
          },
        ],
      },
      // index 1: 중간 도쿄 여행 (me)
      {
        stops: [
          {
            lat: 35.6762,
            lng: 139.6503,
            moments: [{ id: "m-tokyo-mid", uploaderId: "me" }],
          },
        ],
      },
      // index 2: 더 최신 서울 여행 (partner)
      {
        stops: [
          {
            lat: 37.55,
            lng: 126.98,
            moments: [{ id: "m-seoul-new", uploaderId: "partner" }],
          },
        ],
      },
      // index 3: 가장 최신 뉴욕 여행 (partner)
      {
        stops: [
          {
            lat: 40.7128,
            lng: -74.006,
            moments: [{ id: "m-nyc-latest", uploaderId: "partner" }],
          },
        ],
      },
    ];

    it("빈 trips 배열이면 0을 반환한다", () => {
      expect(resolveDefaultTripIndex([])).toBe(0);
    });

    it("preferredRegion이 주어지면 최신순(뒤에서 앞으로) 스캔해 해당 지역 순간을 포함한 가장 최근 여행 인덱스를 반환한다", () => {
      const idx = resolveDefaultTripIndex(trips, {
        preferredRegion: {
          moments: [
            makePoint({ id: "m-seoul-old", lat: 37.5665, lng: 126.978 }),
            makePoint({ id: "m-seoul-new", lat: 37.55, lng: 126.98 }),
          ],
        },
      });
      expect(idx).toBe(2);
    });

    it("preferredRegion 매칭이 없으면 myLocation 반경 80km 이내 스톱이 있는 가장 최근 여행을 반환한다", () => {
      const idx = resolveDefaultTripIndex(trips, {
        preferredRegion: null,
        myLocation: { lat: 37.56, lng: 126.97 },
        currentUserId: "me",
      });
      expect(idx).toBe(2);
    });

    it("preferredRegion과 myLocation 모두 매칭되지 않으면 currentUserId가 올린 가장 최근 여행을 반환한다", () => {
      const idx = resolveDefaultTripIndex(trips, {
        preferredRegion: null,
        myLocation: { lat: 51.5072, lng: -0.1276 },
        currentUserId: "me",
      });
      expect(idx).toBe(1);
    });

    it("아무 조건도 매칭되지 않으면 0이 아니라 전역 가장 최근 여행(trips.length - 1)을 반환한다", () => {
      expect(resolveDefaultTripIndex(trips)).toBe(3);
      expect(
        resolveDefaultTripIndex(trips, {
          preferredRegion: null,
          myLocation: { lat: 51.5072, lng: -0.1276 },
          currentUserId: "nobody",
        }),
      ).toBe(3);
    });
  });
});
