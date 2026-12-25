import { distanceKm } from "./geo";

export type MapPointLike = {
  id: string;
  lat: number;
  lng: number;
  placeName: string | null;
  takenAt: Date | string | null;
  createdAt: Date | string;
  uploaderId?: string;
};

export type UserLocationAnchor = {
  myLocation?: { lat: number; lng: number } | null;
  currentUserId?: string | null;
  nearbyRadiusKm?: number;
};

export type TripLikeForSelection = {
  stops: ReadonlyArray<{
    lat: number;
    lng: number;
    moments: ReadonlyArray<{ id: string; uploaderId?: string }>;
  }>;
};

export type MapRegion<T extends MapPointLike = MapPointLike> = {
  id: string;
  label: string | null;
  moments: T[];
  count: number;
  latestAt: number;
  center: [number, number];
  bounds: [[number, number], [number, number]];
  spanMeters: number;
};

export type MapCameraTarget =
  | { kind: "bounds"; bounds: [[number, number], [number, number]]; maxZoom: number }
  | { kind: "point"; center: [number, number]; zoom: number };

export type ClusterTapDecision =
  | { action: "fitBounds"; bounds: [[number, number], [number, number]]; maxZoom: number }
  | { action: "openCarousel" };

export type ViewportBbox = [west: number, south: number, east: number, north: number];

function pointTimeMs(p: Pick<MapPointLike, "takenAt" | "createdAt">): number {
  const ms = new Date(p.takenAt ?? p.createdAt).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function compareNewestFirst(a: MapPointLike, b: MapPointLike): number {
  return pointTimeMs(b) - pointTimeMs(a) || a.id.localeCompare(b.id);
}

function normalizeLng(lng: number): number {
  const n = ((((lng + 180) % 360) + 360) % 360) - 180;
  return n === -180 && lng > 0 ? 180 : n;
}

function pickDominantPlaceName<T extends MapPointLike>(moments: readonly T[]): string | null {
  const counts = new Map<string, number>();
  for (const m of moments) {
    const trimmed = m.placeName?.trim();
    if (!trimmed) continue;
    counts.set(trimmed, (counts.get(trimmed) ?? 0) + 1);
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

/**
 * Group moments strictly by geographic proximity (default 80 km Haversine radius),
 * independent of time gaps, sorted newest-first both within and across regions.
 */
export function groupMomentsIntoRegions<T extends MapPointLike>(
  points: readonly T[],
  opts?: { radiusKm?: number },
): MapRegion<T>[] {
  if (points.length === 0) return [];
  const radiusKm = opts?.radiusKm ?? 80;
  const sorted = [...points].sort(compareNewestFirst);

  type Bucket = {
    moments: T[];
    latSum: number;
    lngSum: number;
    minLat: number;
    maxLat: number;
    minLng: number;
    maxLng: number;
  };

  const buckets: Bucket[] = [];

  for (const p of sorted) {
    let bestBucket: Bucket | null = null;
    let bestDist = Infinity;

    for (const bucket of buckets) {
      const centroid = {
        lat: bucket.latSum / bucket.moments.length,
        lng: bucket.lngSum / bucket.moments.length,
      };
      const dist = distanceKm(centroid, p);
      if (dist <= radiusKm && dist < bestDist) {
        bestDist = dist;
        bestBucket = bucket;
      }
    }

    if (bestBucket) {
      bestBucket.moments.push(p);
      bestBucket.latSum += p.lat;
      bestBucket.lngSum += p.lng;
      if (p.lat < bestBucket.minLat) bestBucket.minLat = p.lat;
      if (p.lat > bestBucket.maxLat) bestBucket.maxLat = p.lat;
      if (p.lng < bestBucket.minLng) bestBucket.minLng = p.lng;
      if (p.lng > bestBucket.maxLng) bestBucket.maxLng = p.lng;
    } else {
      buckets.push({
        moments: [p],
        latSum: p.lat,
        lngSum: p.lng,
        minLat: p.lat,
        maxLat: p.lat,
        minLng: p.lng,
        maxLng: p.lng,
      });
    }
  }

  const regions: MapRegion<T>[] = buckets.map((b) => {
    const count = b.moments.length;
    const latestAt = pointTimeMs(b.moments[0]!);
    const spanMeters =
      distanceKm({ lat: b.minLat, lng: b.minLng }, { lat: b.maxLat, lng: b.maxLng }) * 1000;

    return {
      id: `region-${b.moments[0]!.id}`,
      label: pickDominantPlaceName(b.moments),
      moments: b.moments,
      count,
      latestAt,
      center: [b.latSum / count, b.lngSum / count],
      bounds: [
        [b.minLat, b.minLng],
        [b.maxLat, b.maxLng],
      ],
      spanMeters,
    };
  });

  return regions.sort((a, b) => b.latestAt - a.latestAt || a.id.localeCompare(b.id));
}

export function resolveRegionCameraTarget(
  region: Pick<MapRegion, "center" | "bounds" | "spanMeters" | "count">,
  opts?: { maxZoom?: number; singlePointZoom?: number; tightSpanMeters?: number },
): MapCameraTarget {
  const maxZoom = opts?.maxZoom ?? 13;
  const singlePointZoom = opts?.singlePointZoom ?? 13;
  const tightSpanMeters = opts?.tightSpanMeters ?? 200;

  if (region.count <= 1 || region.spanMeters <= tightSpanMeters) {
    return { kind: "point", center: region.center, zoom: singlePointZoom };
  }
  return { kind: "bounds", bounds: region.bounds, maxZoom };
}

export function resolvePreferredRegion<T extends MapPointLike>(
  regions: readonly MapRegion<T>[],
  anchor?: UserLocationAnchor,
): MapRegion<T> | null {
  if (regions.length === 0) return null;

  const nearbyRadiusKm = anchor?.nearbyRadiusKm ?? 80;
  const myLocation = anchor?.myLocation ?? null;

  if (myLocation) {
    let bestRegion: MapRegion<T> | null = null;
    let bestDist = Infinity;

    for (const region of regions) {
      const dist = distanceKm({ lat: region.center[0], lng: region.center[1] }, myLocation);
      if (dist <= nearbyRadiusKm) {
        if (
          dist < bestDist ||
          (dist === bestDist && bestRegion !== null && region.latestAt > bestRegion.latestAt)
        ) {
          bestDist = dist;
          bestRegion = region;
        }
      }
    }

    if (bestRegion !== null) return bestRegion;
  }

  const currentUserId = anchor?.currentUserId ?? null;
  if (currentUserId) {
    let bestRegion: MapRegion<T> | null = null;
    let bestTime = -Infinity;

    for (const region of regions) {
      let regionUserLatest = -Infinity;
      for (const m of region.moments) {
        if (m.uploaderId !== currentUserId) continue;
        const t = pointTimeMs(m);
        if (t > regionUserLatest) regionUserLatest = t;
      }

      if (regionUserLatest > bestTime) {
        bestTime = regionUserLatest;
        bestRegion = region;
      }
    }

    if (bestRegion !== null) return bestRegion;
  }

  return regions[0]!;
}

export function resolveInitialMapTarget<T extends MapPointLike>(
  regions: readonly MapRegion<T>[],
  fallbackPoints: readonly T[],
  anchor?: UserLocationAnchor,
): MapCameraTarget | null {
  if (regions.length > 0) {
    const preferred = resolvePreferredRegion(regions, anchor) ?? regions[0]!;
    return resolveRegionCameraTarget(preferred, { maxZoom: 13 });
  }
  if (fallbackPoints.length > 0) {
    return {
      kind: "point",
      center: [fallbackPoints[0]!.lat, fallbackPoints[0]!.lng],
      zoom: 13,
    };
  }
  return null;
}

export function resolveDefaultTripIndex(
  trips: readonly TripLikeForSelection[],
  opts?: {
    preferredRegion?: Pick<MapRegion, "moments"> | null;
    myLocation?: { lat: number; lng: number } | null;
    currentUserId?: string | null;
    nearbyRadiusKm?: number;
  },
): number {
  if (trips.length === 0) return 0;

  const preferredMoments = opts?.preferredRegion?.moments;
  if (preferredMoments && preferredMoments.length > 0) {
    const idSet = new Set(preferredMoments.map((m) => m.id));
    for (let i = trips.length - 1; i >= 0; i -= 1) {
      const trip = trips[i]!;
      if (trip.stops.some((stop) => stop.moments.some((m) => idSet.has(m.id)))) {
        return i;
      }
    }
  }

  const myLocation = opts?.myLocation ?? null;
  if (myLocation) {
    const nearbyRadiusKm = opts?.nearbyRadiusKm ?? 80;
    for (let i = trips.length - 1; i >= 0; i -= 1) {
      const trip = trips[i]!;
      if (
        trip.stops.some(
          (stop) => distanceKm({ lat: stop.lat, lng: stop.lng }, myLocation) <= nearbyRadiusKm,
        )
      ) {
        return i;
      }
    }
  }

  const currentUserId = opts?.currentUserId ?? null;
  if (currentUserId) {
    for (let i = trips.length - 1; i >= 0; i -= 1) {
      const trip = trips[i]!;
      if (trip.stops.some((stop) => stop.moments.some((m) => m.uploaderId === currentUserId))) {
        return i;
      }
    }
  }

  return trips.length - 1;
}

export function resolveFitAllCameraTarget<T extends MapPointLike>(
  points: readonly T[],
  opts?: { maxZoom?: number; singlePointZoom?: number },
): MapCameraTarget | null {
  if (points.length === 0) return null;
  if (points.length === 1) {
    return {
      kind: "point",
      center: [points[0]!.lat, points[0]!.lng],
      zoom: opts?.singlePointZoom ?? 13,
    };
  }

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;

  for (const p of points) {
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lng < minLng) minLng = p.lng;
    if (p.lng > maxLng) maxLng = p.lng;
  }

  return {
    kind: "bounds",
    bounds: [
      [minLat, minLng],
      [maxLat, maxLng],
    ],
    maxZoom: opts?.maxZoom ?? 15,
  };
}

export function resolveClusterTapDecision(opts: {
  leafCoords: ReadonlyArray<[number, number]>;
  currentZoom: number;
  maxZoom?: number;
  coLocatedThresholdMeters?: number;
}): ClusterTapDecision {
  const { leafCoords, currentZoom } = opts;
  const maxZoom = opts.maxZoom ?? 16;
  const coLocatedThresholdMeters = opts.coLocatedThresholdMeters ?? 150;

  if (leafCoords.length === 0) {
    return { action: "openCarousel" };
  }

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;

  for (const [lat, lng] of leafCoords) {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
  }

  const spanMeters = distanceKm({ lat: minLat, lng: minLng }, { lat: maxLat, lng: maxLng }) * 1000;

  if (currentZoom < maxZoom && spanMeters > coLocatedThresholdMeters) {
    return {
      action: "fitBounds",
      bounds: [
        [minLat, minLng],
        [maxLat, maxLng],
      ],
      maxZoom,
    };
  }

  return { action: "openCarousel" };
}

export function filterMomentsInViewport<T extends MapPointLike>(
  points: readonly T[],
  bbox: ViewportBbox | null,
): T[] {
  if (bbox === null) {
    return [...points].sort(compareNewestFirst);
  }

  const [west, south, east, north] = bbox;
  const fullWorldLng = east - west >= 360;
  const normWest = normalizeLng(west);
  const normEast = normalizeLng(east);

  return points
    .filter((p) => {
      if (p.lat < south || p.lat > north) return false;
      if (fullWorldLng) return true;
      const normLng = normalizeLng(p.lng);
      if (normWest <= normEast) {
        return normLng >= normWest && normLng <= normEast;
      }
      return normLng >= normWest || normLng <= normEast;
    })
    .sort(compareNewestFirst);
}

export function extractTogetherMomentIds(
  trips: ReadonlyArray<{
    stops: ReadonlyArray<{ isTogether: boolean; moments: ReadonlyArray<{ id: string }> }>;
  }>,
): Set<string> {
  const ids = new Set<string>();
  for (const trip of trips) {
    for (const stop of trip.stops) {
      if (!stop.isTogether) continue;
      for (const m of stop.moments) {
        ids.add(m.id);
      }
    }
  }
  return ids;
}
