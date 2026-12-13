"use client";

import { useEffect, useRef } from "react";
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  Download,
  MapPin,
  Pencil,
  Trash2,
  X,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { Dialog as DialogPrimitive } from "radix-ui";
import { Button } from "@/components/ui/button";
import { useFormat } from "@/i18n/use-format";
import { dateOnly } from "@/lib/datetime";

export type LightboxItem = {
  id: string;
  url: string;
  kind: "image" | "video";
  caption?: string | null;
  uploaderLabel?: string;
  takenAt?: Date | string | null;
  createdAt?: Date | string;
  placeName?: string | null;
  lat?: number | null;
  lng?: number | null;
  canEdit?: boolean;
  canDelete?: boolean;
};

const SWIPE_THRESHOLD_PX = 48;

export function MediaLightbox({
  items,
  index,
  onIndexChange,
  onClose,
  onEdit,
  onDelete,
}: {
  items: LightboxItem[];
  index: number | null;
  onIndexChange: (nextIndex: number) => void;
  onClose: () => void;
  onEdit?: (item: LightboxItem) => void;
  onDelete?: (item: LightboxItem) => void;
}) {
  const t = useTranslations("lightbox");
  const fmt = useFormat();
  const touchStartX = useRef<number | null>(null);

  const open = index !== null && index >= 0 && index < items.length;
  const current = open ? items[index] : null;
  const hasPrev = open && index > 0;
  const hasNext = open && index < items.length - 1;

  useEffect(() => {
    if (!open || index === null) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "ArrowLeft" && index! > 0) onIndexChange(index! - 1);
      else if (e.key === "ArrowRight" && index! < items.length - 1) onIndexChange(index! + 1);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, index, items.length, onIndexChange]);

  const dateLabel = current?.takenAt
    ? fmt.ymd(dateOnly(current.takenAt), { year: true, weekday: true })
    : null;
  const locationLabel =
    current?.placeName?.trim() ||
    (current?.lat != null && current?.lng != null
      ? `${current.lat.toFixed(4)}, ${current.lng.toFixed(4)}`
      : null);

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-zinc-900/95" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className="fixed inset-0 z-50 flex flex-col text-zinc-50 outline-none"
          onTouchStart={(e) => {
            touchStartX.current = e.touches[0]?.clientX ?? null;
          }}
          onTouchEnd={(e) => {
            if (touchStartX.current === null || index === null) return;
            const endX = e.changedTouches[0]?.clientX ?? touchStartX.current;
            const dx = endX - touchStartX.current;
            touchStartX.current = null;
            if (dx > SWIPE_THRESHOLD_PX && index > 0) onIndexChange(index - 1);
            else if (dx < -SWIPE_THRESHOLD_PX && index < items.length - 1) onIndexChange(index + 1);
          }}
        >
          <DialogPrimitive.Title className="sr-only">{t("title")}</DialogPrimitive.Title>

          {/* 상단 바 */}
          <header className="flex shrink-0 items-center justify-between px-3 py-3">
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("close")}
                className="text-zinc-50 hover:bg-zinc-800 hover:text-zinc-50"
                onClick={onClose}
              >
                <X className="size-5" />
              </Button>
              {items.length > 1 && index !== null && (
                <span className="text-sm font-medium text-zinc-300">
                  {index + 1} / {items.length}
                </span>
              )}
            </div>
            {current && (
              <div className="flex items-center gap-1">
                {current.canEdit && onEdit && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t("edit")}
                    className="text-zinc-50 hover:bg-zinc-800 hover:text-zinc-50"
                    onClick={() => onEdit(current)}
                  >
                    <Pencil className="size-4" />
                  </Button>
                )}
                <Button
                  asChild
                  variant="ghost"
                  size="icon"
                  aria-label={t("download")}
                  className="text-zinc-50 hover:bg-zinc-800 hover:text-zinc-50"
                >
                  <a href={current.url} download target="_blank" rel="noreferrer">
                    <Download className="size-4" />
                  </a>
                </Button>
                {current.canDelete && onDelete && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t("delete")}
                    className="text-zinc-50 hover:bg-zinc-800 hover:text-zinc-50"
                    onClick={() => onDelete(current)}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                )}
              </div>
            )}
          </header>

          {/* 중앙 원본 미디어 영역 */}
          <div className="relative flex min-h-0 flex-1 items-center justify-center px-3">
            {hasPrev && index !== null && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("prev")}
                className="absolute left-2 z-10 rounded-full bg-zinc-900/60 text-zinc-50 hover:bg-zinc-800 hover:text-zinc-50"
                onClick={() => onIndexChange(index - 1)}
              >
                <ChevronLeft className="size-6" />
              </Button>
            )}
            {current &&
              (current.kind === "video" ? (
                <video
                  key={current.id}
                  src={current.url}
                  controls
                  autoPlay
                  playsInline
                  className="max-h-full max-w-full rounded-md object-contain"
                />
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  key={current.id}
                  src={current.url}
                  alt={current.caption ?? t("photoAlt")}
                  className="max-h-full max-w-full rounded-md object-contain select-none"
                />
              ))}
            {hasNext && index !== null && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("next")}
                className="absolute right-2 z-10 rounded-full bg-zinc-900/60 text-zinc-50 hover:bg-zinc-800 hover:text-zinc-50"
                onClick={() => onIndexChange(index + 1)}
              >
                <ChevronRight className="size-6" />
              </Button>
            )}
          </div>

          {/* 하단 메타데이터 바 */}
          {current && (
            <footer className="mx-auto flex w-full max-w-md shrink-0 flex-col gap-1.5 px-4 pt-3 pb-6 text-sm">
              {current.caption && (
                <p className="text-base font-medium text-zinc-50">{current.caption}</p>
              )}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-300">
                {current.uploaderLabel && <span>{current.uploaderLabel}</span>}
                {current.canEdit !== undefined && (
                  <>
                    <span className="inline-flex items-center gap-1">
                      <Calendar className="size-3.5" />
                      {dateLabel ?? t("noDate")}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <MapPin className="size-3.5" />
                      {locationLabel ?? t("noLocation")}
                    </span>
                  </>
                )}
              </div>
            </footer>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
