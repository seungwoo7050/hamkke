import { describe, expect, it, vi } from "vitest";
import {
  isClusterPinSelected,
  resolveActiveCarousel,
  resolveInitialFocusId,
  shouldHandleMapSpaceShortcut,
  shouldPreservePausedDwellingCamera,
  shouldRenderStaticMapLayers,
  shouldShowRewindPolaroid,
} from "./moment-map-state";

type Item = { id: string; label: string };

function toMap(items: Item[]): Map<string, Item> {
  return new Map(items.map((item) => [item.id, item]));
}

describe("moment-map-state", () => {
  describe("resolveActiveCarousel", () => {
    it("초기 마운트(carouselState와 focusPoint가 모두 null)에서는 미리보기를 자동으로 열지 않는다", () => {
      const pointById = toMap([{ id: "m1", label: "서울" }]);
      expect(resolveActiveCarousel(null, pointById, null)).toBeNull();
    });

    it("focusPoint가 전달되면 해당 순간으로 캐러셀을 연다", () => {
      const focus: Item = { id: "m2", label: "부산" };
      const pointById = toMap([
        { id: "m1", label: "서울" },
        { id: "m2", label: "부산" },
      ]);
      expect(resolveActiveCarousel(null, pointById, focus)).toEqual({
        items: [focus],
        index: 0,
      });
    });

    it("월 필터 변경이나 삭제로 pointById가 줄어들면 유효한 항목만 남기고 인덱스를 클램프한다", () => {
      const oldItems: Item[] = [
        { id: "m1", label: "서울" },
        { id: "m2", label: "성수" },
        { id: "m3", label: "강남" },
      ];
      const shrunkMap = toMap([{ id: "m1", label: "서울(수정됨)" }]);
      expect(resolveActiveCarousel({ items: oldItems, index: 2 }, shrunkMap, null)).toEqual({
        items: [{ id: "m1", label: "서울(수정됨)" }],
        index: 0,
      });
    });

    it("pointById에 남은 항목이 없으면 null을 반환한다", () => {
      const oldItems: Item[] = [{ id: "m1", label: "서울" }];
      const emptyMap = toMap([]);
      expect(resolveActiveCarousel({ items: oldItems, index: 0 }, emptyMap, null)).toBeNull();
    });
  });

  describe("shouldHandleMapSpaceShortcut", () => {
    it("인라인 대기(idle) 상태에서는 스페이스바를 가로채지 않는다", () => {
      expect(shouldHandleMapSpaceShortcut({ expanded: false, rewindPhase: "idle" })).toBe(false);
    });

    it("전체화면이거나 리와인드 활성 상태에서는 스페이스바를 처리한다", () => {
      expect(shouldHandleMapSpaceShortcut({ expanded: true, rewindPhase: "idle" })).toBe(true);
      expect(shouldHandleMapSpaceShortcut({ expanded: false, rewindPhase: "dwelling" })).toBe(true);
      expect(shouldHandleMapSpaceShortcut({ expanded: false, rewindPhase: "traveling" })).toBe(
        true,
      );
      expect(shouldHandleMapSpaceShortcut({ expanded: false, rewindPhase: "recap" })).toBe(true);
    });
  });

  describe("shouldRenderStaticMapLayers", () => {
    it("idle 상태에서만 일반 핀과 정적 동선을 렌더링한다", () => {
      expect(shouldRenderStaticMapLayers("idle")).toBe(true);
      expect(shouldRenderStaticMapLayers("dwelling")).toBe(false);
      expect(shouldRenderStaticMapLayers("traveling")).toBe(false);
      expect(shouldRenderStaticMapLayers("recap")).toBe(false);
    });
  });

  describe("isClusterPinSelected", () => {
    it("selectedClusterId가 일치하면 즉시 true를 반환한다", () => {
      const getLeaves = vi.fn(() => []);
      expect(
        isClusterPinSelected({
          clusterId: 42,
          selectedClusterId: 42,
          selectedMomentId: null,
          getLeafMomentIds: getLeaves,
        }),
      ).toBe(true);
      expect(getLeaves).not.toHaveBeenCalled();
    });

    it("선택된 순간이 없으면 getLeafMomentIds를 호출하지 않고 false를 반환한다", () => {
      const getLeaves = vi.fn(() => ["m1"]);
      expect(
        isClusterPinSelected({
          clusterId: 42,
          selectedClusterId: 10,
          selectedMomentId: null,
          getLeafMomentIds: getLeaves,
        }),
      ).toBe(false);
      expect(getLeaves).not.toHaveBeenCalled();
    });

    it("줌 변경 등으로 clusterId가 달라져도 선택된 순간이 클러스터 리프에 포함되면 true를 반환한다", () => {
      const getLeaves = vi.fn(() => ["m1", "m2"]);
      expect(
        isClusterPinSelected({
          clusterId: 99,
          selectedClusterId: 42,
          selectedMomentId: "m2",
          getLeafMomentIds: getLeaves,
        }),
      ).toBe(true);
      expect(getLeaves).toHaveBeenCalledTimes(1);
    });
  });

  describe("resolveInitialFocusId", () => {
    it("복원된 카메라와 focusPoint가 모두 있으면 focusPoint.id를 반환한다", () => {
      expect(resolveInitialFocusId({ center: [37.5, 127], zoom: 14 }, { id: "m1" })).toBe("m1");
      expect(resolveInitialFocusId(null, { id: "m1" })).toBeNull();
      expect(resolveInitialFocusId({ center: [37.5, 127], zoom: 14 }, null)).toBeNull();
    });
  });

  describe("shouldPreservePausedDwellingCamera", () => {
    it("카메라 복원 중이고 dwelling 일시정지 상태일 때만 true를 반환한다", () => {
      expect(
        shouldPreservePausedDwellingCamera({
          preserveInitialCamera: true,
          phase: "dwelling",
          isPlaying: false,
        }),
      ).toBe(true);
      expect(
        shouldPreservePausedDwellingCamera({
          preserveInitialCamera: false,
          phase: "dwelling",
          isPlaying: false,
        }),
      ).toBe(false);
      expect(
        shouldPreservePausedDwellingCamera({
          preserveInitialCamera: true,
          phase: "dwelling",
          isPlaying: true,
        }),
      ).toBe(false);
      expect(
        shouldPreservePausedDwellingCamera({
          preserveInitialCamera: true,
          phase: "traveling",
          isPlaying: false,
        }),
      ).toBe(false);
    });
  });

  describe("shouldShowRewindPolaroid", () => {
    it("인라인 일시정지 상태에서는 폴라로이드 카드를 숨기고, 전체화면 또는 재생 중에만 표시한다", () => {
      expect(
        shouldShowRewindPolaroid({
          phase: "dwelling",
          hasActiveStop: true,
          isFullscreen: false,
          isPlaying: false,
        }),
      ).toBe(false);
      expect(
        shouldShowRewindPolaroid({
          phase: "dwelling",
          hasActiveStop: true,
          isFullscreen: false,
          isPlaying: true,
        }),
      ).toBe(true);
      expect(
        shouldShowRewindPolaroid({
          phase: "dwelling",
          hasActiveStop: true,
          isFullscreen: true,
          isPlaying: false,
        }),
      ).toBe(true);
      expect(
        shouldShowRewindPolaroid({
          phase: "traveling",
          hasActiveStop: true,
          isFullscreen: true,
          isPlaying: true,
        }),
      ).toBe(false);
      expect(
        shouldShowRewindPolaroid({
          phase: "dwelling",
          hasActiveStop: false,
          isFullscreen: true,
          isPlaying: true,
        }),
      ).toBe(false);
    });
  });
});
