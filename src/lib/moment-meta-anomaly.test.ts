import { describe, expect, it } from "vitest";
import {
  detectMetadataAnomalies,
  groupMetadataAnomalies,
  type AnomalyMomentInput,
  type MetadataAnomaly,
} from "./moment-meta-anomaly";

function makeMoment(overrides: Partial<AnomalyMomentInput> & { id: string }): AnomalyMomentInput {
  return {
    uploaderId: "user-a",
    takenAt: new Date("2026-08-10T05:00:00.000Z"),
    takenAtPrecision: "exact",
    lat: 37.5665,
    lng: 126.978,
    createdAt: new Date("2026-08-10T06:00:00.000Z"),
    metaStatus: "normal",
    metaVerifiedAt: null,
    ...overrides,
  };
}

describe("detectMetadataAnomalies", () => {
  it("future_taken_at과 implausible_past를 탐지한다", () => {
    const res = detectMetadataAnomalies({
      moments: [
        makeMoment({
          id: "future",
          takenAt: new Date("2026-08-10T06:10:00.000Z"), // createdAt + 10m
          createdAt: new Date("2026-08-10T06:00:00.000Z"),
        }),
        makeMoment({
          id: "past",
          takenAt: new Date("1999-01-01T00:00:00.000Z"),
        }),
        makeMoment({
          id: "date-only-same-day",
          takenAt: new Date("2026-08-10T12:00:00.000Z"),
          takenAtPrecision: "dateOnly",
          createdAt: new Date("2026-08-10T01:00:00.000Z"),
        }),
      ],
    });

    expect(res.get("future")).toEqual([
      { code: "future_taken_at", field: "takenAt", severity: "high" },
    ]);
    expect(res.get("past")).toEqual([
      { code: "implausible_past", field: "takenAt", severity: "high" },
    ]);
    expect(res.has("date-only-same-day")).toBe(false);
  });

  it("impossible_travel을 탐지하되 Flight가 겹치거나 dateOnly면 면제한다", () => {
    const seoul = { lat: 37.5665, lng: 126.978 };
    const tokyo = { lat: 35.6762, lng: 139.6503 }; // ~1,150 km

    const flagged = detectMetadataAnomalies({
      moments: [
        makeMoment({
          id: "m-seoul",
          ...seoul,
          takenAt: new Date("2026-08-10T03:00:00.000Z"),
        }),
        makeMoment({
          id: "m-tokyo",
          ...tokyo,
          takenAt: new Date("2026-08-10T03:40:00.000Z"), // 40분 만에 1,150km
        }),
      ],
    });
    expect(flagged.get("m-seoul")?.some((a) => a.code === "impossible_travel")).toBe(true);
    expect(flagged.get("m-tokyo")?.some((a) => a.code === "impossible_travel")).toBe(true);

    // 항공편이 겹치면 면제된다.
    const withFlight = detectMetadataAnomalies({
      moments: [
        makeMoment({
          id: "m-seoul",
          ...seoul,
          takenAt: new Date("2026-08-10T02:00:00.000Z"),
        }),
        makeMoment({
          id: "m-tokyo",
          ...tokyo,
          takenAt: new Date("2026-08-10T05:00:00.000Z"),
        }),
      ],
      flights: [
        {
          travelerId: "user-a",
          departureAt: new Date("2026-08-10T02:30:00.000Z"),
          arrivalAt: new Date("2026-08-10T04:45:00.000Z"),
        },
      ],
    });
    expect(withFlight.get("m-seoul")?.some((a) => a.code === "impossible_travel")).toBeFalsy();

    // dateOnly는 정확한 시각이 없으므로 impossible_travel을 발생시키지 않는다.
    const dateOnlyRes = detectMetadataAnomalies({
      moments: [
        makeMoment({
          id: "d1",
          ...seoul,
          takenAtPrecision: "dateOnly",
          takenAt: new Date("2026-08-10T00:00:00.000Z"),
        }),
        makeMoment({
          id: "d2",
          ...tokyo,
          takenAtPrecision: "dateOnly",
          takenAt: new Date("2026-08-10T00:00:00.000Z"),
        }),
      ],
    });
    expect(dateOnlyRes.size).toBe(0);
  });

  it("같은 장소에서 정확히 정수 시간 차이가 나는 timezone_shift_suspect를 탐지한다", () => {
    const res = detectMetadataAnomalies({
      moments: [
        makeMoment({
          id: "shifted",
          uploaderId: "user-a",
          lat: 37.5446,
          lng: 127.056,
          takenAt: new Date("2026-08-10T14:00:00.000Z"), // 9시간 늦게 잘못 기록됨
          createdAt: new Date("2026-08-10T15:00:00.000Z"),
        }),
        makeMoment({
          id: "partner-ref",
          uploaderId: "user-b",
          lat: 37.5448,
          lng: 127.0562,
          takenAt: new Date("2026-08-10T05:02:00.000Z"),
          metaStatus: "verified",
          metaVerifiedAt: new Date("2026-08-10T06:00:00.000Z"),
        }),
      ],
    });

    expect(res.get("shifted")).toEqual([
      {
        code: "timezone_shift_suspect",
        field: "takenAt",
        severity: "medium",
        suggestedOffsetHours: -9,
        referenceMomentId: "partner-ref",
      },
    ]);
    // verified 항목은 이상치 결과에서 제외된다.
    expect(res.has("partner-ref")).toBe(false);
  });

  it("4장 이상 동시 업로드 묶음에서 위치·날짜가 크게 튄 batch_outlier를 탐지한다", () => {
    const baseCreated = new Date("2026-08-10T10:00:00.000Z").getTime();
    const res = detectMetadataAnomalies({
      moments: [
        makeMoment({
          id: "b1",
          createdAt: new Date(baseCreated),
          takenAt: new Date("2026-08-01T05:00:00.000Z"),
          lat: 37.56,
          lng: 126.97,
        }),
        makeMoment({
          id: "b2",
          createdAt: new Date(baseCreated + 20_000),
          takenAt: new Date("2026-08-01T05:10:00.000Z"),
          lat: 37.57,
          lng: 126.98,
        }),
        makeMoment({
          id: "b3",
          createdAt: new Date(baseCreated + 40_000),
          takenAt: new Date("2026-08-01T05:20:00.000Z"),
          lat: 37.55,
          lng: 126.99,
        }),
        makeMoment({
          id: "outlier",
          createdAt: new Date(baseCreated + 60_000),
          takenAt: new Date("2025-01-01T05:20:00.000Z"), // > 14일 차이
          lat: 35.17, // 부산 (> 200km)
          lng: 129.07,
        }),
      ],
    });

    const outlierAnomalies = res.get("outlier") ?? [];
    expect(outlierAnomalies.some((a) => a.code === "batch_outlier" && a.field === "location")).toBe(
      true,
    );
    expect(outlierAnomalies.some((a) => a.code === "batch_outlier" && a.field === "takenAt")).toBe(
      true,
    );
    expect(res.has("b1")).toBe(false);
  });

  it("metaStatus === verified 또는 metaVerifiedAt이 있으면 모든 이상치 검사를 건너뛴다", () => {
    const res = detectMetadataAnomalies({
      moments: [
        makeMoment({
          id: "verified-item",
          takenAt: new Date("1998-01-01T00:00:00.000Z"),
          metaStatus: "verified",
          metaVerifiedAt: new Date("2026-08-10T06:00:00.000Z"),
        }),
      ],
    });
    expect(res.size).toBe(0);
  });
});

describe("groupMetadataAnomalies", () => {
  it("빈 입력이면 빈 배열을 반환한다", () => {
    expect(groupMetadataAnomalies([])).toEqual([]);
  });

  it("(code, suggestedOffsetHours ?? none)별로 묶고 시차 오프셋(+9 vs -9)을 분리하며 심각도·개수순 정렬한다", () => {
    const mk = (id: string, anomaly: MetadataAnomaly) => ({
      momentId: id,
      items: [anomaly] as const,
    });

    const grouped = groupMetadataAnomalies([
      mk("tz1", {
        code: "timezone_shift_suspect",
        field: "takenAt",
        severity: "medium",
        suggestedOffsetHours: -9,
      }),
      mk("tz2", {
        code: "timezone_shift_suspect",
        field: "takenAt",
        severity: "medium",
        suggestedOffsetHours: -9,
      }),
      mk("tz3", {
        code: "timezone_shift_suspect",
        field: "takenAt",
        severity: "medium",
        suggestedOffsetHours: 9,
      }),
      mk("fut1", {
        code: "future_taken_at",
        field: "takenAt",
        severity: "high",
      }),
    ]);

    expect(grouped.map((g) => g.key)).toEqual([
      "future_taken_at:none",
      "timezone_shift_suspect:-9",
      "timezone_shift_suspect:9",
    ]);
    expect(grouped[0]!.items.map((i) => i.momentId)).toEqual(["fut1"]);
    expect(grouped[1]!.items.map((i) => i.momentId)).toEqual(["tz1", "tz2"]);
    expect(grouped[1]!.suggestedOffsetHours).toBe(-9);
    expect(grouped[2]!.suggestedOffsetHours).toBe(9);
  });
});
