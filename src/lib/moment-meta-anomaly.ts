import { distanceKm } from "@/lib/geo";

export type AnomalyCode =
  | "future_taken_at"
  | "implausible_past"
  | "impossible_travel"
  | "timezone_shift_suspect"
  | "batch_outlier";

export type MetadataAnomaly = {
  code: AnomalyCode;
  field: "takenAt" | "location";
  severity: "high" | "medium";
  /** timezone_shift_suspect 시 m.takenAt에 더하면 기준 사진과 맞춰지는 정수 시간 오프셋 */
  suggestedOffsetHours?: number;
  referenceMomentId?: string;
};

export type AnomalyMomentInput = {
  id: string;
  uploaderId: string;
  takenAt: Date | null;
  takenAtPrecision?: "exact" | "dateOnly";
  lat: number | null;
  lng: number | null;
  createdAt: Date;
  metaStatus?: "normal" | "suspect" | "verified";
  metaVerifiedAt?: Date | null;
};

export type AnomalyFlightInput = {
  travelerId: string;
  departureAt: Date;
  arrivalAt: Date;
};

const FUTURE_TOLERANCE_MS = 5 * 60_000;
const DATE_ONLY_FUTURE_TOLERANCE_MS = 24 * 60 * 60_000;
const MIN_PLAUSIBLE_YEAR = 2005;
const FLIGHT_BUFFER_MS = 2 * 60 * 60_000;
const TZ_SHIFT_MAX_DIST_KM = 1;
const TZ_SHIFT_TOLERANCE_MS = 10 * 60_000;
const BATCH_GAP_MS = 2 * 60_000;
const BATCH_MIN_SIZE = 4;
const BATCH_OUTLIER_KM = 200;
const BATCH_OUTLIER_DAYS_MS = 14 * 24 * 60 * 60_000;

function isVerified(m: AnomalyMomentInput): boolean {
  return m.metaStatus === "verified" || m.metaVerifiedAt != null;
}

function medianNumber(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function pushAnomaly(
  map: Map<string, MetadataAnomaly[]>,
  momentId: string,
  anomaly: MetadataAnomaly,
) {
  const list = map.get(momentId);
  if (list) {
    if (list.some((a) => a.code === anomaly.code && a.field === anomaly.field)) return;
    list.push(anomaly);
  } else {
    map.set(momentId, [anomaly]);
  }
}

function hasOverlappingFlight(
  flights: readonly AnomalyFlightInput[],
  uploaderId: string,
  startMs: number,
  endMs: number,
): boolean {
  const lo = Math.min(startMs, endMs);
  const hi = Math.max(startMs, endMs);
  for (const f of flights) {
    if (f.travelerId !== uploaderId) continue;
    const fStart = f.departureAt.getTime() - FLIGHT_BUFFER_MS;
    const fEnd = f.arrivalAt.getTime() + FLIGHT_BUFFER_MS;
    if (fStart <= hi && fEnd >= lo) return true;
  }
  return false;
}

/**
 * 스페이스 내 추억 목록과 항공편 일정을 분석해 오기입·타임존 밀림·이상 이동 등
 * 메타데이터 이상치를 순수 함수로 탐지한다.
 * - 사용자가 이미 확인 완료(verified)한 항목은 이상치 결과에서 제외한다.
 */
export function detectMetadataAnomalies({
  moments,
  flights = [],
}: {
  moments: readonly AnomalyMomentInput[];
  flights?: readonly AnomalyFlightInput[];
}): Map<string, MetadataAnomaly[]> {
  const result = new Map<string, MetadataAnomaly[]>();
  if (moments.length === 0) return result;

  // 1) 단일 항목 검사: future_taken_at, implausible_past
  for (const m of moments) {
    if (isVerified(m) || !m.takenAt) continue;
    const tolerance =
      m.takenAtPrecision === "dateOnly" ? DATE_ONLY_FUTURE_TOLERANCE_MS : FUTURE_TOLERANCE_MS;
    if (m.takenAt.getTime() > m.createdAt.getTime() + tolerance) {
      pushAnomaly(result, m.id, {
        code: "future_taken_at",
        field: "takenAt",
        severity: "high",
      });
    }
    if (m.takenAt.getUTCFullYear() < MIN_PLAUSIBLE_YEAR) {
      pushAnomaly(result, m.id, {
        code: "implausible_past",
        field: "takenAt",
        severity: "high",
      });
    }
  }

  // 2) 업로더별 시간순 이동 속도 검사: impossible_travel
  const byUploaderExact = new Map<string, AnomalyMomentInput[]>();
  for (const m of moments) {
    if (!m.takenAt || m.takenAtPrecision === "dateOnly" || m.lat === null || m.lng === null) {
      continue;
    }
    const group = byUploaderExact.get(m.uploaderId);
    if (group) group.push(m);
    else byUploaderExact.set(m.uploaderId, [m]);
  }

  for (const [uploaderId, group] of byUploaderExact) {
    if (group.length < 2) continue;
    group.sort((a, b) => a.takenAt!.getTime() - b.takenAt!.getTime());
    for (let i = 1; i < group.length; i++) {
      const prev = group[i - 1]!;
      const curr = group[i]!;
      const dtMs = curr.takenAt!.getTime() - prev.takenAt!.getTime();
      const dtHours = dtMs / 3_600_000;
      const dist = distanceKm(
        { lat: prev.lat!, lng: prev.lng! },
        { lat: curr.lat!, lng: curr.lng! },
      );

      const isImpossible =
        (dtHours > 0 && dist / dtHours > 900 && dist > 100) || (dtHours < 1 && dist > 300);
      if (!isImpossible) continue;
      if (
        hasOverlappingFlight(flights, uploaderId, prev.takenAt!.getTime(), curr.takenAt!.getTime())
      ) {
        continue;
      }

      if (!isVerified(curr)) {
        pushAnomaly(result, curr.id, {
          code: "impossible_travel",
          field: "location",
          severity: "high",
          referenceMomentId: prev.id,
        });
      }
      if (!isVerified(prev)) {
        pushAnomaly(result, prev.id, {
          code: "impossible_travel",
          field: "location",
          severity: "high",
          referenceMomentId: curr.id,
        });
      }
    }
  }

  // 3) 같은 장소(<= 1 km)에서 정확히 정수 시간(±1..14h) 어긋난 촬영 시각 검사: timezone_shift_suspect
  const exactLocated = moments.filter(
    (m): m is AnomalyMomentInput & { takenAt: Date; lat: number; lng: number } =>
      Boolean(m.takenAt) && m.takenAtPrecision !== "dateOnly" && m.lat !== null && m.lng !== null,
  );

  for (const target of exactLocated) {
    if (isVerified(target)) continue;
    let bestRef: { id: string; offsetHours: number; absResidual: number } | null = null;

    for (const ref of exactLocated) {
      if (ref.id === target.id) continue;
      if (
        distanceKm({ lat: target.lat, lng: target.lng }, { lat: ref.lat, lng: ref.lng }) >
        TZ_SHIFT_MAX_DIST_KM
      ) {
        continue;
      }
      const diffMs = ref.takenAt.getTime() - target.takenAt.getTime();
      const roundedHours = Math.round(diffMs / 3_600_000);
      if (roundedHours === 0 || Math.abs(roundedHours) > 14) continue;
      const absResidual = Math.abs(diffMs - roundedHours * 3_600_000);
      if (absResidual > TZ_SHIFT_TOLERANCE_MS) continue;

      if (!bestRef || absResidual < bestRef.absResidual) {
        bestRef = { id: ref.id, offsetHours: roundedHours, absResidual };
      }
    }

    if (bestRef) {
      pushAnomaly(result, target.id, {
        code: "timezone_shift_suspect",
        field: "takenAt",
        severity: "medium",
        suggestedOffsetHours: bestRef.offsetHours,
        referenceMomentId: bestRef.id,
      });
    }
  }

  // 4) 동시 업로드 묶음 이상치: batch_outlier
  const byUploaderCreated = new Map<string, AnomalyMomentInput[]>();
  for (const m of moments) {
    const group = byUploaderCreated.get(m.uploaderId);
    if (group) group.push(m);
    else byUploaderCreated.set(m.uploaderId, [m]);
  }

  for (const group of byUploaderCreated.values()) {
    if (group.length < BATCH_MIN_SIZE) continue;
    group.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

    let start = 0;
    while (start < group.length) {
      let end = start + 1;
      while (
        end < group.length &&
        group[end]!.createdAt.getTime() - group[end - 1]!.createdAt.getTime() <= BATCH_GAP_MS
      ) {
        end++;
      }
      const batch = group.slice(start, end);
      start = end;
      if (batch.length < BATCH_MIN_SIZE) continue;

      const located = batch.filter((b) => b.lat !== null && b.lng !== null);
      if (located.length >= 3) {
        const medLat = medianNumber(located.map((b) => b.lat!));
        const medLng = medianNumber(located.map((b) => b.lng!));
        for (const item of located) {
          if (isVerified(item)) continue;
          if (
            distanceKm({ lat: item.lat!, lng: item.lng! }, { lat: medLat, lng: medLng }) >
            BATCH_OUTLIER_KM
          ) {
            pushAnomaly(result, item.id, {
              code: "batch_outlier",
              field: "location",
              severity: "medium",
            });
          }
        }
      }

      const dated = batch.filter((b) => b.takenAt !== null);
      if (dated.length >= 3) {
        const medTime = medianNumber(dated.map((b) => b.takenAt!.getTime()));
        for (const item of dated) {
          if (isVerified(item)) continue;
          if (Math.abs(item.takenAt!.getTime() - medTime) > BATCH_OUTLIER_DAYS_MS) {
            pushAnomaly(result, item.id, {
              code: "batch_outlier",
              field: "takenAt",
              severity: "medium",
            });
          }
        }
      }
    }
  }

  return result;
}

export type AnomalyGroupKey = string;

export type AnomalyGroup<T extends { momentId: string; items: readonly MetadataAnomaly[] }> = {
  key: AnomalyGroupKey;
  code: AnomalyCode;
  field: "takenAt" | "location";
  severity: "high" | "medium";
  suggestedOffsetHours: number | null;
  items: T[];
};

/**
 * 이상치 목록을 (code, suggestedOffsetHours ?? "none") 기준으로 묶고,
 * 심각도(high 우선) -> 항목 수 내림차순 -> 키 오름차순으로 정렬한다.
 */
export function groupMetadataAnomalies<
  T extends { momentId: string; items: readonly MetadataAnomaly[] },
>(anomalies: readonly T[]): AnomalyGroup<T>[] {
  if (anomalies.length === 0) return [];

  const groups = new Map<AnomalyGroupKey, AnomalyGroup<T>>();

  for (const entry of anomalies) {
    const primary = entry.items[0];
    if (!primary) continue;
    const offset =
      entry.items.find((i) => i.suggestedOffsetHours != null)?.suggestedOffsetHours ?? null;
    const key: AnomalyGroupKey = `${primary.code}:${offset ?? "none"}`;

    const existing = groups.get(key);
    if (existing) {
      existing.items.push(entry);
      if (primary.severity === "high") existing.severity = "high";
    } else {
      groups.set(key, {
        key,
        code: primary.code,
        field: primary.field,
        severity: primary.severity,
        suggestedOffsetHours: offset,
        items: [entry],
      });
    }
  }

  return [...groups.values()].sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === "high" ? -1 : 1;
    if (b.items.length !== a.items.length) return b.items.length - a.items.length;
    return a.key.localeCompare(b.key);
  });
}
