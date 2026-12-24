import { distanceKm, nearSideOf } from "./geo";

export type RoutePoint = { lat: number; lng: number };

const DEFAULT_MIN_STEP_METERS = 20;
const ARC_STEPS = 14;

/**
 * 같은 카페·장소에서 연속 촬영된 20m 이내 중복 좌표를 1개 정점으로 압축해
 * 동선 렌더링 정점 수와 지저분한 지그재그를 줄인다.
 */
export function compressRoutePoints<T extends RoutePoint>(
  points: readonly T[],
  minMeters = DEFAULT_MIN_STEP_METERS,
): T[] {
  if (points.length <= 1) return [...points];
  const minKm = minMeters / 1000;
  const result: T[] = [points[0]!];
  for (let i = 1; i < points.length; i++) {
    const prev = result[result.length - 1]!;
    const curr = points[i]!;
    if (distanceKm(prev, curr) >= minKm) {
      result.push(curr);
    }
  }
  return result;
}

/**
 * 연속 두 지점을 부드러운 2차 베지어 곡선(호)으로 보간한다.
 * 장거리 이동일수록 완만한 아크를 그리며, 근거리도 딱딱한 직선 대신 감성적인 곡선이 된다.
 */
export function buildCurvedRouteSegments(
  points: readonly RoutePoint[],
  steps = ARC_STEPS,
): [number, number][][] {
  const compressed = compressRoutePoints(points);
  if (compressed.length < 2) return [];

  const segments: [number, number][][] = [];
  for (let i = 0; i < compressed.length - 1; i++) {
    const a = compressed[i]!;
    const b = nearSideOf(a, compressed[i + 1]!);
    const dLat = b.lat - a.lat;
    const dLng = b.lng - a.lng;
    const dist = Math.hypot(dLat, dLng);
    if (dist < 1e-6) continue;

    // 진행 방향의 수직 법선으로 거리 대비 약 14% 곡률 부여(번갈아 휘지 않고 일관된 북향/호 방향)
    const sign = i % 2 === 0 ? 1 : -1;
    const offset = dist * 0.14 * sign;
    const ctrlLat = (a.lat + b.lat) / 2 + (-dLng / dist) * offset;
    const ctrlLng = (a.lng + b.lng) / 2 + (dLat / dist) * offset;

    const poly: [number, number][] = [];
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const omt = 1 - t;
      const lat = omt * omt * a.lat + 2 * omt * t * ctrlLat + t * t * b.lat;
      const lng = omt * omt * a.lng + 2 * omt * t * ctrlLng + t * t * b.lng;
      poly.push([lat, lng]);
    }
    segments.push(poly);
  }
  return segments;
}
