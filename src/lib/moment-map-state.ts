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
