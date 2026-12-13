"use client";

import { useMemo, useState } from "react";
import L, { latLngBounds } from "leaflet";
import "leaflet/dist/leaflet.css";
import { Expand, MapPin, Play, Route } from "lucide-react";
import { useTranslations } from "next-intl";
import { AttributionControl, MapContainer, Marker, Polyline, TileLayer } from "react-leaflet";
import { Button } from "@/components/ui/button";
import { useFormat } from "@/i18n/use-format";
import { dateOnly } from "@/lib/datetime";

export type MapMoment = {
  id: string;
  mediaUrl: string;
  mediaKind: "image" | "video";
  caption: string | null;
  takenAt: Date | string | null;
  createdAt: Date | string;
  lat: number | null;
  lng: number | null;
  placeName: string | null;
  uploaderId: string;
};

function escapeAttr(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
}

function thumbnailPinIcon(moment: MapMoment, selected: boolean, order?: number) {
  const ring = selected ? "var(--color-ember)" : "var(--background)";
  const scale = selected ? "transform:scale(1.12);" : "";
  const badge =
    order !== undefined
      ? `<span style="position:absolute;top:-5px;right:-5px;min-width:18px;height:18px;padding:0 4px;border-radius:9999px;background:var(--color-ember);color:var(--primary-foreground);font-size:10px;font-weight:700;display:flex;align-items:center;justify-content:center;border:1.5px solid var(--background);">${order}</span>`
      : "";
  const inner =
    moment.mediaKind === "video"
      ? `<span style="display:flex;width:100%;height:100%;align-items:center;justify-content:center;background:#18181b;color:#fafafa;font-size:14px;">▶</span>`
      : `<img src="${escapeAttr(moment.mediaUrl)}" alt="" style="width:100%;height:100%;object-fit:cover;display:block;" />`;

  return L.divIcon({
    className: "",
    html: `<div style="position:relative;width:40px;height:40px;${scale}"><div style="width:40px;height:40px;border-radius:10px;overflow:hidden;border:2.5px solid ${ring};box-shadow:0 4px 12px rgba(24,24,27,0.28);background:var(--muted);">${inner}</div>${badge}</div>`,
    iconSize: [40, 40],
    iconAnchor: [20, 20],
  });
}

/**
 * 위치 메타데이터가 기록된 사진·영상을 지도에 썸네일 핀으로 표시하고,
 * 촬영일 순 동선(Polyline) 토글과 원본 뷰어 연동을 제공한다.
 */
export function MomentMap({
  points,
  onOpenMoment,
}: {
  points: MapMoment[];
  onOpenMoment: (momentId: string) => void;
}) {
  const t = useTranslations("moments");
  const fmt = useFormat();
  const [showRoute, setShowRoute] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const validPoints = useMemo(
    () =>
      points.filter(
        (p): p is MapMoment & { lat: number; lng: number } => p.lat !== null && p.lng !== null,
      ),
    [points],
  );

  const selected =
    validPoints.find((p) => p.id === selectedId) ?? validPoints[validPoints.length - 1] ?? null;

  const routePositions = useMemo<[number, number][]>(
    () => validPoints.map((p) => [p.lat, p.lng]),
    [validPoints],
  );

  const bounds = useMemo(() => {
    if (routePositions.length < 2) return null;
    return latLngBounds(routePositions).pad(0.2);
  }, [routePositions]);

  const mapKey = useMemo(() => validPoints.map((p) => p.id).join(","), [validPoints]);

  if (validPoints.length === 0) return null;

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground text-xs">
          {t("mapCount", { count: validPoints.length })}
        </span>
        {validPoints.length >= 2 && (
          <Button
            type="button"
            variant={showRoute ? "default" : "outline"}
            size="xs"
            onClick={() => setShowRoute((v) => !v)}
          >
            <Route className="size-3.5" />
            {showRoute ? t("hideRoute") : t("showRoute")}
          </Button>
        )}
      </div>

      <div className="border-border overflow-hidden rounded-lg border">
        <MapContainer
          key={mapKey}
          {...(bounds
            ? { bounds }
            : {
                center: [validPoints[0].lat, validPoints[0].lng] as [number, number],
                zoom: 13,
              })}
          scrollWheelZoom={false}
          className="hamkke-map h-72 w-full"
          zoomControl={false}
          attributionControl={false}
          minZoom={1}
          worldCopyJump
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          <AttributionControl position="bottomright" prefix={false} />
          {showRoute && routePositions.length >= 2 && (
            <Polyline positions={routePositions} pathOptions={{ className: "moment-route-path" }} />
          )}
          {validPoints.map((point, idx) => (
            <Marker
              key={point.id}
              position={[point.lat, point.lng]}
              icon={thumbnailPinIcon(
                point,
                selected?.id === point.id,
                showRoute ? idx + 1 : undefined,
              )}
              eventHandlers={{ click: () => setSelectedId(point.id) }}
            />
          ))}
        </MapContainer>
      </div>

      {selected && (
        <div className="bg-muted flex items-center gap-3 rounded-lg p-2.5">
          <button
            type="button"
            onClick={() => onOpenMoment(selected.id)}
            className="bg-background relative size-14 shrink-0 overflow-hidden rounded-md"
          >
            {selected.mediaKind === "video" ? (
              <>
                <video
                  src={selected.mediaUrl}
                  muted
                  playsInline
                  preload="metadata"
                  className="pointer-events-none size-full bg-zinc-900 object-cover"
                />
                <span className="absolute inset-0 grid place-items-center bg-zinc-900/40 text-zinc-50">
                  <Play className="size-4 fill-current" />
                </span>
              </>
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={selected.mediaUrl}
                alt={selected.caption ?? t("altDefault")}
                className="size-full object-cover"
              />
            )}
          </button>
          <div className="min-w-0 flex-1">
            <p className="text-foreground flex items-center gap-1 truncate text-sm font-semibold">
              <MapPin className="text-ember size-3.5 shrink-0" />
              {selected.placeName?.trim() ||
                `${selected.lat.toFixed(4)}, ${selected.lng.toFixed(4)}`}
            </p>
            <p className="text-muted-foreground truncate text-xs">
              {fmt.ymd(dateOnly(selected.takenAt ?? selected.createdAt), { year: true })}
              {selected.caption ? ` · ${selected.caption}` : ""}
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("viewOriginal")}
            onClick={() => onOpenMoment(selected.id)}
          >
            <Expand className="size-4" />
          </Button>
        </div>
      )}
    </div>
  );
}
