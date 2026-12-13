"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import "leaflet/dist/leaflet.css";
import { Loader2, LocateFixed, MapPin, MapPinOff, Search } from "lucide-react";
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
import { Input } from "@/components/ui/input";
import { emberMarkerIcon } from "@/lib/map-markers";
import { useTRPC } from "@/trpc/client";

// 초기 좌표가 없을 때는 특정 국가에 갇히지 않게 세계 뷰로 시작한다.
const WORLD_CENTER: [number, number] = [25, 15];

export type LatLngPoint = { lat: number; lng: number };

type FocusTarget = LatLngPoint & { zoom: number; seq: number };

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

function FocusController({ target }: { target: FocusTarget | null }) {
  const map = useMap();
  useEffect(() => {
    if (!target) return;
    map.setView([target.lat, target.lng], Math.max(map.getZoom(), target.zoom), { animate: true });
  }, [map, target]);
  return null;
}

/**
 * 장소 검색·지도 탭·현재 GPS 위치를 모두 지원하는 공용 위치 선택기.
 * Vaul 바텀시트 안에서 지도를 끌어도 시트가 닫히지 않게 data-vaul-no-drag를 건다.
 */
export function LocationPickerMap({
  value,
  onChange,
  onSelectPlaceName,
  initialCenter = null,
  allowClear = true,
  className = "h-48",
}: {
  value: LatLngPoint | null;
  onChange: (next: LatLngPoint | null) => void;
  /** 장소 검색 결과를 골랐을 때 호출(상위 폼의 장소 이름이 비어 있으면 자동 채움). */
  onSelectPlaceName?: (name: string) => void;
  /** 선택된 좌표가 없을 때 초기 지도 중심(예: 사용자의 현재 위치). */
  initialCenter?: LatLngPoint | null;
  allowClear?: boolean;
  className?: string;
}) {
  const trpc = useTRPC();
  const t = useTranslations("locationPicker");
  const [locating, setLocating] = useState(false);
  const [queryInput, setQueryInput] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [resultsOpen, setResultsOpen] = useState(false);
  const [focusTarget, setFocusTarget] = useState<FocusTarget | null>(null);

  const searchQuery = useQuery({
    ...trpc.location.searchPlaces.queryOptions({ query: submittedQuery }),
    enabled: submittedQuery.length >= 2,
    staleTime: 5 * 60_000,
    retry: false,
  });

  function focusAt(point: LatLngPoint, zoom = 14) {
    setFocusTarget((prev) => ({ ...point, zoom, seq: (prev?.seq ?? 0) + 1 }));
  }

  function runSearch() {
    const trimmed = queryInput.trim();
    if (trimmed.length < 2) {
      toast.error(t("searchTooShort"));
      return;
    }
    setResultsOpen(true);
    if (trimmed === submittedQuery) {
      void searchQuery.refetch();
    } else {
      setSubmittedQuery(trimmed);
    }
  }

  function useCurrentLocation() {
    if (!("geolocation" in navigator)) {
      toast.error(t("noGeo"));
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const next = {
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
        };
        onChange(next);
        focusAt(next, 14);
        setResultsOpen(false);
        setLocating(false);
      },
      () => {
        toast.error(t("geoFailed"));
        setLocating(false);
      },
    );
  }

  const startCenter: [number, number] = value
    ? [value.lat, value.lng]
    : initialCenter
      ? [initialCenter.lat, initialCenter.lng]
      : WORLD_CENTER;
  const startZoom = value ? 14 : initialCenter ? 12 : 2;
  const results = searchQuery.data ?? [];

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-1.5">
        <Input
          value={queryInput}
          onChange={(e) => setQueryInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              runSearch();
            }
          }}
          placeholder={t("searchPlaceholder")}
          aria-label={t("searchPlaceholder")}
          className="h-9 text-sm"
        />
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          aria-label={t("searchAction")}
          disabled={searchQuery.isFetching}
          onClick={runSearch}
        >
          {searchQuery.isFetching ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <Search className="size-4" />
          )}
        </Button>
      </div>

      {resultsOpen && submittedQuery.length >= 2 && (
        <div
          data-vaul-no-drag
          className="border-border bg-popover max-h-44 overflow-y-auto rounded-lg border p-1"
        >
          {searchQuery.isError ? (
            <p className="text-destructive px-2 py-1.5 text-xs">
              {searchQuery.error.message || t("searchFailed")}
            </p>
          ) : searchQuery.isFetching && results.length === 0 ? (
            <div className="text-muted-foreground flex items-center gap-2 px-2 py-1.5 text-xs">
              <Loader2 className="size-3.5 animate-spin" />
              <span>{t("searchAction")}</span>
            </div>
          ) : results.length === 0 ? (
            <p className="text-muted-foreground px-2 py-1.5 text-xs">{t("noResults")}</p>
          ) : (
            <ul className="flex flex-col">
              {results.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className="hover:bg-muted flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left transition-colors"
                    onClick={() => {
                      const next = { lat: item.lat, lng: item.lng };
                      onChange(next);
                      focusAt(next, 14);
                      onSelectPlaceName?.(item.name);
                      setResultsOpen(false);
                    }}
                  >
                    <MapPin className="text-ember mt-0.5 size-3.5 shrink-0" />
                    <span className="min-w-0 flex-1">
                      <span className="text-foreground block truncate text-xs font-medium">
                        {item.name}
                      </span>
                      <span className="text-muted-foreground block truncate text-[11px]">
                        {item.displayName}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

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

      <div data-vaul-no-drag className="border-border overflow-hidden rounded-lg border">
        <MapContainer
          center={startCenter}
          zoom={startZoom}
          scrollWheelZoom
          className={`hamkke-map w-full ${className}`}
          zoomControl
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
          <FocusController target={focusTarget} />
          {value && <Marker position={[value.lat, value.lng]} icon={emberMarkerIcon} />}
        </MapContainer>
      </div>
    </div>
  );
}
