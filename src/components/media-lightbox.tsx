"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  BookmarkPlus,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Download,
  Film,
  Flag,
  Loader2,
  MapPin,
  Pencil,
  Send,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { Dialog as DialogPrimitive } from "radix-ui";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { useFormat } from "@/i18n/use-format";
import { momentYmd, type MomentDatePrecision } from "@/lib/datetime";
import { SPRING_GENTLE, triggerLightHaptic, useReducedMotionSafe } from "@/lib/motion";

export type LightboxItem = {
  id: string;
  url: string;
  thumbUrl?: string | null;
  kind: "image" | "video";
  caption?: string | null;
  uploaderLabel?: string;
  takenAt?: Date | string | null;
  takenAtPrecision?: MomentDatePrecision;
  createdAt?: Date | string;
  placeName?: string | null;
  lat?: number | null;
  lng?: number | null;
  canEdit?: boolean;
  canDelete?: boolean;
};

const SWIPE_THRESHOLD_PX = 48;
const DISMISS_DRAG_PX = 90;

export function MediaLightbox({
  items,
  index,
  onIndexChange,
  onClose,
  onEdit,
  onDelete,
  onShowOnMap,
  onFlag,
  onSaveToMemories,
  onShareToChat,
  savingToMemoriesId,
  timeZone = "Asia/Seoul",
}: {
  items: LightboxItem[];
  index: number | null;
  onIndexChange: (nextIndex: number) => void;
  onClose: () => void;
  onEdit?: (item: LightboxItem) => void;
  onDelete?: (item: LightboxItem) => void;
  onShowOnMap?: (item: LightboxItem) => void;
  onFlag?: (item: LightboxItem, fields: ("takenAt" | "location")[]) => void;
  onSaveToMemories?: (item: LightboxItem) => void;
  onShareToChat?: (item: LightboxItem) => void;
  savingToMemoriesId?: string | null;
  timeZone?: string;
}) {
  const t = useTranslations("lightbox");
  const open = index !== null && index >= 0 && index < items.length;
  const current = open ? items[index] : null;

  useEffect(() => {
    if (!open || index === null) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "ArrowLeft" && index! > 0) onIndexChange(index! - 1);
      else if (e.key === "ArrowRight" && index! < items.length - 1) onIndexChange(index! + 1);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, index, items.length, onIndexChange]);

  // 인접 ±1 원본 이미지를 백그라운드로 미리 로드해 넘김 시 깜빡임을 없앤다.
  useEffect(() => {
    if (!open || index === null || typeof window === "undefined") return;
    const neighbors = [items[index - 1], items[index + 1]];
    for (const n of neighbors) {
      if (n && n.kind === "image") {
        const img = new window.Image();
        img.src = n.url;
      }
    }
  }, [open, index, items]);

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogPrimitive.Portal>
        {current && index !== null && (
          <LightboxContent
            key={current.id}
            items={items}
            index={index}
            current={current}
            onIndexChange={onIndexChange}
            onClose={onClose}
            onEdit={onEdit}
            onDelete={onDelete}
            onShowOnMap={onShowOnMap}
            onFlag={onFlag}
            onSaveToMemories={onSaveToMemories}
            onShareToChat={onShareToChat}
            savingToMemoriesId={savingToMemoriesId}
            timeZone={timeZone}
          />
        )}
        {!current && (
          <DialogPrimitive.Title className="sr-only">{t("title")}</DialogPrimitive.Title>
        )}
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function LightboxContent({
  items,
  index,
  current,
  onIndexChange,
  onClose,
  onEdit,
  onDelete,
  onShowOnMap,
  onFlag,
  onSaveToMemories,
  onShareToChat,
  savingToMemoriesId,
  timeZone,
}: {
  items: LightboxItem[];
  index: number;
  current: LightboxItem;
  onIndexChange: (nextIndex: number) => void;
  onClose: () => void;
  onEdit?: (item: LightboxItem) => void;
  onDelete?: (item: LightboxItem) => void;
  onShowOnMap?: (item: LightboxItem) => void;
  onFlag?: (item: LightboxItem, fields: ("takenAt" | "location")[]) => void;
  onSaveToMemories?: (item: LightboxItem) => void;
  onShareToChat?: (item: LightboxItem) => void;
  savingToMemoriesId?: string | null;
  timeZone: string;
}) {
  const t = useTranslations("lightbox");
  const fmt = useFormat();
  const prefersReducedMotion = useReducedMotionSafe();

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [chromeVisible, setChromeVisible] = useState(true);
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const [flagMenuOpen, setFlagMenuOpen] = useState(false);

  const touchRef = useRef<{
    startX: number;
    startY: number;
    lastY: number;
    lastTime: number;
    velocityY: number;
    lastTapAt: number;
    pinchStartDist: number | null;
    pinchStartZoom: number;
    panStart: { x: number; y: number };
    moved: boolean;
    pointerDragging: boolean;
  }>({
    startX: 0,
    startY: 0,
    lastY: 0,
    lastTime: 0,
    velocityY: 0,
    lastTapAt: 0,
    pinchStartDist: null,
    pinchStartZoom: 1,
    panStart: { x: 0, y: 0 },
    moved: false,
    pointerDragging: false,
  });
  const activeThumbRef = useRef<HTMLButtonElement | null>(null);

  const hasPrev = index > 0;
  const hasNext = index < items.length - 1;

  useEffect(() => {
    if (activeThumbRef.current) {
      activeThumbRef.current.scrollIntoView({
        inline: "center",
        block: "nearest",
        behavior: prefersReducedMotion ? "auto" : "smooth",
      });
    }
  }, [index, prefersReducedMotion]);

  const toggleZoom = useCallback(() => {
    setZoom((prev) => {
      if (prev > 1.05) {
        setPan({ x: 0, y: 0 });
        return 1;
      }
      return 2.2;
    });
  }, []);

  const dateLabel = current.takenAt
    ? current.takenAtPrecision === "dateOnly"
      ? fmt.ymd(momentYmd(current.takenAt, "dateOnly", timeZone), { year: true, weekday: true })
      : `${fmt.ymd(momentYmd(current.takenAt, "exact", timeZone), { year: true, weekday: true })} ${fmt.time(new Date(current.takenAt), timeZone)}`
    : null;
  const locationLabel =
    current.placeName?.trim() ||
    (current.lat != null && current.lng != null
      ? `${current.lat.toFixed(4)}, ${current.lng.toFixed(4)}`
      : null);
  const hasLocation = current.lat != null && current.lng != null;
  const ambientSrc = current.thumbUrl ?? (current.kind === "image" ? current.url : null);
  const dragScale = zoom <= 1.05 ? Math.max(0.86, 1 - Math.abs(dragOffsetY) / 900) : 1;
  const overlayOpacity =
    Math.abs(dragOffsetY) > 0 ? Math.max(0.25, 1 - Math.abs(dragOffsetY) / 340) : 1;

  return (
    <>
      <DialogPrimitive.Overlay
        className="fixed inset-0 z-50 bg-zinc-900/95 transition-opacity"
        style={{
          opacity: overlayOpacity,
        }}
      />
      <DialogPrimitive.Content
        aria-describedby={undefined}
        className="fixed inset-0 z-50 flex flex-col text-zinc-50 outline-none"
      >
        {ambientSrc && !prefersReducedMotion && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={ambientSrc}
            alt=""
            aria-hidden
            className="pointer-events-none fixed inset-0 z-0 size-full scale-110 object-cover opacity-25 blur-3xl"
          />
        )}
        <DialogPrimitive.Title className="sr-only">{t("title")}</DialogPrimitive.Title>

        {/* 상단 바 */}
        <header
          className={cn(
            "duration-base ease-standard relative z-20 flex shrink-0 items-center justify-between gap-1.5 px-2 py-2.5 transition-opacity sm:px-3 sm:py-3",
            chromeVisible ? "opacity-100" : "pointer-events-none opacity-0",
          )}
        >
          <div className="flex min-w-0 shrink-0 items-center gap-1 sm:gap-2">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t("close")}
              className="size-8 shrink-0 text-zinc-50 hover:bg-zinc-800 hover:text-zinc-50 sm:size-9"
              onClick={onClose}
            >
              <X className="size-5" />
            </Button>
            {items.length > 1 && (
              <span className="text-xs font-medium whitespace-nowrap text-zinc-300 tabular-nums sm:text-sm">
                {index + 1} / {items.length}
              </span>
            )}
          </div>
          <div className="flex min-w-0 items-center gap-0.5 sm:gap-1">
            {current.kind === "image" && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("zoomToggle")}
                className="size-8 shrink-0 text-zinc-50 hover:bg-zinc-800 hover:text-zinc-50 sm:size-9"
                onClick={toggleZoom}
              >
                {zoom > 1.05 ? <ZoomOut className="size-4" /> : <ZoomIn className="size-4" />}
              </Button>
            )}
            {hasLocation && onShowOnMap && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("showOnMap")}
                className="size-8 shrink-0 text-zinc-50 hover:bg-zinc-800 hover:text-zinc-50 sm:size-9"
                onClick={() => onShowOnMap(current)}
              >
                <MapPin className="size-4" />
              </Button>
            )}
            {onShareToChat && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("shareToChat")}
                className="size-8 shrink-0 text-zinc-50 hover:bg-zinc-800 hover:text-zinc-50 sm:size-9"
                onClick={() => {
                  triggerLightHaptic();
                  onShareToChat(current);
                }}
              >
                <Send className="size-4" />
              </Button>
            )}
            {current.canEdit && onFlag && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("reportWrongMeta")}
                aria-expanded={flagMenuOpen}
                className="size-8 shrink-0 text-zinc-50 hover:bg-zinc-800 hover:text-zinc-50 sm:size-9"
                onClick={() => {
                  triggerLightHaptic();
                  setFlagMenuOpen((v) => !v);
                }}
              >
                <Flag className="size-4" />
              </Button>
            )}
            {current.canEdit && onEdit && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("edit")}
                className="size-8 shrink-0 text-zinc-50 hover:bg-zinc-800 hover:text-zinc-50 sm:size-9"
                onClick={() => onEdit(current)}
              >
                <Pencil className="size-4" />
              </Button>
            )}
            {onSaveToMemories && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("saveToMemories")}
                disabled={savingToMemoriesId === current.id}
                className="size-8 shrink-0 text-zinc-50 hover:bg-zinc-800 hover:text-zinc-50 sm:size-9"
                onClick={() => {
                  triggerLightHaptic();
                  onSaveToMemories(current);
                }}
              >
                {savingToMemoriesId === current.id ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <BookmarkPlus className="size-4" />
                )}
              </Button>
            )}
            <Button
              asChild
              variant="ghost"
              size="icon"
              aria-label={t("download")}
              className="size-8 shrink-0 text-zinc-50 hover:bg-zinc-800 hover:text-zinc-50 sm:size-9"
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
                className="size-8 shrink-0 text-zinc-50 hover:bg-zinc-800 hover:text-zinc-50 sm:size-9"
                onClick={() => onDelete(current)}
              >
                <Trash2 className="size-4" />
              </Button>
            )}
          </div>
        </header>

        {flagMenuOpen && current.canEdit && onFlag && chromeVisible && (
          <div className="relative z-20 mx-auto mb-1 flex items-center gap-1.5 rounded-full bg-zinc-800/90 px-3 py-1.5 text-xs text-zinc-100 ring-1 ring-white/15 backdrop-blur-md">
            <span className="text-zinc-300">{t("reportWrongMetaPrompt")}</span>
            <button
              type="button"
              onClick={() => {
                triggerLightHaptic();
                onFlag(current, ["takenAt"]);
                setFlagMenuOpen(false);
              }}
              className="touch-manipulation rounded-full bg-zinc-700 px-2.5 py-1 font-medium hover:bg-zinc-600 active:scale-[0.97]"
            >
              {t("reportDate")}
            </button>
            <button
              type="button"
              onClick={() => {
                triggerLightHaptic();
                onFlag(current, ["location"]);
                setFlagMenuOpen(false);
              }}
              className="touch-manipulation rounded-full bg-zinc-700 px-2.5 py-1 font-medium hover:bg-zinc-600 active:scale-[0.97]"
            >
              {t("reportLocation")}
            </button>
            <button
              type="button"
              onClick={() => {
                triggerLightHaptic();
                onFlag(current, ["takenAt", "location"]);
                setFlagMenuOpen(false);
              }}
              className="bg-primary text-primary-foreground touch-manipulation rounded-full px-2.5 py-1 font-semibold active:scale-[0.97]"
            >
              {t("reportBoth")}
            </button>
          </div>
        )}

        {/* 중앙 원본 미디어 영역 (핀치·더블탭 줌 + 스와이프 + 드래그 닫기) */}
        <div
          className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden px-3"
          onTouchStart={(e) => {
            if (e.touches.length === 2) {
              const a = e.touches[0]!;
              const b = e.touches[1]!;
              touchRef.current.pinchStartDist = Math.hypot(
                b.clientX - a.clientX,
                b.clientY - a.clientY,
              );
              touchRef.current.pinchStartZoom = zoom;
              touchRef.current.moved = true;
              return;
            }
            const t0 = e.touches[0];
            if (!t0) return;
            touchRef.current.startX = t0.clientX;
            touchRef.current.startY = t0.clientY;
            touchRef.current.lastY = t0.clientY;
            touchRef.current.lastTime = performance.now();
            touchRef.current.velocityY = 0;
            touchRef.current.panStart = { ...pan };
            touchRef.current.pinchStartDist = null;
            touchRef.current.moved = false;
          }}
          onTouchMove={(e) => {
            if (e.touches.length === 2 && touchRef.current.pinchStartDist) {
              const a = e.touches[0]!;
              const b = e.touches[1]!;
              const dist = Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
              const nextZoom = Math.min(
                4,
                Math.max(
                  1,
                  touchRef.current.pinchStartZoom * (dist / touchRef.current.pinchStartDist),
                ),
              );
              setZoom(nextZoom);
              if (nextZoom <= 1.02) setPan({ x: 0, y: 0 });
              return;
            }
            const t0 = e.touches[0];
            if (!t0) return;
            const now = performance.now();
            const dt = Math.max(1, now - touchRef.current.lastTime);
            touchRef.current.velocityY = (t0.clientY - touchRef.current.lastY) / dt;
            touchRef.current.lastY = t0.clientY;
            touchRef.current.lastTime = now;

            const dx = t0.clientX - touchRef.current.startX;
            const dy = t0.clientY - touchRef.current.startY;
            if (Math.hypot(dx, dy) > 8) touchRef.current.moved = true;

            if (zoom > 1.05) {
              setPan({
                x: Math.max(-280, Math.min(280, touchRef.current.panStart.x + dx)),
                y: Math.max(-280, Math.min(280, touchRef.current.panStart.y + dy)),
              });
            } else if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) {
              setDragOffsetY(dy);
            }
          }}
          onTouchEnd={(e) => {
            if (touchRef.current.pinchStartDist !== null) {
              touchRef.current.pinchStartDist = null;
              return;
            }
            const endTouch = e.changedTouches[0];
            if (!endTouch) return;
            const dx = endTouch.clientX - touchRef.current.startX;
            const dy = endTouch.clientY - touchRef.current.startY;

            if (zoom <= 1.05) {
              if (
                Math.abs(dragOffsetY) > DISMISS_DRAG_PX ||
                (Math.abs(dragOffsetY) > 40 && Math.abs(touchRef.current.velocityY) > 0.55)
              ) {
                onClose();
                return;
              }
              setDragOffsetY(0);

              if (
                touchRef.current.moved &&
                Math.abs(dx) > SWIPE_THRESHOLD_PX &&
                Math.abs(dx) > Math.abs(dy)
              ) {
                if (dx > 0 && index > 0) onIndexChange(index - 1);
                else if (dx < 0 && index < items.length - 1) onIndexChange(index + 1);
                return;
              }

              if (!touchRef.current.moved && current.kind === "image") {
                const now = Date.now();
                if (now - touchRef.current.lastTapAt < 280) {
                  touchRef.current.lastTapAt = 0;
                  toggleZoom();
                } else {
                  touchRef.current.lastTapAt = now;
                }
              }
            }
          }}
          onPointerDown={(e) => {
            if (e.pointerType === "touch" || zoom > 1.05 || e.button !== 0) return;
            touchRef.current.startX = e.clientX;
            touchRef.current.startY = e.clientY;
            touchRef.current.lastY = e.clientY;
            touchRef.current.lastTime = performance.now();
            touchRef.current.velocityY = 0;
            touchRef.current.pointerDragging = true;
          }}
          onPointerMove={(e) => {
            if (e.pointerType === "touch" || !touchRef.current.pointerDragging || zoom > 1.05) {
              return;
            }
            const now = performance.now();
            const dt = Math.max(1, now - touchRef.current.lastTime);
            touchRef.current.velocityY = (e.clientY - touchRef.current.lastY) / dt;
            touchRef.current.lastY = e.clientY;
            touchRef.current.lastTime = now;
            const dy = e.clientY - touchRef.current.startY;
            const dx = e.clientX - touchRef.current.startX;
            if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) {
              setDragOffsetY(dy);
            }
          }}
          onPointerUp={(e) => {
            if (e.pointerType === "touch" || !touchRef.current.pointerDragging) return;
            touchRef.current.pointerDragging = false;
            if (
              Math.abs(dragOffsetY) > DISMISS_DRAG_PX ||
              (Math.abs(dragOffsetY) > 40 && Math.abs(touchRef.current.velocityY) > 0.55)
            ) {
              onClose();
              return;
            }
            setDragOffsetY(0);
          }}
        >
          {hasPrev && chromeVisible && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t("prev")}
              className="absolute left-2 z-20 rounded-full bg-zinc-900/60 text-zinc-50 hover:bg-zinc-800 hover:text-zinc-50"
              onClick={() => onIndexChange(index - 1)}
            >
              <ChevronLeft className="size-6" />
            </Button>
          )}

          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={current.id}
              initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.985 }}
              animate={{
                opacity: 1,
                scale: dragScale,
                y: dragOffsetY,
              }}
              exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0 }}
              transition={
                prefersReducedMotion
                  ? { duration: 0.08 }
                  : dragOffsetY !== 0
                    ? { duration: 0 }
                    : SPRING_GENTLE
              }
              className="flex max-h-full max-w-full items-center justify-center"
            >
              {current.kind === "video" ? (
                <video
                  src={current.url}
                  controls
                  autoPlay
                  playsInline
                  className="max-h-full max-w-full rounded-md object-contain"
                />
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={current.url}
                  alt={current.caption ?? t("photoAlt")}
                  onDoubleClick={toggleZoom}
                  onClick={() => {
                    if (zoom <= 1.05) setChromeVisible((v) => !v);
                  }}
                  style={{
                    transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
                    transition:
                      zoom === 1 ? "transform 200ms cubic-bezier(0.32, 0.72, 0, 1)" : undefined,
                  }}
                  className="max-h-full max-w-full cursor-zoom-in rounded-md object-contain select-none"
                />
              )}
            </motion.div>
          </AnimatePresence>

          {hasNext && chromeVisible && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t("next")}
              className="absolute right-2 z-20 rounded-full bg-zinc-900/60 text-zinc-50 hover:bg-zinc-800 hover:text-zinc-50"
              onClick={() => onIndexChange(index + 1)}
            >
              <ChevronRight className="size-6" />
            </Button>
          )}
        </div>

        {/* 하단 메타데이터 + 필름스트립 */}
        <footer
          className={cn(
            "duration-base ease-standard relative z-20 mx-auto flex w-full max-w-md shrink-0 flex-col gap-2 px-4 pt-3 pb-5 text-sm transition-opacity",
            chromeVisible ? "opacity-100" : "pointer-events-none opacity-0",
          )}
        >
          {current.caption && (
            <p className="font-handwritten text-xl leading-snug text-zinc-50">{current.caption}</p>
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

          {items.length > 1 && (
            <nav
              aria-label={t("filmstripLabel")}
              className="chat-scrollbar mt-1 flex items-center gap-1.5 overflow-x-auto py-1"
            >
              {items.map((item, idx) => {
                const active = idx === index;
                const thumbSrc = item.thumbUrl ?? (item.kind === "image" ? item.url : null);
                return (
                  <button
                    key={item.id}
                    ref={active ? activeThumbRef : undefined}
                    type="button"
                    onClick={() => onIndexChange(idx)}
                    aria-label={`${idx + 1} / ${items.length}`}
                    className={cn(
                      "shrink-0 overflow-hidden rounded-md transition-all",
                      active
                        ? "ring-primary size-11 scale-105 opacity-100 ring-2"
                        : "size-9 opacity-55 hover:opacity-90",
                    )}
                  >
                    {thumbSrc ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={thumbSrc}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        className="size-full object-cover"
                      />
                    ) : (
                      <span className="grid size-full place-items-center bg-zinc-800 text-zinc-300">
                        <Film className="size-3.5" />
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          )}
        </footer>
      </DialogPrimitive.Content>
    </>
  );
}
