"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import L, { latLngBounds, type LatLngBoundsExpression } from "leaflet";
import "leaflet/dist/leaflet.css";
import {
  ChevronLeft,
  ChevronRight,
  Expand,
  Film,
  LocateFixed,
  MapPin,
  Maximize2,
  Pencil,
  Play,
  Route,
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
import {
  buildMomentToTripStopMap,
  clampRewindIndices,
  segmentTravelTrips,
} from "@/lib/travel-rewind";
import { useMyTimeZone } from "./space-context";
import {
  playShutterSound,
  playStampSound,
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
const iconCache = new Map<string, L.DivIcon>();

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
  return <Marker position={position} icon={icon} eventHandlers={{ click: onClick }} />;
});

function MapController({
  bounds,
  fallbackCenter,
  fitNonce,
  focusPoint,
  onViewportChange,
}: {
  bounds: LatLngBoundsExpression | null;
  fallbackCenter: [number, number];
  fitNonce: number;
  focusPoint: ValidMapMoment | null;
  onViewportChange: (bbox: [number, number, number, number], zoom: number) => void;
}) {
  const map = useMap();
  const initialFitDoneRef = useRef(false);
  const lastFitNonceRef = useRef(fitNonce);
  const lastFocusIdRef = useRef<string | null>(null);

  const emitViewport = useCallback(() => {
    const b = map.getBounds().pad(0.15);
    onViewportChange(
      [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()],
      Math.round(map.getZoom()),
    );
  }, [map, onViewportChange]);

  useMapEvents({
    moveend: emitViewport,
    zoomend: emitViewport,
  });

  useEffect(() => {
    map.invalidateSize();
    emitViewport();
  }, [map, emitViewport]);

  useEffect(() => {
    if (initialFitDoneRef.current && lastFitNonceRef.current === fitNonce) return;
    initialFitDoneRef.current = true;
    lastFitNonceRef.current = fitNonce;
    if (bounds) {
      map.fitBounds(bounds, { padding: [36, 36], maxZoom: 15, animate: fitNonce > 0 });
    } else {
      map.setView(fallbackCenter, 13);
    }
  }, [map, bounds, fallbackCenter, fitNonce]);

  useEffect(() => {
    if (!focusPoint || lastFocusIdRef.current === focusPoint.id) return;
    lastFocusIdRef.current = focusPoint.id;
    map.flyTo([focusPoint.lat, focusPoint.lng], Math.max(map.getZoom(), 15), { duration: 0.45 });
  }, [map, focusPoint]);

  return null;
}

function AtlasViewportLayer({
  index,
  pointById,
  selectedId,
  routeStartId,
  routeEndId,
  showRoute,
  bounds,
  fallbackCenter,
  fitNonce,
  focusPoint,
  onSelectCluster,
  onSelectSingle,
}: {
  index: Supercluster<PointProps, ClusterProps>;
  pointById: Map<string, ValidMapMoment>;
  selectedId: string | null;
  routeStartId: string | null;
  routeEndId: string | null;
  showRoute: boolean;
  bounds: LatLngBoundsExpression | null;
  fallbackCenter: [number, number];
  fitNonce: number;
  focusPoint: ValidMapMoment | null;
  onSelectCluster: (clusterId: number, lat: number, lng: number, zoom: number) => void;
  onSelectSingle: (momentId: string) => void;
}) {
  const [viewport, setViewport] = useState<{
    bbox: [number, number, number, number];
    zoom: number;
  }>({
    bbox: [-180, -85, 180, 85],
    zoom: 3,
  });

  const handleViewportChange = useCallback(
    (bbox: [number, number, number, number], zoom: number) => {
      setViewport({ bbox, zoom });
    },
    [],
  );

  const clusters = useMemo(() => {
    const raw = index.getClusters(viewport.bbox, viewport.zoom);
    return raw.slice(0, MAX_RENDERED_MARKERS);
  }, [index, viewport]);

  return (
    <>
      <MapController
        bounds={bounds}
        fallbackCenter={fallbackCenter}
        fitNonce={fitNonce}
        focusPoint={focusPoint}
        onViewportChange={handleViewportChange}
      />
      {clusters.map((feature) => {
        const [lng, lat] = feature.geometry.coordinates as [number, number];
        const props = feature.properties;

        if (props.cluster === true) {
          const icon = getClusterPinIcon(
            props.coverThumb,
            props.secondThumb,
            props.coverKind,
            props.point_count,
            false,
          );
          return (
            <MemoMarker
              key={`cluster-${props.cluster_id}`}
              position={[lat, lng]}
              icon={icon}
              onClick={() => onSelectCluster(props.cluster_id, lat, lng, viewport.zoom)}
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
  modalOpen = false,
  onFocusHandled,
  onOpenMoment,
  onEditMoment,
}: {
  points: MapMoment[];
  focusMomentId?: string | null;
  modalOpen?: boolean;
  onFocusHandled?: () => void;
  onOpenMoment: (momentId: string, scopedItems?: MapMoment[]) => void;
  onEditMoment?: (moment: MapMoment) => void;
}) {
  const t = useTranslations("moments");
  const fmt = useFormat();
  const userTimeZone = useMyTimeZone();
  const isDark = usePrefersDark();
  const tileConfig = useMemo(() => getAtlasTileConfig(isDark), [isDark]);

  const [expanded, setExpanded] = useState(false);
  const [showRoute, setShowRoute] = useState(false);
  const [monthFilter, setMonthFilter] = useState<string>("all");
  const [fitNonce, setFitNonce] = useState(0);
  const [previewDismissed, setPreviewDismissed] = useState(false);
  const [carouselState, setCarouselState] = useState<{
    items: ValidMapMoment[];
    index: number;
  } | null>(null);
  const [rewindPhase, setRewindPhase] = useState<RewindPhase>("idle");
  const [rewindTripIndex, setRewindTripIndex] = useState(0);
  const [rewindStopIndex, setRewindStopIndex] = useState(0);
  const [rewindCardIndex, setRewindCardIndex] = useState(0);
  const [rewindInspectMomentId, setRewindInspectMomentId] = useState<string | null>(null);
  const [rewindMapDrifted, setRewindMapDrifted] = useState(false);
  const [rewindRecenterNonce, setRewindRecenterNonce] = useState(0);
  const [rewindPlaying, setRewindPlaying] = useState(false);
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

  const filteredPoints = useMemo(() => {
    if (monthFilter === "all") return validPoints;
    return validPoints.filter((p) => {
      const ymd = momentYmd(
        p.takenAt ?? p.createdAt,
        p.takenAt ? (p.takenAtPrecision ?? "exact") : "exact",
        userTimeZone,
      );
      return `${ymd.y}-${String(ymd.m).padStart(2, "0")}` === monthFilter;
    });
  }, [validPoints, monthFilter, userTimeZone]);

  const pointById = useMemo(() => new Map(filteredPoints.map((p) => [p.id, p])), [filteredPoints]);

  const trips = useMemo(() => segmentTravelTrips(filteredPoints), [filteredPoints]);
  const momentToTripStopMap = useMemo(() => buildMomentToTripStopMap(trips), [trips]);
  const focusPoint = useMemo(
    () => (focusMomentId ? (validPoints.find((p) => p.id === focusMomentId) ?? null) : null),
    [focusMomentId, validPoints],
  );
  const derivedIdleTripIndex =
    rewindPhase === "idle" && carouselState === null && focusPoint
      ? (momentToTripStopMap.get(focusPoint.id)?.tripIndex ?? rewindTripIndex)
      : rewindTripIndex;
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

  const handleStartRewind = useCallback(
    (tripIdxOverride?: number, startStopIdx = 0) => {
      const clamped = clampRewindIndices(trips, tripIdxOverride ?? safeTripIndex, startStopIdx);
      const targetTrip = trips[clamped.tripIndex];
      if (!targetTrip || targetTrip.stops.length === 0) return;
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
    [trips, safeTripIndex, triggerArrivalEffects],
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
    setRewindPlaying(false);
    setRewindPhase("idle");
    setRewindStopIndex(0);
    setRewindCardIndex(0);
    setRewindInspectMomentId(null);
    setRewindMapDrifted(false);
    setStampInfo(null);
    setLastStampCity(null);
  }, []);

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

  const bounds = useMemo<LatLngBoundsExpression | null>(() => {
    if (filteredPoints.length < 2) return null;
    return latLngBounds(filteredPoints.map((p) => [p.lat, p.lng] as [number, number])).pad(0.18);
  }, [filteredPoints]);

  const fallbackCenter = useMemo<[number, number]>(
    () =>
      filteredPoints.length > 0
        ? [filteredPoints[0]!.lat, filteredPoints[0]!.lng]
        : [37.5665, 126.978],
    [filteredPoints],
  );

  const defaultSelected = filteredPoints[filteredPoints.length - 1] ?? null;
  const activeCarousel = useMemo(
    () =>
      carouselState ??
      (focusPoint ? { items: [focusPoint], index: 0 } : null) ??
      (!previewDismissed && defaultSelected ? { items: [defaultSelected], index: 0 } : null),
    [carouselState, focusPoint, previewDismissed, defaultSelected],
  );
  const activeItem = activeCarousel?.items[activeCarousel.index] ?? null;
  const activeTripMatch = activeItem ? (momentToTripStopMap.get(activeItem.id) ?? null) : null;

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
      setPreviewDismissed(false);
      setCarouselState({ items: [found], index: 0 });
      syncIdleTripForMoment(found.id);
    },
    [pointById, onFocusHandled, syncIdleTripForMoment],
  );

  const handleSelectCluster = useCallback(
    (clusterId: number, lat: number, lng: number, currentZoom: number) => {
      const expansionZoom = Math.min(clusterIndex.getClusterExpansionZoom(clusterId), 17);
      const map = mapInstanceRef.current;
      if (map && currentZoom < 16 && expansionZoom > currentZoom) {
        map.flyTo([lat, lng], expansionZoom, { duration: 0.35 });
        return;
      }
      const leaves = clusterIndex.getLeaves(clusterId, 50);
      const leafMoments = leaves
        .map((leaf) => pointById.get(leaf.properties.momentId))
        .filter((m): m is ValidMapMoment => Boolean(m));
      if (leafMoments.length > 0) {
        onFocusHandled?.();
        setPreviewDismissed(false);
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
    if (modalOpen) return;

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
          onFocusHandled?.();
          setPreviewDismissed(true);
          setCarouselState(null);
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    modalOpen,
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
    onFocusHandled,
  ]);

  if (validPoints.length === 0) return null;

  const routeStartId = filteredPoints[0]?.id ?? null;
  const routeEndId = filteredPoints[filteredPoints.length - 1]?.id ?? null;

  const renderAtlasCanvas = (isFullscreen: boolean) => (
    <div
      ref={atlasContainerRef}
      tabIndex={0}
      className={cn(
        "group/atlas relative w-full overflow-hidden outline-none",
        isFullscreen
          ? "h-full"
          : "shadow-soft h-[400px] max-h-[56svh] rounded-2xl ring-1 ring-black/8 dark:ring-white/10",
      )}
    >
      <MapContainer
        ref={mapInstanceRef}
        preferCanvas
        center={fallbackCenter}
        zoom={13}
        scrollWheelZoom
        className="hamkke-map hamkke-atlas size-full"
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

        {showRoute &&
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
        {showRoute &&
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
          routeStartId={routeStartId}
          routeEndId={routeEndId}
          showRoute={showRoute}
          bounds={bounds}
          fallbackCenter={fallbackCenter}
          fitNonce={fitNonce}
          focusPoint={focusPoint}
          onSelectCluster={handleSelectCluster}
          onSelectSingle={handleSelectSingle}
        />

        {activeTrip && rewindPhase !== "idle" && (
          <RewindImperativeLayer
            trip={activeTrip}
            phase={rewindPhase}
            stopIndex={safeStopIndex}
            isPlaying={rewindPlaying}
            speed={rewindSpeed}
            inspectMomentId={rewindInspectMomentId}
            recenterNonce={rewindRecenterNonce}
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
      <div
        className={cn(
          "pointer-events-none absolute inset-x-3 top-3 z-[400] flex flex-col gap-1.5 pr-10",
          isFullscreen && "pt-[env(safe-area-inset-top)]",
        )}
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="bg-background/90 border-border/80 shadow-soft text-foreground pointer-events-auto inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium backdrop-blur-md">
            <MapPin className="text-primary size-3.5 shrink-0" />
            {t("mapSummary", { places: distinctPlaceCount, count: filteredPoints.length })}
          </span>

          {filteredPoints.length >= 2 && (
            <button
              type="button"
              onClick={() => setShowRoute((v) => !v)}
              className={cn(
                "duration-fast ease-standard shadow-soft pointer-events-auto inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium backdrop-blur-md transition-colors",
                showRoute
                  ? "bg-primary text-primary-foreground border-primary font-semibold"
                  : "bg-background/90 text-foreground border-border/80 hover:bg-muted",
              )}
            >
              <Route className="size-3.5" />
              {showRoute ? t("hideRoute") : t("showRoute")}
            </button>
          )}

          <button
            type="button"
            aria-label={t("mapFitAll")}
            onClick={() => {
              onFocusHandled?.();
              setFitNonce((n) => n + 1);
            }}
            className="bg-background/90 border-border/80 shadow-soft text-foreground hover:bg-muted pointer-events-auto grid size-7 place-items-center rounded-full border backdrop-blur-md"
          >
            <LocateFixed className="size-3.5" />
          </button>

          <button
            type="button"
            aria-label={isFullscreen ? t("mapCollapse") : t("mapExpand")}
            onClick={() => setExpanded((v) => !v)}
            className="bg-background/90 border-border/80 shadow-soft text-foreground hover:bg-muted pointer-events-auto grid size-7 place-items-center rounded-full border backdrop-blur-md"
          >
            {isFullscreen ? <X className="size-3.5" /> : <Maximize2 className="size-3.5" />}
          </button>
        </div>

        {(showRoute || isFullscreen) && monthOptions.length > 1 && (
          <div className="chat-scrollbar pointer-events-auto flex items-center gap-1 overflow-x-auto pb-0.5">
            <button
              type="button"
              onClick={() => {
                setMonthFilter("all");
                setFitNonce((n) => n + 1);
              }}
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
                onClick={() => {
                  setMonthFilter(key);
                  setFitNonce((n) => n + 1);
                }}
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
      </div>

      {/* 하단 플로팅 글래스/페이퍼 프리뷰 카드 & 클러스터 캐러셀 (데스크톱은 대형 팝오버 카드) */}
      {rewindPhase === "idle" && activeItem && activeCarousel && (
        <div
          className={cn(
            "bg-background/92 border-border/80 absolute inset-x-3 bottom-3 z-[400] rounded-2xl border p-2 shadow-[0_14px_36px_rgba(24,24,27,0.22),inset_0_1px_0_rgba(255,255,255,0.22)] backdrop-blur-xl md:right-auto md:bottom-4 md:left-4 md:w-80 md:p-1.5",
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
          <div className="flex items-center gap-3 md:flex-col md:items-stretch md:gap-0">
            <button
              type="button"
              onClick={() =>
                onOpenMoment(
                  activeItem.id,
                  activeCarousel.items.length > 1 ? activeCarousel.items : undefined,
                )
              }
              aria-label={activeItem.caption?.trim() || t("altDefault")}
              className="bg-muted group/hero relative size-16 shrink-0 touch-manipulation overflow-hidden rounded-xl ring-1 ring-black/8 ring-inset active:scale-[0.98] md:aspect-[4/3] md:h-auto md:w-full md:rounded-[10px] dark:ring-white/12"
            >
              {activeItem.thumbUrl || activeItem.mediaKind === "image" ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={activeItem.thumbUrl ?? activeItem.mediaUrl}
                  alt={activeItem.caption ?? t("altDefault")}
                  decoding="async"
                  className="size-full object-cover transition-transform duration-300 md:group-hover/hero:scale-[1.03]"
                />
              ) : (
                <span className="grid size-full place-items-center bg-zinc-900 text-zinc-50">
                  <Film className="size-5 opacity-80" />
                </span>
              )}
              {activeItem.mediaKind === "video" && (
                <span className="absolute right-1 bottom-1 grid size-5 place-items-center rounded-full bg-zinc-900/70 text-zinc-50 md:right-2 md:bottom-2 md:size-6">
                  <Play className="ml-0.5 size-2.5 fill-current md:size-3" />
                </span>
              )}
              <span
                aria-hidden
                className="pointer-events-none absolute top-2 right-2 hidden size-7 place-items-center rounded-full bg-zinc-900/55 text-zinc-50 opacity-0 backdrop-blur-md transition-opacity md:grid md:group-hover/hero:opacity-100"
              >
                <Maximize2 className="size-3.5" />
              </span>
            </button>

            <div className="min-w-0 flex-1 md:p-2 md:pt-2.5">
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
                <p className="font-handwritten text-foreground mt-0.5 truncate text-base leading-tight md:line-clamp-2 md:whitespace-normal">
                  {activeItem.caption}
                </p>
              )}

              {activeTripMatch && filteredPoints.length >= 2 && (
                <button
                  type="button"
                  onClick={() =>
                    handleStartRewind(activeTripMatch.tripIndex, activeTripMatch.stopIndex)
                  }
                  className="bg-muted/80 hover:bg-muted text-foreground mt-1.5 inline-flex touch-manipulation items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors active:scale-[0.97] md:px-2.5 md:py-1"
                >
                  <Play className="text-primary size-2.5 fill-current" />
                  <span>{t("mapRewindThisTrip")}</span>
                </button>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-0.5 md:justify-between md:border-t md:border-black/6 md:px-2 md:pt-1.5 md:pb-1 dark:md:border-white/10">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t("viewOriginal")}
                className="md:h-7 md:w-auto md:gap-1 md:px-2"
                onClick={() =>
                  onOpenMoment(
                    activeItem.id,
                    activeCarousel.items.length > 1 ? activeCarousel.items : undefined,
                  )
                }
              >
                <Expand className="size-4 md:size-3.5" />
                <span className="hidden text-[11px] font-medium md:inline">
                  {t("viewOriginal")}
                </span>
              </Button>
              <div className="flex items-center gap-0.5">
                {onEditMoment && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t("mapEditMoment")}
                    onClick={() => {
                      if (expanded) setExpanded(false);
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
                  onClick={() => {
                    onFocusHandled?.();
                    setPreviewDismissed(true);
                    setCarouselState(null);
                  }}
                >
                  <X className="size-3.5" />
                </Button>
              </div>
            </div>
          </div>

          {activeCarousel.items.length > 1 && (
            <div className="border-border/50 mt-2 flex items-center justify-between gap-2 border-t pt-1.5 md:mt-1 md:px-1.5">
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

      {/* 데스크톱 호버 전용 키보드 단축키 힌트 */}
      <div
        aria-hidden
        className="bg-background/85 border-border/70 text-muted-foreground pointer-events-none absolute top-3 right-12 z-[399] hidden rounded-full border px-2.5 py-1 text-[10px] font-medium opacity-0 shadow-sm backdrop-blur-md transition-opacity duration-200 [@media(hover:hover)_and_(pointer:fine)]:group-hover/atlas:inline-flex [@media(hover:hover)_and_(pointer:fine)]:group-hover/atlas:opacity-100"
      >
        {t("mapKeyboardHint")}
      </div>

      {trips.length > 0 && filteredPoints.length >= 2 && (
        <RewindOverlay
          trips={trips}
          tripIndex={safeTripIndex}
          timeZone={userTimeZone}
          isFullscreen={isFullscreen}
          onSelectTrip={(idx) => {
            setRewindTripIndex(idx);
            setRewindStopIndex(0);
            setRewindCardIndex(0);
            setRewindInspectMomentId(null);
            setRewindMapDrifted(false);
          }}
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
          hasStaticPreview={Boolean(activeItem && activeCarousel)}
          onStart={handleStartRewind}
          onTogglePlay={handleTogglePlayRewind}
          onScrubStop={handleScrubStop}
          onToggleSpeed={() => setRewindSpeed((s) => (s === 1 ? 2 : 1))}
          onToggleSound={() => setRewindSound((s) => !s)}
          onReplay={handleStartRewind}
          onClose={handleCloseRewind}
          onOpenStopMoment={(stop, momentId) =>
            onOpenMoment(momentId ?? stop.coverMoment.id, stop.moments)
          }
        />
      )}
    </div>
  );

  return (
    <>
      {!expanded && renderAtlasCanvas(false)}

      <DialogPrimitive.Root open={expanded} onOpenChange={setExpanded}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="bg-background/80 fixed inset-0 z-40 backdrop-blur-sm" />
          <DialogPrimitive.Content
            aria-describedby={undefined}
            onEscapeKeyDown={(e) => {
              if (rewindPhase !== "idle") {
                e.preventDefault();
                handleCloseRewind();
              } else if (activeItem && activeCarousel) {
                e.preventDefault();
                onFocusHandled?.();
                setPreviewDismissed(true);
                setCarouselState(null);
              }
            }}
            className="bg-background fixed inset-0 z-40 h-dvh w-full outline-none"
          >
            <DialogPrimitive.Title className="sr-only">{t("viewMap")}</DialogPrimitive.Title>
            {expanded && renderAtlasCanvas(true)}
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </>
  );
}
