import { describe, expect, it } from "vitest";
import {
  DEFAULT_LOCATION_SYNC_WINDOW_MINUTES,
  LOCATION_SYNC_WINDOW_OPTIONS,
  computeLocationSuggestions,
  computeMetadataSuggestions,
  type LocationSyncCandidate,
  type SuggestionCandidateMoment,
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

function metaCandidate(
  overrides: Partial<SuggestionCandidateMoment> & { id: string },
): SuggestionCandidateMoment {
  return {
    uploaderId: "user-a",
    takenAt: new Date("2026-12-14T05:00:00.000Z"),
    takenAtPrecision: "exact",
    lat: null,
    lng: null,
    placeName: null,
    createdAt: new Date("2026-12-14T05:00:00.000Z"),
    metaStatus: "normal",
    metaFlaggedFields: [],
    visualHashes: [],
    ...overrides,
  };
}

describe("computeMetadataSuggestions", () => {
  it("장거리 커플(LDR) 환경에서 공존 증거가 없는 파트너 매칭은 low confidence·coLocationVerified=false로 내리고, 본인 기준을 우선한다", () => {
    const res = computeMetadataSuggestions({
      moments: [
        metaCandidate({
          id: "seoul-missing",
          uploaderId: "user-a",
          takenAt: new Date("2026-12-14T05:10:00.000Z"),
        }),
        metaCandidate({
          id: "la-partner",
          uploaderId: "user-b",
          takenAt: new Date("2026-12-14T05:08:00.000Z"), // 2분 차이이지만 장거리 공존 증거 없음
          lat: 34.0522,
          lng: -118.2437,
          placeName: "LA",
        }),
      ],
    });
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({
      momentId: "seoul-missing",
      reasonCode: "partner_unverified_time",
      confidence: "low",
      coLocationVerified: false,
    });

    // 같은 날 본인 위치 사진이 window 안에 있으면 공존 증거 없는 파트너보다 본인을 우선한다.
    const withSelf = computeMetadataSuggestions({
      moments: [
        metaCandidate({
          id: "seoul-missing",
          uploaderId: "user-a",
          takenAt: new Date("2026-12-14T05:10:00.000Z"),
        }),
        metaCandidate({
          id: "la-partner",
          uploaderId: "user-b",
          takenAt: new Date("2026-12-14T05:08:00.000Z"),
          lat: 34.0522,
          lng: -118.2437,
          placeName: "LA",
        }),
        metaCandidate({
          id: "seoul-self",
          uploaderId: "user-a",
          takenAt: new Date("2026-12-14T05:25:00.000Z"),
          lat: 37.5665,
          lng: 126.978,
          placeName: "서울",
        }),
      ],
    });
    expect(withSelf[0]).toMatchObject({
      momentId: "seoul-missing",
      anchorId: "seoul-self",
      reasonCode: "same_uploader_time",
      confidence: "high",
      coLocationVerified: true,
      suggestedPlaceName: "서울",
    });
  });

  it("MeetupPin 공존 증거가 있는 파트너 사진은 high confidence(partner_colocated_time)로 추천한다", () => {
    const res = computeMetadataSuggestions({
      moments: [
        metaCandidate({
          id: "target",
          uploaderId: "user-a",
          takenAt: new Date("2026-12-14T05:10:00.000Z"),
        }),
        metaCandidate({
          id: "partner",
          uploaderId: "user-b",
          takenAt: new Date("2026-12-14T05:00:00.000Z"),
          lat: 35.6762,
          lng: 139.6503,
          placeName: "도쿄 시부야",
        }),
      ],
      meetupPins: [
        {
          id: "pin-1",
          lat: 35.68,
          lng: 139.65,
          label: "도쿄 만남",
          date: new Date("2026-12-14T00:00:00.000Z"),
        },
      ],
    });
    expect(res[0]).toMatchObject({
      reasonCode: "partner_colocated_time",
      confidence: "high",
      coLocationVerified: true,
      suggestedPlaceName: "도쿄 시부야",
    });
  });

  it("LocationPing 두 지점 사이를 선형 보간해 위치를 추천한다", () => {
    const res = computeMetadataSuggestions({
      moments: [
        metaCandidate({
          id: "no-gps",
          uploaderId: "user-a",
          takenAt: new Date("2026-12-14T05:30:00.000Z"),
        }),
      ],
      pings: [
        {
          userId: "user-a",
          lat: 37.5,
          lng: 127.0,
          accuracy: 20,
          capturedAt: new Date("2026-12-14T05:00:00.000Z"),
        },
        {
          userId: "user-a",
          lat: 37.6,
          lng: 127.1,
          accuracy: 25,
          capturedAt: new Date("2026-12-14T06:00:00.000Z"),
        },
      ],
    });
    expect(res[0]).toMatchObject({
      momentId: "no-gps",
      reasonCode: "location_ping_interpolated",
      confidence: "high",
      suggestedLat: 37.55,
      suggestedLng: 127.05,
    });
  });

  it("dateOnly 촬영일은 분 단위 매칭 대신 같은 날짜의 지배적 공간 클러스터(same_day_cluster)를 추천한다", () => {
    const res = computeMetadataSuggestions({
      timeZone: "Asia/Seoul",
      moments: [
        metaCandidate({
          id: "manual-date",
          takenAt: new Date("2026-12-14T00:00:00.000Z"),
          takenAtPrecision: "dateOnly",
        }),
        metaCandidate({
          id: "cafe-1",
          takenAt: new Date("2026-12-14T03:00:00.000Z"), // KST 12:00 (같은 날)
          lat: 37.5446,
          lng: 127.056,
          placeName: "성수 카페",
        }),
        metaCandidate({
          id: "cafe-2",
          takenAt: new Date("2026-12-14T04:00:00.000Z"), // KST 13:00 (같은 날)
          lat: 37.545,
          lng: 127.0565,
          placeName: "성수동",
        }),
        metaCandidate({
          id: "night-other",
          takenAt: new Date("2026-12-14T11:00:00.000Z"), // KST 20:00
          lat: 37.4979,
          lng: 127.0276,
          placeName: "강남역",
        }),
      ],
    });
    expect(res[0]).toMatchObject({
      momentId: "manual-date",
      reasonCode: "same_day_cluster",
      confidence: "medium",
      suggestedPlaceName: "성수 카페",
      sessionPhotoCount: 2,
    });
  });

  it("위치는 있고 날짜가 비어 있으면 반경 2km 방문 세션(spatial_visit_session) Top-3 후보를 추천한다", () => {
    const res = computeMetadataSuggestions({
      moments: [
        metaCandidate({
          id: "dateless",
          takenAt: null,
          lat: 37.5446,
          lng: 127.056,
          createdAt: new Date("2026-12-20T00:00:00.000Z"),
        }),
        metaCandidate({
          id: "visit-a1",
          takenAt: new Date("2026-12-10T05:00:00.000Z"),
          lat: 37.5447,
          lng: 127.0561,
          placeName: "성수 카페",
        }),
        metaCandidate({
          id: "visit-a2",
          takenAt: new Date("2026-12-10T06:00:00.000Z"),
          lat: 37.5448,
          lng: 127.0562,
          placeName: "성수 카페",
        }),
        metaCandidate({
          id: "visit-b1",
          takenAt: new Date("2026-11-01T05:00:00.000Z"),
          lat: 37.545,
          lng: 127.0565,
          placeName: "성수 카페",
        }),
      ],
    });
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({
      momentId: "dateless",
      reasonCode: "spatial_visit_session",
      confidence: "high",
      sessionPhotoCount: 2,
    });
    expect(res[0]?.dateCandidates).toHaveLength(2);
    expect(res[0]?.dateCandidates?.[0]?.anchorCount).toBe(2);
  });

  it("날짜·위치 모두 없거나 suspect일 때 64-bit dHash 클러스터 투표(visual_match_cluster)로 추천하고 suspect는 기준에서 제외한다", () => {
    const res = computeMetadataSuggestions({
      moments: [
        metaCandidate({
          id: "both-missing",
          takenAt: null,
          lat: null,
          lng: null,
          visualHashes: ["0000000000000000"],
        }),
        metaCandidate({
          id: "suspect-anchor-excluded",
          metaStatus: "suspect",
          takenAt: new Date("2026-01-01T00:00:00.000Z"),
          lat: 40.7128,
          lng: -74.006,
          placeName: "잘못된 뉴욕",
          visualHashes: ["0000000000000000"],
        }),
        metaCandidate({
          id: "good-1",
          takenAt: new Date("2026-12-14T05:00:00.000Z"),
          lat: 37.5512,
          lng: 126.9882,
          placeName: "남산타워",
          visualHashes: ["0000000000000001"], // dist 1
        }),
        metaCandidate({
          id: "good-2",
          takenAt: new Date("2026-12-14T05:05:00.000Z"),
          lat: 37.5514,
          lng: 126.9884,
          placeName: "남산타워",
          visualHashes: ["0000000000000003"], // dist 2
        }),
      ],
    });
    const bothMissing = res.find((s) => s.momentId === "both-missing");
    expect(bothMissing).toMatchObject({
      reasonCode: "visual_match_cluster",
      confidence: "high",
      suggestedPlaceName: "남산타워",
      suggestedLat: 37.5512,
      suggestedLng: 126.9882,
      visualDistance: 1,
    });
    expect(bothMissing?.suggestedTakenAt?.toISOString()).toBe("2026-12-14T05:00:00.000Z");

    // suspect 항목은 자기 자신도 보정 추천 대상이 되며 isOverwrite=true로 표시된다.
    const suspectRec = res.find((s) => s.momentId === "suspect-anchor-excluded");
    expect(suspectRec).toMatchObject({
      reasonCode: "visual_match_cluster",
      isOverwrite: true,
      suggestedPlaceName: "남산타워",
    });
  });
});
