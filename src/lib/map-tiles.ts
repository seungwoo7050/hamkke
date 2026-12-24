"use client";

import { useSyncExternalStore } from "react";

export type AtlasTileConfig = {
  url: string;
  attribution: string;
  maxZoom: number;
};

const CARTO_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>';

const DEFAULT_LIGHT_URL =
  "https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png";
const DEFAULT_DARK_URL = "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png";

/**
 * 라이트/다크 각각의 네이티브 에디토리얼 지도 타일 설정을 반환한다.
 * CSS 반전 필터 없이 GPU 합성 부하를 없애고, 상용화 시 환경변수로 타일 서버를 무코드 교체한다.
 */
export function getAtlasTileConfig(isDark: boolean): AtlasTileConfig {
  const lightUrl = process.env.NEXT_PUBLIC_MAP_TILE_LIGHT_URL?.trim() || DEFAULT_LIGHT_URL;
  const darkUrl = process.env.NEXT_PUBLIC_MAP_TILE_DARK_URL?.trim() || DEFAULT_DARK_URL;
  return {
    url: isDark ? darkUrl : lightUrl,
    attribution: CARTO_ATTRIBUTION,
    maxZoom: 20,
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
