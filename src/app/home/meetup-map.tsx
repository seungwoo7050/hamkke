"use client";

import { useMemo } from "react";
import "leaflet/dist/leaflet.css";
import { AttributionControl, MapContainer, Marker, Popup, TileLayer } from "react-leaflet";
import { useFormat } from "@/i18n/use-format";
import { dateOnly } from "@/lib/datetime";
import { emberMarkerIcon } from "@/lib/map-markers";
import { getAtlasTileConfig, usePrefersDark } from "@/lib/map-tiles";

const DEFAULT_CENTER: [number, number] = [36.5, 127.8];

type Pin = { id: string; lat: number; lng: number; label: string; date: Date | string };

export function MeetupMap({ pins }: { pins: Pin[] }) {
  const fmt = useFormat();
  const isDark = usePrefersDark();
  const tileConfig = useMemo(() => getAtlasTileConfig(isDark), [isDark]);
  const center = useMemo<[number, number]>(
    () => (pins.length > 0 ? [pins[0].lat, pins[0].lng] : DEFAULT_CENTER),
    [pins],
  );
  const key = useMemo(() => pins.map((p) => p.id).join(","), [pins]);

  if (pins.length === 0) return null;

  return (
    <div className="shadow-soft overflow-hidden rounded-2xl ring-1 ring-black/8 dark:ring-white/10">
      <MapContainer
        key={key}
        center={center}
        zoom={pins.length > 0 ? 8 : 6}
        scrollWheelZoom
        className="hamkke-map hamkke-atlas h-48 w-full"
        zoomControl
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
        <AttributionControl position="bottomright" prefix={false} />
        {pins.map((pin) => (
          <Marker key={pin.id} position={[pin.lat, pin.lng]} icon={emberMarkerIcon}>
            <Popup>
              {pin.label} · {fmt.ymd(dateOnly(pin.date), { year: true })}
            </Popup>
          </Marker>
        ))}
      </MapContainer>
    </div>
  );
}
