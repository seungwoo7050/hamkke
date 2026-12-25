"use client";

import { memo, useCallback, useEffect, useRef, useState } from "react";
import type { inferRouterOutputs } from "@trpc/server";
import { Calendar, Check, Film, Flag, MapPin, Pencil, Play, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useFormat } from "@/i18n/use-format";
import { momentYmd } from "@/lib/datetime";
import { triggerLightHaptic, useReducedMotionSafe } from "@/lib/motion";
import type { AppRouter } from "@/server/trpc/routers/_app";
import { useMyTimeZone } from "../space-context";
import { clampedHeightRatio, type EditorialBlock, type StoryChapter } from "./editorial-layout";
import { LoadMore } from "./section";
import { useViewportWindow } from "./use-viewport-window";

export type GalleryMoment = inferRouterOutputs<AppRouter>["moment"]["list"]["moments"][number];

function formatVideoDuration(sec: number) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function ProgressivePhoto({
  moment,
  alt,
  priority = false,
  featurePlayBadge = false,
  showDuration = true,
}: {
  moment: GalleryMoment;
  alt: string;
  priority?: boolean;
  featurePlayBadge?: boolean;
  showDuration?: boolean;
}) {
  const t = useTranslations("moments");
  const reduced = useReducedMotionSafe();
  const thumbSrc = moment.thumbUrl ?? (moment.mediaKind === "image" ? moment.mediaUrl : null);
  const [loaded, setLoaded] = useState(reduced);

  const imgRef = useCallback((el: HTMLImageElement | null) => {
    if (el && el.complete && el.naturalWidth > 0) {
      setLoaded(true);
    }
  }, []);

  return (
    <>
      {thumbSrc ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          ref={imgRef}
          src={thumbSrc}
          alt={alt}
          decoding="async"
          loading={priority ? "eager" : "lazy"}
          fetchPriority={priority ? "high" : undefined}
          onLoad={() => setLoaded(true)}
          onError={() => setLoaded(true)}
          className={cn(
            "size-full object-cover",
            !reduced && "transition-opacity duration-[180ms]",
            loaded ? "opacity-100" : "opacity-0",
          )}
        />
      ) : (
        <div
          aria-label={moment.caption ?? t("videoLabel")}
          className="grid size-full place-items-center bg-zinc-900 text-zinc-50"
        >
          <Film className="size-6 opacity-80" />
        </div>
      )}

      {moment.mediaKind === "video" && (
        <>
          {featurePlayBadge && (
            <span
              aria-hidden
              className="absolute bottom-3 left-3 grid size-9 place-items-center rounded-full bg-zinc-900/60 text-zinc-50 backdrop-blur-md"
            >
              <Play className="ml-0.5 size-4 fill-current" />
            </span>
          )}
          {showDuration && (
            <span
              aria-hidden
              className="absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-full bg-zinc-900/60 px-2 py-0.5 text-[11px] font-medium text-zinc-50 tabular-nums backdrop-blur-md"
            >
              <Play className="size-2.5 fill-current" />
              {moment.durationSec != null && moment.durationSec > 0
                ? formatVideoDuration(moment.durationSec)
                : t("videoLabel")}
            </span>
          )}
        </>
      )}
    </>
  );
}

const FeatureCard = memo(function FeatureCard({
  moment,
  ratio,
  priority,
  uploaderLabel,
  selectable,
  selected,
  onToggleSelect,
  onOpen,
}: {
  moment: GalleryMoment;
  ratio: number;
  priority: boolean;
  uploaderLabel: string;
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: (id: string, shiftKey?: boolean) => void;
  onOpen: (id: string) => void;
}) {
  const t = useTranslations("moments");
  const fmt = useFormat();
  const timeZone = useMyTimeZone();
  const caption = moment.caption?.trim() || null;
  const place = moment.placeName?.trim() || null;
  const dateSource = moment.takenAt ?? moment.createdAt;
  const ymd = moment.takenAt
    ? momentYmd(moment.takenAt, moment.takenAtPrecision ?? "exact", timeZone)
    : momentYmd(dateSource, "exact", timeZone);
  const showFooter = Boolean(caption || place);

  return (
    <figure
      className={cn(
        "bg-background shadow-soft overflow-hidden rounded-2xl border",
        selected ? "border-primary ring-primary ring-2" : "border-border/70",
      )}
    >
      <button
        type="button"
        onClick={(e) => {
          if (selectable && onToggleSelect) {
            triggerLightHaptic();
            onToggleSelect(moment.id, e.shiftKey);
          } else {
            onOpen(moment.id);
          }
        }}
        aria-label={caption ?? t("viewOriginal")}
        aria-pressed={selectable ? Boolean(selected) : undefined}
        className="bg-muted duration-fast ease-standard relative block w-full touch-manipulation overflow-hidden text-left transition-transform active:scale-[0.98]"
        style={{ aspectRatio: `1 / ${ratio}` }}
      >
        <ProgressivePhoto
          moment={moment}
          alt={caption ?? t("altDefault")}
          priority={priority}
          featurePlayBadge
        />
        {selectable && (
          <span
            aria-hidden
            className={cn(
              "absolute top-2.5 right-2.5 grid size-6 place-items-center rounded-full border backdrop-blur-sm transition-colors",
              selected
                ? "border-primary bg-primary text-primary-foreground"
                : "border-white/75 bg-zinc-900/45 text-transparent",
            )}
          >
            <Check className="size-3.5" />
          </span>
        )}
      </button>

      {showFooter && (
        <figcaption className="px-3.5 py-2.5">
          {caption && (
            <p className="font-handwritten text-foreground text-lg leading-snug">{caption}</p>
          )}
          <div
            className={cn(
              "text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]",
              caption && "mt-1",
            )}
          >
            <span>{fmt.ymd(ymd, { year: true })}</span>
            {place && (
              <span className="inline-flex min-w-0 items-center gap-0.5">
                <MapPin className="text-dusk-ink size-3 shrink-0" />
                <span className="truncate">{place}</span>
              </span>
            )}
            <span className="opacity-80">· {uploaderLabel}</span>
          </div>
        </figcaption>
      )}
    </figure>
  );
});

const CleanMediaCell = memo(function CleanMediaCell({
  moment,
  className,
  style,
  priority = false,
  selectable,
  selected,
  onToggleSelect,
  onOpen,
}: {
  moment: GalleryMoment;
  className?: string;
  style?: React.CSSProperties;
  priority?: boolean;
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: (id: string, shiftKey?: boolean) => void;
  onOpen: (id: string) => void;
}) {
  const t = useTranslations("moments");
  return (
    <button
      type="button"
      onClick={(e) => {
        if (selectable && onToggleSelect) {
          triggerLightHaptic();
          onToggleSelect(moment.id, e.shiftKey);
        } else {
          onOpen(moment.id);
        }
      }}
      aria-label={moment.caption ?? t("viewOriginal")}
      aria-pressed={selectable ? Boolean(selected) : undefined}
      style={style}
      className={cn(
        "bg-muted duration-fast ease-standard relative block w-full touch-manipulation overflow-hidden rounded-xl text-left ring-1 transition-transform ring-inset active:scale-[0.98]",
        selected ? "ring-primary ring-2" : "ring-black/8 dark:ring-white/12",
        className,
      )}
    >
      <ProgressivePhoto
        moment={moment}
        alt={moment.caption ?? t("altDefault")}
        priority={priority}
      />
      {selectable && (
        <span
          aria-hidden
          className={cn(
            "absolute top-2 right-2 grid size-5 place-items-center rounded-full border backdrop-blur-sm transition-colors",
            selected
              ? "border-primary bg-primary text-primary-foreground"
              : "border-white/75 bg-zinc-900/45 text-transparent",
          )}
        >
          <Check className="size-3" />
        </span>
      )}
    </button>
  );
});

const EditorialBlockView = memo(function EditorialBlockView({
  block,
  isFirstBlockOfFeed,
  currentUserId,
  meLabel,
  partnerName,
  selectable,
  selectedIds,
  onToggleSelect,
  onOpen,
}: {
  block: EditorialBlock<GalleryMoment>;
  isFirstBlockOfFeed: boolean;
  currentUserId: string;
  meLabel: string;
  partnerName: string;
  selectable?: boolean;
  selectedIds?: ReadonlySet<string>;
  onToggleSelect?: (id: string, shiftKey?: boolean) => void;
  onOpen: (id: string) => void;
}) {
  const { ref, visible, lockedHeight } = useViewportWindow(block.estimatedHeightPx);

  return (
    <div
      ref={ref}
      style={{
        contentVisibility: "auto",
        containIntrinsicBlockSize: `auto ${block.estimatedHeightPx}px`,
        minHeight: visible ? undefined : `${lockedHeight}px`,
      }}
      className="flex flex-col gap-2"
    >
      {visible &&
        block.rows.map((row, rowIdx) => {
          const isLead = isFirstBlockOfFeed && rowIdx === 0;
          if (row.kind === "feature") {
            const uploaderLabel = row.item.uploaderId === currentUserId ? meLabel : partnerName;
            return (
              <FeatureCard
                key={row.item.id}
                moment={row.item}
                ratio={row.ratio}
                priority={isLead}
                uploaderLabel={uploaderLabel}
                selectable={selectable}
                selected={Boolean(selectable && selectedIds?.has(row.item.id))}
                onToggleSelect={onToggleSelect}
                onOpen={onOpen}
              />
            );
          }

          if (row.kind === "trio") {
            const [lead, second, third] = row.items;
            return (
              <div
                key={`${lead.id}-${second.id}-${third.id}`}
                className="grid grid-cols-12 items-stretch gap-1.5"
              >
                <div className={cn("col-span-7 flex", row.flip && "order-2")}>
                  <CleanMediaCell
                    moment={lead}
                    priority={isLead}
                    selectable={selectable}
                    selected={Boolean(selectable && selectedIds?.has(lead.id))}
                    onToggleSelect={onToggleSelect}
                    className="h-full min-h-[210px]"
                    onOpen={onOpen}
                  />
                </div>
                <div className={cn("col-span-5 flex flex-col gap-1.5", row.flip && "order-1")}>
                  <CleanMediaCell
                    moment={second}
                    priority={isLead}
                    selectable={selectable}
                    selected={Boolean(selectable && selectedIds?.has(second.id))}
                    onToggleSelect={onToggleSelect}
                    className="aspect-square"
                    onOpen={onOpen}
                  />
                  <CleanMediaCell
                    moment={third}
                    selectable={selectable}
                    selected={Boolean(selectable && selectedIds?.has(third.id))}
                    onToggleSelect={onToggleSelect}
                    className="aspect-square"
                    onOpen={onOpen}
                  />
                </div>
              </div>
            );
          }

          return (
            <div
              key={`${row.items[0].id}-${row.items[1].id}`}
              className="grid grid-cols-2 items-start gap-1.5"
            >
              {row.items.map((item) => {
                const cap = item.caption?.trim();
                return (
                  <div key={item.id} className="min-w-0">
                    <CleanMediaCell
                      moment={item}
                      priority={isLead}
                      selectable={selectable}
                      selected={Boolean(selectable && selectedIds?.has(item.id))}
                      onToggleSelect={onToggleSelect}
                      style={{ aspectRatio: `1 / ${row.ratio}` }}
                      onOpen={onOpen}
                    />
                    {cap && (
                      <p className="text-muted-foreground mt-1 truncate px-0.5 text-[11px]">
                        {cap}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
    </div>
  );
});

export function StoryChapterList({
  chapters,
  currentUserId,
  meLabel,
  partnerName,
  selectable,
  selectedIds,
  onToggleSelect,
  onToggleChapterSelect,
  onOpen,
}: {
  chapters: StoryChapter<GalleryMoment>[];
  currentUserId: string;
  meLabel: string;
  partnerName: string;
  selectable?: boolean;
  selectedIds?: ReadonlySet<string>;
  onToggleSelect?: (id: string, shiftKey?: boolean) => void;
  onToggleChapterSelect?: (ids: string[]) => void;
  onOpen: (id: string) => void;
}) {
  const t = useTranslations("moments");

  return (
    <div className="flex flex-col gap-8">
      {chapters.map((chapter, chapterIdx) => {
        const chapterIds = chapter.blocks.flatMap((b) =>
          b.rows.flatMap((r) => (r.kind === "feature" ? [r.item.id] : r.items.map((it) => it.id))),
        );
        const allChapterSelected =
          Boolean(selectable) &&
          chapterIds.length > 0 &&
          chapterIds.every((id) => selectedIds?.has(id));

        return (
          <section key={chapter.key} className="flex flex-col gap-3">
            {(chapter.yearMonthLabel || chapter.placeSummary) && (
              <header className="flex items-end justify-between gap-3 pt-1">
                <div className="min-w-0">
                  {chapter.yearMonthLabel && (
                    <h3 className="text-foreground text-[19px] leading-tight font-bold tracking-tight">
                      {chapter.yearMonthLabel}
                    </h3>
                  )}
                  {chapter.placeSummary && (
                    <p className="text-dusk-ink mt-0.5 flex items-center gap-1 truncate text-xs font-medium">
                      <MapPin className="size-3 shrink-0" />
                      <span className="truncate">{chapter.placeSummary}</span>
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {selectable && onToggleChapterSelect && chapterIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        triggerLightHaptic();
                        onToggleChapterSelect(chapterIds);
                      }}
                      className={cn(
                        "duration-fast ease-standard touch-manipulation rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors active:scale-[0.97]",
                        allChapterSelected
                          ? "bg-primary text-primary-foreground font-semibold"
                          : "bg-muted text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {allChapterSelected ? t("deselectMonthAction") : t("selectMonthAction")}
                    </button>
                  )}
                  <span className="font-handwritten text-muted-foreground text-base leading-none">
                    {t("chapterCount", { count: chapter.totalCount })}
                  </span>
                </div>
              </header>
            )}

            <div className="flex flex-col gap-2">
              {chapter.blocks.map((block, blockIdx) => (
                <EditorialBlockView
                  key={block.key}
                  block={block}
                  isFirstBlockOfFeed={chapterIdx === 0 && blockIdx === 0}
                  currentUserId={currentUserId}
                  meLabel={meLabel}
                  partnerName={partnerName}
                  selectable={selectable}
                  selectedIds={selectedIds}
                  onToggleSelect={onToggleSelect}
                  onOpen={onOpen}
                />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

const COMPACT_BLOCK_SIZE = 18;

const CompactGridBlock = memo(function CompactGridBlock({
  items,
  isFirstBlock,
  selectable,
  selectedIds,
  onToggleSelect,
  onOpen,
}: {
  items: GalleryMoment[];
  isFirstBlock: boolean;
  selectable?: boolean;
  selectedIds?: ReadonlySet<string>;
  onToggleSelect?: (id: string, shiftKey?: boolean) => void;
  onOpen: (id: string) => void;
}) {
  const t = useTranslations("moments");
  const estimatedHeight = Math.max(120, Math.ceil(items.length / 3) * 136);
  const { ref, visible, lockedHeight } = useViewportWindow(estimatedHeight);

  return (
    <div
      ref={ref}
      style={{
        contentVisibility: "auto",
        containIntrinsicBlockSize: `auto ${estimatedHeight}px`,
        minHeight: visible ? undefined : `${lockedHeight}px`,
      }}
      className="grid grid-cols-3 gap-1"
    >
      {visible &&
        items.map((moment, idx) => {
          const isSelected = Boolean(selectable && selectedIds?.has(moment.id));
          return (
            <button
              key={moment.id}
              type="button"
              onClick={(e) => {
                if (selectable && onToggleSelect) {
                  triggerLightHaptic();
                  onToggleSelect(moment.id, e.shiftKey);
                } else {
                  onOpen(moment.id);
                }
              }}
              aria-label={moment.caption ?? t("viewOriginal")}
              aria-pressed={selectable ? isSelected : undefined}
              className={cn(
                "bg-muted duration-fast ease-standard relative aspect-square w-full touch-manipulation overflow-hidden rounded-[6px] text-left ring-1 transition-transform ring-inset active:scale-[0.98]",
                isSelected ? "ring-primary ring-2" : "ring-black/8 dark:ring-white/12",
              )}
            >
              <ProgressivePhoto
                moment={moment}
                alt={moment.caption ?? t("altDefault")}
                priority={isFirstBlock && idx < 6}
              />
              {selectable && (
                <span
                  aria-hidden
                  className={cn(
                    "absolute top-1.5 right-1.5 grid size-5 place-items-center rounded-full border transition-colors",
                    isSelected
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-white/70 bg-zinc-900/45 text-transparent",
                  )}
                >
                  <Check className="size-3" />
                </span>
              )}
            </button>
          );
        })}
    </div>
  );
});

export function CompactPhotoGrid({
  moments,
  selectable,
  selectedIds,
  onToggleSelect,
  onOpen,
}: {
  moments: GalleryMoment[];
  selectable?: boolean;
  selectedIds?: ReadonlySet<string>;
  onToggleSelect?: (id: string, shiftKey?: boolean) => void;
  onOpen: (id: string) => void;
}) {
  const blocks: GalleryMoment[][] = [];
  for (let i = 0; i < moments.length; i += COMPACT_BLOCK_SIZE) {
    blocks.push(moments.slice(i, i + COMPACT_BLOCK_SIZE));
  }

  return (
    <div className="flex flex-col gap-1">
      {blocks.map((chunk, idx) => (
        <CompactGridBlock
          key={`${chunk[0]!.id}:${chunk.length}`}
          items={chunk}
          isFirstBlock={idx === 0}
          selectable={selectable}
          selectedIds={selectedIds}
          onToggleSelect={onToggleSelect}
          onOpen={onOpen}
        />
      ))}
    </div>
  );
}

const MissingMetaTile = memo(function MissingMetaTile({
  moment,
  mine,
  selectable,
  selected,
  onToggleSelect,
  onOpen,
  onEdit,
  onDelete,
}: {
  moment: GalleryMoment;
  mine: boolean;
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: (id: string, shiftKey?: boolean) => void;
  onOpen: (id: string) => void;
  onEdit: (moment: GalleryMoment) => void;
  onDelete: (id: string) => void;
}) {
  const t = useTranslations("moments");
  const fmt = useFormat();
  const timeZone = useMyTimeZone();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const ratio = clampedHeightRatio(moment);
  const missingDate = moment.takenAt === null;
  const missingLocation = moment.lat === null || moment.lng === null;
  const isSuspect = moment.metaStatus === "suspect";

  return (
    <figure
      className={cn(
        "bg-muted overflow-hidden rounded-xl ring-1 ring-inset",
        selected ? "ring-primary ring-2" : "ring-black/8 dark:ring-white/10",
      )}
    >
      <div className="relative">
        <button
          type="button"
          onClick={(e) => {
            if (selectable && onToggleSelect) {
              triggerLightHaptic();
              onToggleSelect(moment.id, e.shiftKey);
            } else {
              onOpen(moment.id);
            }
          }}
          aria-label={moment.caption ?? t("viewOriginal")}
          aria-pressed={selectable ? Boolean(selected) : undefined}
          className="relative block w-full touch-manipulation overflow-hidden text-left active:scale-[0.98]"
          style={{ aspectRatio: `1 / ${ratio}` }}
        >
          <ProgressivePhoto moment={moment} alt={moment.caption ?? t("altDefault")} />
        </button>

        {selectable ? (
          <button
            type="button"
            onClick={() => {
              triggerLightHaptic();
              onToggleSelect?.(moment.id);
            }}
            aria-label={t("selectItem")}
            className={cn(
              "absolute top-1.5 left-1.5 grid size-6 touch-manipulation place-items-center rounded-full border backdrop-blur-sm transition-colors active:scale-[0.97]",
              selected
                ? "border-primary bg-primary text-primary-foreground"
                : "border-white/75 bg-zinc-900/50 text-transparent",
            )}
          >
            <Check className="size-3.5" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onEdit(moment)}
            aria-label={t("editMeta")}
            className="absolute top-1.5 left-1.5 inline-flex items-center gap-1 rounded-full bg-zinc-900/70 px-2 py-1 text-[11px] font-medium text-zinc-50 backdrop-blur-sm"
          >
            {isSuspect && <Flag className="text-glow size-3" />}
            {missingDate && <Calendar className="size-3" />}
            {missingLocation && <MapPin className="size-3" />}
            <span>{isSuspect ? t("suspectBadge") : t("addInfo")}</span>
          </button>
        )}

        {!selectable && (
          <div className="absolute top-1.5 right-1.5 flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="bg-background/85"
              aria-label={t("editMeta")}
              onClick={() => onEdit(moment)}
            >
              <Pencil className="size-3.5" />
            </Button>
            {mine && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="bg-background/85"
                aria-label={t("delete")}
                onClick={() => setConfirmOpen(true)}
              >
                <Trash2 className="size-3.5" />
              </Button>
            )}
          </div>
        )}
      </div>

      <div className="bg-background/95 flex items-center justify-between gap-2 px-2.5 py-2 text-xs">
        <span className="text-muted-foreground truncate tabular-nums">
          {moment.takenAt
            ? fmt.ymd(momentYmd(moment.takenAt, moment.takenAtPrecision ?? "exact", timeZone), {
                year: true,
              })
            : t("missingDateBadge")}
          {" · "}
          {moment.lat !== null ? (moment.placeName ?? t("hasLocation")) : t("missingLocationBadge")}
        </span>
        <Button type="button" variant="ghost" size="xs" onClick={() => onEdit(moment)}>
          {t("editShort")}
        </Button>
      </div>

      {mine && (
        <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("deleteConfirmTitle")}</DialogTitle>
              <DialogDescription>{t("deleteConfirmDesc")}</DialogDescription>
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
                onClick={() => {
                  setConfirmOpen(false);
                  onDelete(moment.id);
                }}
              >
                {t("delete")}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </figure>
  );
});

export function MissingMetaGrid({
  moments,
  currentUserId,
  selectable,
  selectedIds,
  onToggleSelect,
  onOpen,
  onEdit,
  onDelete,
}: {
  moments: GalleryMoment[];
  currentUserId: string;
  selectable?: boolean;
  selectedIds?: ReadonlySet<string>;
  onToggleSelect?: (id: string, shiftKey?: boolean) => void;
  onOpen: (id: string) => void;
  onEdit: (moment: GalleryMoment) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <div className="grid grid-cols-2 items-start gap-2">
      {moments.map((m) => (
        <MissingMetaTile
          key={m.id}
          moment={m}
          mine={m.uploaderId === currentUserId}
          selectable={selectable}
          selected={Boolean(selectedIds?.has(m.id))}
          onToggleSelect={onToggleSelect}
          onOpen={onOpen}
          onEdit={onEdit}
          onDelete={onDelete}
        />
      ))}
    </div>
  );
}

export function EditorialSkeleton() {
  return (
    <div aria-busy="true" className="flex flex-col gap-3 py-1">
      <div className="bg-muted aspect-[4/3] w-full animate-pulse rounded-2xl" />
      <div className="grid grid-cols-12 gap-1.5">
        <div className="bg-muted col-span-7 min-h-[210px] animate-pulse rounded-xl opacity-75" />
        <div className="col-span-5 flex flex-col gap-1.5">
          <div className="bg-muted aspect-square animate-pulse rounded-xl opacity-65" />
          <div className="bg-muted aspect-square animate-pulse rounded-xl opacity-55" />
        </div>
      </div>
    </div>
  );
}

export function InfiniteScrollSentinel({
  hasMore,
  loading,
  onLoad,
}: {
  hasMore: boolean;
  loading: boolean;
  onLoad: () => void;
}) {
  const sentinelRef = useRef<HTMLDivElement>(null);
  const onLoadRef = useRef(onLoad);

  useEffect(() => {
    onLoadRef.current = onLoad;
  }, [onLoad]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasMore || loading || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          onLoadRef.current();
        }
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMore, loading]);

  return (
    <div ref={sentinelRef} className="pt-1">
      <LoadMore hasMore={hasMore} loading={loading} onLoad={onLoad} />
    </div>
  );
}
