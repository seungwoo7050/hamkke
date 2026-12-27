"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import {
  ChevronLeft,
  ChevronRight,
  Expand,
  Film,
  Heart,
  LocateFixed,
  MapPin,
  Maximize2,
  Pencil,
  Play,
  Route,
  Send,
  X,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { Dialog as DialogPrimitive } from "radix-ui";
import {
  AttributionControl,
  MapContainer,
  Marker,
  Polyline,
  TileLayer,
  useMap,
  useMapEvents,
  ZoomControl,
} from "react-leaflet";
import Supercluster from "supercluster";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { useFormat } from "@/i18n/use-format";
import { momentYmd } from "@/lib/datetime";
import { buildCurvedRouteSegments } from "@/lib/map-route";
import { getAtlasTileConfig, usePrefersDark } from "@/lib/map-tiles";
import { classifyMediaOrientation } from "@/lib/media-aspect";
import { useReducedMotionSafe } from "@/lib/motion";
import {
  extractTogetherMomentIds,
  filterMomentsInViewport,
  groupMomentsIntoRegions,
  resolveClusterTapDecision,
  resolveDefaultTripIndex,
  resolveFitAllCameraTarget,
  resolveInitialMapTarget,
  resolvePreferredRegion,
  resolveRegionCameraTarget,
  type MapCameraTarget,
  type MapRegion,
  type ViewportBbox,
} from "@/lib/moment-map-regions";
import {
  isClusterPinSelected,
  resolveActiveCarousel,
  resolveInitialFocusId,
  resolveInitialRewindLaunch,
  resolveRewindCloseExpandedState,
  shouldHandleMapSpaceShortcut,
  shouldRenderStaticMapLayers,
} from "@/lib/moment-map-state";
import {
  buildMomentToTripStopMap,
  clampRewindIndices,
  segmentTravelTrips,
  type TravelTrip,
} from "@/lib/travel-rewind";
import { ChatShareSheet, type ChatShareTarget } from "./chat-share-sheet";
import { useMyTimeZone, useSpace } from "./space-context";
import {
  playShutterSound,
  playStampSound,
  RewindDesktopStagePanel,
  RewindImperativeLayer,
  RewindOverlay,
  type RewindPhase,
  type RewindSpeed,
} from "./moment-map-rewind";

export type MapMoment = {
  id: string;
  mediaUrl: string;
  thumbUrl?: string | null;
  mediaKind: "image" | "video";
  caption: string | null;
  takenAt: Date | string | null;
  takenAtPrecision?: "exact" | "dateOnly";
  createdAt: Date | string;
  lat: number | null;
  lng: number | null;
  placeName: string | null;
  width?: number | null;
  height?: number | null;
  metaStatus?: "normal" | "suspect" | "verified";
  metaFlaggedFields?: string[];
  metaFlaggedReason?: string | null;
  uploaderId: string;
};

type ValidMapMoment = MapMoment & { lat: number; lng: number };

type PointProps = {
  cluster?: false;
  momentId: string;
  thumb: string | null;
  mediaKind: "image" | "video";
  time: number;
};

type ClusterProps = {
  coverThumb: string | null;
  secondThumb: string | null;
  coverKind: "image" | "video";
  latestTime: number;
};

const MAX_RENDERED_MARKERS = 40;
const MAX_ICON_CACHE = 200;
const MAX_STRIP_ITEMS = 36;
const iconCache = new Map<string, L.DivIcon>();

type CameraCommand = {
  nonce: number;
  target: MapCameraTarget;
  animate: boolean;
  padding?: [number, number];
};

function applyCameraTarget(
  map: L.Map,
  target: MapCameraTarget,
  animate: boolean,
  padding: [number, number] = [36, 36],
) {
  if (target.kind === "bounds") {
    map.fitBounds(target.bounds, {
      padding,
      maxZoom: target.maxZoom,
      animate,
    });
  } else {
    map.setView(target.center, target.zoom, { animate });
  }
}

function escapeAttr(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
}

function cacheIcon(key: string, factory: () => L.DivIcon): L.DivIcon {
  const cached = iconCache.get(key);
  if (cached) return cached;
  const created = factory();
  if (iconCache.size >= MAX_ICON_CACHE) {
    const oldest = iconCache.keys().next().value;
    if (oldest !== undefined) iconCache.delete(oldest);
  }
  iconCache.set(key, created);
  return created;
}

function getSinglePinIcon(
  thumb: string | null,
  mediaKind: "image" | "video",
  selected: boolean,
  routeRole?: "start" | "end",
) {
  const key = `s:${thumb ?? "none"}:${mediaKind}:${selected ? 1 : 0}:${routeRole ?? ""}`;
  return cacheIcon(key, () => {
    const ring = selected ? "var(--color-ember)" : "var(--background)";
    const scale = selected ? "transform:scale(1.1);" : "";
    const shadow = selected ? "0 8px 24px rgba(24,24,27,0.38)" : "0 4px 14px rgba(24,24,27,0.28)";
    const inner = thumb
      ? `<img src="${escapeAttr(thumb)}" alt="" style="width:100%;height:100%;object-fit:cover;display:block;" />`
      : `<span style="display:flex;width:100%;height:100%;align-items:center;justify-content:center;background:#18181b;color:#fafafa;font-size:14px;">▶</span>`;
    const videoDot =
      mediaKind === "video" && thumb
        ? `<span style="position:absolute;right:3px;bottom:3px;width:14px;height:14px;border-radius:9999px;background:rgba(24,24,27,0.72);color:#fafafa;font-size:8px;display:flex;align-items:center;justify-content:center;">▶</span>`
        : "";
    const roleDot = routeRole
      ? `<span style="position:absolute;top:-4px;left:-4px;width:11px;height:11px;border-radius:9999px;background:${
          routeRole === "start" ? "var(--dusk-ink, #4b4468)" : "var(--color-ember)"
        };border:2px solid var(--background);"></span>`
      : "";

    return L.divIcon({
      className: "",
      html: `<div style="position:relative;width:44px;height:50px;${scale}transition:transform 150ms cubic-bezier(0.32,0.72,0,1);">
        <div style="position:relative;width:44px;height:44px;border-radius:12px;overflow:hidden;border:2.5px solid ${ring};box-shadow:${shadow};background:var(--muted);">
          ${inner}${videoDot}
        </div>
        ${roleDot}
        <div style="width:10px;height:10px;margin:-6px auto 0;transform:rotate(45deg);background:${ring};border-radius:1px;"></div>
      </div>`,
      iconSize: [44, 50],
      iconAnchor: [22, 48],
    });
  });
}

function getClusterPinIcon(
  coverThumb: string | null,
  secondThumb: string | null,
  coverKind: "image" | "video",
  count: number,
  selected: boolean,
) {
  const badgeText = count > 99 ? "99+" : String(count);
  const key = `c:${coverThumb ?? "none"}:${secondThumb ?? "none"}:${coverKind}:${badgeText}:${selected ? 1 : 0}`;
  return cacheIcon(key, () => {
    const ring = selected ? "var(--color-ember)" : "var(--background)";
    const scale = selected ? "transform:scale(1.08);" : "";
    const backContent = secondThumb
      ? `<img src="${escapeAttr(secondThumb)}" alt="" style="width:100%;height:100%;object-fit:cover;display:block;opacity:0.85;" />`
      : "";
    const frontContent = coverThumb
      ? `<img src="${escapeAttr(coverThumb)}" alt="" style="width:100%;height:100%;object-fit:cover;display:block;" />`
      : `<span style="display:flex;width:100%;height:100%;align-items:center;justify-content:center;background:#18181b;color:#fafafa;font-size:15px;">▶</span>`;

    return L.divIcon({
      className: "",
      html: `<div style="position:relative;width:54px;height:56px;${scale}transition:transform 150ms cubic-bezier(0.32,0.72,0,1);">
        <div style="position:absolute;top:2px;left:1px;width:46px;height:46px;border-radius:12px;overflow:hidden;transform:rotate(-7deg);background:var(--muted);border:2px solid var(--background);box-shadow:0 3px 10px rgba(24,24,27,0.22);">
          ${backContent}
        </div>
        <div style="position:relative;margin:4px 0 0 4px;width:46px;height:46px;border-radius:12px;overflow:hidden;border:2.5px solid ${ring};box-shadow:0 8px 22px rgba(24,24,27,0.34);background:var(--muted);">
          ${frontContent}
        </div>
        <span style="position:absolute;top:-3px;right:-2px;min-width:20px;height:20px;padding:0 5px;border-radius:9999px;background:var(--color-ember);color:#18181b;font-size:11px;font-weight:700;font-variant-numeric:tabular-nums;display:flex;align-items:center;justify-content:center;border:2px solid var(--background);box-shadow:0 2px 6px rgba(24,24,27,0.28);">${badgeText}</span>
      </div>`,
      iconSize: [54, 56],
      iconAnchor: [27, 50],
    });
  });
}

const MemoMarker = memo(function MemoMarker({
  position,
  icon,
  onClick,
}: {
  position: [number, number];
  icon: L.DivIcon;
  onClick: () => void;
}) {
  return (
    <Marker
      position={position}
      icon={icon}
      eventHandlers={{
        click: (e) => {
          L.DomEvent.stopPropagation(e);
          onClick();
        },
      }}
    />
  );
});

function MapController({
  initialTarget,
  fallbackCenter,
  initialCamera,
  cameraCommand,
  focusPoint,
  isRewindActive,
  isRewindTheater,
  onViewportChange,
  onMapClick,
}: {
  initialTarget: MapCameraTarget | null;
  fallbackCenter: [number, number];
  initialCamera: { center: [number, number]; zoom: number } | null;
  cameraCommand: CameraCommand | null;
  focusPoint: ValidMapMoment | null;
  isRewindActive: boolean;
  isRewindTheater: boolean;
  onViewportChange: (
    paddedBbox: ViewportBbox,
    exactBbox: ViewportBbox,
    zoom: number,
    exactCenter: [number, number],
    exactZoom: number,
  ) => void;
  onMapClick: () => void;
}) {
  const map = useMap();
  const initialFitDoneRef = useRef(false);
  const lastCommandNonceRef = useRef(cameraCommand?.nonce ?? 0);
  const lastFocusIdRef = useRef<string | null>(resolveInitialFocusId(initialCamera, focusPoint));
  const prevTheaterRef = useRef(isRewindTheater);

  const emitViewport = useCallback(() => {
    const raw = map.getBounds();
    const padded = raw.pad(0.15);
    const c = map.getCenter();
    onViewportChange(
      [padded.getWest(), padded.getSouth(), padded.getEast(), padded.getNorth()],
      [raw.getWest(), raw.getSouth(), raw.getEast(), raw.getNorth()],
      Math.round(map.getZoom()),
      [c.lat, c.lng],
      map.getZoom(),
    );
  }, [map, onViewportChange]);

  useMapEvents({
    moveend: emitViewport,
    zoomend: emitViewport,
    click: onMapClick,
  });

  useEffect(() => {
    map.invalidateSize();
    if (!initialFitDoneRef.current) {
      initialFitDoneRef.current = true;
      if (initialCamera) {
        map.setView(initialCamera.center, initialCamera.zoom, { animate: false });
      } else if (!focusPoint) {
        if (initialTarget) {
          applyCameraTarget(map, initialTarget, false);
        } else {
          map.setView(fallbackCenter, 13, { animate: false });
        }
      }
    }
    emitViewport();
  }, [map, emitViewport, initialCamera, initialTarget, fallbackCenter, focusPoint]);

  useEffect(() => {
    if (!cameraCommand || cameraCommand.nonce === lastCommandNonceRef.current) return;
    lastCommandNonceRef.current = cameraCommand.nonce;
    applyCameraTarget(map, cameraCommand.target, cameraCommand.animate, cameraCommand.padding);
  }, [map, cameraCommand]);

  useEffect(() => {
    if (!focusPoint) {
      lastFocusIdRef.current = null;
      return;
    }
    if (isRewindActive || lastFocusIdRef.current === focusPoint.id) return;
    lastFocusIdRef.current = focusPoint.id;
    map.flyTo([focusPoint.lat, focusPoint.lng], Math.max(map.getZoom(), 15), { duration: 0.45 });
  }, [map, focusPoint, isRewindActive]);

  useEffect(() => {
    if (prevTheaterRef.current === isRewindTheater) return;
    prevTheaterRef.current = isRewindTheater;
    const raf = requestAnimationFrame(() => {
      map.invalidateSize();
    });
    return () => cancelAnimationFrame(raf);
  }, [map, isRewindTheater]);

  return null;
}

function AtlasViewportLayer({
  index,
  pointById,
  selectedId,
  selectedClusterId,
  hideMarkers,
  isRewindTheater,
  routeStartId,
  routeEndId,
  showRoute,
  initialTarget,
  fallbackCenter,
  initialCamera,
  cameraCommand,
  focusPoint,
  onExactViewportChange,
  onSelectCluster,
  onSelectSingle,
  onMapClick,
}: {
  index: Supercluster<PointProps, ClusterProps>;
  pointById: Map<string, ValidMapMoment>;
  selectedId: string | null;
  selectedClusterId: number | null;
  hideMarkers: boolean;
  isRewindTheater: boolean;
  routeStartId: string | null;
  routeEndId: string | null;
  showRoute: boolean;
  initialTarget: MapCameraTarget | null;
  fallbackCenter: [number, number];
  initialCamera: { center: [number, number]; zoom: number } | null;
  cameraCommand: CameraCommand | null;
  focusPoint: ValidMapMoment | null;
  onExactViewportChange: (bbox: ViewportBbox, center: [number, number], zoom: number) => void;
  onSelectCluster: (clusterId: number, zoom: number) => void;
  onSelectSingle: (momentId: string) => void;
  onMapClick: () => void;
}) {
  const [viewport, setViewport] = useState<{
    bbox: ViewportBbox;
    zoom: number;
  }>({
    bbox: [-180, -85, 180, 85],
    zoom: 3,
  });

  const handleViewportChange = useCallback(
    (
      paddedBbox: ViewportBbox,
      exactBbox: ViewportBbox,
      zoom: number,
      exactCenter: [number, number],
      exactZoom: number,
    ) => {
      setViewport({ bbox: paddedBbox, zoom });
      onExactViewportChange(exactBbox, exactCenter, exactZoom);
    },
    [onExactViewportChange],
  );

  const clusters = useMemo(() => {
    if (hideMarkers) return [];
    const raw = index.getClusters(viewport.bbox, viewport.zoom);
    return raw.slice(0, MAX_RENDERED_MARKERS);
  }, [hideMarkers, index, viewport]);

  return (
    <>
      <MapController
        initialTarget={initialTarget}
        fallbackCenter={fallbackCenter}
        initialCamera={initialCamera}
        cameraCommand={cameraCommand}
        focusPoint={focusPoint}
        isRewindActive={hideMarkers}
        isRewindTheater={isRewindTheater}
        onViewportChange={handleViewportChange}
        onMapClick={onMapClick}
      />
      {!hideMarkers &&
        clusters.map((feature) => {
          const [lng, lat] = feature.geometry.coordinates as [number, number];
          const props = feature.properties;

          if (props.cluster === true) {
            const clusterSelected = isClusterPinSelected({
              clusterId: props.cluster_id,
              selectedClusterId,
              selectedMomentId: selectedId,
              getLeafMomentIds: () =>
                index.getLeaves(props.cluster_id, 50).map((leaf) => leaf.properties.momentId),
            });
            const icon = getClusterPinIcon(
              props.coverThumb,
              props.secondThumb,
              props.coverKind,
              props.point_count,
              clusterSelected,
            );
            return (
              <MemoMarker
                key={`cluster-${props.cluster_id}`}
                position={[lat, lng]}
                icon={icon}
                onClick={() => onSelectCluster(props.cluster_id, viewport.zoom)}
              />
            );
          }

          const moment = pointById.get(props.momentId);
          if (!moment) return null;
          const routeRole = showRoute
            ? moment.id === routeStartId
              ? "start"
              : moment.id === routeEndId
                ? "end"
                : undefined
            : undefined;
          const icon = getSinglePinIcon(
            props.thumb,
            props.mediaKind,
            selectedId === moment.id,
            routeRole,
          );
          return (
            <MemoMarker
              key={moment.id}
              position={[lat, lng]}
              icon={icon}
              onClick={() => onSelectSingle(moment.id)}
            />
          );
        })}
    </>
  );
}

/**
 * 위치 메타데이터가 기록된 사진·영상을 CARTO 에디토리얼 지도 + Supercluster 포토 스택 핀,
 * 전체화면 확장 시트, 클러스터 스와이프 캐러셀, 부드러운 곡선 동선으로 시각화한다.
 */
export function MomentMap({
  points,
  focusMomentId,
  autoRewindMomentId,
  modalOpen = false,
  onFocusHandled,
  onOpenMoment,
  onEditMoment,
}: {
  points: MapMoment[];
  focusMomentId?: string | null;
  autoRewindMomentId?: string | null;
  modalOpen?: boolean;
  onFocusHandled?: () => void;
  onOpenMoment: (momentId: string, scopedItems?: MapMoment[]) => void;
  onEditMoment?: (moment: MapMoment) => void;
}) {
  const t = useTranslations("moments");
  const fmt = useFormat();
  const userTimeZone = useMyTimeZone();
  const { currentUserId, summary } = useSpace();
  const myLocation = summary.me.location ?? null;
  const isDark = usePrefersDark();
  const reduced = useReducedMotionSafe();
  const tileConfig = useMemo(() => getAtlasTileConfig(isDark), [isDark]);

  const initialRewind = useMemo(
    () => resolveInitialRewindLaunch(points, autoRewindMomentId),
    [points, autoRewindMomentId],
  );
  const effectiveFocusMomentId =
    focusMomentId ?? (autoRewindMomentId && !initialRewind ? autoRewindMomentId : null);

  const [expanded, setExpanded] = useState(() => initialRewind !== null);
  const [rewindAutoExpanded, setRewindAutoExpanded] = useState(() => initialRewind !== null);
  const [shareTarget, setShareTarget] = useState<ChatShareTarget | null>(null);
  const [showRoute, setShowRoute] = useState(false);
  const [monthFilter, setMonthFilter] = useState<string>("all");
  const [togetherOnly, setTogetherOnly] = useState(false);
  const [selectedRegionId, setSelectedRegionId] = useState<string | "all" | null>(null);
  const [cameraCommand, setCameraCommand] = useState<CameraCommand | null>(null);
  const [exactViewportBbox, setExactViewportBbox] = useState<ViewportBbox | null>(null);
  const [savedCamera, setSavedCamera] = useState<{
    center: [number, number];
    zoom: number;
  } | null>(null);
  const [inlineCamera, setInlineCamera] = useState<{
    center: [number, number];
    zoom: number;
  } | null>(null);
  const [selectedClusterId, setSelectedClusterId] = useState<number | null>(null);
  const [carouselState, setCarouselState] = useState<{
    items: ValidMapMoment[];
    index: number;
  } | null>(null);
  const [rewindPhase, setRewindPhase] = useState<RewindPhase>(() =>
    initialRewind !== null ? "dwelling" : "idle",
  );
  const [rewindTripIndex, setRewindTripIndex] = useState<number | null>(
    () => initialRewind?.tripIndex ?? null,
  );
  const [rewindStopIndex, setRewindStopIndex] = useState(() => initialRewind?.stopIndex ?? 0);
  const [rewindCardIndex, setRewindCardIndex] = useState(0);
  const [rewindInspectMomentId, setRewindInspectMomentId] = useState<string | null>(null);
  const [rewindMapDrifted, setRewindMapDrifted] = useState(false);
  const [rewindRecenterNonce, setRewindRecenterNonce] = useState(0);
  const [rewindPlaying, setRewindPlaying] = useState(() => initialRewind !== null);
  const [rewindSpeed, setRewindSpeed] = useState<RewindSpeed>(1);
  const [rewindSound, setRewindSound] = useState(false);
  const [flashNonce, setFlashNonce] = useState(0);
  const [stampInfo, setStampInfo] = useState<{
    key: string;
    placeName: string;
    dateMs: number;
  } | null>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const atlasContainerRef = useRef<HTMLDivElement | null>(null);
  const previewTouchStartX = useRef<number | null>(null);
  const cameraNonceRef = useRef(0);
  const rewindLegProgressRef = useRef<{ key: string; progress: number }>({ key: "", progress: 0 });
  const [lastStampCity, setLastStampCity] = useState<string | null>(null);

  const validPoints = useMemo(
    () => points.filter((p): p is ValidMapMoment => p.lat !== null && p.lng !== null),
    [points],
  );

  const monthOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of validPoints) {
      const ymd = momentYmd(
        p.takenAt ?? p.createdAt,
        p.takenAt ? (p.takenAtPrecision ?? "exact") : "exact",
        userTimeZone,
      );
      const key = `${ymd.y}-${String(ymd.m).padStart(2, "0")}`;
      if (!map.has(key)) {
        map.set(key, fmt.yearMonth(ymd.y, ymd.m));
      }
    }
    return [...map.entries()];
  }, [validPoints, fmt, userTimeZone]);

  const filterPointsByMonth = useCallback(
    (source: ValidMapMoment[], month: string) => {
      if (month === "all") return source;
      return source.filter((p) => {
        const ymd = momentYmd(
          p.takenAt ?? p.createdAt,
          p.takenAt ? (p.takenAtPrecision ?? "exact") : "exact",
          userTimeZone,
        );
        return `${ymd.y}-${String(ymd.m).padStart(2, "0")}` === month;
      });
    },
    [userTimeZone],
  );

  const basePoints = useMemo(
    () => filterPointsByMonth(validPoints, monthFilter),
    [validPoints, monthFilter, filterPointsByMonth],
  );

  const baseTrips = useMemo(() => segmentTravelTrips(basePoints), [basePoints]);
  const togetherIds = useMemo(() => extractTogetherMomentIds(baseTrips), [baseTrips]);
  const showTogetherToggle = togetherIds.size > 0 && togetherIds.size < basePoints.length;
  const effectiveTogetherOnly = togetherOnly && showTogetherToggle;

  const filteredPoints = useMemo(
    () => (effectiveTogetherOnly ? basePoints.filter((p) => togetherIds.has(p.id)) : basePoints),
    [basePoints, effectiveTogetherOnly, togetherIds],
  );

  const pointById = useMemo(() => new Map(filteredPoints.map((p) => [p.id, p])), [filteredPoints]);

  const trips = useMemo(
    () => (effectiveTogetherOnly ? segmentTravelTrips(filteredPoints) : baseTrips),
    [effectiveTogetherOnly, filteredPoints, baseTrips],
  );
  const regions = useMemo(() => groupMomentsIntoRegions(filteredPoints), [filteredPoints]);
  const userAnchor = useMemo(() => ({ myLocation, currentUserId }), [myLocation, currentUserId]);
  const preferredRegion = useMemo(
    () => resolvePreferredRegion(regions, userAnchor),
    [regions, userAnchor],
  );
  const initialTarget = useMemo(
    () => resolveInitialMapTarget(regions, filteredPoints, userAnchor),
    [regions, filteredPoints, userAnchor],
  );
  const viewportMoments = useMemo(
    () => filterMomentsInViewport(filteredPoints, exactViewportBbox),
    [filteredPoints, exactViewportBbox],
  );
  const momentToTripStopMap = useMemo(() => buildMomentToTripStopMap(trips), [trips]);
  const focusPoint = useMemo(
    () =>
      effectiveFocusMomentId
        ? (filteredPoints.find((p) => p.id === effectiveFocusMomentId) ?? null)
        : null,
    [effectiveFocusMomentId, filteredPoints],
  );
  const activeRegionId =
    selectedRegionId === "all"
      ? null
      : selectedRegionId && regions.some((r) => r.id === selectedRegionId)
        ? selectedRegionId
        : focusPoint
          ? null
          : (preferredRegion?.id ?? null);
  const activeRegionForTrip = useMemo(() => {
    if (activeRegionId === null) return null;
    return regions.find((r) => r.id === activeRegionId) ?? preferredRegion;
  }, [activeRegionId, regions, preferredRegion]);
  const defaultTripIndex = useMemo(
    () =>
      resolveDefaultTripIndex(trips, {
        preferredRegion: activeRegionForTrip,
        myLocation,
        currentUserId,
      }),
    [trips, activeRegionForTrip, myLocation, currentUserId],
  );
  const derivedIdleTripIndex =
    rewindPhase === "idle" && carouselState === null && focusPoint
      ? (momentToTripStopMap.get(focusPoint.id)?.tripIndex ?? defaultTripIndex)
      : rewindTripIndex !== null
        ? rewindTripIndex
        : defaultTripIndex;
  const { tripIndex: safeTripIndex, stopIndex: safeStopIndex } = clampRewindIndices(
    trips,
    derivedIdleTripIndex,
    rewindStopIndex,
  );
  const activeTrip = trips[safeTripIndex] ?? null;

  const triggerArrivalEffects = useCallback(
    (tripIdx: number, stopIdx: number, forceStamp = false) => {
      const trip = trips[tripIdx];
      const stop = trip?.stops[stopIdx];
      if (!stop) return;
      setFlashNonce((n) => n + 1);
      if (rewindSound) playShutterSound();

      const city = stop.placeName?.trim() || trip.title?.trim() || null;
      if (city && (forceStamp || city !== lastStampCity)) {
        setLastStampCity(city);
        setStampInfo({
          key: `stamp-${tripIdx}-${stopIdx}-${Date.now()}`,
          placeName: city,
          dateMs: stop.startAt,
        });
        if (rewindSound) playStampSound();
      }
    },
    [trips, rewindSound, lastStampCity],
  );

  const resetRewindState = useCallback(() => {
    rewindLegProgressRef.current = { key: "", progress: 0 };
    setRewindPlaying(false);
    setRewindPhase("idle");
    setRewindStopIndex(0);
    setRewindCardIndex(0);
    setRewindInspectMomentId(null);
    setRewindMapDrifted(false);
    setStampInfo(null);
    setLastStampCity(null);
  }, []);

  const handleToggleExpanded = useCallback(
    (nextExpanded: boolean) => {
      if (!nextExpanded && rewindPhase !== "idle") {
        resetRewindState();
        if (!rewindAutoExpanded) {
          const map = mapInstanceRef.current;
          if (map) {
            const c = map.getCenter();
            setSavedCamera({ center: [c.lat, c.lng], zoom: map.getZoom() });
          }
        }
        setRewindAutoExpanded(false);
        setExpanded(false);
        return;
      }
      const map = mapInstanceRef.current;
      if (map) {
        const c = map.getCenter();
        setSavedCamera({ center: [c.lat, c.lng], zoom: map.getZoom() });
      }
      setExpanded(nextExpanded);
    },
    [rewindPhase, rewindAutoExpanded, resetRewindState],
  );

  const handleStartRewind = useCallback(
    (tripIdxOverride?: number, startStopIdx = 0) => {
      const clamped = clampRewindIndices(trips, tripIdxOverride ?? safeTripIndex, startStopIdx);
      const targetTrip = trips[clamped.tripIndex];
      if (!targetTrip || targetTrip.stops.length === 0) return;
      if (!expanded) {
        if (inlineCamera) {
          setSavedCamera(inlineCamera);
        }
        setRewindAutoExpanded(true);
        setExpanded(true);
      }
      setLastStampCity(null);
      setRewindTripIndex(clamped.tripIndex);
      setRewindStopIndex(clamped.stopIndex);
      setRewindCardIndex(0);
      setRewindInspectMomentId(null);
      setRewindMapDrifted(false);
      setRewindPhase("dwelling");
      setRewindPlaying(true);
      triggerArrivalEffects(clamped.tripIndex, clamped.stopIndex, true);
    },
    [trips, safeTripIndex, expanded, inlineCamera, triggerArrivalEffects],
  );

  const handleArriveStop = useCallback(
    (nextStopIdx: number) => {
      setRewindStopIndex(nextStopIdx);
      setRewindCardIndex(0);
      setRewindInspectMomentId(null);
      setRewindMapDrifted(false);
      setRewindPhase("dwelling");
      triggerArrivalEffects(safeTripIndex, nextStopIdx, false);
    },
    [safeTripIndex, triggerArrivalEffects],
  );

  const handleAdvanceLeg = useCallback((fromStopIdx: number) => {
    setRewindStopIndex(fromStopIdx);
    setRewindInspectMomentId(null);
    setRewindPhase("traveling");
  }, []);

  const handleFinishTrip = useCallback(() => {
    setRewindPlaying(false);
    setRewindInspectMomentId(null);
    setRewindMapDrifted(false);
    setRewindPhase("recap");
  }, []);

  const handleInspectStop = useCallback((idx: number) => {
    setRewindStopIndex(idx);
    setRewindCardIndex(0);
    setRewindInspectMomentId(null);
    setRewindMapDrifted(false);
    setRewindPhase("dwelling");
    setRewindPlaying(false);
  }, []);

  const handleScrubStop = useCallback(
    (idx: number) => {
      setRewindStopIndex(idx);
      setRewindCardIndex(0);
      setRewindInspectMomentId(null);
      setRewindMapDrifted(false);
      setRewindPhase("dwelling");
      setRewindPlaying(false);
      triggerArrivalEffects(safeTripIndex, idx, false);
    },
    [safeTripIndex, triggerArrivalEffects],
  );

  const handleCloseRewind = useCallback(() => {
    resetRewindState();
    const nextExpanded = resolveRewindCloseExpandedState({ expanded, rewindAutoExpanded });
    setRewindAutoExpanded(false);
    if (nextExpanded !== expanded) {
      setExpanded(nextExpanded);
    }
  }, [resetRewindState, expanded, rewindAutoExpanded]);

  const handleTogglePlayRewind = useCallback(() => {
    setRewindPlaying((prev) => {
      const next = !prev;
      if (next) {
        setRewindInspectMomentId(null);
        setRewindMapDrifted(false);
        setRewindRecenterNonce((n) => n + 1);
      }
      return next;
    });
  }, []);

  const handleShareTrip = useCallback((trip: TravelTrip) => {
    setRewindPlaying(false);
    setShareTarget({ kind: "trip", trip });
  }, []);

  const distinctPlaceCount = useMemo(() => {
    const set = new Set<string>();
    for (const p of filteredPoints) {
      const label = p.placeName?.trim() || `${p.lat.toFixed(3)},${p.lng.toFixed(3)}`;
      set.add(label);
    }
    return set.size;
  }, [filteredPoints]);

  const clusterIndex = useMemo(() => {
    const index = new Supercluster<PointProps, ClusterProps>({
      radius: 52,
      maxZoom: 17,
      map: (props) => ({
        coverThumb: props.thumb,
        secondThumb: null,
        coverKind: props.mediaKind,
        latestTime: props.time,
      }),
      reduce: (acc, props) => {
        if (props.latestTime >= acc.latestTime) {
          if (acc.coverThumb && acc.coverThumb !== props.coverThumb) {
            acc.secondThumb = acc.coverThumb;
          }
          acc.coverThumb = props.coverThumb;
          acc.coverKind = props.coverKind;
          acc.latestTime = props.latestTime;
        } else if (!acc.secondThumb && props.coverThumb && props.coverThumb !== acc.coverThumb) {
          acc.secondThumb = props.coverThumb;
        }
      },
    });
    const features: Parameters<typeof index.load>[0] = filteredPoints.map((p) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [p.lng, p.lat] },
      properties: {
        momentId: p.id,
        thumb: p.thumbUrl ?? (p.mediaKind === "image" ? p.mediaUrl : null),
        mediaKind: p.mediaKind,
        time: new Date(p.takenAt ?? p.createdAt).getTime(),
      },
    }));
    index.load(features);
    return index;
  }, [filteredPoints]);

  const curvedRouteSegments = useMemo(
    () => (showRoute ? buildCurvedRouteSegments(filteredPoints) : []),
    [filteredPoints, showRoute],
  );

  const fallbackCenter = useMemo<[number, number]>(
    () =>
      filteredPoints.length > 0
        ? [filteredPoints[0]!.lat, filteredPoints[0]!.lng]
        : [37.5665, 126.978],
    [filteredPoints],
  );

  const activeCarousel = useMemo(
    () => resolveActiveCarousel(carouselState, pointById, focusPoint),
    [carouselState, pointById, focusPoint],
  );
  const activeItem = activeCarousel?.items[activeCarousel.index] ?? null;
  const activeTripMatch = activeItem ? (momentToTripStopMap.get(activeItem.id) ?? null) : null;
  const showStaticLayers = shouldRenderStaticMapLayers(rewindPhase);

  const handleExactViewportChange = useCallback(
    (bbox: ViewportBbox, center: [number, number], zoom: number) => {
      setExactViewportBbox((prev) => {
        if (
          prev &&
          Math.abs(prev[0] - bbox[0]) < 1e-6 &&
          Math.abs(prev[1] - bbox[1]) < 1e-6 &&
          Math.abs(prev[2] - bbox[2]) < 1e-6 &&
          Math.abs(prev[3] - bbox[3]) < 1e-6
        ) {
          return prev;
        }
        return bbox;
      });
      if (!expanded) {
        setInlineCamera((prev) => {
          if (
            prev &&
            Math.abs(prev.center[0] - center[0]) < 1e-6 &&
            Math.abs(prev.center[1] - center[1]) < 1e-6 &&
            prev.zoom === zoom
          ) {
            return prev;
          }
          return { center, zoom };
        });
      }
    },
    [expanded],
  );

  const issueCameraCommand = useCallback(
    (target: MapCameraTarget | null, animate = true, padding: [number, number] = [36, 36]) => {
      if (!target) return;
      cameraNonceRef.current += 1;
      setCameraCommand({
        nonce: cameraNonceRef.current,
        target,
        animate,
        padding,
      });
    },
    [],
  );

  const handleDismissPreview = useCallback(() => {
    onFocusHandled?.();
    setCarouselState(null);
    setSelectedClusterId(null);
  }, [onFocusHandled]);

  const handleSelectRegion = useCallback(
    (region: MapRegion<ValidMapMoment>) => {
      setSavedCamera(null);
      onFocusHandled?.();
      setSelectedRegionId(region.id);
      setRewindTripIndex(null);
      issueCameraCommand(resolveRegionCameraTarget(region, { maxZoom: 14 }), true);
    },
    [onFocusHandled, issueCameraCommand],
  );

  const handleFitAll = useCallback(() => {
    setSavedCamera(null);
    onFocusHandled?.();
    setSelectedRegionId("all");
    setRewindTripIndex(null);
    issueCameraCommand(resolveFitAllCameraTarget(filteredPoints, { maxZoom: 15 }), true);
  }, [onFocusHandled, filteredPoints, issueCameraCommand]);

  const handleToggleTogetherOnly = useCallback(() => {
    const nextTogetherOnly = !effectiveTogetherOnly;
    const nextPoints = nextTogetherOnly
      ? basePoints.filter((p) => togetherIds.has(p.id))
      : basePoints;
    const nextRegions = groupMomentsIntoRegions(nextPoints);
    const nextTarget = resolveInitialMapTarget(nextRegions, nextPoints, userAnchor);

    setTogetherOnly(nextTogetherOnly);
    setCarouselState(null);
    setSelectedClusterId(null);
    setSelectedRegionId(null);
    setRewindTripIndex(null);
    onFocusHandled?.();
    if (rewindPhase !== "idle") {
      handleCloseRewind();
    }
    setSavedCamera(null);
    issueCameraCommand(nextTarget, true);
  }, [
    effectiveTogetherOnly,
    basePoints,
    togetherIds,
    userAnchor,
    onFocusHandled,
    rewindPhase,
    handleCloseRewind,
    issueCameraCommand,
  ]);

  const handleMonthFilterChange = useCallback(
    (nextMonth: string) => {
      const nextBasePoints = filterPointsByMonth(validPoints, nextMonth);
      const nextBaseTrips = segmentTravelTrips(nextBasePoints);
      const nextTogetherIds = extractTogetherMomentIds(nextBaseTrips);
      const nextShowTogether =
        nextTogetherIds.size > 0 && nextTogetherIds.size < nextBasePoints.length;
      const nextPoints =
        togetherOnly && nextShowTogether
          ? nextBasePoints.filter((p) => nextTogetherIds.has(p.id))
          : nextBasePoints;
      const nextRegions = groupMomentsIntoRegions(nextPoints);
      const nextTarget = resolveInitialMapTarget(nextRegions, nextPoints, userAnchor);

      setMonthFilter(nextMonth);
      setCarouselState(null);
      setSelectedClusterId(null);
      setSelectedRegionId(null);
      setRewindTripIndex(null);
      onFocusHandled?.();
      if (rewindPhase !== "idle") {
        handleCloseRewind();
      }
      setSavedCamera(null);
      issueCameraCommand(nextTarget, true);
    },
    [
      filterPointsByMonth,
      validPoints,
      togetherOnly,
      userAnchor,
      onFocusHandled,
      rewindPhase,
      handleCloseRewind,
      issueCameraCommand,
    ],
  );

  const syncIdleTripForMoment = useCallback(
    (momentId: string) => {
      if (rewindPhase !== "idle") return;
      const hit = momentToTripStopMap.get(momentId);
      if (hit) setRewindTripIndex(hit.tripIndex);
    },
    [rewindPhase, momentToTripStopMap],
  );

  const handleSelectSingle = useCallback(
    (momentId: string) => {
      const found = pointById.get(momentId);
      if (!found) return;
      onFocusHandled?.();
      setSelectedClusterId(null);
      setCarouselState({ items: [found], index: 0 });
      syncIdleTripForMoment(found.id);
    },
    [pointById, onFocusHandled, syncIdleTripForMoment],
  );

  const handleSelectCluster = useCallback(
    (clusterId: number, currentZoom: number) => {
      const leaves = clusterIndex.getLeaves(clusterId, Infinity);
      const leafCoords = leaves.map((leaf) => {
        const [lng, lat] = leaf.geometry.coordinates as [number, number];
        return [lat, lng] as [number, number];
      });
      const map = mapInstanceRef.current;
      const decision = resolveClusterTapDecision({
        leafCoords,
        currentZoom: map ? map.getZoom() : currentZoom,
      });

      if (decision.action === "fitBounds" && map) {
        map.fitBounds(decision.bounds, {
          padding: [48, 48],
          maxZoom: decision.maxZoom,
          animate: true,
        });
        return;
      }

      const leafMoments = leaves
        .map((leaf) => pointById.get(leaf.properties.momentId))
        .filter((m): m is ValidMapMoment => Boolean(m))
        .sort(
          (a, b) =>
            new Date(b.takenAt ?? b.createdAt).getTime() -
              new Date(a.takenAt ?? a.createdAt).getTime() || a.id.localeCompare(b.id),
        )
        .slice(0, 50);
      if (leafMoments.length > 0) {
        onFocusHandled?.();
        setSelectedClusterId(clusterId);
        setCarouselState({ items: leafMoments, index: 0 });
        syncIdleTripForMoment(leafMoments[0]!.id);
      }
    },
    [clusterIndex, pointById, onFocusHandled, syncIdleTripForMoment],
  );

  const stepCarousel = useCallback(
    (delta: number) => {
      setCarouselState((prev) => {
        if (!prev || prev.items.length <= 1) return prev;
        const nextIdx = (prev.index + delta + prev.items.length) % prev.items.length;
        const nextItem = prev.items[nextIdx];
        if (nextItem) syncIdleTripForMoment(nextItem.id);
        return { ...prev, index: nextIdx };
      });
    },
    [syncIdleTripForMoment],
  );

  useEffect(() => {
    if (modalOpen || shareTarget !== null) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const container = atlasContainerRef.current;
      const isFocused = Boolean(container && container.contains(document.activeElement));
      if (!expanded && !isFocused) return;

      const target = e.target as HTMLElement | null;
      if (
        target &&
        target.closest("input, textarea, select, [contenteditable='true'], [role='listbox']") !==
          null
      ) {
        return;
      }

      if (e.key === " ") {
        if (!shouldHandleMapSpaceShortcut({ expanded, rewindPhase })) return;
        if (trips.length === 0 || filteredPoints.length < 2) return;
        e.preventDefault();
        if (rewindPhase === "idle" || rewindPhase === "recap") {
          handleStartRewind(
            activeTripMatch?.tripIndex ?? safeTripIndex,
            activeTripMatch?.stopIndex ?? 0,
          );
        } else {
          handleTogglePlayRewind();
        }
        return;
      }

      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        const delta = e.key === "ArrowLeft" ? -1 : 1;
        if (rewindPhase === "dwelling" || rewindPhase === "traveling") {
          if (!activeTrip || activeTrip.stops.length <= 1) return;
          e.preventDefault();
          const nextStop = Math.max(
            0,
            Math.min(activeTrip.stops.length - 1, safeStopIndex + delta),
          );
          if (nextStop !== safeStopIndex) handleScrubStop(nextStop);
          return;
        }
        if (rewindPhase === "idle" && activeCarousel && activeCarousel.items.length > 1) {
          e.preventDefault();
          stepCarousel(delta);
        }
        return;
      }

      if (e.key === "Enter") {
        if (
          rewindPhase === "idle" &&
          activeItem &&
          activeCarousel &&
          !target?.closest("button, a")
        ) {
          e.preventDefault();
          onOpenMoment(
            activeItem.id,
            activeCarousel.items.length > 1 ? activeCarousel.items : undefined,
          );
        }
        return;
      }

      if (e.key === "Escape" && !expanded) {
        if (rewindPhase !== "idle") {
          e.preventDefault();
          handleCloseRewind();
        } else if (activeItem && activeCarousel) {
          e.preventDefault();
          handleDismissPreview();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    modalOpen,
    shareTarget,
    expanded,
    trips,
    filteredPoints.length,
    rewindPhase,
    activeTripMatch,
    safeTripIndex,
    activeTrip,
    safeStopIndex,
    activeCarousel,
    activeItem,
    handleStartRewind,
    handleTogglePlayRewind,
    handleScrubStop,
    stepCarousel,
    onOpenMoment,
    handleCloseRewind,
    handleDismissPreview,
  ]);

  if (validPoints.length === 0) return null;

  const routeStartId = filteredPoints[0]?.id ?? null;
  const routeEndId = filteredPoints[filteredPoints.length - 1]?.id ?? null;

  const renderRegionTogetherChips = (isFullscreen: boolean) => {
    if (rewindPhase !== "idle" || (regions.length < 2 && !showTogetherToggle)) {
      return null;
    }

    return (
      <div
        className={cn(
          "chat-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5",
          isFullscreen && "pointer-events-auto",
        )}
      >
        {showTogetherToggle && (
          <button
            type="button"
            aria-pressed={effectiveTogetherOnly}
            onClick={handleToggleTogetherOnly}
            className={cn(
              "inline-flex shrink-0 items-center gap-1 rounded-full border transition-colors",
              isFullscreen ? "px-2.5 py-0.5 text-[11px] backdrop-blur-md" : "px-2.5 py-1 text-xs",
              effectiveTogetherOnly
                ? "bg-primary text-primary-foreground border-primary font-semibold"
                : isFullscreen
                  ? "bg-background/90 text-foreground border-border/80 hover:bg-muted font-medium"
                  : "bg-card text-foreground border-border/80 hover:bg-muted font-medium",
            )}
          >
            <Heart className="size-3 shrink-0" />
            <span>{t("mapTogetherOnly")}</span>
          </button>
        )}

        {regions.length >= 2 && (
          <>
            <button
              type="button"
              onClick={handleFitAll}
              className={cn(
                "shrink-0 rounded-full border transition-colors",
                isFullscreen ? "px-2.5 py-0.5 text-[11px] backdrop-blur-md" : "px-2.5 py-1 text-xs",
                activeRegionId === null
                  ? "bg-primary text-primary-foreground border-primary font-semibold"
                  : isFullscreen
                    ? "bg-background/90 text-foreground border-border/80 hover:bg-muted font-medium"
                    : "bg-card text-foreground border-border/80 hover:bg-muted font-medium",
              )}
            >
              {t("mapRegionAll")}
            </button>
            {regions.map((region) => {
              const active = activeRegionId === region.id;
              return (
                <button
                  key={region.id}
                  type="button"
                  onClick={() => handleSelectRegion(region)}
                  className={cn(
                    "inline-flex shrink-0 items-center gap-1 rounded-full border transition-colors",
                    isFullscreen
                      ? "px-2.5 py-0.5 text-[11px] backdrop-blur-md"
                      : "px-2.5 py-1 text-xs",
                    active
                      ? "bg-primary text-primary-foreground border-primary font-semibold"
                      : isFullscreen
                        ? "bg-background/90 text-foreground border-border/80 hover:bg-muted font-medium"
                        : "bg-card text-foreground border-border/80 hover:bg-muted font-medium",
                  )}
                >
                  <span className="max-w-[140px] truncate">
                    {region.label ?? t("mapRegionUnnamed")}
                  </span>
                  <span className="tabular-nums opacity-75">· {region.count}</span>
                </button>
              );
            })}
          </>
        )}
      </div>
    );
  };

  const renderAtlasCanvas = (isFullscreen: boolean) => {
    const showMonthFilter = (showRoute || isFullscreen) && monthOptions.length > 1;
    const isRewindTheater = isFullscreen && rewindPhase !== "idle";
    return (
      <div
        ref={atlasContainerRef}
        tabIndex={0}
        className={cn(
          "group/atlas relative w-full overflow-hidden outline-none",
          isRewindTheater
            ? "flex h-dvh flex-col md:flex-row"
            : isFullscreen
              ? "h-full"
              : "shadow-soft h-[340px] max-h-[48svh] rounded-2xl ring-1 ring-black/8 dark:ring-white/10",
        )}
      >
        <div
          className={cn(
            "relative overflow-hidden",
            isRewindTheater ? "h-full w-full md:min-w-0 md:flex-1" : "size-full",
          )}
        >
          <MapContainer
            ref={mapInstanceRef}
            preferCanvas
            center={savedCamera?.center ?? fallbackCenter}
            zoom={savedCamera?.zoom ?? 13}
            scrollWheelZoom
            className={cn(
              "hamkke-map hamkke-atlas size-full",
              isFullscreen && "hamkke-atlas-fullscreen",
            )}
            zoomControl={false}
            attributionControl={false}
            minZoom={1}
            worldCopyJump
          >
            <TileLayer
              key={isDark ? "dark" : "light"}
              attribution={tileConfig.attribution}
              url={tileConfig.url}
              maxZoom={tileConfig.maxZoom}
              maxNativeZoom={tileConfig.maxNativeZoom}
            />
            {tileConfig.labelUrl && (
              <TileLayer
                key={isDark ? "dark-ref" : "light-ref"}
                url={tileConfig.labelUrl}
                maxZoom={tileConfig.maxZoom}
                maxNativeZoom={tileConfig.maxNativeZoom}
                zIndex={2}
              />
            )}
            <ZoomControl position="topright" />
            <AttributionControl position="bottomright" prefix={false} />

            {showStaticLayers &&
              showRoute &&
              curvedRouteSegments.map((seg, idx) => (
                <Polyline
                  key={`glow-${idx}`}
                  positions={seg}
                  pathOptions={{
                    color: "#f2653a",
                    weight: 6,
                    opacity: 0.18,
                    lineCap: "round",
                  }}
                />
              ))}
            {showStaticLayers &&
              showRoute &&
              curvedRouteSegments.map((seg, idx) => (
                <Polyline
                  key={`arc-${idx}`}
                  positions={seg}
                  pathOptions={{
                    color: "#f2653a",
                    weight: 2.25,
                    opacity: 0.9,
                    dashArray: "2 7",
                    lineCap: "round",
                  }}
                />
              ))}

            <AtlasViewportLayer
              index={clusterIndex}
              pointById={pointById}
              selectedId={activeItem?.id ?? null}
              selectedClusterId={selectedClusterId}
              hideMarkers={!showStaticLayers}
              isRewindTheater={isRewindTheater}
              routeStartId={routeStartId}
              routeEndId={routeEndId}
              showRoute={showStaticLayers && showRoute}
              initialTarget={initialTarget}
              fallbackCenter={fallbackCenter}
              initialCamera={savedCamera}
              cameraCommand={cameraCommand}
              focusPoint={focusPoint}
              onExactViewportChange={handleExactViewportChange}
              onSelectCluster={handleSelectCluster}
              onSelectSingle={handleSelectSingle}
              onMapClick={() => {
                if (showStaticLayers) handleDismissPreview();
              }}
            />

            {isRewindTheater && activeTrip && (
              <RewindImperativeLayer
                trip={activeTrip}
                phase={rewindPhase}
                stopIndex={safeStopIndex}
                isPlaying={rewindPlaying}
                speed={rewindSpeed}
                inspectMomentId={rewindInspectMomentId}
                recenterNonce={rewindRecenterNonce}
                preserveInitialCamera={savedCamera !== null}
                legProgressRef={rewindLegProgressRef}
                onArriveStop={handleArriveStop}
                onAdvanceLeg={handleAdvanceLeg}
                onFinishTrip={handleFinishTrip}
                onInspectStop={handleInspectStop}
                onSelectInspectMoment={setRewindInspectMomentId}
                onMapDriftChange={setRewindMapDrifted}
                onUserInterrupt={() => setRewindPlaying(false)}
              />
            )}
          </MapContainer>

          {/* 상단 플로팅 필 + 필터 컨트롤 */}
          {isRewindTheater ? (
            <div className="pointer-events-none absolute inset-x-3 top-3 z-[400] flex items-center justify-between gap-2 pt-[env(safe-area-inset-top)] pr-10">
              <div className="pointer-events-auto flex min-w-0 items-center gap-1.5">
                <span className="bg-background/90 border-border/80 shadow-soft text-foreground inline-flex max-w-52 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium backdrop-blur-md">
                  <MapPin className="text-primary size-3.5 shrink-0" />
                  <span className="truncate">
                    {activeTrip?.title?.trim() ||
                      t("rewindTripDefault", { index: safeTripIndex + 1 })}
                  </span>
                </span>
                {activeTrip && (
                  <span className="bg-background/90 border-border/80 shadow-soft text-muted-foreground inline-flex shrink-0 items-center rounded-full border px-2.5 py-1 text-[11px] font-semibold tabular-nums backdrop-blur-md md:hidden">
                    {safeStopIndex + 1} / {activeTrip.stops.length}
                  </span>
                )}
              </div>
              <button
                type="button"
                aria-label={t("rewindClose")}
                onClick={handleCloseRewind}
                className="bg-background/90 border-border/80 shadow-soft text-foreground hover:bg-muted pointer-events-auto grid size-7 shrink-0 place-items-center rounded-full border backdrop-blur-md md:hidden"
              >
                <X className="size-3.5" />
              </button>
            </div>
          ) : (
            <div
              className={cn(
                "pointer-events-none absolute inset-x-3 top-3 z-[400] flex flex-col gap-1.5 pr-10",
                isFullscreen && "pt-[env(safe-area-inset-top)]",
              )}
            >
              <div className="flex flex-nowrap items-center gap-1.5">
                <div
                  className={cn(
                    "chat-scrollbar pointer-events-auto flex min-w-0 flex-nowrap items-center gap-1 overflow-x-auto",
                    isFullscreen && "sm:flex-wrap sm:overflow-visible",
                  )}
                >
                  <span
                    className={cn(
                      "bg-background/90 border-border/80 shadow-soft text-foreground inline-flex shrink-0 items-center gap-1 rounded-full border font-medium whitespace-nowrap backdrop-blur-md",
                      isFullscreen ? "gap-1.5 px-3 py-1 text-xs" : "px-2.5 py-1 text-[11px]",
                    )}
                  >
                    <MapPin className="text-primary size-3.5 shrink-0" />
                    {t("mapSummary", { places: distinctPlaceCount, count: filteredPoints.length })}
                  </span>

                  {showStaticLayers && filteredPoints.length >= 2 && (
                    <button
                      type="button"
                      onClick={() => setShowRoute((v) => !v)}
                      className={cn(
                        "duration-fast ease-standard shadow-soft inline-flex shrink-0 items-center gap-1 rounded-full border font-medium whitespace-nowrap backdrop-blur-md transition-colors",
                        isFullscreen ? "px-2.5 py-1 text-xs" : "px-2 py-1 text-[11px]",
                        showRoute
                          ? "bg-primary text-primary-foreground border-primary font-semibold"
                          : "bg-background/90 text-foreground border-border/80 hover:bg-muted",
                      )}
                    >
                      <Route className="size-3.5 shrink-0" />
                      {showRoute ? t("hideRoute") : t("showRoute")}
                    </button>
                  )}

                  {showStaticLayers && trips.length > 0 && filteredPoints.length >= 2 && (
                    <button
                      type="button"
                      onClick={() =>
                        handleStartRewind(
                          activeTripMatch?.tripIndex ?? safeTripIndex,
                          activeTripMatch?.stopIndex ?? 0,
                        )
                      }
                      aria-label={t("rewindIdleLabel", { count: activeTrip?.stops.length ?? 0 })}
                      className={cn(
                        "duration-fast ease-standard bg-primary text-primary-foreground border-primary shadow-soft inline-flex shrink-0 touch-manipulation items-center gap-1 rounded-full border font-semibold whitespace-nowrap backdrop-blur-md transition-transform active:scale-[0.97]",
                        isFullscreen ? "px-2.5 py-1 text-xs" : "px-2 py-1 text-[11px]",
                      )}
                    >
                      <Play className="size-3 shrink-0 fill-current" />
                      <span>{t("rewindStart")}</span>
                    </button>
                  )}
                </div>

                <div className="pointer-events-auto flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    aria-label={t("mapFitAll")}
                    onClick={handleFitAll}
                    className="bg-background/90 border-border/80 shadow-soft text-foreground hover:bg-muted grid size-7 shrink-0 place-items-center rounded-full border backdrop-blur-md"
                  >
                    <LocateFixed className="size-3.5" />
                  </button>

                  <button
                    type="button"
                    aria-label={isFullscreen ? t("mapCollapse") : t("mapExpand")}
                    onClick={() => handleToggleExpanded(!expanded)}
                    className="bg-background/90 border-border/80 shadow-soft text-foreground hover:bg-muted grid size-7 shrink-0 place-items-center rounded-full border backdrop-blur-md"
                  >
                    {isFullscreen ? <X className="size-3.5" /> : <Maximize2 className="size-3.5" />}
                  </button>
                </div>
              </div>

              {showMonthFilter && (
                <div className="chat-scrollbar pointer-events-auto flex items-center gap-1 overflow-x-auto pb-0.5">
                  <button
                    type="button"
                    onClick={() => handleMonthFilterChange("all")}
                    className={cn(
                      "shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] font-medium backdrop-blur-md transition-colors",
                      monthFilter === "all"
                        ? "bg-primary text-primary-foreground border-primary font-semibold"
                        : "bg-background/90 text-muted-foreground border-border/80 hover:text-foreground",
                    )}
                  >
                    {t("mapFilterAll")}
                  </button>
                  {monthOptions.map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => handleMonthFilterChange(key)}
                      className={cn(
                        "shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] font-medium backdrop-blur-md transition-colors",
                        monthFilter === key
                          ? "bg-primary text-primary-foreground border-primary font-semibold"
                          : "bg-background/90 text-muted-foreground border-border/80 hover:text-foreground",
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}

              {isFullscreen && renderRegionTogetherChips(true)}
            </div>
          )}

          {/* 하단 플로팅 글래스/페이퍼 프리뷰 카드 & 클러스터 캐러셀 (전체화면 데스크톱만 대형 팝오버 카드) */}
          {rewindPhase === "idle" && activeItem && activeCarousel && (
            <div
              className={cn(
                "bg-background/92 border-border/80 absolute inset-x-3 z-[400] rounded-2xl border p-2 shadow-[0_14px_36px_rgba(24,24,27,0.22),inset_0_1px_0_rgba(255,255,255,0.22)] backdrop-blur-xl",
                isFullscreen
                  ? "bottom-[calc(0.75rem+env(safe-area-inset-bottom))] md:right-auto md:bottom-[calc(1rem+env(safe-area-inset-bottom))] md:left-4 md:w-80 md:p-1.5"
                  : "bottom-3",
              )}
              onTouchStart={(e) => {
                previewTouchStartX.current = e.touches[0]?.clientX ?? null;
              }}
              onTouchEnd={(e) => {
                if (previewTouchStartX.current === null || activeCarousel.items.length <= 1) return;
                const endX = e.changedTouches[0]?.clientX ?? previewTouchStartX.current;
                const dx = endX - previewTouchStartX.current;
                previewTouchStartX.current = null;
                if (dx > 40) stepCarousel(-1);
                else if (dx < -40) stepCarousel(1);
              }}
            >
              <div
                className={cn(
                  "flex items-center gap-3",
                  isFullscreen && "md:flex-col md:items-stretch md:gap-0",
                )}
              >
                <button
                  type="button"
                  onClick={() =>
                    onOpenMoment(
                      activeItem.id,
                      activeCarousel.items.length > 1 ? activeCarousel.items : undefined,
                    )
                  }
                  aria-label={activeItem.caption?.trim() || t("altDefault")}
                  className={cn(
                    "bg-muted group/hero relative size-16 shrink-0 touch-manipulation overflow-hidden rounded-xl ring-1 ring-black/8 ring-inset active:scale-[0.98] dark:ring-white/12",
                    isFullscreen &&
                      (classifyMediaOrientation(activeItem.width, activeItem.height) === "landscape"
                        ? "md:aspect-[4/3] md:h-auto md:max-h-60 md:w-full md:rounded-[10px]"
                        : "md:aspect-[4/5] md:h-auto md:max-h-72 md:w-full md:rounded-[10px]"),
                  )}
                >
                  {activeItem.thumbUrl || activeItem.mediaKind === "image" ? (
                    <>
                      {isFullscreen &&
                        !reduced &&
                        classifyMediaOrientation(activeItem.width, activeItem.height) !==
                          "landscape" && (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={activeItem.thumbUrl ?? activeItem.mediaUrl}
                            alt=""
                            aria-hidden
                            className="pointer-events-none absolute inset-0 hidden size-full scale-110 object-cover opacity-45 blur-2xl md:block"
                          />
                        )}
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={activeItem.thumbUrl ?? activeItem.mediaUrl}
                        alt={activeItem.caption ?? t("altDefault")}
                        decoding="async"
                        className={cn(
                          "relative z-[1] size-full object-cover transition-transform duration-300",
                          isFullscreen &&
                            (classifyMediaOrientation(activeItem.width, activeItem.height) ===
                            "landscape"
                              ? "md:group-hover/hero:scale-[1.03]"
                              : "md:object-contain"),
                        )}
                      />
                    </>
                  ) : (
                    <span className="grid size-full place-items-center bg-zinc-900 text-zinc-50">
                      <Film className="size-5 opacity-80" />
                    </span>
                  )}
                  {activeItem.mediaKind === "video" && (
                    <span
                      className={cn(
                        "absolute right-1 bottom-1 grid size-5 place-items-center rounded-full bg-zinc-900/70 text-zinc-50",
                        isFullscreen && "md:right-2 md:bottom-2 md:size-6",
                      )}
                    >
                      <Play
                        className={cn("ml-0.5 size-2.5 fill-current", isFullscreen && "md:size-3")}
                      />
                    </span>
                  )}
                  {isFullscreen && (
                    <span
                      aria-hidden
                      className="pointer-events-none absolute top-2 right-2 hidden size-7 place-items-center rounded-full bg-zinc-900/55 text-zinc-50 opacity-0 backdrop-blur-md transition-opacity md:grid md:group-hover/hero:opacity-100"
                    >
                      <Maximize2 className="size-3.5" />
                    </span>
                  )}
                </button>

                <div className={cn("min-w-0 flex-1", isFullscreen && "md:p-2 md:pt-2.5")}>
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-foreground flex min-w-0 items-center gap-1 truncate text-xs font-semibold">
                      <MapPin className="text-ember size-3.5 shrink-0" />
                      <span className="truncate">
                        {activeItem.placeName?.trim() ||
                          `${activeItem.lat.toFixed(4)}, ${activeItem.lng.toFixed(4)}`}
                      </span>
                    </p>
                    {activeCarousel.items.length > 1 && (
                      <span className="text-muted-foreground shrink-0 text-[11px] font-semibold tabular-nums">
                        {t("mapClusterCounter", {
                          current: activeCarousel.index + 1,
                          total: activeCarousel.items.length,
                        })}
                      </span>
                    )}
                  </div>

                  <p className="text-muted-foreground mt-0.5 text-[11px] tabular-nums">
                    {fmt.ymd(
                      momentYmd(
                        activeItem.takenAt ?? activeItem.createdAt,
                        activeItem.takenAt ? (activeItem.takenAtPrecision ?? "exact") : "exact",
                        userTimeZone,
                      ),
                      { year: true },
                    )}
                  </p>

                  {activeItem.caption && (
                    <p
                      className={cn(
                        "font-handwritten text-foreground mt-0.5 truncate text-base leading-tight",
                        isFullscreen && "md:line-clamp-2 md:whitespace-normal",
                      )}
                    >
                      {activeItem.caption}
                    </p>
                  )}

                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    {activeTripMatch && filteredPoints.length >= 2 && (
                      <button
                        type="button"
                        onClick={() =>
                          handleStartRewind(activeTripMatch.tripIndex, activeTripMatch.stopIndex)
                        }
                        className={cn(
                          "bg-muted/80 hover:bg-muted text-foreground inline-flex touch-manipulation items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors active:scale-[0.97]",
                          isFullscreen && "md:px-2.5 md:py-1",
                        )}
                      >
                        <Play className="text-primary size-2.5 fill-current" />
                        <span>{t("mapRewindThisTrip")}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setShareTarget({ kind: "moment", moment: activeItem })}
                      className={cn(
                        "bg-muted/80 hover:bg-muted text-foreground inline-flex touch-manipulation items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors active:scale-[0.97]",
                        isFullscreen && "md:px-2.5 md:py-1",
                      )}
                    >
                      <Send className="text-primary size-2.5 shrink-0" />
                      <span>{t("shareToChat")}</span>
                    </button>
                  </div>
                </div>

                <div
                  className={cn(
                    "flex shrink-0 items-center gap-0.5",
                    isFullscreen &&
                      "md:justify-between md:border-t md:border-black/6 md:px-2 md:pt-1.5 md:pb-1 dark:md:border-white/10",
                  )}
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t("viewOriginal")}
                    className={cn(isFullscreen && "md:h-7 md:w-auto md:gap-1 md:px-2")}
                    onClick={() =>
                      onOpenMoment(
                        activeItem.id,
                        activeCarousel.items.length > 1 ? activeCarousel.items : undefined,
                      )
                    }
                  >
                    <Expand className={cn("size-4", isFullscreen && "md:size-3.5")} />
                    {isFullscreen && (
                      <span className="hidden text-[11px] font-medium md:inline">
                        {t("viewOriginal")}
                      </span>
                    )}
                  </Button>
                  <div className="flex items-center gap-0.5">
                    {onEditMoment && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={t("mapEditMoment")}
                        onClick={() => {
                          if (expanded) handleToggleExpanded(false);
                          onEditMoment(activeItem);
                        }}
                      >
                        <Pencil className="size-3.5" />
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t("closePreview")}
                      onClick={handleDismissPreview}
                    >
                      <X className="size-3.5" />
                    </Button>
                  </div>
                </div>
              </div>

              {activeCarousel.items.length > 1 && (
                <div
                  className={cn(
                    "border-border/50 mt-2 flex items-center justify-between gap-2 border-t pt-1.5",
                    isFullscreen && "md:mt-1 md:px-1.5",
                  )}
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t("mapClusterPrev")}
                    onClick={() => stepCarousel(-1)}
                  >
                    <ChevronLeft className="size-4" />
                  </Button>
                  <div className="chat-scrollbar flex items-center gap-1 overflow-x-auto py-0.5">
                    {activeCarousel.items.slice(0, 12).map((item, idx) => (
                      <button
                        key={item.id}
                        type="button"
                        aria-label={item.caption ?? t("viewOriginal")}
                        onClick={() => {
                          setCarouselState({ ...activeCarousel, index: idx });
                          syncIdleTripForMoment(item.id);
                        }}
                        className={cn(
                          "size-7 shrink-0 overflow-hidden rounded-md transition-all",
                          idx === activeCarousel.index
                            ? "ring-primary ring-2"
                            : "opacity-60 hover:opacity-100",
                        )}
                      >
                        {item.thumbUrl || item.mediaKind === "image" ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={item.thumbUrl ?? item.mediaUrl}
                            alt=""
                            className="size-full object-cover"
                          />
                        ) : (
                          <span className="grid size-full place-items-center bg-zinc-900 text-zinc-50">
                            <Film className="size-3" />
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t("mapClusterNext")}
                    onClick={() => stepCarousel(1)}
                  >
                    <ChevronRight className="size-4" />
                  </Button>
                </div>
              )}
            </div>
          )}

          {/* 전체화면 데스크톱 호버 전용 키보드 단축키 힌트 */}
          {isFullscreen && rewindPhase === "idle" && (
            <div
              aria-hidden
              className="bg-background/85 border-border/70 text-muted-foreground pointer-events-none absolute right-3 bottom-[calc(2rem+env(safe-area-inset-bottom))] z-[399] hidden rounded-full border px-2.5 py-1 text-[10px] font-medium opacity-0 shadow-sm backdrop-blur-md transition-opacity duration-200 lg:[@media(hover:hover)_and_(pointer:fine)]:group-hover/atlas:inline-flex lg:[@media(hover:hover)_and_(pointer:fine)]:group-hover/atlas:opacity-100"
            >
              {t("mapKeyboardHint")}
            </div>
          )}

          {isRewindTheater && trips.length > 0 && filteredPoints.length >= 2 && (
            <RewindOverlay
              trips={trips}
              tripIndex={safeTripIndex}
              timeZone={userTimeZone}
              isFullscreen={isFullscreen}
              hasMonthFilter={showMonthFilter}
              onSelectTrip={(idx) => handleStartRewind(idx, 0)}
              phase={rewindPhase}
              stopIndex={safeStopIndex}
              cardIndex={rewindCardIndex}
              inspectMomentId={rewindInspectMomentId}
              mapDriftedAway={rewindMapDrifted}
              onCardIndexChange={(idx) => {
                setRewindCardIndex(idx);
                setRewindInspectMomentId(null);
              }}
              onSelectInspectMoment={setRewindInspectMomentId}
              onInspectStop={handleInspectStop}
              onRecenter={() => setRewindRecenterNonce((n) => n + 1)}
              onAdvanceLeg={handleAdvanceLeg}
              onFinishTrip={handleFinishTrip}
              onManualInteract={() => setRewindPlaying(false)}
              isPlaying={rewindPlaying}
              speed={rewindSpeed}
              soundEnabled={rewindSound}
              flashNonce={flashNonce}
              stampInfo={stampInfo}
              onTogglePlay={handleTogglePlayRewind}
              onScrubStop={handleScrubStop}
              onToggleSpeed={() => setRewindSpeed((s) => (s === 1 ? 2 : 1))}
              onToggleSound={() => setRewindSound((s) => !s)}
              onReplay={() => handleStartRewind(safeTripIndex, 0)}
              onClose={handleCloseRewind}
              onShareTrip={handleShareTrip}
              onOpenStopMoment={(stop, momentId) =>
                onOpenMoment(momentId ?? stop.coverMoment.id, stop.moments)
              }
            />
          )}
        </div>

        {isRewindTheater && trips.length > 0 && filteredPoints.length >= 2 && (
          <RewindDesktopStagePanel
            trips={trips}
            tripIndex={safeTripIndex}
            timeZone={userTimeZone}
            phase={rewindPhase}
            stopIndex={safeStopIndex}
            cardIndex={rewindCardIndex}
            inspectMomentId={rewindInspectMomentId}
            mapDriftedAway={rewindMapDrifted}
            isPlaying={rewindPlaying}
            speed={rewindSpeed}
            soundEnabled={rewindSound}
            flashNonce={flashNonce}
            onSelectTrip={(idx) => handleStartRewind(idx, 0)}
            onCardIndexChange={(idx) => {
              setRewindCardIndex(idx);
              setRewindInspectMomentId(null);
            }}
            onSelectInspectMoment={setRewindInspectMomentId}
            onInspectStop={handleInspectStop}
            onRecenter={() => setRewindRecenterNonce((n) => n + 1)}
            onManualInteract={() => setRewindPlaying(false)}
            onTogglePlay={handleTogglePlayRewind}
            onScrubStop={handleScrubStop}
            onToggleSpeed={() => setRewindSpeed((s) => (s === 1 ? 2 : 1))}
            onToggleSound={() => setRewindSound((s) => !s)}
            onReplay={() => handleStartRewind(safeTripIndex, 0)}
            onClose={handleCloseRewind}
            onShareTrip={handleShareTrip}
            onOpenStopMoment={(stop, momentId) =>
              onOpenMoment(momentId ?? stop.coverMoment.id, stop.moments)
            }
          />
        )}
      </div>
    );
  };

  const stripItems = viewportMoments.slice(0, MAX_STRIP_ITEMS);
  const overflowCount = Math.max(0, viewportMoments.length - MAX_STRIP_ITEMS);

  return (
    <>
      {!expanded && (
        <div className="space-y-2.5">
          {renderRegionTogetherChips(false)}

          {renderAtlasCanvas(false)}

          {rewindPhase === "idle" && (
            <div className="border-border/70 bg-card/85 shadow-soft rounded-2xl border p-2.5">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-muted-foreground text-xs font-medium tabular-nums">
                  {t("mapViewportCount", { count: viewportMoments.length })}
                </span>
                {viewportMoments.length === 0 && (
                  <button
                    type="button"
                    onClick={handleFitAll}
                    className="text-primary hover:bg-muted rounded-full px-2 py-0.5 text-xs font-medium transition-colors"
                  >
                    {t("mapFitAll")}
                  </button>
                )}
              </div>

              {viewportMoments.length > 0 ? (
                <div className="chat-scrollbar flex items-center gap-2 overflow-x-auto pb-0.5">
                  {stripItems.map((item) => {
                    const isSelected = activeItem?.id === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-label={
                          item.caption?.trim() || item.placeName?.trim() || t("altDefault")
                        }
                        onClick={() => onOpenMoment(item.id, viewportMoments)}
                        className={cn(
                          "bg-muted relative size-16 shrink-0 overflow-hidden rounded-xl ring-1 ring-black/8 transition-transform active:scale-[0.97] dark:ring-white/12",
                          isSelected && "ring-primary ring-offset-background ring-2 ring-offset-1",
                        )}
                      >
                        {item.thumbUrl || item.mediaKind === "image" ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={item.thumbUrl ?? item.mediaUrl}
                            alt=""
                            decoding="async"
                            className="size-full object-cover"
                          />
                        ) : (
                          <span className="grid size-full place-items-center bg-zinc-900 text-zinc-50">
                            <Film className="size-4 opacity-80" />
                          </span>
                        )}
                        {item.mediaKind === "video" && (
                          <span className="absolute right-1 bottom-1 grid size-4 place-items-center rounded-full bg-zinc-900/70 text-zinc-50">
                            <Play className="ml-0.5 size-2 fill-current" />
                          </span>
                        )}
                      </button>
                    );
                  })}
                  {overflowCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        const target = viewportMoments[MAX_STRIP_ITEMS];
                        if (target) onOpenMoment(target.id, viewportMoments);
                      }}
                      className="border-border/80 bg-muted/60 text-foreground hover:bg-muted grid size-16 shrink-0 place-items-center rounded-xl border px-1 text-center text-xs font-semibold tabular-nums transition-colors"
                    >
                      {t("mapStripMore", { count: overflowCount })}
                    </button>
                  )}
                </div>
              ) : (
                <p className="text-muted-foreground py-2 text-center text-xs">
                  {t("mapViewportEmpty")}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      <DialogPrimitive.Root open={expanded} onOpenChange={handleToggleExpanded}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="bg-background/80 fixed inset-0 z-40 backdrop-blur-sm" />
          <DialogPrimitive.Content
            aria-describedby={undefined}
            onEscapeKeyDown={(e) => {
              if (modalOpen || shareTarget !== null) {
                e.preventDefault();
                return;
              }
              if (rewindPhase !== "idle") {
                e.preventDefault();
                handleCloseRewind();
              } else if (activeItem && activeCarousel) {
                e.preventDefault();
                handleDismissPreview();
              }
            }}
            onInteractOutside={(e) => {
              if (modalOpen || shareTarget !== null) e.preventDefault();
            }}
            onFocusOutside={(e) => {
              if (modalOpen || shareTarget !== null) e.preventDefault();
            }}
            className="bg-background fixed inset-0 z-40 h-dvh w-full outline-none"
          >
            <DialogPrimitive.Title className="sr-only">{t("viewMap")}</DialogPrimitive.Title>
            {expanded && renderAtlasCanvas(true)}
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>

      <ChatShareSheet
        target={shareTarget}
        timeZone={userTimeZone}
        onClose={() => setShareTarget(null)}
      />
    </>
  );
}
