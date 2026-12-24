"use client";

import { useSyncExternalStore } from "react";

export type AtlasTileConfig = {
  url: string;
  labelUrl?: string;
  attribution: string;
  maxZoom: number;
  maxNativeZoom?: number;
};

const ESRI_ATTRIBUTION =
  'Tiles &copy; <a href="https://www.esri.com/">Esri</a> &mdash; Esri, HERE, Garmin, OpenStreetMap contributors';
const CUSTOM_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>';

const DEFAULT_LIGHT_URL =
  "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}";
const DEFAULT_LIGHT_LABEL_URL =
  "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}";
const DEFAULT_DARK_URL =
  "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}";
const DEFAULT_DARK_LABEL_URL =
  "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}";

/**
 * 라이트/다크 각각의 API 키 없는 무료 네이티브 에디토리얼 지도 타일 설정을 반환한다.
 * Esri Gray Canvas(배경 + 지명 라벨 오버레이)를 기본으로 사용하며, 환경변수 지정 시
 * 커스텀 타일(예: CARTO 무료 API 키 URL)로 무코드 전환할 수 있다.
 */
export function getAtlasTileConfig(isDark: boolean): AtlasTileConfig {
  const customUrl = isDark
    ? process.env.NEXT_PUBLIC_MAP_TILE_DARK_URL?.trim()
    : process.env.NEXT_PUBLIC_MAP_TILE_LIGHT_URL?.trim();
  if (customUrl) {
    return {
      url: customUrl,
      attribution: CUSTOM_ATTRIBUTION,
      maxZoom: 20,
    };
  }
  return {
    url: isDark ? DEFAULT_DARK_URL : DEFAULT_LIGHT_URL,
    labelUrl: isDark ? DEFAULT_DARK_LABEL_URL : DEFAULT_LIGHT_LABEL_URL,
    attribution: ESRI_ATTRIBUTION,
    maxZoom: 18,
    maxNativeZoom: 16,
  };
}

function subscribeDarkPreference(onChange: () => void) {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const mql = window.matchMedia("(prefers-color-scheme: dark)");
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

function getDarkSnapshot() {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function usePrefersDark() {
  return useSyncExternalStore(subscribeDarkPreference, getDarkSnapshot, () => false);
}
