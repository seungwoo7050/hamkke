import { greatCirclePath } from "./flight";
import { distanceKm, nearSideOf } from "./geo";

export type TransportMode = "flight" | "transit" | "walk";
export type SkyMood = "day" | "dusk" | "night";

export type RewindMomentInput = {
  id: string;
  lat: number;
  lng: number;
  takenAt: Date | string | null;
  takenAtPrecision?: "exact" | "dateOnly";
  createdAt: Date | string;
  placeName: string | null;
  uploaderId: string;
  mediaKind: "image" | "video";
  mediaUrl: string;
  thumbUrl?: string | null;
  width?: number | null;
  height?: number | null;
  caption: string | null;
};

export type TripStop = {
  id: string;
  lat: number;
  lng: number;
  placeName: string | null;
  startAt: number; // epoch ms
  endAt: number; // epoch ms
  skyMood: SkyMood; // day: 07-17, dusk: 05-07 or 17-20, night: 20-05 (local hour)
  isTogether: boolean; // true if >= 2 distinct uploaderIds in this stop
  coverMoment: RewindMomentInput;
  moments: RewindMomentInput[];
};

export type TripLeg = {
  fromStopId: string;
  toStopId: string;
  distanceKm: number;
  mode: TransportMode; // >= 500km: "flight", 30..500km: "transit", < 30km: "walk"
  bearingDeg: number; // 0 = north, clockwise
  path: [number, number][]; // flight: greatCirclePath(from, to, 64), transit/walk: curved arc (24 pts)
};

export type TravelTrip = {
  id: string;
  title: string | null; // primary placeName if available
  startAt: number;
  endAt: number;
  totalDistanceKm: number;
  momentCount: number;
  stops: TripStop[];
  legs: TripLeg[];
};

const TRIP_GAP_MS = 48 * 60 * 60 * 1000;
const TRIP_JUMP_KM = 100;
const STOP_RADIUS_KM = 0.3;
const STOP_GAP_MS = 2 * 60 * 60 * 1000;
const CURVED_ARC_POINTS = 24;

type LatLng = { lat: number; lng: number };

function momentTimeMs(m: RewindMomentInput): number {
  return new Date(m.takenAt ?? m.createdAt).getTime();
}

export function skyMoodForHour(hour: number): SkyMood {
  const h = ((Math.floor(hour) % 24) + 24) % 24;
  if (h >= 7 && h < 17) return "day";
  if ((h >= 5 && h < 7) || (h >= 17 && h < 20)) return "dusk";
  return "night";
}

export function skyMoodForTime(epochMs: number): SkyMood {
  return skyMoodForHour(new Date(epochMs).getHours());
}

export function classifyTransportMode(km: number): TransportMode {
  if (km >= 500) return "flight";
  if (km >= 30) return "transit";
  return "walk";
}

/**
 * 구면 전방 방위각(0° = 정북, 시계 방향 0..360)을 반환한다.
 * 동일 좌표이거나 거리가 극히 작으면 0을 반환한다.
 */
export function computeBearingDeg(from: LatLng, to: LatLng): number {
  const dLat = to.lat - from.lat;
  const dLng = to.lng - from.lng;
  if (Math.hypot(dLat, dLng) < 1e-6) return 0;

  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const φ1 = toRad(from.lat);
  const φ2 = toRad(to.lat);
  const Δλ = toRad(to.lng - from.lng);

  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  if (Math.abs(x) < 1e-12 && Math.abs(y) < 1e-12) return 0;

  const deg = (Math.atan2(y, x) * 180) / Math.PI;
  return ((deg % 360) + 360) % 360;
}

export function buildLegPath(
  from: LatLng,
  to: LatLng,
  mode: TransportMode,
  km: number,
): [number, number][] {
  if (mode === "flight") {
    return greatCirclePath(from, to, 64);
  }

  const dest = nearSideOf(from, to);
  const dLat = dest.lat - from.lat;
  const dLng = dest.lng - from.lng;
  const dist = Math.hypot(dLat, dLng);

  const offset = km < 0.05 || dist < 1e-6 ? 0 : dist * 0.14;
  const ctrlLat = (from.lat + dest.lat) / 2 + (dist < 1e-6 ? 0 : (-dLng / dist) * offset);
  const ctrlLng = (from.lng + dest.lng) / 2 + (dist < 1e-6 ? 0 : (dLat / dist) * offset);

  const points: [number, number][] = [];
  const steps = CURVED_ARC_POINTS - 1;
  for (let i = 0; i < CURVED_ARC_POINTS; i++) {
    const t = i / steps;
    const omt = 1 - t;
    const lat = omt * omt * from.lat + 2 * omt * t * ctrlLat + t * t * dest.lat;
    const lng = omt * omt * from.lng + 2 * omt * t * ctrlLng + t * t * dest.lng;
    points.push([lat, lng]);
  }
  return points;
}

function finalizeStop(stopIndex: number, moments: RewindMomentInput[]): TripStop {
  let latSum = 0;
  let lngSum = 0;
  let placeName: string | null = null;
  const uploaders = new Set<string>();

  for (const m of moments) {
    latSum += m.lat;
    lngSum += m.lng;
    uploaders.add(m.uploaderId);
    if (!placeName && m.placeName && m.placeName.trim().length > 0) {
      placeName = m.placeName.trim();
    }
  }

  const startAt = momentTimeMs(moments[0]!);
  const endAt = momentTimeMs(moments[moments.length - 1]!);
  const coverMoment =
    moments.find((m) => Boolean(m.thumbUrl) || m.mediaKind === "image") ?? moments[0]!;

  return {
    id: `stop-${stopIndex}-${moments[0]!.id}`,
    lat: latSum / moments.length,
    lng: lngSum / moments.length,
    placeName,
    startAt,
    endAt,
    skyMood: skyMoodForTime(startAt),
    isTogether: uploaders.size >= 2,
    coverMoment,
    moments,
  };
}

function pickTripTitle(stops: readonly TripStop[]): string | null {
  const counts = new Map<string, number>();
  for (const s of stops) {
    if (!s.placeName) continue;
    counts.set(s.placeName, (counts.get(s.placeName) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestCount = 0;
  for (const [name, count] of counts) {
    if (count > bestCount) {
      best = name;
      bestCount = count;
    }
  }
  return best;
}

export function segmentTravelTrips(moments: readonly RewindMomentInput[]): TravelTrip[] {
  if (moments.length === 0) return [];

  const sorted = [...moments].sort((a, b) => {
    const dt = momentTimeMs(a) - momentTimeMs(b);
    if (dt !== 0) return dt;
    return a.id.localeCompare(b.id);
  });

  // 1. 48시간 이상 공백 또는 100km 이상 점프로 여정 분할
  const rawTrips: RewindMomentInput[][] = [[sorted[0]!]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!;
    const curr = sorted[i]!;
    const timeDelta = momentTimeMs(curr) - momentTimeMs(prev);
    const jumpKm = distanceKm(prev, curr);
    if (timeDelta >= TRIP_GAP_MS || jumpKm >= TRIP_JUMP_KM) {
      rawTrips.push([curr]);
    } else {
      rawTrips[rawTrips.length - 1]!.push(curr);
    }
  }

  // 2. 여정별 스팟 병합(중심좌표 300m 이내 && 2시간 이내) 및 구간(Leg) 생성
  return rawTrips.map((tripMoments, tripIdx) => {
    const stopBuckets: RewindMomentInput[][] = [[tripMoments[0]!]];
    let latSum = tripMoments[0]!.lat;
    let lngSum = tripMoments[0]!.lng;
    let stopEndAt = momentTimeMs(tripMoments[0]!);

    for (let i = 1; i < tripMoments.length; i++) {
      const curr = tripMoments[i]!;
      const currTime = momentTimeMs(curr);
      const bucket = stopBuckets[stopBuckets.length - 1]!;
      const centroid = { lat: latSum / bucket.length, lng: lngSum / bucket.length };

      if (distanceKm(centroid, curr) <= STOP_RADIUS_KM && currTime - stopEndAt <= STOP_GAP_MS) {
        bucket.push(curr);
        latSum += curr.lat;
        lngSum += curr.lng;
        stopEndAt = currTime;
      } else {
        stopBuckets.push([curr]);
        latSum = curr.lat;
        lngSum = curr.lng;
        stopEndAt = currTime;
      }
    }

    const stops = stopBuckets.map((bucket, stopIdx) => finalizeStop(stopIdx, bucket));
    const legs: TripLeg[] = [];
    let totalDistanceKm = 0;

    for (let i = 0; i < stops.length - 1; i++) {
      const from = stops[i]!;
      const to = stops[i + 1]!;
      const km = distanceKm(from, to);
      const mode = classifyTransportMode(km);
      const bearingDeg = computeBearingDeg(from, to);
      const path = buildLegPath(from, to, mode, km);
      totalDistanceKm += km;
      legs.push({
        fromStopId: from.id,
        toStopId: to.id,
        distanceKm: km,
        mode,
        bearingDeg,
        path,
      });
    }

    return {
      id: `trip-${tripIdx}-${stops[0]!.id}`,
      title: pickTripTitle(stops),
      startAt: stops[0]!.startAt,
      endAt: stops[stops.length - 1]!.endAt,
      totalDistanceKm,
      momentCount: tripMoments.length,
      stops,
      legs,
    };
  });
}

export function interpolatePathAt(
  path: readonly [number, number][],
  progress: number,
): {
  latLng: [number, number];
  partialPath: [number, number][];
  bearingDeg: number;
} {
  if (path.length === 0) {
    return { latLng: [0, 0], partialPath: [], bearingDeg: 0 };
  }
  if (path.length === 1) {
    return { latLng: path[0]!, partialPath: [path[0]!], bearingDeg: 0 };
  }

  const clamped = Math.min(1, Math.max(0, progress));
  if (clamped <= 0) {
    const first = path[0]!;
    const second = path[1]!;
    return {
      latLng: first,
      partialPath: [first],
      bearingDeg: computeBearingDeg(
        { lat: first[0], lng: first[1] },
        { lat: second[0], lng: second[1] },
      ),
    };
  }
  if (clamped >= 1) {
    const prev = path[path.length - 2]!;
    const last = path[path.length - 1]!;
    return {
      latLng: last,
      partialPath: [...path],
      bearingDeg: computeBearingDeg({ lat: prev[0], lng: prev[1] }, { lat: last[0], lng: last[1] }),
    };
  }

  const totalSegments = path.length - 1;
  const scaled = clamped * totalSegments;
  const segIndex = Math.min(totalSegments - 1, Math.floor(scaled));
  const localT = scaled - segIndex;

  const a = path[segIndex]!;
  const b = path[segIndex + 1]!;
  const lat = a[0] + (b[0] - a[0]) * localT;
  const lng = a[1] + (b[1] - a[1]) * localT;
  const latLng: [number, number] = [lat, lng];

  const partialPath = path.slice(0, segIndex + 1);
  partialPath.push(latLng);

  const bearingDeg = computeBearingDeg({ lat: a[0], lng: a[1] }, { lat: b[0], lng: b[1] });
  return { latLng, partialPath, bearingDeg };
}

export type MomentTripStopMatch = {
  tripIndex: number;
  stopIndex: number;
};

/**
 * 여정 목록에서 각 momentId가 속한 (tripIndex, stopIndex)를 O(1) 조회할 수 있는 맵을 만든다.
 */
export function buildMomentToTripStopMap(
  trips: readonly TravelTrip[],
): Map<string, MomentTripStopMatch> {
  const map = new Map<string, MomentTripStopMatch>();
  for (let tripIndex = 0; tripIndex < trips.length; tripIndex++) {
    const trip = trips[tripIndex]!;
    for (let stopIndex = 0; stopIndex < trip.stops.length; stopIndex++) {
      const stop = trip.stops[stopIndex]!;
      for (const m of stop.moments) {
        map.set(m.id, { tripIndex, stopIndex });
      }
    }
  }
  return map;
}

/**
 * 필터 변경 등으로 여정/스팟 수가 줄어들 때 인덱스를 안전한 범위로 클램프한다.
 */
export function clampRewindIndices(
  trips: readonly TravelTrip[],
  tripIndex: number,
  stopIndex = 0,
): { tripIndex: number; stopIndex: number } {
  if (trips.length === 0) return { tripIndex: 0, stopIndex: 0 };
  const rawTripIdx = Number.isFinite(tripIndex) ? Math.trunc(tripIndex) : 0;
  const safeTripIdx = Math.max(0, Math.min(trips.length - 1, rawTripIdx));
  const stopsCount = trips[safeTripIdx]?.stops.length ?? 0;
  const rawStopIdx = Number.isFinite(stopIndex) ? Math.trunc(stopIndex) : 0;
  const safeStopIdx = stopsCount === 0 ? 0 : Math.max(0, Math.min(stopsCount - 1, rawStopIdx));
  return { tripIndex: safeTripIdx, stopIndex: safeStopIdx };
}

export function formatDwellDurationMinutes(startAt: number, endAt: number): number {
  return Math.max(0, Math.round((endAt - startAt) / 60_000));
}

/**
 * 스팟 내 여러 사진·영상 중 대표 하이라이트(기본 5장)를 시간순으로 샘플링한다.
 * 첫/끝 컷을 고정하고 영상 컷을 우선 포함하며, 두 사람이 함께 찍은 경우 업로더가 번갈아 나오도록 고른다.
 */
export function selectStopHighlights(
  moments: readonly RewindMomentInput[],
  maxCount = 5,
): RewindMomentInput[] {
  if (maxCount <= 0 || moments.length === 0) return [];
  if (moments.length <= maxCount) return [...moments];
  if (maxCount === 1) return [moments[0]!];

  const picked = new Set<number>([0, moments.length - 1]);
  const mid = (moments.length - 1) / 2;

  // 1. 영상 컷이 아직 포함되지 않았으면 중앙에 가장 가까운 영상 컷을 우선 포함한다.
  if (picked.size < maxCount) {
    const hasVideo = [...picked].some((idx) => moments[idx]?.mediaKind === "video");
    if (!hasVideo) {
      let bestVideoIdx = -1;
      let bestDist = Infinity;
      for (let i = 0; i < moments.length; i++) {
        if (picked.has(i) || moments[i]?.mediaKind !== "video") continue;
        const d = Math.abs(i - mid);
        if (d < bestDist) {
          bestDist = d;
          bestVideoIdx = i;
        }
      }
      if (bestVideoIdx >= 0) {
        picked.add(bestVideoIdx);
      }
    }
  }

  // 2. 남은 슬롯을 균등 간격으로 채우되, 두 업로더가 있으면 직전 업로더와 교차되도록 우선 선택한다.
  const hasMultipleUploaders = new Set(moments.map((m) => m.uploaderId)).size >= 2;
  const need = maxCount - picked.size;

  if (need > 0) {
    const radius = Math.max(1, Math.floor((moments.length - 1) / (need + 1)));

    for (let k = 1; k <= need; k++) {
      const target = Math.round((k * (moments.length - 1)) / (need + 1));

      let prevPickedIdx = -1;
      for (const idx of picked) {
        if (idx < target && idx > prevPickedIdx) {
          prevPickedIdx = idx;
        }
      }
      const prevUploader = prevPickedIdx >= 0 ? moments[prevPickedIdx]?.uploaderId : undefined;

      let chosen = -1;
      if (hasMultipleUploaders && prevUploader) {
        for (let offset = 0; offset <= radius; offset++) {
          const candidates = offset === 0 ? [target] : [target + offset, target - offset];
          for (const c of candidates) {
            if (c < 0 || c >= moments.length || picked.has(c)) continue;
            if (moments[c]?.uploaderId !== prevUploader) {
              chosen = c;
              break;
            }
          }
          if (chosen >= 0) break;
        }
      }

      if (chosen < 0) {
        for (let offset = 0; offset < moments.length; offset++) {
          const candidates = offset === 0 ? [target] : [target + offset, target - offset];
          for (const c of candidates) {
            if (c >= 0 && c < moments.length && !picked.has(c)) {
              chosen = c;
              break;
            }
          }
          if (chosen >= 0) break;
        }
      }

      if (chosen >= 0) {
        picked.add(chosen);
      }
    }
  }

  return [...picked].sort((a, b) => a - b).map((idx) => moments[idx]!);
}
