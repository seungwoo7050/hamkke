"use client";

import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import L, { latLngBounds } from "leaflet";
import {
  Check,
  ChevronDown,
  Crosshair,
  Film,
  Maximize2,
  Pause,
  Play,
  RotateCcw,
  Send,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useTranslations } from "next-intl";
import { useMap } from "react-leaflet";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { MagneticScrubber } from "@/components/ui/magnetic-scrubber";
import { RollingNumber } from "@/components/ui/rolling-number";
import { useFormat } from "@/i18n/use-format";
import { momentYmd } from "@/lib/datetime";
import { distanceKm } from "@/lib/geo";
import { classifyMediaOrientation } from "@/lib/media-aspect";
import {
  SPRING_GENTLE,
  SPRING_SNAPPY,
  triggerLightHaptic,
  useReducedMotionSafe,
} from "@/lib/motion";
import {
  computeDwellingCenterOffsetPx,
  shouldPreservePausedDwellingCamera,
  shouldShowRewindPolaroid,
} from "@/lib/moment-map-state";
import {
  formatDwellDurationMinutes,
  interpolatePathAt,
  selectStopHighlights,
  type SkyMood,
  type TransportMode,
  type TravelTrip,
  type TripStop,
} from "@/lib/travel-rewind";

export type RewindPhase = "idle" | "traveling" | "dwelling" | "recap";
export type RewindSpeed = 1 | 2;

const PLANE_SVG_PATH =
  "M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z";

const TRANSIT_SVG_PATH =
  "M12 2c-4 0-8 .5-8 4v9.5C4 17.4 5.6 19 7.5 19L6 20.5v.5h12v-.5L16.5 19c1.9 0 3.5-1.6 3.5-3.5V6c0-3.5-4-4-8-4zM7.5 16c-.8 0-1.5-.7-1.5-1.5S6.7 13 7.5 13s1.5.7 1.5 1.5S8.3 16 7.5 16zm9 0c-.8 0-1.5-.7-1.5-1.5s.7-1.5 1.5-1.5 1.5.7 1.5 1.5-.7 1.5-1.5 1.5zM18 11H6V6h12v5z";

const WALK_SVG_PATH =
  "M13.5 5.5c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zM9.8 8.9 7 23h2.1l1.8-8 2.1 2v6h2v-7.5l-2.1-2 .6-3C14.8 12 16.8 13 19 13v-2c-1.9 0-3.5-1-4.3-2.4l-1-1.6c-.4-.6-1-1-1.7-1-.3 0-.5.1-.8.1L6 8.3V13h2V9.6l1.8-.7z";

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  try {
    if (typeof window === "undefined") return null;
    if (!sharedAudioCtx) {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return null;
      sharedAudioCtx = new Ctx();
    }
    if (sharedAudioCtx.state === "suspended") {
      void sharedAudioCtx.resume();
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

export function playShutterSound() {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(920, now);
    osc.frequency.exponentialRampToValueAtTime(220, now + 0.045);
    gain.gain.setValueAtTime(0.05, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.06);
  } catch {
    // Web Audio 미지원 환경에서는 조용히 무시한다.
  }
}

export function playStampSound() {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.09);
    gain.gain.setValueAtTime(0.09, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.11);
  } catch {
    // Web Audio 미지원 환경에서는 조용히 무시한다.
  }
}

function createTransportIcon(mode: TransportMode, bearingDeg: number): L.DivIcon {
  const path =
    mode === "flight" ? PLANE_SVG_PATH : mode === "transit" ? TRANSIT_SVG_PATH : WALK_SVG_PATH;
  const rotation = mode === "flight" ? bearingDeg - 45 : 0;
  return L.divIcon({
    className: "",
    html: `<div data-rewind-vehicle="1" style="width:32px;height:32px;border-radius:9999px;background:var(--background);border:2px solid var(--color-ember);box-shadow:0 4px 14px rgba(24,24,27,0.28);display:flex;align-items:center;justify-content:center;"><svg data-rewind-svg="1" width="18" height="18" viewBox="0 0 24 24" fill="var(--color-ember)" style="transform:rotate(${rotation}deg);"><path d="${path}"/></svg></div>`,
    iconSize: [32, 32],
    iconAnchor: [16, 16],
  });
}

function escapeAttr(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
}

function createBreadcrumbIcon(stop: TripStop, idx: number): L.DivIcon {
  const thumb =
    stop.coverMoment.thumbUrl ??
    (stop.coverMoment.mediaKind === "image" ? stop.coverMoment.mediaUrl : null);
  const tilt = idx % 2 === 0 ? -5 : 5;
  const inner = thumb
    ? `<img src="${escapeAttr(thumb)}" alt="" style="width:100%;height:100%;object-fit:cover;display:block;" />`
    : `<span style="display:flex;width:100%;height:100%;align-items:center;justify-content:center;background:#18181b;color:#fafafa;font-size:10px;">▶</span>`;

  return L.divIcon({
    className: "",
    html: `<div style="width:26px;height:26px;border-radius:5px;overflow:hidden;border:2px solid var(--background);box-shadow:0 3px 8px rgba(24,24,27,0.28);transform:rotate(${tilt}deg);background:var(--muted);">${inner}</div>`,
    iconSize: [26, 26],
    iconAnchor: [13, 13],
  });
}

function createMicroPinIcon(selected: boolean): L.DivIcon {
  const size = selected ? 16 : 12;
  const bg = selected ? "var(--color-ember)" : "var(--dusk-ink, #4b4468)";
  return L.divIcon({
    className: "",
    html: `<span style="display:block;width:${size}px;height:${size}px;border-radius:9999px;background:${bg};border:2px solid var(--background);box-shadow:0 2px 6px rgba(24,24,27,0.34);transition:transform 150ms ease;"></span>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });
}

function createArrivalRippleIcon(): L.DivIcon {
  return L.divIcon({
    className: "",
    html: `<div class="rewind-arrival-ripple" style="width:28px;height:28px;border-radius:9999px;border:2.5px solid var(--color-glow);background:color-mix(in srgb, var(--color-glow) 35%, transparent);"></div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });
}

function computeShiftedCenterForDwelling(
  map: L.Map,
  latLng: [number, number],
  zoom: number,
): L.LatLngExpression {
  if (typeof window === "undefined") return latLng;
  const offsetY = computeDwellingCenterOffsetPx({
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
  });
  if (offsetY <= 0) return latLng;
  const projected = map.project(latLng, zoom);
  return map.unproject(L.point(projected.x, projected.y + offsetY), zoom);
}

function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(min-width: 768px)");
    const update = () => setIsDesktop(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return isDesktop;
}

export function RewindImperativeLayer({
  trip,
  phase,
  stopIndex,
  isPlaying,
  speed,
  inspectMomentId,
  recenterNonce,
  preserveInitialCamera = false,
  legProgressRef: externalLegProgressRef,
  onArriveStop,
  onAdvanceLeg,
  onFinishTrip,
  onInspectStop,
  onSelectInspectMoment,
  onMapDriftChange,
  onUserInterrupt,
}: {
  trip: TravelTrip;
  phase: RewindPhase;
  stopIndex: number;
  isPlaying: boolean;
  speed: RewindSpeed;
  inspectMomentId: string | null;
  recenterNonce: number;
  preserveInitialCamera?: boolean;
  legProgressRef?: RefObject<{ key: string; progress: number }>;
  onArriveStop: (stopIdx: number) => void;
  onAdvanceLeg: (nextStopIdx: number) => void;
  onFinishTrip: () => void;
  onInspectStop: (stopIdx: number) => void;
  onSelectInspectMoment: (momentId: string) => void;
  onMapDriftChange: (drifted: boolean) => void;
  onUserInterrupt: () => void;
}) {
  const map = useMap();
  const reduced = useReducedMotionSafe();

  const completedLayerRef = useRef<L.LayerGroup | null>(null);
  const inspectLayerRef = useRef<L.LayerGroup | null>(null);
  const activePolylineRef = useRef<L.Polyline | null>(null);
  const vehicleMarkerRef = useRef<L.Marker | null>(null);
  const rippleMarkerRef = useRef<L.Marker | null>(null);
  const programmaticMoveRef = useRef(false);
  const rafRef = useRef<number | null>(null);
  const localLegProgressRef = useRef<{ key: string; progress: number }>({ key: "", progress: 0 });
  const sharedLegRef = externalLegProgressRef ?? localLegProgressRef;
  const pausedLatLngRef = useRef<[number, number] | null>(null);
  const preserveOnMount = shouldPreservePausedDwellingCamera({
    preserveInitialCamera,
    phase,
    isPlaying,
  });
  const initialPausedDwellKeyRef = useRef<string | null>(
    preserveOnMount ? `${trip.id}:${stopIndex}` : null,
  );
  const lastCenteredInspectIdRef = useRef<string | null>(preserveOnMount ? inspectMomentId : null);

  const callbacksRef = useRef({
    onArriveStop,
    onAdvanceLeg,
    onFinishTrip,
    onInspectStop,
    onSelectInspectMoment,
    onMapDriftChange,
    onUserInterrupt,
  });
  useEffect(() => {
    callbacksRef.current = {
      onArriveStop,
      onAdvanceLeg,
      onFinishTrip,
      onInspectStop,
      onSelectInspectMoment,
      onMapDriftChange,
      onUserInterrupt,
    };
  }, [
    onArriveStop,
    onAdvanceLeg,
    onFinishTrip,
    onInspectStop,
    onSelectInspectMoment,
    onMapDriftChange,
    onUserInterrupt,
  ]);

  // 하이라이트 썸네일 전체 프리로드 (카드 전환 시 깜빡임 방지)
  useEffect(() => {
    if (phase === "idle" || typeof window === "undefined") return;
    for (const stop of trip.stops) {
      const highlights = selectStopHighlights(stop.moments, 5);
      for (const moment of highlights) {
        const src = moment.thumbUrl ?? (moment.mediaKind === "image" ? moment.mediaUrl : null);
        if (src) {
          const img = new window.Image();
          img.src = src;
        }
      }
    }
  }, [phase, trip]);

  // Leaflet 명령형 레이어 생성/정리
  useEffect(() => {
    const completed = L.layerGroup().addTo(map);
    const inspect = L.layerGroup().addTo(map);
    const activeLine = L.polyline([], {
      color: "#f2653a",
      weight: 3.5,
      opacity: 0.95,
      lineCap: "round",
    }).addTo(map);

    completedLayerRef.current = completed;
    inspectLayerRef.current = inspect;
    activePolylineRef.current = activeLine;

    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      completed.remove();
      inspect.remove();
      activeLine.remove();
      vehicleMarkerRef.current?.remove();
      vehicleMarkerRef.current = null;
      rippleMarkerRef.current?.remove();
      rippleMarkerRef.current = null;
    };
  }, [map]);

  // 사용자 직접 제스처(드래그/줌) 감지 시 일시정지 + 일시정지 중 이탈(120m 초과) 감지
  useEffect(() => {
    if (phase === "idle" || phase === "recap") return;
    const handleGesture = () => {
      if (programmaticMoveRef.current) return;
      callbacksRef.current.onUserInterrupt();
    };
    const handleMoveEnd = () => {
      if (programmaticMoveRef.current || isPlaying) return;
      const stop = trip.stops[stopIndex];
      const anchor =
        phase === "traveling" && pausedLatLngRef.current
          ? { lat: pausedLatLngRef.current[0], lng: pausedLatLngRef.current[1] }
          : stop
            ? (() => {
                const shifted = L.latLng(
                  computeShiftedCenterForDwelling(map, [stop.lat, stop.lng], map.getZoom()),
                );
                return { lat: shifted.lat, lng: shifted.lng };
              })()
            : null;
      if (!anchor) return;
      const c = map.getCenter();
      const drifted = distanceKm({ lat: c.lat, lng: c.lng }, anchor) > 0.12;
      callbacksRef.current.onMapDriftChange(drifted);
    };
    map.on("dragstart", handleGesture);
    map.on("zoomstart", handleGesture);
    map.on("moveend", handleMoveEnd);
    return () => {
      map.off("dragstart", handleGesture);
      map.off("zoomstart", handleGesture);
      map.off("moveend", handleMoveEnd);
    };
  }, [map, phase, isPlaying, trip, stopIndex]);

  // 명시적 복귀(Recenter) 요청 시 활성 스팟 또는 일시정지 차량 좌표로 부드럽게 이동
  useEffect(() => {
    if (recenterNonce === 0 || phase === "idle" || phase === "recap") return;
    const stop = trip.stops[stopIndex];
    const targetZoom = Math.max(map.getZoom(), 13);
    const target: L.LatLngExpression | null =
      phase === "traveling" && pausedLatLngRef.current
        ? pausedLatLngRef.current
        : stop
          ? computeShiftedCenterForDwelling(map, [stop.lat, stop.lng], targetZoom)
          : null;
    if (!target) return;

    initialPausedDwellKeyRef.current = null;
    programmaticMoveRef.current = true;
    map.flyTo(target, targetZoom, {
      duration: reduced ? 0 : 0.45,
      animate: !reduced,
    });
    const timer = setTimeout(() => {
      programmaticMoveRef.current = false;
      callbacksRef.current.onMapDriftChange(false);
    }, 520);
    return () => clearTimeout(timer);
  }, [recenterNonce, map, phase, trip, stopIndex, reduced]);

  // 완료된 구간 그리기 + 도착 스팟 리플·카메라 이동
  useEffect(() => {
    const completed = completedLayerRef.current;
    if (!completed) return;
    completed.clearLayers();

    if (phase === "idle") {
      initialPausedDwellKeyRef.current = null;
      sharedLegRef.current.key = "";
      sharedLegRef.current.progress = 0;
      pausedLatLngRef.current = null;
      activePolylineRef.current?.setLatLngs([]);
      vehicleMarkerRef.current?.remove();
      vehicleMarkerRef.current = null;
      rippleMarkerRef.current?.remove();
      rippleMarkerRef.current = null;
      return;
    }

    const completedLegCount =
      phase === "recap" ? trip.legs.length : Math.min(stopIndex, trip.legs.length);
    for (let i = 0; i < completedLegCount; i++) {
      const leg = trip.legs[i];
      if (!leg) continue;
      const line = L.polyline(leg.path, {
        color: "#f2653a",
        weight: 2.5,
        opacity: 0.45,
        lineCap: "round",
      }).addTo(completed);
      line.on("click", () => callbacksRef.current.onInspectStop(i + 1));
    }

    // 지나온 스팟 미니 폴라로이드 브레드크럼 (클릭 시 해당 스팟 탐색)
    const visitedCount = phase === "recap" ? trip.stops.length : Math.max(0, stopIndex);
    for (let i = 0; i < visitedCount; i++) {
      const visitedStop = trip.stops[i];
      if (!visitedStop) continue;
      const crumb = L.marker([visitedStop.lat, visitedStop.lng], {
        icon: createBreadcrumbIcon(visitedStop, i),
        keyboard: true,
        title: visitedStop.placeName ?? "",
      }).addTo(completed);
      crumb.on("click", () => callbacksRef.current.onInspectStop(i));
    }

    if (phase !== "dwelling") {
      initialPausedDwellKeyRef.current = null;
    }

    if (phase === "recap") {
      activePolylineRef.current?.setLatLngs([]);
      vehicleMarkerRef.current?.remove();
      vehicleMarkerRef.current = null;
      rippleMarkerRef.current?.remove();
      rippleMarkerRef.current = null;

      if (trip.stops.length > 0) {
        programmaticMoveRef.current = true;
        const b = latLngBounds(trip.stops.map((s) => [s.lat, s.lng] as [number, number])).pad(0.22);
        map.fitBounds(b, { animate: !reduced, maxZoom: 15 });
        const timer = setTimeout(() => {
          programmaticMoveRef.current = false;
        }, 550);
        return () => clearTimeout(timer);
      }
      return;
    }

    const stop = trip.stops[stopIndex];
    if (phase === "dwelling" && stop) {
      sharedLegRef.current.key = "";
      sharedLegRef.current.progress = 0;
      pausedLatLngRef.current = null;
      activePolylineRef.current?.setLatLngs([]);
      vehicleMarkerRef.current?.remove();
      vehicleMarkerRef.current = null;

      rippleMarkerRef.current?.remove();
      const dwellKey = `${trip.id}:${stopIndex}`;
      if (initialPausedDwellKeyRef.current === dwellKey) {
        return;
      }
      initialPausedDwellKeyRef.current = null;

      if (!reduced) {
        rippleMarkerRef.current = L.marker([stop.lat, stop.lng], {
          icon: createArrivalRippleIcon(),
          interactive: false,
        }).addTo(map);
      }

      const targetZoom = Math.max(map.getZoom(), 13);
      programmaticMoveRef.current = true;
      map.flyTo(
        computeShiftedCenterForDwelling(map, [stop.lat, stop.lng], targetZoom),
        targetZoom,
        {
          duration: reduced ? 0 : 0.55,
          animate: !reduced,
        },
      );
      const timer = setTimeout(() => {
        programmaticMoveRef.current = false;
      }, 650);
      return () => clearTimeout(timer);
    }
  }, [map, phase, stopIndex, trip, reduced, sharedLegRef]);

  // 일시정지 스팟 상세 탐색(Inspect Mode): 스팟 내 개별 GPS 미세 핀 + 미세 동선 표시
  useEffect(() => {
    const inspect = inspectLayerRef.current;
    if (!inspect) return;
    inspect.clearLayers();

    const stop = trip.stops[stopIndex];
    if (phase !== "dwelling" || isPlaying || !stop) {
      lastCenteredInspectIdRef.current = null;
      return;
    }

    const activeId = inspectMomentId ?? stop.coverMoment.id;
    const coords = stop.moments.map((m) => [m.lat, m.lng] as [number, number]);
    const hasDistinctCoords = coords.some(
      (c, i) =>
        i > 0 &&
        distanceKm({ lat: c[0], lng: c[1] }, { lat: coords[0]![0], lng: coords[0]![1] }) > 0.005,
    );

    if (hasDistinctCoords) {
      L.polyline(coords, {
        color: "#4b4468",
        weight: 1.5,
        opacity: 0.55,
        dashArray: "3 4",
      }).addTo(inspect);
    }

    for (const m of stop.moments) {
      const selected = m.id === activeId;
      const pin = L.marker([m.lat, m.lng], {
        icon: createMicroPinIcon(selected),
        zIndexOffset: selected ? 120 : 10,
      }).addTo(inspect);
      pin.on("click", () => callbacksRef.current.onSelectInspectMoment(m.id));
    }

    if (inspectMomentId && lastCenteredInspectIdRef.current !== inspectMomentId) {
      lastCenteredInspectIdRef.current = inspectMomentId;
      const targetMoment = stop.moments.find((m) => m.id === inspectMomentId);
      if (targetMoment) {
        programmaticMoveRef.current = true;
        map.panTo(
          computeShiftedCenterForDwelling(map, [targetMoment.lat, targetMoment.lng], map.getZoom()),
          { animate: !reduced },
        );
        const timer = setTimeout(() => {
          programmaticMoveRef.current = false;
        }, 350);
        return () => clearTimeout(timer);
      }
    }
  }, [map, phase, isPlaying, trip, stopIndex, inspectMomentId, reduced]);

  // Traveling 단계: requestAnimationFrame + legProgressRef로 정확한 진행률 보존
  useEffect(() => {
    if (phase !== "traveling") return;
    const leg = trip.legs[stopIndex];
    const targetIdx = stopIndex + 1;

    if (!leg || leg.path.length < 2) {
      callbacksRef.current.onArriveStop(targetIdx);
      return;
    }

    if (reduced) {
      activePolylineRef.current?.setLatLngs(leg.path);
      callbacksRef.current.onArriveStop(targetIdx);
      return;
    }

    const legKey = `${trip.id}:${stopIndex}`;
    const isFreshLeg = sharedLegRef.current.key !== legKey;
    if (isFreshLeg) {
      sharedLegRef.current.key = legKey;
      sharedLegRef.current.progress = 0;
    }

    const initialState = interpolatePathAt(leg.path, sharedLegRef.current.progress);
    pausedLatLngRef.current = initialState.latLng;
    activePolylineRef.current?.setLatLngs(initialState.partialPath);

    const icon = createTransportIcon(leg.mode, initialState.bearingDeg);
    if (vehicleMarkerRef.current) {
      vehicleMarkerRef.current.setLatLng(initialState.latLng);
      vehicleMarkerRef.current.setIcon(icon);
    } else {
      vehicleMarkerRef.current = L.marker(initialState.latLng, {
        icon,
        interactive: false,
      }).addTo(map);
    }

    let moveClearTimer: ReturnType<typeof setTimeout> | null = null;
    if (isFreshLeg || isPlaying) {
      const legBounds = latLngBounds(leg.path).pad(0.24);
      programmaticMoveRef.current = true;
      map.fitBounds(legBounds, { animate: true, maxZoom: 14 });
      moveClearTimer = setTimeout(() => {
        programmaticMoveRef.current = false;
      }, 500);
    }

    const baseDurationMs = leg.mode === "flight" ? 2100 : leg.mode === "transit" ? 1750 : 1400;
    const durationMs = baseDurationMs / speed;
    let lastTime: number | null = null;
    let cancelled = false;

    const tick = (now: number) => {
      if (cancelled) return;
      if (lastTime === null) lastTime = now;
      const dt = Math.max(0, now - lastTime);
      lastTime = now;

      sharedLegRef.current.progress = Math.min(1, sharedLegRef.current.progress + dt / durationMs);
      const { latLng, partialPath, bearingDeg } = interpolatePathAt(
        leg.path,
        sharedLegRef.current.progress,
      );
      pausedLatLngRef.current = latLng;
      activePolylineRef.current?.setLatLngs(partialPath);

      const marker = vehicleMarkerRef.current;
      if (marker) {
        marker.setLatLng(latLng);
        if (leg.mode === "flight") {
          const el = marker.getElement();
          const svg = el?.querySelector("[data-rewind-svg='1']") as HTMLElement | null;
          if (svg) svg.style.transform = `rotate(${bearingDeg - 45}deg)`;
        }
      }

      if (sharedLegRef.current.progress >= 1) {
        sharedLegRef.current.key = "";
        callbacksRef.current.onArriveStop(targetIdx);
        return;
      }
      if (isPlaying) {
        rafRef.current = requestAnimationFrame(tick);
      }
    };

    if (isPlaying) {
      rafRef.current = requestAnimationFrame(tick);
    }

    return () => {
      cancelled = true;
      if (moveClearTimer) clearTimeout(moveClearTimer);
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    };
  }, [phase, stopIndex, trip, isPlaying, speed, map, reduced, sharedLegRef]);

  return null;
}

function skyVignetteBackground(mood: SkyMood): string {
  if (mood === "day") {
    return "radial-gradient(circle at 50% 10%, transparent 45%, color-mix(in srgb, var(--color-sky-day) 48%, transparent) 100%)";
  }
  if (mood === "dusk") {
    return "radial-gradient(circle at 50% 15%, transparent 40%, color-mix(in srgb, var(--color-sky-dusk) 56%, transparent) 100%)";
  }
  return "radial-gradient(circle at 50% 18%, transparent 35%, color-mix(in srgb, var(--color-sky-night) 52%, transparent) 100%)";
}

function formatStampMonthYear(epochMs: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    year: "numeric",
    timeZone,
  })
    .format(new Date(epochMs))
    .toUpperCase();
}

function formatClockHm(epochMs: number, timeZone: string): string {
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone,
  }).format(new Date(epochMs));
}

function TripSwitcherPopover({
  trips,
  tripIndex,
  timeZone,
  isFullscreen,
  direction = "up",
  onOpen,
  onSelectTrip,
}: {
  trips: TravelTrip[];
  tripIndex: number;
  timeZone: string;
  isFullscreen: boolean;
  direction?: "up" | "down";
  onOpen?: () => void;
  onSelectTrip: (idx: number) => void;
}) {
  const t = useTranslations("moments");
  const fmt = useFormat();
  const reduced = useReducedMotionSafe();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const activeTrip = trips[tripIndex] ?? trips[0];
  const activeLabel = activeTrip?.title?.trim() || t("rewindTripDefault", { index: tripIndex + 1 });

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t("rewindTripSelector")}
        onClick={() => {
          triggerLightHaptic();
          if (!open) onOpen?.();
          setOpen((v) => !v);
        }}
        className={cn(
          "text-foreground bg-muted/75 hover:bg-muted inline-flex touch-manipulation items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition-all active:scale-[0.97]",
          direction === "down" ? "max-w-44" : "max-w-32",
        )}
      >
        <span className="truncate">{activeLabel}</span>
        <ChevronDown
          className={cn("size-3 shrink-0 transition-transform duration-150", open && "rotate-180")}
        />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            role="listbox"
            aria-label={t("rewindTripSelector")}
            initial={
              reduced
                ? { opacity: 0 }
                : { opacity: 0, y: direction === "down" ? -6 : 6, scale: 0.96 }
            }
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={
              reduced
                ? { opacity: 0 }
                : { opacity: 0, y: direction === "down" ? -6 : 6, scale: 0.96 }
            }
            transition={SPRING_SNAPPY}
            className={cn(
              "bg-background/94 border-border/80 chat-scrollbar absolute left-0 z-20 overflow-y-auto rounded-2xl border p-1.5 shadow-[0_12px_32px_rgba(24,24,27,0.22),inset_0_1px_0_rgba(255,255,255,0.22)] backdrop-blur-xl",
              direction === "down"
                ? "top-full mt-2 origin-top-left"
                : "bottom-full mb-2 origin-bottom-left",
              isFullscreen ? "max-h-60 w-64" : "max-h-36 w-56",
            )}
          >
            {trips.map((tr, idx) => {
              const selected = idx === tripIndex;
              const startYmd = momentYmd(new Date(tr.startAt), "exact", timeZone);
              const endYmd = momentYmd(new Date(tr.endAt), "exact", timeZone);
              const startStr = fmt.ymd(startYmd, { year: true });
              const endStr = fmt.ymd(endYmd, { year: startYmd.y !== endYmd.y });
              const dateRange =
                startYmd.y === endYmd.y && startYmd.m === endYmd.m && startYmd.d === endYmd.d
                  ? startStr
                  : `${startStr} – ${endStr}`;
              return (
                <button
                  key={tr.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => {
                    triggerLightHaptic();
                    onSelectTrip(idx);
                    setOpen(false);
                  }}
                  className={cn(
                    "flex w-full touch-manipulation items-center gap-2 rounded-[10px] px-2.5 py-2 text-left transition-colors active:scale-[0.97]",
                    selected ? "bg-muted text-foreground" : "text-foreground/85 hover:bg-muted/60",
                  )}
                >
                  <span
                    className={cn(
                      "grid size-4 shrink-0 place-items-center rounded-full",
                      selected ? "bg-primary text-primary-foreground" : "bg-muted",
                    )}
                  >
                    {selected ? (
                      <Check className="size-2.5" />
                    ) : (
                      <span className="bg-muted-foreground/45 size-1.5 rounded-full" />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-semibold">
                      {tr.title?.trim() || t("rewindTripDefault", { index: idx + 1 })}
                    </p>
                    <p className="text-muted-foreground truncate text-[10px] tabular-nums">
                      {dateRange} ·{" "}
                      {t("rewindTripMeta", { stops: tr.stops.length, count: tr.momentCount })}
                    </p>
                  </div>
                </button>
              );
            })}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function StopPolaroidCard({
  stop,
  stopIdx,
  cardIndex,
  overrideMomentId,
  timeZone,
  isPlaying,
  speed,
  variant,
  allowVideo,
  flashNonce = 0,
  onCardIndexChange,
  onManualInteract,
  onOpenMoment,
}: {
  stop: TripStop;
  stopIdx: number;
  cardIndex: number;
  overrideMomentId?: string | null;
  timeZone: string;
  isPlaying: boolean;
  speed: RewindSpeed;
  variant: "mobile" | "desktop";
  allowVideo: boolean;
  flashNonce?: number;
  onCardIndexChange: (nextIdx: number) => void;
  onManualInteract: () => void;
  onOpenMoment: (stop: TripStop, momentId: string) => void;
}) {
  const t = useTranslations("moments");
  const fmt = useFormat();
  const reduced = useReducedMotionSafe();
  const highlights = useMemo(() => selectStopHighlights(stop.moments, 5), [stop.moments]);
  const safeIdx =
    highlights.length > 0 ? Math.max(0, Math.min(highlights.length - 1, cardIndex)) : 0;
  const overrideMoment = overrideMomentId
    ? (stop.moments.find((m) => m.id === overrideMomentId) ?? null)
    : null;
  const activeMoment = overrideMoment ?? highlights[safeIdx] ?? stop.coverMoment;
  const thumbSrc =
    activeMoment.thumbUrl ?? (activeMoment.mediaKind === "image" ? activeMoment.mediaUrl : null);

  const slotMs = (highlights.length <= 1 ? (reduced ? 1200 : 2400) : reduced ? 800 : 1150) / speed;

  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);
  const didSwipeRef = useRef(false);
  const [naturalDimsById, setNaturalDimsById] = useState<Record<string, { w: number; h: number }>>(
    {},
  );

  const natDims = naturalDimsById[activeMoment.id];
  const orientation = classifyMediaOrientation(
    activeMoment.width ?? natDims?.w,
    activeMoment.height ?? natDims?.h,
  );
  const isLandscape = orientation === "landscape";
  const useContainWithAmbient = !isLandscape;

  const isMobile = variant === "mobile";
  const tiltDeg = !isMobile || reduced ? 0 : stopIdx % 2 === 0 ? -1.4 : 1.4;
  const upcoming1 =
    isMobile && !reduced && safeIdx + 1 < highlights.length ? highlights[safeIdx + 1] : null;
  const upcoming2 =
    isMobile && !reduced && safeIdx + 2 < highlights.length ? highlights[safeIdx + 2] : null;

  const stepCut = (delta: number) => {
    if (highlights.length <= 1) return;
    const next = Math.max(0, Math.min(highlights.length - 1, safeIdx + delta));
    if (next === safeIdx) return;
    triggerLightHaptic();
    onManualInteract();
    onCardIndexChange(next);
  };

  const stopPrec = stop.coverMoment.takenAt
    ? (stop.coverMoment.takenAtPrecision ?? "exact")
    : "exact";
  const stopDateLabel = fmt.ymd(momentYmd(new Date(stop.startAt), stopPrec, timeZone), {
    year: true,
  });

  return (
    <motion.div
      key={stop.id}
      initial={
        reduced
          ? { opacity: 0 }
          : isMobile
            ? { opacity: 0, y: 20, scale: 0.96 }
            : { opacity: 0, y: 8, scale: 0.98 }
      }
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={
        reduced
          ? { opacity: 0 }
          : isMobile
            ? { opacity: 0, y: 20, scale: 0.96 }
            : { opacity: 0, y: 6, scale: 0.98 }
      }
      transition={SPRING_SNAPPY}
      style={tiltDeg !== 0 ? { transform: `rotate(${tiltDeg}deg)` } : undefined}
      className={cn("relative", isMobile ? "mx-auto mb-2.5 w-full max-w-md" : "w-full")}
    >
      {/* 모바일 덱 깊이감을 주는 뒤쪽 폴라로이드 카드(최대 2장) */}
      {upcoming2 && (
        <div
          aria-hidden
          style={{
            transform: `translateY(11px) scale(0.89) rotate(${stopIdx % 2 === 0 ? -4.5 : 4.5}deg)`,
          }}
          className="bg-background/85 border-border/70 shadow-soft pointer-events-none absolute inset-0 rounded-xl border"
        />
      )}
      {upcoming1 && (
        <div
          aria-hidden
          style={{
            transform: `translateY(6px) scale(0.94) rotate(${stopIdx % 2 === 0 ? 3.2 : -3.2}deg)`,
          }}
          className="bg-background/90 border-border/75 shadow-soft pointer-events-none absolute inset-0 rounded-xl border"
        />
      )}

      <div
        className={cn(
          "bg-background/95 border-border/80 relative rounded-2xl border backdrop-blur-xl",
          isMobile
            ? "p-1.5 shadow-[0_14px_36px_rgba(24,24,27,0.22),inset_0_1px_0_rgba(255,255,255,0.22)]"
            : "shadow-soft p-2.5",
        )}
      >
        {/* 모바일 폴라로이드 상단 반투명 마스킹 테이프 SVG */}
        {isMobile && (
          <svg
            aria-hidden
            viewBox="0 0 64 16"
            className="pointer-events-none absolute -top-2.5 left-1/2 z-10 h-4 w-14 -translate-x-1/2 opacity-80"
          >
            <path
              d="M3 2 L61 1 L59 14 L1 15 Z"
              fill="color-mix(in srgb, var(--color-glow) 45%, var(--background))"
              stroke="color-mix(in srgb, var(--border) 60%, transparent)"
              strokeWidth="0.8"
            />
          </svg>
        )}

        {/* 인스타그램 스토리 스타일 세그먼트 프로그레스 바 */}
        {highlights.length > 1 && (
          <div aria-hidden className="mb-1.5 flex items-center gap-1 px-0.5">
            {highlights.map((h, idx) => {
              const done = idx < safeIdx;
              const active = idx === safeIdx;
              return (
                <div key={h.id} className="bg-muted h-[2px] flex-1 overflow-hidden rounded-full">
                  {done ? (
                    <div className="bg-ember size-full rounded-full" />
                  ) : active ? (
                    <div
                      key={`${stop.id}-${h.id}-${safeIdx}`}
                      style={{
                        animationDuration: `${slotMs}ms`,
                        animationPlayState: isPlaying ? "running" : "paused",
                      }}
                      className="rewind-story-fill bg-ember size-full rounded-full"
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
        )}

        <div
          className={cn(
            "bg-muted group/polaroid relative w-full touch-pan-y overflow-hidden rounded-[10px] ring-1 ring-black/8 ring-inset dark:ring-white/12",
            isMobile
              ? "aspect-[4/3] max-h-[min(34dvh,260px)]"
              : orientation === "portrait"
                ? "aspect-[3/4] max-h-[46dvh]"
                : orientation === "square"
                  ? "aspect-square max-h-[46dvh]"
                  : "aspect-[4/3] max-h-[46dvh]",
          )}
          onPointerDown={(e) => {
            swipeStartRef.current = { x: e.clientX, y: e.clientY };
            didSwipeRef.current = false;
          }}
          onPointerUp={(e) => {
            const start = swipeStartRef.current;
            swipeStartRef.current = null;
            if (!start) return;
            const dx = e.clientX - start.x;
            const dy = e.clientY - start.y;
            if (Math.abs(dx) > 36 && Math.abs(dx) > Math.abs(dy)) {
              didSwipeRef.current = true;
              stepCut(dx < 0 ? 1 : -1);
            }
          }}
        >
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.button
              key={activeMoment.id}
              type="button"
              initial={reduced ? { opacity: 0 } : { opacity: 0, x: 20, scale: 0.98 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={reduced ? { opacity: 0 } : { opacity: 0, x: -28, rotate: -7 }}
              transition={reduced ? { duration: 0.12 } : SPRING_SNAPPY}
              onClick={(e) => {
                if (didSwipeRef.current) {
                  didSwipeRef.current = false;
                  return;
                }
                if (highlights.length > 1) {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
                  if (relX < 0.25 && safeIdx > 0) {
                    stepCut(-1);
                    return;
                  }
                  if (relX > 0.75 && safeIdx < highlights.length - 1) {
                    stepCut(1);
                    return;
                  }
                }
                onOpenMoment(stop, activeMoment.id);
              }}
              aria-label={activeMoment.caption ?? t("viewOriginal")}
              className="relative block size-full overflow-hidden text-left"
            >
              {useContainWithAmbient && !reduced && thumbSrc && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={thumbSrc}
                  alt=""
                  aria-hidden
                  className="pointer-events-none absolute inset-0 size-full scale-110 object-cover opacity-45 blur-2xl"
                />
              )}
              {activeMoment.mediaKind === "video" && isPlaying && allowVideo ? (
                <video
                  src={activeMoment.mediaUrl}
                  poster={activeMoment.thumbUrl ?? undefined}
                  muted
                  playsInline
                  autoPlay
                  loop
                  onLoadedMetadata={(e) => {
                    if (activeMoment.width != null && activeMoment.height != null) return;
                    const v = e.currentTarget;
                    if (v.videoWidth > 0 && v.videoHeight > 0) {
                      setNaturalDimsById((prev) =>
                        prev[activeMoment.id]
                          ? prev
                          : {
                              ...prev,
                              [activeMoment.id]: { w: v.videoWidth, h: v.videoHeight },
                            },
                      );
                    }
                  }}
                  className={cn(
                    "relative z-[1] size-full",
                    useContainWithAmbient ? "object-contain" : "object-cover",
                  )}
                />
              ) : thumbSrc ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={thumbSrc}
                  alt={activeMoment.caption ?? t("altDefault")}
                  decoding="async"
                  onLoad={(e) => {
                    if (activeMoment.width != null && activeMoment.height != null) return;
                    const img = e.currentTarget;
                    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                      setNaturalDimsById((prev) =>
                        prev[activeMoment.id]
                          ? prev
                          : {
                              ...prev,
                              [activeMoment.id]: { w: img.naturalWidth, h: img.naturalHeight },
                            },
                      );
                    }
                  }}
                  style={
                    !reduced && !useContainWithAmbient
                      ? { animationPlayState: isPlaying ? "running" : "paused" }
                      : undefined
                  }
                  className={cn(
                    "relative z-[1] size-full",
                    useContainWithAmbient ? "object-contain" : "object-cover",
                    !reduced && isPlaying && !useContainWithAmbient && "rewind-ken-burns",
                  )}
                />
              ) : (
                <span className="grid size-full place-items-center bg-zinc-900 text-zinc-50">
                  <Film className="size-5 opacity-80" />
                </span>
              )}
            </motion.button>
          </AnimatePresence>

          {!isMobile && !reduced && flashNonce > 0 && (
            <div
              key={`stage-flash-${flashNonce}`}
              aria-hidden
              className="rewind-shutter-flash bg-background pointer-events-none absolute inset-0 z-10"
            />
          )}

          <button
            type="button"
            aria-label={t("rewindOpenLightbox")}
            onClick={(e) => {
              e.stopPropagation();
              triggerLightHaptic();
              onManualInteract();
              onOpenMoment(stop, activeMoment.id);
            }}
            className="absolute top-2 right-2 z-10 grid size-7 touch-manipulation place-items-center rounded-full bg-zinc-900/55 text-zinc-50 backdrop-blur-md transition-all active:scale-[0.97] md:opacity-0 md:group-hover/polaroid:opacity-100 md:focus-visible:opacity-100"
          >
            <Maximize2 className="size-3.5" />
          </button>

          {highlights.length > 1 && (
            <span className="pointer-events-none absolute right-1.5 bottom-1.5 rounded-full bg-zinc-900/75 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-50 tabular-nums">
              {t("rewindHighlightCount", { current: safeIdx + 1, total: highlights.length })}
              {stop.moments.length > highlights.length
                ? ` · ${t("rewindStopTotal", { count: stop.moments.length })}`
                : ""}
            </span>
          )}
        </div>

        <div className="mt-2 flex items-center justify-between gap-2 px-0.5">
          <div className="min-w-0 flex-1">
            <p className="text-foreground truncate text-xs font-semibold">
              {stop.placeName ?? stopDateLabel}
            </p>
            <p
              className={cn(
                "font-handwritten text-muted-foreground leading-tight",
                isMobile ? "truncate text-sm" : "mt-0.5 line-clamp-2 text-base",
              )}
            >
              {activeMoment.caption?.trim() || stopDateLabel}
            </p>
          </div>
          {stop.isTogether && (
            <span
              title={t("rewindTogether")}
              className="bg-glow/35 text-foreground inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
            >
              <span className="bg-ember inline-block size-1.5 rounded-full" />
              <span className="bg-dusk-ink inline-block size-1.5 rounded-full" />
            </span>
          )}
        </div>
      </div>
    </motion.div>
  );
}

function RewindRecapCard({
  trip,
  variant,
  onReplay,
  onClose,
  onShareTrip,
}: {
  trip: TravelTrip;
  variant: "mobile" | "desktop";
  onReplay: () => void;
  onClose: () => void;
  onShareTrip?: (trip: TravelTrip) => void;
}) {
  const t = useTranslations("moments");
  const fmt = useFormat();
  const isMobile = variant === "mobile";

  return (
    <div
      className={cn(
        "border-border/80 overflow-hidden rounded-2xl border",
        isMobile
          ? "bg-background/94 shadow-elevated mx-auto w-full max-w-md backdrop-blur-xl"
          : "bg-card shadow-soft w-full",
      )}
    >
      <div className={cn("relative w-full overflow-hidden", isMobile ? "h-28" : "h-32")}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/illustrations/travel-rewind-cover.webp"
          alt=""
          className="size-full object-cover"
        />
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/illustrations/trip-recap-badge.webp"
          alt=""
          className="absolute right-3 bottom-2 h-14 w-auto object-contain drop-shadow-sm"
        />
        {isMobile && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t("rewindClose")}
            onClick={onClose}
            className="bg-background/85 text-foreground hover:bg-background absolute top-2 right-2 rounded-full"
          >
            <X className="size-3.5" />
          </Button>
        )}
      </div>

      <div className="p-3.5">
        <p className="text-foreground text-sm font-bold tracking-tight">
          {trip.title ?? t("rewindRecapTitle")}
        </p>
        <div className="mt-2.5 grid grid-cols-3 gap-2">
          <div className="bg-muted/70 rounded-xl px-2.5 py-2 text-center">
            <p className="text-muted-foreground text-[10px] font-medium">
              {t("rewindRecapDistance")}
            </p>
            <p className="text-foreground mt-0.5 text-sm font-bold">
              <RollingNumber
                value={Math.round(trip.totalDistanceKm)}
                format={(n) => fmt.distance(n)}
              />
            </p>
          </div>
          <div className="bg-muted/70 rounded-xl px-2.5 py-2 text-center">
            <p className="text-muted-foreground text-[10px] font-medium">{t("rewindRecapStops")}</p>
            <p className="text-foreground mt-0.5 text-sm font-bold">
              <RollingNumber value={trip.stops.length} />
            </p>
          </div>
          <div className="bg-muted/70 rounded-xl px-2.5 py-2 text-center">
            <p className="text-muted-foreground text-[10px] font-medium">
              {t("rewindRecapMoments")}
            </p>
            <p className="text-foreground mt-0.5 text-sm font-bold">
              <RollingNumber value={trip.momentCount} />
            </p>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          {onShareTrip && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="flex-1 rounded-xl"
              onClick={() => onShareTrip(trip)}
            >
              <Send className="size-3.5" />
              {t("rewindShareTrip")}
            </Button>
          )}
          <Button type="button" size="sm" className="flex-1 rounded-xl" onClick={() => onReplay()}>
            <RotateCcw className="size-3.5" />
            {t("rewindReplay")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="rounded-xl"
            onClick={onClose}
          >
            {t("rewindDone")}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function RewindOverlay({
  trips,
  tripIndex,
  timeZone,
  isFullscreen = true,
  onSelectTrip,
  phase,
  stopIndex,
  cardIndex,
  inspectMomentId,
  mapDriftedAway,
  onCardIndexChange,
  onSelectInspectMoment,
  onInspectStop,
  onRecenter,
  onAdvanceLeg,
  onFinishTrip,
  onManualInteract,
  isPlaying,
  speed,
  soundEnabled,
  flashNonce,
  stampInfo,
  onTogglePlay,
  onScrubStop,
  onToggleSpeed,
  onToggleSound,
  onReplay,
  onClose,
  onShareTrip,
  onOpenStopMoment,
}: {
  trips: TravelTrip[];
  tripIndex: number;
  timeZone: string;
  isFullscreen?: boolean;
  hasMonthFilter?: boolean;
  onSelectTrip: (idx: number) => void;
  phase: RewindPhase;
  stopIndex: number;
  cardIndex: number;
  inspectMomentId: string | null;
  mapDriftedAway: boolean;
  onCardIndexChange: (idx: number) => void;
  onSelectInspectMoment: (momentId: string) => void;
  onInspectStop: (stopIdx: number) => void;
  onRecenter: () => void;
  onAdvanceLeg: (fromStopIdx: number) => void;
  onFinishTrip: () => void;
  onManualInteract: () => void;
  isPlaying: boolean;
  speed: RewindSpeed;
  soundEnabled: boolean;
  flashNonce: number;
  stampInfo: { key: string; placeName: string; dateMs: number } | null;
  onTogglePlay: () => void;
  onScrubStop: (idx: number) => void;
  onToggleSpeed: () => void;
  onToggleSound: () => void;
  onReplay: () => void;
  onClose: () => void;
  onShareTrip?: (trip: TravelTrip) => void;
  onOpenStopMoment: (stop: TripStop, momentId?: string) => void;
}) {
  const t = useTranslations("moments");
  const fmt = useFormat();
  const reduced = useReducedMotionSafe();
  const isDesktop = useIsDesktop();

  const trip = trips[tripIndex] ?? trips[0];
  const cumulativeKm = useMemo(() => {
    if (!trip) return 0;
    let sum = 0;
    for (let i = 0; i < Math.min(stopIndex, trip.legs.length); i++) {
      sum += trip.legs[i]?.distanceKm ?? 0;
    }
    return Math.round(sum);
  }, [stopIndex, trip]);

  const activeStop = trip?.stops[stopIndex] ?? trip?.stops[0] ?? null;
  const activeHighlights = useMemo(
    () => (activeStop ? selectStopHighlights(activeStop.moments, 5) : []),
    [activeStop],
  );
  const safeHighlightIdx =
    activeHighlights.length > 0 ? Math.max(0, Math.min(activeHighlights.length - 1, cardIndex)) : 0;
  const slotMs =
    (activeHighlights.length <= 1 ? (reduced ? 1200 : 2400) : reduced ? 800 : 1150) / speed;

  // 단일 적응형 머무름 타이머 (모바일/데스크톱 동시 마운트 시 이중 타이머 방지)
  useEffect(() => {
    if (
      !trip ||
      phase !== "dwelling" ||
      !isPlaying ||
      !activeStop ||
      activeHighlights.length === 0
    ) {
      return;
    }
    const timer = setTimeout(() => {
      if (safeHighlightIdx < activeHighlights.length - 1) {
        onCardIndexChange(safeHighlightIdx + 1);
      } else if (stopIndex < trip.stops.length - 1) {
        onAdvanceLeg(stopIndex);
      } else {
        onFinishTrip();
      }
    }, slotMs);
    return () => clearTimeout(timer);
  }, [
    trip,
    phase,
    isPlaying,
    activeStop,
    activeHighlights.length,
    safeHighlightIdx,
    stopIndex,
    slotMs,
    onCardIndexChange,
    onAdvanceLeg,
    onFinishTrip,
  ]);

  if (!trip || phase === "idle" || !activeStop) return null;

  const activeLeg = phase === "traveling" ? (trip.legs[stopIndex] ?? null) : null;
  const legFromStop = activeLeg ? (trip.stops[stopIndex] ?? null) : null;
  const legToStop = activeLeg ? (trip.stops[stopIndex + 1] ?? null) : null;
  const showPolaroid = shouldShowRewindPolaroid({
    phase,
    hasActiveStop: Boolean(activeStop),
    isFullscreen,
    isPlaying,
  });
  const showStopInspectTray = Boolean(phase === "dwelling" && !isPlaying && activeStop);
  const selectedInspectId = inspectMomentId ?? activeStop.coverMoment.id;
  const dwellMinutes = formatDwellDurationMinutes(activeStop.startAt, activeStop.endAt);

  return (
    <>
      {/* 하늘 시간대 비네트 (좌측/배경 맵 전 뷰포트 공통) */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 z-[390] transition-opacity duration-500"
        style={{ background: skyVignetteBackground(activeStop.skyMood) }}
      />

      {/* 셔터 플래시 */}
      {!reduced && flashNonce > 0 && (
        <div
          key={`flash-${flashNonce}`}
          aria-hidden
          className="rewind-shutter-flash bg-background pointer-events-none absolute inset-0 z-[395]"
        />
      )}

      {/* 동적 SVG 여권 스탬프 */}
      {!reduced && stampInfo && (
        <div
          key={stampInfo.key}
          aria-hidden
          className="rewind-stamp-thump pointer-events-none absolute top-[calc(5.25rem+env(safe-area-inset-top))] right-3 z-[405]"
        >
          <svg
            viewBox="0 0 132 76"
            className="h-16 w-28 drop-shadow-sm"
            style={{ color: "var(--color-ember)" }}
          >
            <rect
              x="3"
              y="3"
              width="126"
              height="70"
              rx="10"
              fill="color-mix(in srgb, var(--background) 82%, transparent)"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeDasharray="6 3"
            />
            <rect
              x="8"
              y="8"
              width="116"
              height="60"
              rx="7"
              fill="none"
              stroke="currentColor"
              strokeWidth="1"
              opacity="0.65"
            />
            <text
              x="66"
              y="33"
              textAnchor="middle"
              fill="currentColor"
              fontSize="12"
              fontWeight="700"
              letterSpacing="0.06em"
            >
              {stampInfo.placeName.slice(0, 14)}
            </text>
            <line
              x1="22"
              y1="43"
              x2="110"
              y2="43"
              stroke="currentColor"
              strokeWidth="1"
              opacity="0.5"
            />
            <text
              x="66"
              y="57"
              textAnchor="middle"
              fill="currentColor"
              fontSize="10"
              fontWeight="600"
              letterSpacing="0.12em"
            >
              {formatStampMonthYear(stampInfo.dateMs, timeZone)}
            </text>
          </svg>
        </div>
      )}

      {/* 모바일 전용 리캡 엔딩 카드 (< md) */}
      <AnimatePresence>
        {phase === "recap" && (
          <motion.div
            initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: 12 }}
            transition={SPRING_GENTLE}
            className="pointer-events-auto absolute inset-x-3 bottom-[calc(0.75rem+env(safe-area-inset-bottom))] z-[410] md:hidden"
          >
            <RewindRecapCard
              trip={trip}
              variant="mobile"
              onReplay={onReplay}
              onClose={onClose}
              onShareTrip={onShareTrip}
            />
          </motion.div>
        )}
      </AnimatePresence>

      {/* 모바일 전용 하단 스토리 카드 + 모핑 필 컨트롤러 (< md) */}
      {phase !== "recap" && (
        <div className="pointer-events-none absolute inset-x-3 bottom-[calc(0.75rem+env(safe-area-inset-bottom))] z-[402] flex flex-col items-center md:hidden">
          <AnimatePresence>
            {showPolaroid && (
              <div className="pointer-events-auto w-full max-w-md">
                <StopPolaroidCard
                  stop={activeStop}
                  stopIdx={stopIndex}
                  cardIndex={cardIndex}
                  overrideMomentId={!isPlaying ? inspectMomentId : null}
                  timeZone={timeZone}
                  isPlaying={isPlaying}
                  speed={speed}
                  variant="mobile"
                  allowVideo={!isDesktop}
                  onCardIndexChange={onCardIndexChange}
                  onManualInteract={onManualInteract}
                  onOpenMoment={onOpenStopMoment}
                />
              </div>
            )}
          </AnimatePresence>

          {phase === "traveling" && activeLeg && legFromStop && legToStop && (
            <div className="bg-background/92 border-border/80 shadow-soft pointer-events-auto mb-2 flex w-full max-w-md items-center justify-between gap-2 rounded-full border px-3 py-1.5 text-xs backdrop-blur-md">
              <div className="min-w-0 flex-1 truncate">
                <span className="text-foreground font-semibold">
                  {legFromStop.placeName ?? t("rewindJumpDeparture")}
                </span>
                <span className="text-muted-foreground mx-1">→</span>
                <span className="text-foreground font-semibold">
                  {legToStop.placeName ?? t("rewindJumpArrival")}
                </span>
                <span className="text-muted-foreground ml-1.5 tabular-nums">
                  · {fmt.distance(activeLeg.distanceKm)}
                </span>
              </div>
              {!isPlaying && (
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onInspectStop(stopIndex)}
                    className="bg-muted hover:bg-muted/80 text-foreground rounded-full px-2 py-0.5 text-[11px] font-medium"
                  >
                    {t("rewindJumpDeparture")}
                  </button>
                  <button
                    type="button"
                    onClick={() => onInspectStop(stopIndex + 1)}
                    className="bg-muted hover:bg-muted/80 text-foreground rounded-full px-2 py-0.5 text-[11px] font-medium"
                  >
                    {t("rewindJumpArrival")}
                  </button>
                </div>
              )}
            </div>
          )}

          <motion.div
            layout={!reduced}
            transition={SPRING_GENTLE}
            className="bg-background/88 border-border/80 shadow-elevated pointer-events-auto relative z-10 w-full max-w-md rounded-2xl border px-3 py-2.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.22)] backdrop-blur-xl"
          >
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="xs"
                  className="h-7 shrink-0 rounded-full px-2.5 text-[11px] font-semibold"
                  aria-label={isPlaying ? t("rewindPause") : t("rewindResume")}
                  onClick={onTogglePlay}
                >
                  {isPlaying ? (
                    <Pause className="size-3.5" />
                  ) : (
                    <>
                      <Play className="size-3 fill-current" />
                      <span>{t("rewindResume")}</span>
                    </>
                  )}
                </Button>

                <div className="min-w-0 flex-1">
                  <MagneticScrubber
                    count={trip.stops.length}
                    activeIndex={stopIndex}
                    onChange={onScrubStop}
                    ariaLabel={t("rewindScrubber")}
                  />
                </div>

                {!isPlaying && mapDriftedAway && (
                  <button
                    type="button"
                    onClick={onRecenter}
                    className="bg-muted text-foreground hover:bg-muted/80 inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-[11px] font-semibold"
                  >
                    <Crosshair className="size-3" />
                    <span>{t("rewindRecenter")}</span>
                  </button>
                )}

                <button
                  type="button"
                  aria-label={t("rewindSpeed", { speed })}
                  onClick={onToggleSpeed}
                  className="bg-muted text-foreground hover:bg-muted/80 shrink-0 rounded-full px-2 py-1 text-[11px] font-semibold tabular-nums"
                >
                  {speed}x
                </button>

                {onShareTrip && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t("rewindShareTrip")}
                    onClick={() => onShareTrip(trip)}
                  >
                    <Send className="size-3.5" />
                  </Button>
                )}

                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={soundEnabled ? t("rewindSoundOff") : t("rewindSoundOn")}
                  onClick={onToggleSound}
                >
                  {soundEnabled ? (
                    <Volume2 className="size-3.5" />
                  ) : (
                    <VolumeX className="size-3.5" />
                  )}
                </Button>

                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t("rewindClose")}
                  onClick={onClose}
                >
                  <X className="size-3.5" />
                </Button>
              </div>

              <div className="text-muted-foreground flex items-center justify-between gap-2 px-1 text-[11px]">
                <div className="flex min-w-0 items-center gap-1.5">
                  {trips.length >= 2 && (
                    <TripSwitcherPopover
                      trips={trips}
                      tripIndex={tripIndex}
                      timeZone={timeZone}
                      isFullscreen={isFullscreen}
                      onOpen={onManualInteract}
                      onSelectTrip={onSelectTrip}
                    />
                  )}
                  <span className="text-foreground truncate font-medium">
                    {activeStop.placeName ?? trip.title ?? t("rewindStart")}
                  </span>
                </div>
                <span className="shrink-0 tabular-nums">
                  <RollingNumber value={stopIndex + 1} /> / {trip.stops.length} ·{" "}
                  <RollingNumber value={cumulativeKm} format={(n) => fmt.distance(n)} />
                </span>
              </div>

              {showStopInspectTray && (
                <div className="border-border/60 mt-0.5 flex flex-col gap-1.5 border-t pt-2">
                  <div className="text-muted-foreground flex items-center justify-between gap-2 px-0.5 text-[11px]">
                    <span className="truncate tabular-nums">
                      {formatClockHm(activeStop.startAt, timeZone)} –{" "}
                      {formatClockHm(activeStop.endAt, timeZone)}
                      {dwellMinutes > 0 &&
                        ` · ${t("rewindDwellMinutes", { minutes: dwellMinutes })}`}
                      {" · "}
                      {t("rewindStopTotal", { count: activeStop.moments.length })}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t("rewindOpenLightbox")}
                      onClick={() => onOpenStopMoment(activeStop, selectedInspectId)}
                    >
                      <Maximize2 className="size-3.5" />
                    </Button>
                  </div>

                  <div
                    aria-label={t("rewindInspectFilmstrip")}
                    className="chat-scrollbar flex items-center gap-1.5 overflow-x-auto py-0.5"
                  >
                    {activeStop.moments.map((m) => {
                      const selected = m.id === selectedInspectId;
                      const src = m.thumbUrl ?? (m.mediaKind === "image" ? m.mediaUrl : null);
                      return (
                        <button
                          key={m.id}
                          type="button"
                          aria-label={m.caption ?? t("viewOriginal")}
                          onClick={() => {
                            if (selected) {
                              onOpenStopMoment(activeStop, m.id);
                            } else {
                              triggerLightHaptic();
                              onSelectInspectMoment(m.id);
                            }
                          }}
                          className={cn(
                            "relative size-10 shrink-0 overflow-hidden rounded-lg transition-all",
                            selected
                              ? "ring-primary scale-105 opacity-100 ring-2"
                              : "opacity-65 hover:opacity-100",
                          )}
                        >
                          {src ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={src}
                              alt=""
                              decoding="async"
                              className="size-full object-cover"
                            />
                          ) : (
                            <span className="grid size-full place-items-center bg-zinc-900 text-zinc-50">
                              <Film className="size-3.5" />
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </motion.div>
        </div>
      )}
    </>
  );
}

export function RewindDesktopStagePanel({
  trips,
  tripIndex,
  timeZone,
  phase,
  stopIndex,
  cardIndex,
  inspectMomentId,
  mapDriftedAway,
  isPlaying,
  speed,
  soundEnabled,
  flashNonce,
  onSelectTrip,
  onCardIndexChange,
  onSelectInspectMoment,
  onInspectStop,
  onRecenter,
  onManualInteract,
  onTogglePlay,
  onScrubStop,
  onToggleSpeed,
  onToggleSound,
  onReplay,
  onClose,
  onShareTrip,
  onOpenStopMoment,
}: {
  trips: TravelTrip[];
  tripIndex: number;
  timeZone: string;
  phase: RewindPhase;
  stopIndex: number;
  cardIndex: number;
  inspectMomentId: string | null;
  mapDriftedAway: boolean;
  isPlaying: boolean;
  speed: RewindSpeed;
  soundEnabled: boolean;
  flashNonce: number;
  onSelectTrip: (idx: number) => void;
  onCardIndexChange: (idx: number) => void;
  onSelectInspectMoment: (momentId: string) => void;
  onInspectStop: (stopIdx: number) => void;
  onRecenter: () => void;
  onManualInteract: () => void;
  onTogglePlay: () => void;
  onScrubStop: (idx: number) => void;
  onToggleSpeed: () => void;
  onToggleSound: () => void;
  onReplay: () => void;
  onClose: () => void;
  onShareTrip?: (trip: TravelTrip) => void;
  onOpenStopMoment: (stop: TripStop, momentId?: string) => void;
}) {
  const t = useTranslations("moments");
  const fmt = useFormat();
  const reduced = useReducedMotionSafe();
  const isDesktop = useIsDesktop();

  const trip = trips[tripIndex] ?? trips[0];
  const cumulativeKm = useMemo(() => {
    if (!trip) return 0;
    let sum = 0;
    for (let i = 0; i < Math.min(stopIndex, trip.legs.length); i++) {
      sum += trip.legs[i]?.distanceKm ?? 0;
    }
    return Math.round(sum);
  }, [stopIndex, trip]);

  if (!trip || phase === "idle") return null;

  const activeStop = trip.stops[stopIndex] ?? trip.stops[0];
  if (!activeStop) return null;

  const activeLeg = phase === "traveling" ? (trip.legs[stopIndex] ?? null) : null;
  const legFromStop = activeLeg ? (trip.stops[stopIndex] ?? null) : null;
  const legToStop = activeLeg ? (trip.stops[stopIndex + 1] ?? null) : null;
  const selectedInspectId = inspectMomentId ?? activeStop.coverMoment.id;
  const dwellMinutes = formatDwellDurationMinutes(activeStop.startAt, activeStop.endAt);
  const modeIconPath =
    activeLeg?.mode === "flight"
      ? PLANE_SVG_PATH
      : activeLeg?.mode === "transit"
        ? TRANSIT_SVG_PATH
        : WALK_SVG_PATH;
  const modeLabel =
    activeLeg?.mode === "flight"
      ? t("rewindModeFlight")
      : activeLeg?.mode === "transit"
        ? t("rewindModeTransit")
        : t("rewindModeWalk");

  return (
    <aside className="border-border/70 bg-background/95 hidden md:flex md:w-[400px] md:shrink-0 md:flex-col md:border-l lg:w-[440px]">
      {/* 상단 헤더 */}
      <div className="border-border/70 flex items-center justify-between gap-2 border-b px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          {trips.length >= 2 ? (
            <TripSwitcherPopover
              trips={trips}
              tripIndex={tripIndex}
              timeZone={timeZone}
              isFullscreen
              direction="down"
              onOpen={onManualInteract}
              onSelectTrip={onSelectTrip}
            />
          ) : (
            <span className="text-foreground truncate text-sm font-semibold">
              {trip.title?.trim() || t("rewindTripDefault", { index: tripIndex + 1 })}
            </span>
          )}
          <span className="text-muted-foreground shrink-0 text-xs font-medium tabular-nums">
            <RollingNumber value={stopIndex + 1} /> / {trip.stops.length} ·{" "}
            <RollingNumber value={cumulativeKm} format={(n) => fmt.distance(n)} />
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {onShareTrip && phase !== "recap" && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-label={t("rewindShareTrip")}
              onClick={() => onShareTrip(trip)}
            >
              <Send className="size-3.5" />
              <span>{t("rewindShareTrip")}</span>
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t("rewindClose")}
            onClick={onClose}
          >
            <X className="size-4" />
          </Button>
        </div>
      </div>

      {/* 메인 스토리 스테이지 */}
      <div className="chat-scrollbar flex flex-1 flex-col overflow-y-auto p-4">
        <div className="my-auto">
          <AnimatePresence mode="wait">
            {phase === "traveling" && activeLeg && legFromStop && legToStop && (
              <motion.div
                key={`transit-${stopIndex}`}
                initial={reduced ? { opacity: 0 } : { opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reduced ? { opacity: 0 } : { opacity: 0, y: -10 }}
                transition={SPRING_SNAPPY}
                className="bg-card border-border/70 shadow-soft rounded-2xl border p-5"
              >
                <div className="flex items-center gap-3">
                  <span className="bg-muted grid size-10 shrink-0 place-items-center rounded-full">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="var(--color-ember)">
                      <path d={modeIconPath} />
                    </svg>
                  </span>
                  <div className="min-w-0">
                    <span className="bg-muted text-foreground inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold">
                      {t("rewindMovingTo")}
                    </span>
                    <p className="text-muted-foreground mt-1 text-xs tabular-nums">
                      {modeLabel} · {fmt.distance(activeLeg.distanceKm)}
                    </p>
                  </div>
                </div>

                <div className="mt-4 space-y-2">
                  <div>
                    <p className="text-muted-foreground text-[11px]">{t("rewindJumpDeparture")}</p>
                    <p className="text-foreground truncate text-sm font-semibold">
                      {legFromStop.placeName ?? t("rewindJumpDeparture")}
                    </p>
                  </div>
                  <div className="text-muted-foreground pl-1 text-xs">↓</div>
                  <div>
                    <p className="text-muted-foreground text-[11px]">{t("rewindJumpArrival")}</p>
                    <p className="text-foreground truncate text-base font-bold">
                      {legToStop.placeName ?? t("rewindJumpArrival")}
                    </p>
                  </div>
                </div>

                {!isPlaying && (
                  <div className="mt-4 flex items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="flex-1 rounded-xl"
                      onClick={() => onInspectStop(stopIndex)}
                    >
                      {t("rewindJumpDeparture")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="flex-1 rounded-xl"
                      onClick={() => onInspectStop(stopIndex + 1)}
                    >
                      {t("rewindJumpArrival")}
                    </Button>
                  </div>
                )}
              </motion.div>
            )}

            {phase === "dwelling" && (
              <motion.div
                key={`dwell-${activeStop.id}`}
                initial={reduced ? { opacity: 0 } : { opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reduced ? { opacity: 0 } : { opacity: 0, y: -8 }}
                transition={SPRING_SNAPPY}
                className="flex flex-col gap-3"
              >
                <StopPolaroidCard
                  stop={activeStop}
                  stopIdx={stopIndex}
                  cardIndex={cardIndex}
                  overrideMomentId={!isPlaying ? inspectMomentId : null}
                  timeZone={timeZone}
                  isPlaying={isPlaying}
                  speed={speed}
                  variant="desktop"
                  allowVideo={isDesktop}
                  flashNonce={flashNonce}
                  onCardIndexChange={onCardIndexChange}
                  onManualInteract={onManualInteract}
                  onOpenMoment={onOpenStopMoment}
                />

                {!isPlaying && (
                  <div className="bg-card border-border/70 rounded-2xl border p-3">
                    <div className="text-muted-foreground mb-2 flex items-center justify-between gap-2 text-[11px]">
                      <span className="truncate tabular-nums">
                        {formatClockHm(activeStop.startAt, timeZone)} –{" "}
                        {formatClockHm(activeStop.endAt, timeZone)}
                        {dwellMinutes > 0 &&
                          ` · ${t("rewindDwellMinutes", { minutes: dwellMinutes })}`}
                        {" · "}
                        {t("rewindStopTotal", { count: activeStop.moments.length })}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={t("rewindOpenLightbox")}
                        onClick={() => onOpenStopMoment(activeStop, selectedInspectId)}
                      >
                        <Maximize2 className="size-3.5" />
                      </Button>
                    </div>

                    <div
                      aria-label={t("rewindInspectFilmstrip")}
                      className="chat-scrollbar flex items-center gap-1.5 overflow-x-auto py-0.5"
                    >
                      {activeStop.moments.map((m) => {
                        const selected = m.id === selectedInspectId;
                        const src = m.thumbUrl ?? (m.mediaKind === "image" ? m.mediaUrl : null);
                        return (
                          <button
                            key={m.id}
                            type="button"
                            aria-label={m.caption ?? t("viewOriginal")}
                            onClick={() => {
                              if (selected) {
                                onOpenStopMoment(activeStop, m.id);
                              } else {
                                triggerLightHaptic();
                                onSelectInspectMoment(m.id);
                              }
                            }}
                            className={cn(
                              "relative size-12 shrink-0 overflow-hidden rounded-lg transition-all",
                              selected
                                ? "ring-primary scale-105 opacity-100 ring-2"
                                : "opacity-65 hover:opacity-100",
                            )}
                          >
                            {src ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={src}
                                alt=""
                                decoding="async"
                                className="size-full object-cover"
                              />
                            ) : (
                              <span className="grid size-full place-items-center bg-zinc-900 text-zinc-50">
                                <Film className="size-4" />
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </motion.div>
            )}

            {phase === "recap" && (
              <motion.div
                key="recap-desktop"
                initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: 8 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: 8 }}
                transition={SPRING_GENTLE}
              >
                <RewindRecapCard
                  trip={trip}
                  variant="desktop"
                  onReplay={onReplay}
                  onClose={onClose}
                  onShareTrip={onShareTrip}
                />
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      {/* 하단 고정 컨트롤 독 */}
      <div className="border-border/70 border-t p-3.5">
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="xs"
            className="h-7 shrink-0 rounded-full px-2.5 text-[11px] font-semibold"
            aria-label={
              phase === "recap"
                ? t("rewindReplay")
                : isPlaying
                  ? t("rewindPause")
                  : t("rewindResume")
            }
            onClick={phase === "recap" ? onReplay : onTogglePlay}
          >
            {phase === "recap" ? (
              <>
                <RotateCcw className="size-3" />
                <span>{t("rewindReplay")}</span>
              </>
            ) : isPlaying ? (
              <Pause className="size-3.5" />
            ) : (
              <>
                <Play className="size-3 fill-current" />
                <span>{t("rewindResume")}</span>
              </>
            )}
          </Button>

          <div className="min-w-0 flex-1">
            <MagneticScrubber
              count={trip.stops.length}
              activeIndex={stopIndex}
              onChange={onScrubStop}
              ariaLabel={t("rewindScrubber")}
            />
          </div>

          {!isPlaying && mapDriftedAway && (
            <button
              type="button"
              onClick={onRecenter}
              className="bg-muted text-foreground hover:bg-muted/80 inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-[11px] font-semibold"
            >
              <Crosshair className="size-3" />
              <span>{t("rewindRecenter")}</span>
            </button>
          )}

          <button
            type="button"
            aria-label={t("rewindSpeed", { speed })}
            onClick={onToggleSpeed}
            className="bg-muted text-foreground hover:bg-muted/80 shrink-0 rounded-full px-2 py-1 text-[11px] font-semibold tabular-nums"
          >
            {speed}x
          </button>

          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={soundEnabled ? t("rewindSoundOff") : t("rewindSoundOn")}
            onClick={onToggleSound}
          >
            {soundEnabled ? <Volume2 className="size-3.5" /> : <VolumeX className="size-3.5" />}
          </Button>
        </div>
      </div>
    </aside>
  );
}
