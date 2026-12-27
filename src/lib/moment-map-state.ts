import {
  buildMomentToTripStopMap,
  segmentTravelTrips,
  type MomentTripStopMatch,
  type RewindMomentInput,
} from "./travel-rewind";

export type MapRewindPhase = "idle" | "traveling" | "dwelling" | "recap";

/**
 * 활성 캐러셀 상태를 현재 필터링된 포인트 맵과 동기화한다.
 * 초기 마운트 시(carouselState === null && focusPoint === null)에는 자동으로 미리보기를 열지 않고 null을 반환한다.
 */
export function resolveActiveCarousel<T extends { id: string }>(
  carouselState: { items: T[]; index: number } | null,
  pointById: ReadonlyMap<string, T>,
  focusPoint: T | null,
): { items: T[]; index: number } | null {
  if (carouselState) {
    const validItems: T[] = [];
    for (const item of carouselState.items) {
      const fresh = pointById.get(item.id);
      if (fresh) validItems.push(fresh);
    }
    if (validItems.length === 0) return null;
    const clampedIndex = Math.max(0, Math.min(carouselState.index, validItems.length - 1));
    return { items: validItems, index: clampedIndex };
  }

  if (focusPoint) {
    return { items: [focusPoint], index: 0 };
  }

  return null;
}

/**
 * 인라인 대기(idle) 상태에서는 스페이스바가 페이지 스크롤을 가로채지 않도록 한다.
 * 전체화면이거나 리와인드가 이미 활성화된 경우에만 스페이스바를 재생/일시정지 단축키로 처리한다.
 */
export function shouldHandleMapSpaceShortcut(opts: {
  expanded: boolean;
  rewindPhase: MapRewindPhase;
}): boolean {
  return opts.expanded || opts.rewindPhase !== "idle";
}

/**
 * 리와인드가 활성화된 동안에는 일반 지도 핀·정적 동선 폴리라인을 숨겨 시각적/클릭 충돌을 막는다.
 */
export function shouldRenderStaticMapLayers(rewindPhase: MapRewindPhase): boolean {
  return rewindPhase === "idle";
}

/**
 * 클러스터 핀이 현재 열린 캐러셀에 해당하는지 판별한다.
 */
export function isClusterPinSelected(opts: {
  clusterId: number;
  selectedClusterId: number | null;
  selectedMomentId: string | null;
  getLeafMomentIds: () => string[];
}): boolean {
  if (opts.selectedClusterId !== null && opts.clusterId === opts.selectedClusterId) {
    return true;
  }
  if (opts.selectedMomentId === null) {
    return false;
  }
  return opts.getLeafMomentIds().includes(opts.selectedMomentId);
}

/**
 * 전체화면 전환으로 MapContainer가 재마운트될 때 이미 활성화된 focusPoint를
 * 다시 flyTo하지 않도록 초기 lastFocusIdRef 값을 계산한다.
 */
export function resolveInitialFocusId(
  initialCamera: { center: [number, number]; zoom: number } | null,
  focusPoint: { id: string } | null,
): string | null {
  return initialCamera && focusPoint ? focusPoint.id : null;
}

/**
 * 전체화면 전환으로 RewindImperativeLayer가 재마운트될 때, 일시정지 상태로 머무르는 중이라면
 * 복원된 savedCamera를 유지해 사용자의 팬/줌 위치를 덮어쓰지 않는다.
 */
export function shouldPreservePausedDwellingCamera(opts: {
  preserveInitialCamera: boolean;
  phase: MapRewindPhase;
  isPlaying: boolean;
}): boolean {
  return opts.preserveInitialCamera && opts.phase === "dwelling" && !opts.isPlaying;
}

/**
 * 인라인 모드에서는 일시정지 시 하단 inspect tray가 상세 정보·캡션을 담당하므로
 * 별도 폴라로이드 카드를 숨겨 맵 영역과 팝오버 공간을 확보한다.
 */
export function shouldShowRewindPolaroid(opts: {
  phase: MapRewindPhase;
  hasActiveStop: boolean;
  isFullscreen: boolean;
  isPlaying: boolean;
}): boolean {
  return opts.phase === "dwelling" && opts.hasActiveStop && (opts.isFullscreen || opts.isPlaying);
}

/**
 * 모바일(< 768px) 전체화면 시어터에서는 하단 스토리 카드가 올라오므로
 * 도착 핀과 리플이 상단 가시 영역(~40%) 중앙에 오도록 카메라 중심을 아래로 오프셋한다.
 * 데스크톱(>= 768px) 2단 분할 레이아웃에서는 0px 오프셋을 사용한다.
 */
export function computeDwellingCenterOffsetPx(opts: {
  viewportWidth: number;
  viewportHeight: number;
  desktopBreakpointPx?: number;
}): number {
  const breakpoint = opts.desktopBreakpointPx ?? 768;
  if (opts.viewportWidth >= breakpoint || opts.viewportHeight <= 0) {
    return 0;
  }
  return Math.max(0, Math.min(260, Math.round(opts.viewportHeight * 0.22)));
}

/**
 * 리와인드 종료 시 리와인드가 직접 전체화면을 열었을 때만 인라인으로 복귀한다.
 * 사용자가 먼저 수동으로 전체화면을 연 상태였다면 전체화면 지도 모드를 유지한다.
 */
export function resolveRewindCloseExpandedState(opts: {
  expanded: boolean;
  rewindAutoExpanded: boolean;
}): boolean {
  return opts.rewindAutoExpanded ? false : opts.expanded;
}

/**
 * 딥링크(?rewind=<anchorMomentId>) 진입 시 해당 순간이 속한 여정(tripIndex)과 스팟(stopIndex)을 찾는다.
 * 위치가 있는 순간이 2개 미만이거나 여정이 없으면 null을 반환한다.
 */
export function resolveInitialRewindLaunch(
  points: ReadonlyArray<
    Omit<RewindMomentInput, "lat" | "lng"> & { lat: number | null; lng: number | null }
  >,
  autoRewindMomentId?: string | null,
): MomentTripStopMatch | null {
  if (!autoRewindMomentId) return null;
  const valid = points.filter((p): p is RewindMomentInput => p.lat !== null && p.lng !== null);
  if (valid.length < 2) return null;
  const trips = segmentTravelTrips(valid);
  if (trips.length === 0) return null;
  return buildMomentToTripStopMap(trips).get(autoRewindMomentId) ?? null;
}
