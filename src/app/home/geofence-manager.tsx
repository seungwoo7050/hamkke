"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import { useMutation, useQuery } from "@tanstack/react-query";
import { BellRing, MapPin, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import type { LatLngPoint } from "@/components/location-picker-map";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { distanceKm } from "@/lib/geo";
import { useTRPC } from "@/trpc/client";
import { useLocationSharing } from "./location-context";

const LocationPickerMap = dynamic(
  () => import("@/components/location-picker-map").then((m) => m.LocationPickerMap),
  { ssr: false },
);

const DEFAULT_RADIUS_M = 200;

// 상대가 이 장소들 중 하나의 반경 안에 들어오면 도착 알림이 간다(위치
// 전송 때마다 서버가 확인 - src/server/trpc/routers/location.ts 참고).
// 한 번 등록하면 거의 안 건드리는 설정이라 설정 시트 안에 둔다(DESIGN.md §4).
export function GeofenceManager() {
  const trpc = useTRPC();
  const t = useTranslations("geofence");
  const tm = useTranslations("memories");
  const { me } = useLocationSharing();
  const [label, setLabel] = useState("");
  const [point, setPoint] = useState<LatLngPoint | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [registering, setRegistering] = useState(false);

  const listQuery = useQuery(trpc.geofence.list.queryOptions());
  const createMutation = useMutation(
    trpc.geofence.create.mutationOptions({
      onSuccess: () => {
        setLabel("");
        setPoint(null);
        setPickerOpen(false);
        listQuery.refetch();
      },
    }),
  );
  const deleteMutation = useMutation(
    trpc.geofence.delete.mutationOptions({ onSuccess: () => listQuery.refetch() }),
  );

  function handleRegister() {
    if (!label.trim()) return;
    if (point) {
      // 지도·검색으로 고른 위치가 현재 내 위치 반경 밖이면 isInside=false로 저장해
      // 실제 도착할 때 알림이 울리게 한다.
      const isInside = me ? distanceKm(me, point) * 1000 <= DEFAULT_RADIUS_M : false;
      createMutation.mutate({
        label: label.trim(),
        lat: point.lat,
        lng: point.lng,
        isInside,
      });
      return;
    }
    if (!("geolocation" in navigator)) {
      toast.error(t("noGeo"));
      return;
    }
    setRegistering(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        createMutation.mutate({
          label: label.trim(),
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          isInside: true,
        });
        setRegistering(false);
      },
      () => {
        toast.error(t("geoFailed"));
        setRegistering(false);
      },
    );
  }

  const fences = listQuery.data ?? [];

  return (
    <div className="flex gap-3 py-3">
      <BellRing className="text-dusk-ink mt-0.5 size-5" />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div>
          <p className="text-foreground text-base font-medium">{t("title")}</p>
          <p className="text-muted-foreground text-sm">{t("sub")}</p>
        </div>
        {fences.length > 0 && (
          <ul className="flex flex-col">
            {fences.map((fence) => (
              <li key={fence.id} className="flex items-center justify-between text-sm">
                <span>{fence.label}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={tm("delete", { title: fence.label })}
                  onClick={() => deleteMutation.mutate({ id: fence.id })}
                >
                  <Trash2 className="size-4" />
                </Button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex gap-2">
          <Input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={t("placeholder")}
          />
          <Button
            type="button"
            variant="outline"
            onClick={handleRegister}
            disabled={!label.trim() || registering || createMutation.isPending}
          >
            {point ? t("registerSelected") : t("register")}
          </Button>
        </div>
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="self-start"
          onClick={() => setPickerOpen((v) => !v)}
        >
          <MapPin className="size-3.5" />
          {point
            ? t("locationSelected", {
                coords: `${point.lat.toFixed(3)}, ${point.lng.toFixed(3)}`,
              })
            : t("pickOnMap")}
        </Button>
        {pickerOpen && (
          <LocationPickerMap
            value={point}
            onChange={setPoint}
            initialCenter={me}
            onSelectPlaceName={(name) => setLabel((prev) => (prev.trim() ? prev : name))}
            className="h-44"
          />
        )}
      </div>
    </div>
  );
}
