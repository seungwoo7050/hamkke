"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import { motion } from "motion/react";
import {
  ArrowRight,
  Calendar,
  CalendarOff,
  Check,
  Clock,
  Flag,
  Loader2,
  MapPin,
  X,
} from "lucide-react";
import { useTranslations } from "next-intl";
import type { LatLngPoint } from "@/components/location-picker-map";
import { Button } from "@/components/ui/button";
import { DateField, localTodayValue } from "@/components/ui/date-field";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from "@/components/ui/drawer";
import { Input } from "@/components/ui/input";
import { MagneticScrubber } from "@/components/ui/magnetic-scrubber";
import { RollingNumber } from "@/components/ui/rolling-number";
import { useFormat } from "@/i18n/use-format";
import { composeMomentTakenAt, momentYmd, type MomentDatePrecision } from "@/lib/datetime";
import { SPRING_GENTLE, triggerLightHaptic, useReducedMotionSafe } from "@/lib/motion";

const LocationPickerMap = dynamic(
  () => import("@/components/location-picker-map").then((m) => m.LocationPickerMap),
  { ssr: false },
);

const SHIFT_PRESETS = [-9, -8, -1, 1, 8, 9] as const;

export function BulkMetaActionBar({
  selectedCount,
  firstPreviewMoment,
  timeZone,
  initialCenter,
  pending,
  onClearSelection,
  onBulkUpdateDate,
  onBulkClearDate,
  onBulkUpdatePlace,
  onBulkShiftTime,
  onBulkFlagMetadata,
  onBulkVerify,
}: {
  selectedCount: number;
  firstPreviewMoment: {
    takenAt: Date | string | null;
    takenAtPrecision?: MomentDatePrecision;
  } | null;
  timeZone: string;
  initialCenter?: LatLngPoint | null;
  pending: boolean;
  onClearSelection: () => void;
  onBulkUpdateDate: (payload: {
    takenAt: string;
    takenAtPrecision: MomentDatePrecision;
  }) => Promise<void>;
  onBulkClearDate: () => Promise<void>;
  onBulkUpdatePlace: (payload: {
    lat: number;
    lng: number;
    placeName: string | null;
  }) => Promise<void>;
  onBulkShiftTime: (offsetMinutes: number) => Promise<void>;
  onBulkFlagMetadata: (fields: ("takenAt" | "location")[]) => Promise<void>;
  onBulkVerify: () => Promise<void>;
}) {
  const t = useTranslations("moments");
  const tm = useTranslations("memories");
  const fmt = useFormat();
  const reduced = useReducedMotionSafe();

  const [dateDrawerOpen, setDateDrawerOpen] = useState(false);
  const [clearDateConfirmOpen, setClearDateConfirmOpen] = useState(false);
  const [placeDrawerOpen, setPlaceDrawerOpen] = useState(false);
  const [shiftDrawerOpen, setShiftDrawerOpen] = useState(false);
  const [flagDrawerOpen, setFlagDrawerOpen] = useState(false);

  const [bulkDate, setBulkDate] = useState(() => localTodayValue());
  const [bulkTime, setBulkTime] = useState("");
  const [bulkPlaceName, setBulkPlaceName] = useState("");
  const [bulkPoint, setBulkPoint] = useState<LatLngPoint | null>(null);
  const [shiftHours, setShiftHours] = useState(0);

  const scrubberIndex = shiftHours + 12; // -12..+12 -> 0..24
  const previewBaseDate = firstPreviewMoment?.takenAt ? new Date(firstPreviewMoment.takenAt) : null;
  const previewShiftedDate = previewBaseDate
    ? new Date(previewBaseDate.getTime() + shiftHours * 3_600_000)
    : null;

  const formatPreview = (d: Date | null) => {
    if (!d) return null;
    const ymd = momentYmd(d, "exact", timeZone);
    return `${fmt.ymd(ymd, { year: true })} ${fmt.time(d, timeZone)}`;
  };

  return (
    <>
      <div className="pointer-events-none fixed inset-x-0 bottom-20 z-30 flex justify-center px-4">
        <motion.div
          layout={!reduced}
          transition={SPRING_GENTLE}
          className="bg-background/85 shadow-elevated pointer-events-auto flex max-w-[calc(100vw-2rem)] items-center gap-1 rounded-2xl p-1.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.22)] ring-1 ring-black/8 backdrop-blur-xl ring-inset dark:ring-white/12"
        >
          {selectedCount === 0 ? (
            <div className="flex items-center gap-2 px-2.5 py-1 text-xs">
              <span className="text-muted-foreground">{t("bulkSelectHint")}</span>
              <button
                type="button"
                onClick={() => {
                  triggerLightHaptic();
                  onClearSelection();
                }}
                className="text-muted-foreground hover:text-foreground touch-manipulation rounded-[10px] px-2 py-1 font-medium active:scale-[0.97]"
              >
                {t("cancel")}
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-1">
              <span className="bg-muted text-foreground inline-flex items-center gap-1 rounded-[10px] px-2.5 py-1.5 text-xs font-semibold tabular-nums">
                <RollingNumber value={selectedCount} />
                <span>{t("bulkSelectedSuffix")}</span>
              </span>

              <button
                type="button"
                disabled={pending}
                onClick={() => {
                  triggerLightHaptic();
                  setDateDrawerOpen(true);
                }}
                className="hover:bg-muted text-foreground duration-fast ease-standard inline-flex touch-manipulation items-center gap-1 rounded-[10px] px-2.5 py-1.5 text-xs font-medium transition-colors active:scale-[0.97]"
              >
                <Calendar className="size-3.5" />
                {t("bulkDateBtn")}
              </button>

              <button
                type="button"
                disabled={pending}
                onClick={() => {
                  triggerLightHaptic();
                  setShiftDrawerOpen(true);
                }}
                className="hover:bg-muted text-foreground duration-fast ease-standard inline-flex touch-manipulation items-center gap-1 rounded-[10px] px-2.5 py-1.5 text-xs font-medium transition-colors active:scale-[0.97]"
              >
                <Clock className="size-3.5" />
                {t("bulkShiftBtn")}
              </button>

              <button
                type="button"
                disabled={pending}
                onClick={() => {
                  triggerLightHaptic();
                  setPlaceDrawerOpen(true);
                }}
                className="hover:bg-muted text-foreground duration-fast ease-standard inline-flex touch-manipulation items-center gap-1 rounded-[10px] px-2.5 py-1.5 text-xs font-medium transition-colors active:scale-[0.97]"
              >
                <MapPin className="size-3.5" />
                {t("bulkPlaceBtn")}
              </button>

              <button
                type="button"
                disabled={pending}
                onClick={() => {
                  triggerLightHaptic();
                  setFlagDrawerOpen(true);
                }}
                className="hover:bg-muted text-foreground duration-fast ease-standard inline-flex touch-manipulation items-center gap-1 rounded-[10px] px-2.5 py-1.5 text-xs font-medium transition-colors active:scale-[0.97]"
              >
                <Flag className="size-3.5" />
                {t("bulkFlagBtn")}
              </button>

              <button
                type="button"
                disabled={pending}
                onClick={() => {
                  triggerLightHaptic();
                  void onBulkVerify();
                }}
                className="bg-primary text-primary-foreground duration-fast ease-standard inline-flex touch-manipulation items-center gap-1 rounded-[10px] px-2.5 py-1.5 text-xs font-semibold transition-opacity active:scale-[0.97] disabled:opacity-50"
              >
                {pending ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Check className="size-3.5" />
                )}
                {t("bulkVerifyBtn")}
              </button>

              <button
                type="button"
                aria-label={t("cancel")}
                onClick={() => {
                  triggerLightHaptic();
                  onClearSelection();
                }}
                className="text-muted-foreground hover:text-foreground grid size-7 touch-manipulation place-items-center rounded-[10px] active:scale-[0.97]"
              >
                <X className="size-3.5" />
              </button>
            </div>
          )}
        </motion.div>
      </div>

      {/* 일괄 날짜 지정 Drawer */}
      <Drawer open={dateDrawerOpen} onOpenChange={setDateDrawerOpen}>
        <DrawerContent>
          <div className="overflow-y-auto">
            <DrawerHeader className="pb-4">
              <DrawerTitle>{t("bulkDateTitle", { count: selectedCount })}</DrawerTitle>
            </DrawerHeader>
            <div className="flex flex-col gap-3">
              <DateField
                label={t("takenDateLabel")}
                value={bulkDate}
                onChange={setBulkDate}
                alwaysShowYear
              />
              <label className="text-muted-foreground flex items-center justify-between gap-2 text-xs">
                <span>{t("takenTimeOptionalLabel")}</span>
                <input
                  type="time"
                  value={bulkTime}
                  onChange={(e) => setBulkTime(e.target.value)}
                  className="border-input bg-background text-foreground rounded-md border px-2 py-1 text-xs tabular-nums"
                />
              </label>
              <Button
                type="button"
                size="lg"
                disabled={pending || !bulkDate}
                onClick={async () => {
                  const composed = composeMomentTakenAt(bulkDate, bulkTime, timeZone);
                  await onBulkUpdateDate(composed);
                  setDateDrawerOpen(false);
                }}
              >
                {tm("save")}
              </Button>

              <div className="border-border/70 border-t pt-3">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={pending}
                  className="w-full touch-manipulation active:scale-[0.97]"
                  onClick={() => {
                    triggerLightHaptic();
                    setClearDateConfirmOpen(true);
                  }}
                >
                  <CalendarOff className="size-4" />
                  {t("bulkClearDateBtn")}
                </Button>
              </div>
            </div>
          </div>
        </DrawerContent>
      </Drawer>

      <Dialog open={clearDateConfirmOpen} onOpenChange={setClearDateConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("bulkClearDateConfirmTitle", { count: selectedCount })}</DialogTitle>
            <DialogDescription>{t("bulkClearDateConfirmDesc")}</DialogDescription>
          </DialogHeader>
          <div className="mt-4 flex justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                {t("cancel")}
              </Button>
            </DialogClose>
            <Button
              type="button"
              variant="destructive"
              disabled={pending}
              onClick={async () => {
                await onBulkClearDate();
                setClearDateConfirmOpen(false);
                setDateDrawerOpen(false);
              }}
            >
              {t("bulkClearDateConfirmAction")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* 일괄 오기입 신고 Drawer */}
      <Drawer open={flagDrawerOpen} onOpenChange={setFlagDrawerOpen}>
        <DrawerContent>
          <div className="overflow-y-auto">
            <DrawerHeader className="pb-4">
              <DrawerTitle>{t("bulkFlagTitle", { count: selectedCount })}</DrawerTitle>
            </DrawerHeader>
            <div className="flex flex-col gap-3">
              <p className="text-muted-foreground text-xs">{t("bulkFlagDesc")}</p>
              <div className="grid grid-cols-3 gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={pending}
                  className="touch-manipulation active:scale-[0.97]"
                  onClick={async () => {
                    triggerLightHaptic();
                    await onBulkFlagMetadata(["takenAt"]);
                    setFlagDrawerOpen(false);
                  }}
                >
                  {t("flagDateBtn")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={pending}
                  className="touch-manipulation active:scale-[0.97]"
                  onClick={async () => {
                    triggerLightHaptic();
                    await onBulkFlagMetadata(["location"]);
                    setFlagDrawerOpen(false);
                  }}
                >
                  {t("flagLocationBtn")}
                </Button>
                <Button
                  type="button"
                  disabled={pending}
                  className="touch-manipulation active:scale-[0.97]"
                  onClick={async () => {
                    triggerLightHaptic();
                    await onBulkFlagMetadata(["takenAt", "location"]);
                    setFlagDrawerOpen(false);
                  }}
                >
                  {t("flagBothBtn")}
                </Button>
              </div>
            </div>
          </div>
        </DrawerContent>
      </Drawer>

      {/* 일괄 장소 지정 Drawer */}
      <Drawer open={placeDrawerOpen} onOpenChange={setPlaceDrawerOpen}>
        <DrawerContent>
          <div className="overflow-y-auto">
            <DrawerHeader className="pb-4">
              <DrawerTitle>{t("bulkPlaceTitle", { count: selectedCount })}</DrawerTitle>
            </DrawerHeader>
            <div className="flex flex-col gap-3">
              <Input
                value={bulkPlaceName}
                onChange={(e) => setBulkPlaceName(e.target.value)}
                placeholder={t("placePlaceholder")}
              />
              <LocationPickerMap
                value={bulkPoint}
                onChange={setBulkPoint}
                initialCenter={initialCenter}
                onSelectPlaceName={(name) =>
                  setBulkPlaceName((prev) => (prev.trim() ? prev : name))
                }
              />
              <Button
                type="button"
                size="lg"
                disabled={pending || !bulkPoint}
                onClick={async () => {
                  if (!bulkPoint) return;
                  await onBulkUpdatePlace({
                    lat: bulkPoint.lat,
                    lng: bulkPoint.lng,
                    placeName: bulkPlaceName.trim() || null,
                  });
                  setPlaceDrawerOpen(false);
                }}
              >
                {tm("save")}
              </Button>
            </div>
          </div>
        </DrawerContent>
      </Drawer>

      {/* 촉각적 시간 시프트 Drawer */}
      <Drawer open={shiftDrawerOpen} onOpenChange={setShiftDrawerOpen}>
        <DrawerContent>
          <div className="overflow-y-auto">
            <DrawerHeader className="pb-4">
              <DrawerTitle>{t("bulkShiftTitle", { count: selectedCount })}</DrawerTitle>
            </DrawerHeader>
            <div className="flex flex-col gap-4">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground text-xs">{t("bulkShiftOffsetLabel")}</span>
                <span className="text-foreground text-lg font-bold tabular-nums">
                  {shiftHours > 0 ? "+" : shiftHours < 0 ? "-" : ""}
                  <RollingNumber value={Math.abs(shiftHours)} />
                  {t("bulkShiftHourUnit")}
                </span>
              </div>

              <MagneticScrubber
                count={25}
                activeIndex={scrubberIndex}
                onChange={(idx) => setShiftHours(idx - 12)}
                ariaLabel={t("bulkShiftScrubberLabel")}
              />

              <div className="flex flex-wrap gap-1.5">
                {SHIFT_PRESETS.map((h) => (
                  <button
                    key={h}
                    type="button"
                    onClick={() => {
                      triggerLightHaptic();
                      setShiftHours(h);
                    }}
                    className={
                      shiftHours === h
                        ? "bg-primary text-primary-foreground touch-manipulation rounded-full px-3 py-1 text-xs font-semibold tabular-nums active:scale-[0.97]"
                        : "bg-muted text-muted-foreground hover:text-foreground touch-manipulation rounded-full px-3 py-1 text-xs font-medium tabular-nums active:scale-[0.97]"
                    }
                  >
                    {h > 0 ? `+${h}` : h}
                    {t("bulkShiftHourUnit")}
                  </button>
                ))}
              </div>

              {previewBaseDate && previewShiftedDate && (
                <div className="bg-muted/70 flex items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-xs tabular-nums">
                  <span className="text-muted-foreground truncate">
                    {formatPreview(previewBaseDate)}
                  </span>
                  <ArrowRight className="text-muted-foreground size-3.5 shrink-0" />
                  <span className="text-foreground truncate font-semibold">
                    {formatPreview(previewShiftedDate)}
                  </span>
                </div>
              )}

              <Button
                type="button"
                size="lg"
                disabled={pending || shiftHours === 0}
                onClick={async () => {
                  await onBulkShiftTime(shiftHours * 60);
                  setShiftDrawerOpen(false);
                }}
              >
                {t("bulkShiftApply")}
              </Button>
            </div>
          </div>
        </DrawerContent>
      </Drawer>
    </>
  );
}
