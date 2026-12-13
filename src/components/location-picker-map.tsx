"use client";

import { useEffect, useState } from "react";
import "leaflet/dist/leaflet.css";
import { LocateFixed, MapPinOff } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  AttributionControl,
  MapContainer,
  Marker,
  TileLayer,
  useMap,
  useMapEvents,
} from "react-leaflet";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { emberMarkerIcon } from "@/lib/map-markers";

const DEFAULT_CENTER: [number, number] = [37.5665, 126.978];

export type LatLngPoint = { lat: number; lng: number };

function ClickHandler({ onPick }: { onPick: (pt: LatLngPoint) => void }) {
  useMapEvents({
    click(e) {
      onPick({
        lat: Number(e.latlng.lat.toFixed(6)),
        lng: Number(e.latlng.lng.toFixed(6)),
      });
    },
  });
  return null;
}

function Recenter({ value }: { value: LatLngPoint | null }) {
  const map = useMap();
  useEffect(() => {
    if (!value) return;
    map.setView([value.lat, value.lng], Math.max(map.getZoom(), 12), { animate: true });
  }, [map, value]);
  return null;
}

/**
 * 지도를 탭해 좌표를 찍거나 현재 GPS 위치를 채우는 공용 위치 선택기.
 * 사진·영상 메타데이터 편집과 "함께한 곳" 기록이 같은 컴포넌트를 공유한다.
 */
export function LocationPickerMap({
  value,
  onChange,
  allowClear = true,
  className = "h-48",
}: {
  value: LatLngPoint | null;
  onChange: (next: LatLngPoint | null) => void;
  allowClear?: boolean;
  className?: string;
}) {
  const t = useTranslations("locationPicker");
  const [locating, setLocating] = useState(false);

  function useCurrentLocation() {
    if (!("geolocation" in navigator)) {
      toast.error(t("noGeo"));
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        onChange({
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
        });
        setLocating(false);
      },
      () => {
        toast.error(t("geoFailed"));
        setLocating(false);
      },
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground text-xs">
          {value ? `${value.lat.toFixed(4)}, ${value.lng.toFixed(4)}` : t("tapHint")}
        </span>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={locating}
            onClick={useCurrentLocation}
          >
            <LocateFixed className="size-3.5" />
            {t("useCurrent")}
          </Button>
          {allowClear && value && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-label={t("clear")}
              onClick={() => onChange(null)}
            >
              <MapPinOff className="size-3.5" />
              {t("clear")}
            </Button>
          )}
        </div>
      </div>
      <div className="border-border overflow-hidden rounded-lg border">
        <MapContainer
          center={value ? [value.lat, value.lng] : DEFAULT_CENTER}
          zoom={value ? 13 : 10}
          scrollWheelZoom={false}
          className={`hamkke-map w-full ${className}`}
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
          <ClickHandler onPick={onChange} />
          <Recenter value={value} />
          {value && <Marker position={[value.lat, value.lng]} icon={emberMarkerIcon} />}
        </MapContainer>
      </div>
    </div>
  );
}
