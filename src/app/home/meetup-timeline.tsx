"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { MapPin, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import type { LatLngPoint } from "@/components/location-picker-map";
import { Button } from "@/components/ui/button";
import { DateField, localTodayValue } from "@/components/ui/date-field";
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from "@/components/ui/drawer";
import { Input } from "@/components/ui/input";
import { useFormat } from "@/i18n/use-format";
import { dateOnly } from "@/lib/datetime";
import type { AppRouter } from "@/server/trpc/routers/_app";
import { useTRPC } from "@/trpc/client";
import { useLocationSharing } from "./location-context";
import { EmptyRow, LoadingRow, Row, Section } from "./memories/section";
import { UpgradeHint } from "./upgrade-hint";

const MeetupMap = dynamic(() => import("./meetup-map").then((m) => m.MeetupMap), { ssr: false });
const LocationPickerMap = dynamic(
  () => import("@/components/location-picker-map").then((m) => m.LocationPickerMap),
  { ssr: false },
);

type MeetupPinItem = inferRouterOutputs<AppRouter>["meetup"]["list"]["pins"][number];

function ymdToValue(stored: Date | string) {
  const { y, m, d } = dateOnly(stored);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// 실제로 같이 만났던 장소를 지도 핀 + 타임라인으로 기록한다(PRD.md §3.3).
export function MeetupTimeline() {
  const trpc = useTRPC();
  const t = useTranslations("meetups");
  const tm = useTranslations("memories");
  const fmt = useFormat();
  const listQuery = useQuery(trpc.meetup.list.queryOptions());
  const [editing, setEditing] = useState<MeetupPinItem | null>(null);
  const deleteMutation = useMutation(
    trpc.meetup.delete.mutationOptions({ onSuccess: () => listQuery.refetch() }),
  );
  const pins = listQuery.data?.pins ?? [];
  const hidden = listQuery.data?.hidden ?? 0;
  // 숨긴 곳이 있을 때만 요금제를 본다 - 유료 플랜이 닫혀 있으면 "곧 열릴 프리미엄"으로.
  const usage = useQuery({ ...trpc.billing.usage.queryOptions(), enabled: hidden > 0 });
  const premiumOpen = usage.data?.open ?? true;

  return (
    <Section
      title={pins.length > 0 ? t("titleCount", { count: pins.length }) : t("title")}
      addTitle={t("addTitle")}
      renderAdd={(close) => <MeetupForm onDone={close} onSaved={() => listQuery.refetch()} />}
    >
      {listQuery.isPending ? (
        <LoadingRow />
      ) : pins.length === 0 ? (
        <EmptyRow>{t("empty")}</EmptyRow>
      ) : (
        <>
          <div className="overflow-hidden rounded-lg">
            <MeetupMap pins={pins} />
          </div>
          <div className="mt-2">
            {pins.map((pin) => (
              <div
                key={pin.id}
                role="button"
                tabIndex={0}
                className="block w-full cursor-pointer text-left"
                onClick={() => setEditing(pin)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setEditing(pin);
                  }
                }}
                aria-label={tm("edit", { title: pin.label })}
              >
                <Row
                  icon={<MapPin className="text-ember size-5" />}
                  title={pin.label}
                  sub={fmt.ymd(dateOnly(pin.date), { year: true })}
                  end={
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={tm("delete", { title: pin.label })}
                      className="text-muted-foreground"
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteMutation.mutate({ id: pin.id });
                      }}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  }
                />
              </div>
            ))}
          </div>
          {hidden > 0 && (
            <p className="text-muted-foreground mt-2 text-sm">
              {t(premiumOpen ? "hiddenOlder" : "hiddenOlderSoon", { count: hidden })}
            </p>
          )}
        </>
      )}
      <Drawer open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DrawerContent>
          <div className="overflow-y-auto">
            <DrawerHeader className="pb-4">
              <DrawerTitle>{t("editTitle")}</DrawerTitle>
            </DrawerHeader>
            {editing && (
              <MeetupForm
                key={editing.id}
                initial={editing}
                onDone={() => setEditing(null)}
                onSaved={() => listQuery.refetch()}
              />
            )}
          </div>
        </DrawerContent>
      </Drawer>
    </Section>
  );
}

function MeetupForm({
  initial,
  onDone,
  onSaved,
}: {
  initial?: MeetupPinItem;
  onDone: () => void;
  onSaved: () => void;
}) {
  const trpc = useTRPC();
  const t = useTranslations("meetups");
  const tm = useTranslations("memories");
  const { me } = useLocationSharing();
  const [label, setLabel] = useState(initial?.label ?? "");
  const [date, setDate] = useState(() => (initial ? ymdToValue(initial.date) : localTodayValue()));
  const [point, setPoint] = useState<LatLngPoint | null>(
    initial ? { lat: initial.lat, lng: initial.lng } : null,
  );
  const [registering, setRegistering] = useState(false);

  const createMutation = useMutation(
    trpc.meetup.create.mutationOptions({
      onSuccess: ({ visible }) => {
        if (!visible) toast(t("savedHidden"));
        onSaved();
        onDone();
      },
      onError: (err) => toast.error(err.message),
    }),
  );
  const updateMutation = useMutation(
    trpc.meetup.update.mutationOptions({
      onSuccess: () => {
        onSaved();
        onDone();
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  function saveAt(lat: number, lng: number) {
    if (!label.trim()) return;
    if (initial) {
      updateMutation.mutate({ id: initial.id, label: label.trim(), lat, lng, date });
    } else {
      createMutation.mutate({ label: label.trim(), lat, lng, date });
    }
  }

  function handleSave() {
    if (!label.trim()) return;
    if (point) {
      saveAt(point.lat, point.lng);
      return;
    }
    if (!("geolocation" in navigator)) {
      toast.error(t("noGeo"));
      return;
    }
    setRegistering(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        saveAt(position.coords.latitude, position.coords.longitude);
        setRegistering(false);
      },
      () => {
        toast.error(t("geoFailed"));
        setRegistering(false);
      },
    );
  }

  const pending = registering || createMutation.isPending || updateMutation.isPending;

  return (
    <div className="flex flex-col gap-3">
      {!initial && <UpgradeHint usageKey="meetupPins" />}
      <Input
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        placeholder={t("placeholder")}
      />
      <DateField label={t("dateLabel")} value={date} onChange={setDate} alwaysShowYear />
      <LocationPickerMap
        value={point}
        onChange={setPoint}
        initialCenter={me}
        onSelectPlaceName={(name) => setLabel((prev) => (prev.trim() ? prev : name))}
        allowClear={!initial}
      />
      <Button type="button" size="lg" onClick={handleSave} disabled={!label.trim() || pending}>
        <MapPin className="size-5" />{" "}
        {initial ? tm("save") : point ? t("saveSelected") : t("saveHere")}
      </Button>
    </div>
  );
}
