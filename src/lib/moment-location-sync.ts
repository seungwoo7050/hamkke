// 같은 스페이스 안에서 비슷한 시각에 찍은 위치 기록 사진(파트너 또는 본인)으로부터
// 위치가 비어 있는 사진·영상의 권장 위치를 계산하는 순수 매칭 로직.

export const LOCATION_SYNC_WINDOW_OPTIONS = [30, 60, 180] as const;
export type LocationSyncWindowMinutes = (typeof LOCATION_SYNC_WINDOW_OPTIONS)[number];
export const DEFAULT_LOCATION_SYNC_WINDOW_MINUTES: LocationSyncWindowMinutes = 60;

export type LocationSyncCandidate = {
  id: string;
  uploaderId: string;
  takenAt: Date | null;
  lat: number | null;
  lng: number | null;
  placeName: string | null;
  createdAt: Date;
};

export type LocationSuggestion = {
  momentId: string;
  anchorId: string;
  anchorUploaderId: string;
  isFromPartner: boolean;
  diffMinutes: number;
  lat: number;
  lng: number;
  placeName: string | null;
};

/**
 * 촬영 시각(takenAt)은 있지만 위치(lat/lng)가 없는 사진·영상에 대해,
 * windowMinutes 이내에서 가장 가까운 시각의 위치 기록 사진을 매칭한다.
 *
 * - 날짜(takenAt)가 없는 사진은 대상에서도 기준에서도 제외한다(메타데이터 둘 다 없으면 유지).
 * - 이미 위치가 있는 사진은 대상에서 제외한다(날짜가 다르고 위치가 같은 경우는 건드리지 않음).
 * - 같은 날 여러 장소를 이동해도 가장 가까운 시각의 기준 사진만 선택해 오매칭을 막는다.
 * - 시간 차이가 완전히 같으면 파트너 사진 -> 장소명 보유 -> id 순으로 결정적으로 고른다.
 */
export function computeLocationSuggestions(
  moments: readonly LocationSyncCandidate[],
  windowMinutes: number = DEFAULT_LOCATION_SYNC_WINDOW_MINUTES,
): LocationSuggestion[] {
  const maxDiffMs = Math.max(0, windowMinutes) * 60_000;
  const targets: Array<LocationSyncCandidate & { takenAt: Date }> = [];
  const anchors: Array<LocationSyncCandidate & { takenAt: Date; lat: number; lng: number }> = [];

  for (const m of moments) {
    if (!m.takenAt) continue;
    if (m.lat !== null && m.lng !== null) {
      anchors.push(m as LocationSyncCandidate & { takenAt: Date; lat: number; lng: number });
    } else {
      targets.push(m as LocationSyncCandidate & { takenAt: Date });
    }
  }

  if (targets.length === 0 || anchors.length === 0) return [];

  const suggestions: Array<{ targetTakenAt: number; suggestion: LocationSuggestion }> = [];

  for (const target of targets) {
    const targetMs = target.takenAt.getTime();
    let best: (typeof anchors)[number] | null = null;
    let bestDiffMs = Number.POSITIVE_INFINITY;

    for (const anchor of anchors) {
      if (anchor.id === target.id) continue;
      const diffMs = Math.abs(targetMs - anchor.takenAt.getTime());
      if (diffMs > maxDiffMs) continue;

      if (!best) {
        best = anchor;
        bestDiffMs = diffMs;
        continue;
      }

      if (diffMs < bestDiffMs) {
        best = anchor;
        bestDiffMs = diffMs;
        continue;
      }
      if (diffMs > bestDiffMs) continue;

      const anchorIsPartner = anchor.uploaderId !== target.uploaderId;
      const bestIsPartner = best.uploaderId !== target.uploaderId;
      if (anchorIsPartner !== bestIsPartner) {
        if (anchorIsPartner) best = anchor;
        continue;
      }

      const anchorHasPlace = Boolean(anchor.placeName?.trim());
      const bestHasPlace = Boolean(best.placeName?.trim());
      if (anchorHasPlace !== bestHasPlace) {
        if (anchorHasPlace) best = anchor;
        continue;
      }

      if (anchor.id.localeCompare(best.id) < 0) {
        best = anchor;
      }
    }

    if (best) {
      suggestions.push({
        targetTakenAt: targetMs,
        suggestion: {
          momentId: target.id,
          anchorId: best.id,
          anchorUploaderId: best.uploaderId,
          isFromPartner: best.uploaderId !== target.uploaderId,
          diffMinutes: Math.round(bestDiffMs / 60_000),
          lat: best.lat,
          lng: best.lng,
          placeName: best.placeName,
        },
      });
    }
  }

  suggestions.sort((a, b) => {
    if (b.targetTakenAt !== a.targetTakenAt) return b.targetTakenAt - a.targetTakenAt;
    return b.suggestion.momentId.localeCompare(a.suggestion.momentId);
  });

  return suggestions.map((s) => s.suggestion);
}
