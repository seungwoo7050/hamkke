import { describe, expect, it } from "vitest";
import {
  DEFAULT_LOCATION_SYNC_WINDOW_MINUTES,
  LOCATION_SYNC_WINDOW_OPTIONS,
  computeLocationSuggestions,
  type LocationSyncCandidate,
} from "./moment-location-sync";

function candidate(
  overrides: Partial<LocationSyncCandidate> & { id: string },
): LocationSyncCandidate {
  return {
    uploaderId: "user-a",
    takenAt: new Date("2026-12-14T05:00:00.000Z"),
    lat: null,
    lng: null,
    placeName: null,
    createdAt: new Date("2026-12-14T05:00:00.000Z"),
    ...overrides,
  };
}

describe("computeLocationSuggestions", () => {
  it("지원 시간 범위 상수가 30·60·180분이고 기본값이 60분이다", () => {
    expect(LOCATION_SYNC_WINDOW_OPTIONS).toEqual([30, 60, 180]);
    expect(DEFAULT_LOCATION_SYNC_WINDOW_MINUTES).toBe(60);
  });

  it("날짜가 없거나 모든 사진에 위치가 없으면 추천을 만들지 않는다", () => {
    const res = computeLocationSuggestions([
      candidate({ id: "m1", takenAt: null, lat: null, lng: null }),
      candidate({ id: "m2", takenAt: null, lat: 37.5, lng: 127.0, uploaderId: "user-b" }),
      candidate({ id: "m3", takenAt: new Date("2026-12-14T05:00:00.000Z"), lat: null, lng: null }),
    ]);
    expect(res).toEqual([]);
  });

  it("이미 위치가 있는 사진(날짜가 다르고 위치가 같은 경우 포함)은 절대 추천 대상에 넣지 않는다", () => {
    const res = computeLocationSuggestions([
      candidate({
        id: "day1",
        uploaderId: "user-a",
        takenAt: new Date("2026-12-01T05:00:00.000Z"),
        lat: 37.5446,
        lng: 127.056,
        placeName: "성수 카페",
      }),
      candidate({
        id: "day2",
        uploaderId: "user-b",
        takenAt: new Date("2026-12-14T05:00:00.000Z"),
        lat: 37.5446,
        lng: 127.056,
        placeName: "성수 카페",
      }),
    ]);
    expect(res).toEqual([]);
  });

  it("비슷한 시각에 파트너가 찍은 위치 기록 사진과 정확히 매칭한다", () => {
    const res = computeLocationSuggestions([
      candidate({
        id: "me-no-gps",
        uploaderId: "user-a",
        takenAt: new Date("2026-12-14T05:12:00.000Z"),
      }),
      candidate({
        id: "partner-gps",
        uploaderId: "user-b",
        takenAt: new Date("2026-12-14T05:00:00.000Z"),
        lat: 37.5446,
        lng: 127.056,
        placeName: "성수동 카페",
      }),
    ]);
    expect(res).toEqual([
      {
        momentId: "me-no-gps",
        anchorId: "partner-gps",
        anchorUploaderId: "user-b",
        isFromPartner: true,
        diffMinutes: 12,
        lat: 37.5446,
        lng: 127.056,
        placeName: "성수동 카페",
      },
    ]);
  });

  it("같은 날 여러 장소를 이동해도 가장 가까운 시각의 장소만 매칭하고 멀리 떨어진 시각은 제외한다", () => {
    const res = computeLocationSuggestions(
      [
        candidate({
          id: "cafe-anchor",
          uploaderId: "user-b",
          takenAt: new Date("2026-12-14T02:00:00.000Z"), // KST 11:00
          lat: 37.5446,
          lng: 127.056,
          placeName: "오전 카페",
        }),
        candidate({
          id: "park-anchor",
          uploaderId: "user-b",
          takenAt: new Date("2026-12-14T06:00:00.000Z"), // KST 15:00
          lat: 37.5295,
          lng: 127.0715,
          placeName: "서울숲",
        }),
        candidate({
          id: "morning-missing",
          uploaderId: "user-a",
          takenAt: new Date("2026-12-14T02:15:00.000Z"), // KST 11:15 (+15m)
        }),
        candidate({
          id: "afternoon-missing",
          uploaderId: "user-a",
          takenAt: new Date("2026-12-14T06:20:00.000Z"), // KST 15:20 (+20m)
        }),
        candidate({
          id: "night-missing",
          uploaderId: "user-a",
          takenAt: new Date("2026-12-14T11:00:00.000Z"), // KST 20:00 (+5h, 60분 밖)
        }),
      ],
      60,
    );

    expect(res).toHaveLength(2);
    // 최신 takenAt 내림차순 정렬
    expect(res[0]).toMatchObject({
      momentId: "afternoon-missing",
      anchorId: "park-anchor",
      placeName: "서울숲",
      diffMinutes: 20,
    });
    expect(res[1]).toMatchObject({
      momentId: "morning-missing",
      anchorId: "cafe-anchor",
      placeName: "오전 카페",
      diffMinutes: 15,
    });
  });

  it("자정을 넘긴 연속 촬영(23:50 <-> 00:05)도 분 차이로 정상 매칭한다", () => {
    const res = computeLocationSuggestions(
      [
        candidate({
          id: "before-midnight",
          uploaderId: "user-b",
          takenAt: new Date("2026-12-14T14:50:00.000Z"), // KST 23:50
          lat: 37.5512,
          lng: 126.9882,
          placeName: "남산타워",
        }),
        candidate({
          id: "after-midnight",
          uploaderId: "user-a",
          takenAt: new Date("2026-12-14T15:05:00.000Z"), // KST 00:05 (+15m)
        }),
      ],
      30,
    );
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({
      momentId: "after-midnight",
      anchorId: "before-midnight",
      diffMinutes: 15,
    });
  });

  it("시간 차이가 같으면 파트너 사진 -> 장소명이 있는 사진 순으로 우선한다", () => {
    const targetTime = new Date("2026-12-14T05:10:00.000Z");
    const anchorTime = new Date("2026-12-14T05:00:00.000Z");

    const resPartner = computeLocationSuggestions([
      candidate({ id: "t1", uploaderId: "user-a", takenAt: targetTime }),
      candidate({
        id: "a-self",
        uploaderId: "user-a",
        takenAt: anchorTime,
        lat: 37.1,
        lng: 127.1,
        placeName: "내 사진 장소",
      }),
      candidate({
        id: "z-partner",
        uploaderId: "user-b",
        takenAt: anchorTime,
        lat: 37.2,
        lng: 127.2,
        placeName: null,
      }),
    ]);
    expect(resPartner[0]?.anchorId).toBe("z-partner");
    expect(resPartner[0]?.isFromPartner).toBe(true);

    const resPlace = computeLocationSuggestions([
      candidate({ id: "t2", uploaderId: "user-a", takenAt: targetTime }),
      candidate({
        id: "a-no-place",
        uploaderId: "user-b",
        takenAt: anchorTime,
        lat: 37.1,
        lng: 127.1,
        placeName: null,
      }),
      candidate({
        id: "z-with-place",
        uploaderId: "user-b",
        takenAt: anchorTime,
        lat: 37.2,
        lng: 127.2,
        placeName: "성수 카페",
      }),
    ]);
    expect(resPlace[0]?.anchorId).toBe("z-with-place");
  });

  it("시간 범위를 30분 -> 60분 -> 180분으로 넓히면 매칭 범위가 단계적으로 늘어난다", () => {
    const moments = [
      candidate({
        id: "anchor",
        uploaderId: "user-b",
        takenAt: new Date("2026-12-14T05:00:00.000Z"),
        lat: 37.5,
        lng: 127.0,
        placeName: "강릉 바다",
      }),
      candidate({
        id: "diff-20",
        uploaderId: "user-a",
        takenAt: new Date("2026-12-14T05:20:00.000Z"),
      }),
      candidate({
        id: "diff-50",
        uploaderId: "user-a",
        takenAt: new Date("2026-12-14T05:50:00.000Z"),
      }),
      candidate({
        id: "diff-120",
        uploaderId: "user-a",
        takenAt: new Date("2026-12-14T07:00:00.000Z"),
      }),
    ];

    expect(computeLocationSuggestions(moments, 30).map((s) => s.momentId)).toEqual(["diff-20"]);
    expect(computeLocationSuggestions(moments, 60).map((s) => s.momentId)).toEqual([
      "diff-50",
      "diff-20",
    ]);
    expect(computeLocationSuggestions(moments, 180).map((s) => s.momentId)).toEqual([
      "diff-120",
      "diff-50",
      "diff-20",
    ]);
  });
});
