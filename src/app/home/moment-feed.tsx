"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { TRPCClientError } from "@trpc/client";
import type { inferRouterOutputs } from "@trpc/server";
import {
  AlertCircle,
  ArrowRight,
  ArrowUpDown,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Film,
  Grid3X3,
  ImagePlus,
  LayoutTemplate,
  Loader2,
  Map as MapIcon,
  MapPin,
  Plus,
  RotateCcw,
  ScanSearch,
  X,
} from "lucide-react";
import { cn } from "cn";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import type { LatLngPoint } from "@/components/location-picker-map";
import type { MapMoment } from "./moment-map";
import { MediaLightbox, type LightboxItem } from "@/components/media-lightbox";
import { Button } from "@/components/ui/button";
import { DateField, localTodayValue } from "@/components/ui/date-field";
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from "@/components/ui/drawer";
import { Input } from "@/components/ui/input";
import { useFormat } from "@/i18n/use-format";
import { composeMomentTakenAt, momentDateInputValue, momentTimeInputValue } from "@/lib/datetime";
import { computeImageVisualHashes } from "@/lib/media-fingerprint";
import { extractMediaMetadata } from "@/lib/media-metadata";
import {
  extractVideoPosterAndHashes,
  generateImageThumbnail,
  yieldToMain,
} from "@/lib/media-thumbnail";
import {
  DEFAULT_LOCATION_SYNC_WINDOW_MINUTES,
  LOCATION_SYNC_WINDOW_OPTIONS,
  type LocationSyncWindowMinutes,
} from "@/lib/moment-location-sync";
import {
  acquireScreenWakeLock,
  computeFileSha256,
  putToPresignedUrl,
  validateMediaFile,
} from "@/lib/upload-client";
import { chunkArray, runChunkedUploadQueue } from "@/lib/upload-queue";
import {
  IMAGE_TYPES,
  MAX_BATCH_UPLOAD_COUNT,
  MAX_MOMENT_BATCH_UPLOAD_COUNT,
  MAX_MOMENT_PREVIEW_THUMBS,
  MOMENT_BATCH_CHUNK_SIZE,
  VIDEO_TYPES,
  type ImageType,
  type ThumbImageType,
  type VideoType,
} from "@/lib/upload-limits";
import type { AppRouter } from "@/server/trpc/routers/_app";
import { useTRPC, useTRPCClient } from "@/trpc/client";
import { useLocationSharing } from "./location-context";
import { buildStoryChapters } from "./memories/editorial-layout";
import {
  CompactPhotoGrid,
  EditorialSkeleton,
  InfiniteScrollSentinel,
  MissingMetaGrid,
  StoryChapterList,
} from "./memories/moment-gallery";
import { EmptyRow } from "./memories/section";
import { useThumbnailBackfill } from "./memories/use-thumbnail-backfill";
import { useMyTimeZone, usePartnerName, useSpace } from "./space-context";
import { UpgradeHint } from "./upgrade-hint";

const LocationPickerMap = dynamic(
  () => import("@/components/location-picker-map").then((m) => m.LocationPickerMap),
  { ssr: false },
);
const MomentMap = dynamic(() => import("./moment-map").then((m) => m.MomentMap), { ssr: false });

type Moment = inferRouterOutputs<AppRouter>["moment"]["list"]["moments"][number];
type EditableMoment = MapMoment;
type LocationSuggestionItem =
  inferRouterOutputs<AppRouter>["moment"]["locationSuggestions"]["suggestions"][number];
type ViewMode = "story" | "grid" | "map" | "missingMeta";
type SortMode = "takenAt" | "createdAt";

function formatVideoDuration(sec: number) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function MomentFeed() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { currentUserId } = useSpace();
  const userTimeZone = useMyTimeZone();
  const partnerName = usePartnerName();
  const t = useTranslations("moments");
  const tc = useTranslations("common");
  const fmt = useFormat();

  const [addOpen, setAddOpen] = useState(false);
  const [view, setView] = useState<ViewMode>("story");
  const [sort, setSort] = useState<SortMode>("takenAt");
  const [focusMomentId, setFocusMomentId] = useState<string | null>(null);
  const [lightboxState, setLightboxState] = useState<{
    items: EditableMoment[];
    index: number;
  } | null>(null);
  const [editing, setEditing] = useState<EditableMoment | null>(null);
  const [syncWindow, setSyncWindow] = useState<LocationSyncWindowMinutes>(
    DEFAULT_LOCATION_SYNC_WINDOW_MINUTES,
  );
  const [excludedSuggestionIds, setExcludedSuggestionIds] = useState<Set<string>>(() => new Set());

  const filter = view === "missingMeta" ? "missingMeta" : "all";
  const listQuery = useInfiniteQuery({
    ...trpc.moment.list.infiniteQueryOptions(
      { limit: 20, sort, filter },
      { getNextPageParam: (last) => last.nextCursor },
    ),
    staleTime: 5 * 60_000,
  });
  const mapQuery = useQuery({
    ...trpc.moment.mapPoints.queryOptions(),
    enabled: view === "map",
    staleTime: 5 * 60_000,
  });
  const suggestionsQuery = useQuery({
    ...trpc.moment.locationSuggestions.queryOptions({ windowMinutes: syncWindow }),
    enabled: view === "missingMeta",
  });

  const invalidateMoments = useCallback(() => {
    void queryClient.invalidateQueries(trpc.moment.pathFilter());
    void queryClient.invalidateQueries(trpc.billing.usage.queryFilter());
  }, [queryClient, trpc]);

  const handleThumbBackfilled = useCallback(
    (id: string, thumbUrl: string) => {
      queryClient.setQueriesData<{ pages: Array<{ moments: Moment[] }> }>(
        trpc.moment.pathFilter(),
        (old) => {
          if (!old || !Array.isArray(old.pages)) return old;
          return {
            ...old,
            pages: old.pages.map((page) => ({
              ...page,
              moments: page.moments.map((m) => (m.id === id ? { ...m, thumbUrl } : m)),
            })),
          };
        },
      );
    },
    [queryClient, trpc],
  );

  const deleteMutation = useMutation(
    trpc.moment.delete.mutationOptions({
      onSuccess: () => {
        invalidateMoments();
        setLightboxState(null);
      },
    }),
  );
  const scanMutation = useMutation(trpc.moment.scanMissingMetadata.mutationOptions());
  const applySuggestionsMutation = useMutation(
    trpc.moment.applyLocationSuggestions.mutationOptions({
      onSuccess: (res) => {
        setExcludedSuggestionIds(new Set());
        invalidateMoments();
        if (res.applied > 0) {
          toast(t("syncAppliedToast", { count: res.applied }));
        }
      },
      onError: (err) => toast.error(err.message || t("syncApplyFailed")),
    }),
  );
  const [scanning, setScanning] = useState(false);

  const moments = useMemo(
    () => listQuery.data?.pages.flatMap((page) => page.moments) ?? [],
    [listQuery.data],
  );
  const missingMetaCount = listQuery.data?.pages[0]?.missingMetaCount ?? 0;
  const unscannedMissingCount = listQuery.data?.pages[0]?.unscannedMissingCount ?? 0;
  const locatedCount = useMemo(
    () => moments.filter((m) => m.lat !== null && m.lng !== null).length,
    [moments],
  );

  useThumbnailBackfill({
    moments,
    enabled: view === "story" || view === "grid" || view === "missingMeta",
    onBackfilled: handleThumbBackfilled,
  });

  const suggestions = useMemo(
    () => suggestionsQuery.data?.suggestions ?? [],
    [suggestionsQuery.data?.suggestions],
  );
  const selectedSuggestions = useMemo(
    () => suggestions.filter((s) => !excludedSuggestionIds.has(s.momentId)),
    [suggestions, excludedSuggestionIds],
  );

  function syncWindowLabel(minutes: LocationSyncWindowMinutes) {
    if (minutes === 30) return t("syncWindow30");
    if (minutes === 180) return t("syncWindow180");
    return t("syncWindow60");
  }

  function formatSyncSource(s: Pick<LocationSuggestionItem, "isFromPartner">) {
    return s.isFromPartner ? t("syncFromPartner", { name: partnerName }) : t("syncFromMe");
  }

  function formatSyncDiff(s: Pick<LocationSuggestionItem, "diffMinutes">) {
    return s.diffMinutes <= 0
      ? t("syncDiffSameMinute")
      : t("syncDiffMinutes", { minutes: s.diffMinutes });
  }

  function toggleSuggestion(momentId: string) {
    setExcludedSuggestionIds((prev) => {
      const next = new Set(prev);
      if (next.has(momentId)) {
        next.delete(momentId);
      } else {
        next.add(momentId);
      }
      return next;
    });
  }

  async function handleScanOriginals() {
    if (scanning) return;
    setScanning(true);
    let totalScanned = 0;
    let totalUpdated = 0;
    let totalFailed = 0;
    let remaining = unscannedMissingCount;
    let batches = 0;
    try {
      while (remaining > 0 && batches < 10) {
        batches++;
        const res = await scanMutation.mutateAsync();
        totalScanned += res.scanned;
        totalUpdated += res.updated;
        totalFailed += res.failed;
        remaining = res.remaining;
        if (res.scanned === 0) break;
      }
      invalidateMoments();
      if (totalUpdated > 0) {
        toast(t("scanUpdated", { updated: totalUpdated, scanned: totalScanned }));
      } else if (totalFailed > 0 && totalScanned === 0) {
        toast.error(t("scanFailed"));
      } else {
        toast(t("scanNoneFound", { scanned: totalScanned }));
      }
    } catch (err) {
      toast.error(err instanceof TRPCClientError ? err.message : t("scanFailed"));
    } finally {
      setScanning(false);
    }
  }

  const chapters = useMemo(
    () =>
      buildStoryChapters(moments, {
        sort,
        timeZone: userTimeZone,
        formatYearMonth: (y, m) => fmt.yearMonth(y, m),
        formatPlacesMore: (first, rest) => t("chapterPlacesMore", { first, rest }),
      }),
    [moments, sort, userTimeZone, fmt, t],
  );

  const lightboxItems = useMemo<LightboxItem[]>(() => {
    if (!lightboxState) return [];
    return lightboxState.items.map((m) => ({
      id: m.id,
      url: m.mediaUrl,
      thumbUrl: m.thumbUrl,
      kind: m.mediaKind,
      caption: m.caption,
      uploaderLabel: m.uploaderId === currentUserId ? tc("me") : partnerName,
      takenAt: m.takenAt,
      takenAtPrecision: m.takenAtPrecision,
      createdAt: m.createdAt,
      placeName: m.placeName,
      lat: m.lat,
      lng: m.lng,
      canEdit: true,
      canDelete: m.uploaderId === currentUserId,
    }));
  }, [lightboxState, currentUserId, tc, partnerName]);

  const openGalleryLightbox = useCallback(
    (momentId: string) => {
      const idx = moments.findIndex((m) => m.id === momentId);
      if (idx >= 0) setLightboxState({ items: moments, index: idx });
    },
    [moments],
  );

  const openMapLightbox = useCallback(
    (momentId: string, scopedItems?: EditableMoment[]) => {
      const source = scopedItems && scopedItems.length > 0 ? scopedItems : (mapQuery.data ?? []);
      const idx = source.findIndex((m) => m.id === momentId);
      if (idx >= 0) setLightboxState({ items: source, index: idx });
    },
    [mapQuery.data],
  );

  const handleEditMoment = useCallback((m: EditableMoment) => {
    setEditing(m);
  }, []);

  const handleDeleteMoment = useCallback(
    (id: string) => {
      deleteMutation.mutate({ id });
    },
    [deleteMutation],
  );

  return (
    <section className="mt-0">
      {/* 히어로 헤더 */}
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-foreground text-lg font-bold tracking-tight">{t("title")}</h2>
          {moments.length > 0 && view !== "missingMeta" && (
            <p className="text-muted-foreground text-xs">
              {locatedCount > 0
                ? t("summaryCounts", { count: moments.length, places: locatedCount })
                : t("summaryCountOnly", { count: moments.length })}
            </p>
          )}
        </div>

        <Drawer open={addOpen} onOpenChange={setAddOpen}>
          <DrawerTrigger asChild>
            <Button
              type="button"
              size="sm"
              aria-label={t("addTitle")}
              className="shrink-0 rounded-full px-3.5 font-semibold"
            >
              <Plus className="size-4" />
              {t("addShort")}
            </Button>
          </DrawerTrigger>
          <DrawerContent>
            <div className="overflow-y-auto">
              <DrawerHeader className="pb-4">
                <DrawerTitle>{t("addTitle")}</DrawerTitle>
              </DrawerHeader>
              <MomentForm onDone={() => setAddOpen(false)} onCreated={invalidateMoments} />
            </div>
          </DrawerContent>
        </Drawer>
      </div>

      {/* 보기 모드 3-탭 + 정렬 */}
      {view === "missingMeta" ? (
        <div className="mb-3 flex items-center justify-between gap-2">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => setView("story")}
            className="text-muted-foreground -ml-2"
          >
            <ChevronLeft className="size-4" />
            {t("backToGallery")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="text-muted-foreground"
            onClick={() => setSort((prev) => (prev === "takenAt" ? "createdAt" : "takenAt"))}
          >
            <ArrowUpDown className="size-3.5" />
            {sort === "takenAt" ? t("sortTakenAt") : t("sortCreatedAt")}
          </Button>
        </div>
      ) : (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div
            className="flex flex-wrap items-center gap-1.5"
            role="tablist"
            aria-label={t("viewMode")}
          >
            <button
              type="button"
              role="tab"
              aria-selected={view === "story"}
              onClick={() => setView("story")}
              className={cn(
                "duration-fast ease-standard inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium transition-colors",
                view === "story"
                  ? "bg-primary text-primary-foreground font-semibold"
                  : "bg-muted text-muted-foreground hover:text-foreground",
              )}
            >
              <LayoutTemplate className="size-3.5" />
              {t("viewStory")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === "grid"}
              onClick={() => setView("grid")}
              className={cn(
                "duration-fast ease-standard inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium transition-colors",
                view === "grid"
                  ? "bg-primary text-primary-foreground font-semibold"
                  : "bg-muted text-muted-foreground hover:text-foreground",
              )}
            >
              <Grid3X3 className="size-3.5" />
              {t("viewGrid")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === "map"}
              onClick={() => setView("map")}
              className={cn(
                "duration-fast ease-standard inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium transition-colors",
                view === "map"
                  ? "bg-primary text-primary-foreground font-semibold"
                  : "bg-muted text-muted-foreground hover:text-foreground",
              )}
            >
              <MapIcon className="size-3.5" />
              {t("viewMap")}
            </button>
          </div>

          {view !== "map" && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="text-muted-foreground"
              onClick={() => setSort((prev) => (prev === "takenAt" ? "createdAt" : "takenAt"))}
            >
              <ArrowUpDown className="size-3.5" />
              {sort === "takenAt" ? t("sortTakenAt") : t("sortCreatedAt")}
            </Button>
          )}
        </div>
      )}

      {/* 조건부 조용한 1줄 정리 배너 */}
      {missingMetaCount > 0 && view !== "missingMeta" && view !== "map" && (
        <button
          type="button"
          onClick={() => setView("missingMeta")}
          className="bg-muted/70 hover:bg-muted duration-fast ease-standard mb-4 flex w-full items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 text-left text-xs transition-colors"
        >
          <span className="text-foreground flex min-w-0 items-center gap-2 font-medium">
            <AlertCircle className="text-dusk-ink size-4 shrink-0" />
            <span className="truncate">{t("missingBanner", { count: missingMetaCount })}</span>
          </span>
          <ChevronRight className="text-muted-foreground size-4 shrink-0" />
        </button>
      )}

      {view === "missingMeta" && unscannedMissingCount > 0 && (
        <div className="bg-muted/60 mb-3 flex flex-col items-start gap-2 rounded-lg p-3">
          <p className="text-muted-foreground text-xs">{t("scanBannerDesc")}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={scanning}
            onClick={() => void handleScanOriginals()}
          >
            {scanning ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <ScanSearch className="size-4" />
            )}
            {scanning ? t("scanning") : t("scanAction", { count: unscannedMissingCount })}
          </Button>
        </div>
      )}

      {view === "missingMeta" && missingMetaCount > 0 && (
        <p className="text-muted-foreground mb-3 text-xs leading-relaxed">{t("mobileGpsHint")}</p>
      )}

      {view === "missingMeta" &&
        missingMetaCount > 0 &&
        suggestionsQuery.data?.hasAnyLocatedMoments && (
          <div className="border-border bg-muted/50 mb-3 flex flex-col gap-2.5 rounded-xl border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <MapPin className="text-primary size-4 shrink-0" />
                <span className="text-foreground text-xs font-semibold">
                  {t("syncBannerTitle")}
                </span>
              </div>
              <div
                className="flex items-center gap-1"
                role="group"
                aria-label={t("syncWindowLabel")}
              >
                {LOCATION_SYNC_WINDOW_OPTIONS.map((w) => (
                  <button
                    key={w}
                    type="button"
                    aria-pressed={syncWindow === w}
                    onClick={() => {
                      setSyncWindow(w);
                      setExcludedSuggestionIds(new Set());
                    }}
                    className={cn(
                      "duration-fast ease-standard rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors",
                      syncWindow === w
                        ? "bg-primary text-primary-foreground font-semibold"
                        : "bg-background text-muted-foreground hover:text-foreground border-border border",
                    )}
                  >
                    {syncWindowLabel(w)}
                  </button>
                ))}
              </div>
            </div>

            {suggestions.length === 0 ? (
              <p className="text-muted-foreground text-xs">
                {t("syncEmptyWindow", { window: syncWindowLabel(syncWindow) })}
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-muted-foreground text-xs">{t("syncBannerDesc")}</p>
                  <button
                    type="button"
                    className="text-muted-foreground hover:text-foreground text-[11px] font-medium underline underline-offset-2"
                    onClick={() => {
                      if (selectedSuggestions.length === suggestions.length) {
                        setExcludedSuggestionIds(new Set(suggestions.map((s) => s.momentId)));
                      } else {
                        setExcludedSuggestionIds(new Set());
                      }
                    }}
                  >
                    {selectedSuggestions.length === suggestions.length
                      ? t("syncDeselectAll")
                      : t("syncSelectAll")}
                  </button>
                </div>

                <div className="chat-scrollbar flex max-h-60 flex-col gap-1.5 overflow-y-auto pr-1">
                  {suggestions.map((s) => {
                    const checked = !excludedSuggestionIds.has(s.momentId);
                    const placeLabel =
                      s.placeName?.trim() || `${s.lat.toFixed(4)}, ${s.lng.toFixed(4)}`;
                    return (
                      <label
                        key={s.momentId}
                        className="bg-background/80 border-border/70 flex cursor-pointer items-center gap-2 rounded-lg border p-2 text-xs"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSuggestion(s.momentId)}
                          className="accent-primary size-4 shrink-0"
                        />
                        <div className="flex shrink-0 items-center gap-1">
                          {s.momentKind === "video" && !s.momentThumbUrl ? (
                            <span className="bg-muted text-muted-foreground grid size-9 place-items-center rounded">
                              <Film className="size-4" />
                            </span>
                          ) : (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={s.momentThumbUrl}
                              alt=""
                              className="bg-muted size-9 rounded object-cover"
                            />
                          )}
                          <ArrowRight className="text-muted-foreground size-3 shrink-0" />
                          {s.anchorKind === "video" && !s.anchorThumbUrl ? (
                            <span className="bg-muted text-muted-foreground grid size-9 place-items-center rounded">
                              <Film className="size-4" />
                            </span>
                          ) : (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={s.anchorThumbUrl}
                              alt=""
                              className="bg-muted size-9 rounded object-cover"
                            />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-foreground truncate font-medium">{placeLabel}</p>
                          <p className="text-muted-foreground truncate text-[11px]">
                            {formatSyncSource(s)} · {formatSyncDiff(s)}
                          </p>
                        </div>
                      </label>
                    );
                  })}
                </div>

                <Button
                  type="button"
                  size="sm"
                  disabled={selectedSuggestions.length === 0 || applySuggestionsMutation.isPending}
                  onClick={async () => {
                    const batches = chunkArray(
                      selectedSuggestions.map((s) => ({
                        momentId: s.momentId,
                        anchorId: s.anchorId,
                      })),
                      100,
                    );
                    let totalApplied = 0;
                    for (const items of batches) {
                      const res = await applySuggestionsMutation.mutateAsync({ items });
                      totalApplied += res.applied;
                    }
                    if (batches.length > 1 && totalApplied > 0) {
                      toast(t("syncAppliedToast", { count: totalApplied }));
                    }
                  }}
                >
                  {applySuggestionsMutation.isPending ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <MapPin className="size-4" />
                  )}
                  {applySuggestionsMutation.isPending
                    ? t("syncApplying")
                    : t("syncApplyAction", { count: selectedSuggestions.length })}
                </Button>
              </>
            )}
          </div>
        )}

      {view === "map" ? (
        mapQuery.isPending ? (
          <EditorialSkeleton />
        ) : (mapQuery.data?.length ?? 0) === 0 ? (
          <div className="bg-muted/60 flex flex-col items-center gap-3 rounded-2xl px-4 py-8 text-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/illustrations/map-empty-spot.webp"
              alt=""
              className="h-auto w-36 object-contain"
            />
            <div className="space-y-1">
              <p className="text-foreground text-sm font-semibold">{t("rewindEmptyTitle")}</p>
              <p className="text-muted-foreground text-xs">{t("mapEmpty")}</p>
            </div>
            {missingMetaCount > 0 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setView("missingMeta")}
              >
                <MapPin className="size-4" />
                {t("fillMissingCta", { count: missingMetaCount })}
              </Button>
            )}
          </div>
        ) : (
          <MomentMap
            points={mapQuery.data ?? []}
            focusMomentId={focusMomentId}
            onFocusHandled={() => setFocusMomentId(null)}
            onOpenMoment={openMapLightbox}
          />
        )
      ) : listQuery.isPending ? (
        <EditorialSkeleton />
      ) : moments.length === 0 ? (
        <EmptyRow>{view === "missingMeta" ? t("missingEmpty") : t("empty")}</EmptyRow>
      ) : (
        <div className="flex flex-col gap-5">
          {view === "story" ? (
            <StoryChapterList
              chapters={chapters}
              currentUserId={currentUserId}
              meLabel={tc("me")}
              partnerName={partnerName}
              onOpen={openGalleryLightbox}
            />
          ) : view === "grid" ? (
            <CompactPhotoGrid moments={moments} onOpen={openGalleryLightbox} />
          ) : (
            <MissingMetaGrid
              moments={moments}
              currentUserId={currentUserId}
              onOpen={openGalleryLightbox}
              onEdit={handleEditMoment}
              onDelete={handleDeleteMoment}
            />
          )}

          <InfiniteScrollSentinel
            hasMore={listQuery.hasNextPage}
            loading={listQuery.isFetchingNextPage}
            onLoad={() => void listQuery.fetchNextPage()}
          />
        </div>
      )}

      <MediaLightbox
        items={lightboxItems}
        index={lightboxState?.index ?? null}
        timeZone={userTimeZone}
        onIndexChange={(nextIndex) =>
          setLightboxState((prev) => (prev ? { ...prev, index: nextIndex } : null))
        }
        onClose={() => setLightboxState(null)}
        onEdit={(item) => {
          const found = lightboxState?.items.find((m) => m.id === item.id) ?? null;
          if (found) {
            setLightboxState(null);
            setEditing(found);
          }
        }}
        onDelete={(item) => deleteMutation.mutate({ id: item.id })}
        onShowOnMap={(item) => {
          if (item.lat == null || item.lng == null) return;
          setLightboxState(null);
          setFocusMomentId(item.id);
          setView("map");
        }}
      />

      <Drawer open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DrawerContent>
          <div className="overflow-y-auto">
            <DrawerHeader className="pb-4">
              <DrawerTitle>{t("editTitle")}</DrawerTitle>
            </DrawerHeader>
            {editing && (
              <MomentEditForm
                key={editing.id}
                moment={editing}
                timeZone={userTimeZone}
                onDone={() => setEditing(null)}
                onSaved={invalidateMoments}
              />
            )}
          </div>
        </DrawerContent>
      </Drawer>
    </section>
  );
}

type MomentQueueStatus = "queued" | "duplicate" | "uploading" | "registering" | "done" | "error";

type MomentQueueItem = {
  id: string;
  file: File;
  kind: "image" | "video";
  contentType: ImageType | VideoType;
  previewUrl: string | null;
  thumbBlob: Blob | null;
  thumbContentType: ThumbImageType | null;
  fileHash: string | null;
  reusableFromChat: boolean;
  takenAt: Date | null;
  lat: number | null;
  lng: number | null;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  visualHashes: string[];
  status: MomentQueueStatus;
  error?: string;
};

// presigned PUT 패턴 + 최대 90개 다중 선택 + 순차 SHA-256 중복 방지 + 640px 썸네일 동반 생성 폼.
function MomentForm({ onDone, onCreated }: { onDone: () => void; onCreated: () => void }) {
  const trpc = useTRPC();
  const trpcClient = useTRPCClient();
  const t = useTranslations("moments");
  const { me } = useLocationSharing();
  const userTimeZone = useMyTimeZone();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const objectUrlsRef = useRef<Set<string>>(new Set());

  const [items, setItems] = useState<MomentQueueItem[]>([]);
  const [overflowNotice, setOverflowNotice] = useState<{
    picked: number;
    kept: number;
    excluded: number;
  } | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [preparingProgress, setPreparingProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [activeChunk, setActiveChunk] = useState<{ current: number; total: number } | null>(null);
  const [caption, setCaption] = useState("");
  const [takenDate, setTakenDate] = useState<string>("");
  const [takenTime, setTakenTime] = useState<string>("");
  const [exactTakenAt, setExactTakenAt] = useState<Date | null>(null);
  const [placeName, setPlaceName] = useState("");
  const [point, setPoint] = useState<LatLngPoint | null>(null);
  const [showMapPicker, setShowMapPicker] = useState(false);
  const [uploading, setUploading] = useState(false);

  const createUploadUrlMutation = useMutation(trpc.moment.createUploadUrl.mutationOptions());
  const createMutation = useMutation(trpc.moment.create.mutationOptions());
  const createFromSharedMutation = useMutation(trpc.moment.createFromSharedHash.mutationOptions());

  useEffect(() => {
    const urls = objectUrlsRef.current;
    return () => {
      for (const u of urls) URL.revokeObjectURL(u);
      urls.clear();
    };
  }, []);

  function trackObjectUrl(blob: Blob): string {
    const url = URL.createObjectURL(blob);
    objectUrlsRef.current.add(url);
    return url;
  }

  function revokeItemUrl(url: string | null) {
    if (!url) return;
    URL.revokeObjectURL(url);
    objectUrlsRef.current.delete(url);
  }

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (picked.length === 0) return;

    const remainingSlots = MAX_MOMENT_BATCH_UPLOAD_COUNT - items.length;
    if (remainingSlots <= 0) {
      toast(t("batchLimitNotice", { max: MAX_MOMENT_BATCH_UPLOAD_COUNT }));
      return;
    }

    let files = picked;
    if (files.length > remainingSlots) {
      const kept = remainingSlots;
      const excluded = files.length - remainingSlots;
      setOverflowNotice({ picked: files.length, kept, excluded });
      toast(
        t("batchOverflowNotice", {
          picked: files.length,
          kept,
          excluded,
          max: MAX_MOMENT_BATCH_UPLOAD_COUNT,
        }),
      );
      files = files.slice(0, remainingSlots);
    } else {
      setOverflowNotice(null);
    }

    const validEntries: Array<{
      file: File;
      kind: "image" | "video";
      contentType: ImageType | VideoType;
    }> = [];
    for (const file of files) {
      const checked = validateMediaFile(file);
      if (!checked.ok) {
        toast.error(
          checked.reason === "type"
            ? t("mediaTypes")
            : t(checked.kind === "video" ? "videoTooLarge" : "imageTooLarge", {
                mb: checked.maxMb,
              }),
        );
        continue;
      }
      validEntries.push({ file, kind: checked.kind, contentType: checked.contentType });
    }
    if (validEntries.length === 0) return;

    setPreparing(true);
    setPreparingProgress({ done: 0, total: validEntries.length });
    try {
      const existingHashes = new Set(items.flatMap((it) => (it.fileHash ? [it.fileHash] : [])));
      const prepared: Array<Omit<MomentQueueItem, "status" | "reusableFromChat">> = [];
      let intraDupCount = 0;

      // 모바일 메모리 피크를 1장 분량으로 묶기 위해 SHA-256·메타·640px 썸네일을 순차 생성하고
      // 미리보기에는 원본 대신 640px 썸네일 Blob URL을 재사용해 RAM 점유를 ~97% 절감한다.
      for (let i = 0; i < validEntries.length; i++) {
        const entry = validEntries[i]!;
        const fileHash = await computeFileSha256(entry.file);
        setPreparingProgress({ done: i + 1, total: validEntries.length });
        if (fileHash && existingHashes.has(fileHash)) {
          intraDupCount++;
          await yieldToMain();
          continue;
        }
        if (fileHash) existingHashes.add(fileHash);

        const meta = await extractMediaMetadata(entry.file, userTimeZone);
        const slotIndex = items.length + prepared.length;
        const canPreview = slotIndex < MAX_MOMENT_PREVIEW_THUMBS;

        let thumb = null;
        let visualHashes: string[] = [];
        if (entry.kind === "image") {
          thumb = await generateImageThumbnail(entry.file);
          visualHashes = await computeImageVisualHashes(thumb?.blob ?? entry.file);
        } else {
          const videoRes = await extractVideoPosterAndHashes(entry.file);
          thumb = videoRes.poster;
          visualHashes = videoRes.visualHashes;
        }

        let previewUrl: string | null = null;
        if (canPreview) {
          if (thumb) {
            previewUrl = trackObjectUrl(thumb.blob);
          } else if (entry.kind === "image" || (items.length === 0 && validEntries.length === 1)) {
            previewUrl = trackObjectUrl(entry.file);
          }
        }

        prepared.push({
          id: `${Date.now()}-${i}-${entry.file.name}`,
          file: entry.file,
          kind: entry.kind,
          contentType: entry.contentType,
          previewUrl,
          thumbBlob: thumb?.blob ?? null,
          thumbContentType: thumb?.contentType ?? null,
          fileHash,
          takenAt: meta.takenAt,
          lat: meta.lat,
          lng: meta.lng,
          width: meta.width ?? thumb?.width ?? null,
          height: meta.height ?? thumb?.height ?? null,
          durationSec: meta.durationSec,
          visualHashes,
        });

        await yieldToMain();
      }

      if (intraDupCount > 0) {
        toast(t("intraBatchSkipped", { count: intraDupCount }));
      }

      const hashes = prepared.flatMap((p) => (p.fileHash ? [p.fileHash] : []));
      const inMomentsSet = new Set<string>();
      const reusableSet = new Set<string>();
      if (hashes.length > 0) {
        try {
          for (const hashChunk of chunkArray(hashes, MAX_BATCH_UPLOAD_COUNT)) {
            const dup = await trpcClient.moment.checkDuplicates.query({ hashes: hashChunk });
            for (const h of dup.inMoments) inMomentsSet.add(h);
            for (const h of dup.reusableFromChat) reusableSet.add(h);
          }
        } catch {
          // 사전 조회 실패 시 서버 등록 단계에서 중복 검증을 수행한다.
        }
      }

      const nextItems: MomentQueueItem[] = prepared.map((p) => {
        const isDup = Boolean(p.fileHash && inMomentsSet.has(p.fileHash));
        const reusableFromChat = Boolean(!isDup && p.fileHash && reusableSet.has(p.fileHash));
        return {
          ...p,
          reusableFromChat,
          status: isDup ? "duplicate" : "queued",
        };
      });

      const merged = [...items, ...nextItems];
      setItems(merged);

      if (merged.length === 1) {
        const only = merged[0]!;
        if (only.takenAt) {
          setExactTakenAt(only.takenAt);
          setTakenDate(momentDateInputValue(only.takenAt, "exact", userTimeZone));
          setTakenTime(momentTimeInputValue(only.takenAt, "exact", userTimeZone));
        } else {
          setExactTakenAt(null);
          setTakenDate("");
          setTakenTime("");
        }
        if (only.lat !== null && only.lng !== null) {
          setPoint({ lat: only.lat, lng: only.lng });
        } else {
          setPoint(null);
        }
      }
    } finally {
      setPreparing(false);
      setPreparingProgress(null);
    }
  }

  function removeItem(id: string) {
    setItems((prev) => {
      const target = prev.find((it) => it.id === id);
      if (target) revokeItemUrl(target.previewUrl);
      const next = prev.filter((it) => it.id !== id);
      if (next.length === 0) setOverflowNotice(null);
      return next;
    });
  }

  async function runBatchUpload(targetIds?: Set<string>) {
    const targets = items.filter((it) =>
      targetIds ? targetIds.has(it.id) : it.status === "queued" || it.status === "error",
    );
    if (targets.length === 0) return;

    setUploading(true);
    setActiveChunk(null);
    let succeededCount = 0;
    let failedCount = 0;
    let totalPruned = 0;
    let totalDeduped = 0;

    const fallbackComposed = takenDate
      ? exactTakenAt &&
        momentDateInputValue(exactTakenAt, "exact", userTimeZone) === takenDate &&
        momentTimeInputValue(exactTakenAt, "exact", userTimeZone) === takenTime
        ? { takenAt: exactTakenAt.toISOString(), takenAtPrecision: "exact" as const, isExif: true }
        : { ...composeMomentTakenAt(takenDate, takenTime, userTimeZone), isExif: false }
      : null;

    const releaseWakeLock = await acquireScreenWakeLock();
    try {
      const results = await runChunkedUploadQueue(targets, {
        chunkSize: MOMENT_BATCH_CHUNK_SIZE,
        concurrency: 3,
        onChunkStart: (chunkIdx, totalChunks) => {
          setActiveChunk({ current: chunkIdx + 1, total: totalChunks });
        },
        onStatus: (idx, phase, err) => {
          const id = targets[idx]!.id;
          setItems((prev) =>
            prev.map((it) =>
              it.id === id
                ? {
                    ...it,
                    status: phase,
                    error:
                      phase === "error"
                        ? err instanceof TRPCClientError
                          ? err.message
                          : t("uploadFailed")
                        : undefined,
                  }
                : it,
            ),
          );
        },
        upload: async (item) => {
          if (item.reusableFromChat && item.fileHash) {
            return { shared: true as const, fileHash: item.fileHash, thumbKey: undefined };
          }
          const thumbMeta =
            item.thumbBlob && item.thumbContentType
              ? { contentType: item.thumbContentType, size: item.thumbBlob.size }
              : undefined;
          const { uploadUrl, key, thumbUploadUrl, thumbKey } =
            await createUploadUrlMutation.mutateAsync({
              contentType: item.contentType,
              size: item.file.size,
              fileHash: item.fileHash ?? undefined,
              thumb: thumbMeta,
            });
          const putOriginal = putToPresignedUrl(uploadUrl, item.file, item.file.type);
          let uploadedThumbKey: string | undefined;
          if (thumbUploadUrl && thumbKey && item.thumbBlob && item.thumbContentType) {
            const [, thumbOk] = await Promise.all([
              putOriginal,
              putToPresignedUrl(thumbUploadUrl, item.thumbBlob, item.thumbContentType)
                .then(() => true)
                .catch(() => false),
            ]);
            if (thumbOk) uploadedThumbKey = thumbKey;
          } else {
            await putOriginal;
          }
          return {
            shared: false as const,
            key,
            thumbKey: uploadedThumbKey,
            fileHash: item.fileHash,
          };
        },
        register: async (item, uploaded) => {
          const isSingle = items.length === 1;
          const hasItemExifTime = !isSingle && item.takenAt !== null;
          const resolvedTakenAt = isSingle
            ? (fallbackComposed?.takenAt ?? null)
            : (item.takenAt?.toISOString() ?? fallbackComposed?.takenAt ?? null);
          const resolvedPrecision = isSingle
            ? (fallbackComposed?.takenAtPrecision ?? "exact")
            : hasItemExifTime
              ? "exact"
              : (fallbackComposed?.takenAtPrecision ?? "exact");
          const resolvedTakenAtSource: "exif" | "manual" | undefined = resolvedTakenAt
            ? isSingle
              ? fallbackComposed?.isExif
                ? "exif"
                : "manual"
              : hasItemExifTime
                ? "exif"
                : "manual"
            : undefined;
          const resolvedLat = isSingle ? (point?.lat ?? null) : (item.lat ?? point?.lat ?? null);
          const resolvedLng = isSingle ? (point?.lng ?? null) : (item.lng ?? point?.lng ?? null);
          const resolvedLocationSource: "exif" | "manual" | undefined =
            resolvedLat !== null && resolvedLng !== null
              ? item.lat !== null && !isSingle
                ? "exif"
                : point && (isSingle || item.lat === null)
                  ? "manual"
                  : "exif"
              : undefined;
          const metaPayload = {
            caption: caption.trim() || undefined,
            takenAt: resolvedTakenAt,
            takenAtPrecision: resolvedPrecision,
            takenAtSource: resolvedTakenAtSource,
            lat: resolvedLat,
            lng: resolvedLng,
            placeName: placeName.trim() || null,
            locationSource: resolvedLocationSource,
            visualHashes: item.visualHashes,
            width: item.width,
            height: item.height,
            durationSec: item.durationSec,
          };

          if (uploaded.shared) {
            try {
              return await createFromSharedMutation.mutateAsync({
                fileHash: uploaded.fileHash,
                ...metaPayload,
              });
            } catch (err) {
              if (err instanceof TRPCClientError && err.data?.code === "NOT_FOUND") {
                const { uploadUrl, key } = await createUploadUrlMutation.mutateAsync({
                  contentType: item.contentType,
                  size: item.file.size,
                  fileHash: item.fileHash ?? undefined,
                });
                await putToPresignedUrl(uploadUrl, item.file, item.file.type);
                return createMutation.mutateAsync({
                  key,
                  fileHash: item.fileHash ?? undefined,
                  ...metaPayload,
                });
              }
              throw err;
            }
          }

          return createMutation.mutateAsync({
            key: uploaded.key,
            thumbKey: uploaded.thumbKey,
            fileHash: uploaded.fileHash ?? undefined,
            ...metaPayload,
          });
        },
      });

      for (const r of results) {
        if (r.ok) {
          succeededCount++;
          totalPruned += r.value.prunedChatMediaCount ?? 0;
          totalDeduped += r.value.dedupedChatMediaCount ?? 0;
        } else {
          failedCount++;
        }
      }

      if (succeededCount > 0) onCreated();
      if (totalPruned > 0) {
        toast(t("autoPrunedNotice", { count: totalPruned }));
      } else if (totalDeduped > 0) {
        toast(t("autoDedupedNotice", { count: totalDeduped }));
      }

      if (failedCount === 0) {
        onDone();
      } else {
        toast.error(t("batchPartialFailed", { succeeded: succeededCount, failed: failedCount }));
      }
    } finally {
      await releaseWakeLock();
      setUploading(false);
      setActiveChunk(null);
    }
  }

  const singleItem = items.length === 1 ? items[0]! : null;
  const uploadableCount = items.filter(
    (it) => it.status === "queued" || it.status === "error",
  ).length;
  const doneCount = items.filter((it) => it.status === "done").length;
  const duplicateCount = items.filter((it) => it.status === "duplicate").length;
  const failedItems = items.filter((it) => it.status === "error");
  const singleMetaHint = singleItem
    ? singleItem.takenAt && singleItem.lat !== null
      ? "detected"
      : singleItem.takenAt || singleItem.lat !== null
        ? "partial"
        : "none"
    : null;

  return (
    <div className="flex flex-col gap-3">
      <UpgradeHint usageKey="moments" />
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={[...IMAGE_TYPES, ...VIDEO_TYPES].join(",")}
        className="hidden"
        onChange={(e) => void handleFileSelect(e)}
      />

      {items.length === 0 ? (
        <div className="flex flex-col gap-1.5">
          <Button
            type="button"
            size="lg"
            disabled={uploading || preparing}
            onClick={() => fileInputRef.current?.click()}
          >
            {preparing ? (
              <Loader2 className="size-5 animate-spin" />
            ) : (
              <ImagePlus className="size-5" />
            )}
            {preparing
              ? preparingProgress && preparingProgress.total > 1
                ? t("preparingFilesProgress", {
                    done: preparingProgress.done,
                    total: preparingProgress.total,
                  })
                : t("preparingFiles")
              : t("choose")}
          </Button>
          <p className="text-muted-foreground text-center text-xs">
            {t("batchLimitHint", {
              max: MAX_MOMENT_BATCH_UPLOAD_COUNT,
              chunk: MOMENT_BATCH_CHUNK_SIZE,
            })}
          </p>
        </div>
      ) : (
        <>
          {overflowNotice && (
            <div className="bg-muted/70 border-border flex items-start justify-between gap-2 rounded-lg border px-3 py-2 text-xs">
              <span className="text-muted-foreground">
                {t("batchOverflowNotice", {
                  picked: overflowNotice.picked,
                  kept: overflowNotice.kept,
                  excluded: overflowNotice.excluded,
                  max: MAX_MOMENT_BATCH_UPLOAD_COUNT,
                })}
              </span>
              <button
                type="button"
                aria-label={t("removeFile")}
                onClick={() => setOverflowNotice(null)}
                className="text-muted-foreground hover:text-foreground shrink-0"
              >
                <X className="size-3.5" />
              </button>
            </div>
          )}
          {singleItem ? (
            <div className="bg-muted relative flex max-h-56 justify-center overflow-hidden rounded-lg">
              {singleItem.previewUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={singleItem.previewUrl}
                  alt={t("altDefault")}
                  className="max-h-56 w-auto object-contain"
                />
              ) : (
                <div className="text-muted-foreground flex h-32 items-center gap-2 text-sm">
                  <Film className="size-5" />
                  <span>{singleItem.file.name}</span>
                </div>
              )}
              <div className="absolute top-2 right-2 flex items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t("addMoreFiles")}
                  disabled={uploading || preparing}
                  className="bg-background/85"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <ImagePlus className="size-3.5" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t("removeFile")}
                  disabled={uploading}
                  className="bg-background/85"
                  onClick={() => removeItem(singleItem.id)}
                >
                  <X className="size-3.5" />
                </Button>
              </div>
              {singleItem.status === "duplicate" && (
                <span className="bg-background/90 text-destructive absolute bottom-2 left-2 rounded-full px-2.5 py-0.5 text-xs font-medium">
                  {t("duplicateBadge")}
                </span>
              )}
              {singleItem.reusableFromChat && singleItem.status === "queued" && (
                <span className="bg-background/90 text-dusk-ink absolute bottom-2 left-2 rounded-full px-2.5 py-0.5 text-xs font-medium">
                  {t("reusableFromChatBadge")}
                </span>
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {items.length > MOMENT_BATCH_CHUNK_SIZE && (
                <div className="bg-muted/70 border-border rounded-lg border px-3 py-2 text-xs">
                  <p className="text-foreground leading-relaxed">
                    {t("autoSplitNotice", {
                      chunk: MOMENT_BATCH_CHUNK_SIZE,
                      chunks: Math.ceil(items.length / MOMENT_BATCH_CHUNK_SIZE),
                    })}
                  </p>
                </div>
              )}
              <div className="flex items-center justify-between text-xs">
                <span className="text-foreground font-medium">
                  {t("selectedCount", {
                    count: items.length,
                    max: MAX_MOMENT_BATCH_UPLOAD_COUNT,
                  })}
                </span>
                {items.length < MAX_MOMENT_BATCH_UPLOAD_COUNT && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={uploading || preparing}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <ImagePlus className="size-3.5" />
                    {t("addMoreFiles")}
                  </Button>
                )}
              </div>
              <div className="chat-scrollbar grid max-h-56 grid-cols-3 gap-2 overflow-y-auto pr-1">
                {items.slice(0, MAX_MOMENT_PREVIEW_THUMBS).map((item) => (
                  <div
                    key={item.id}
                    className="border-border bg-muted relative flex aspect-square flex-col items-center justify-center overflow-hidden rounded-lg border"
                  >
                    {item.previewUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={item.previewUrl}
                        alt={item.file.name}
                        className="size-full object-cover"
                      />
                    ) : (
                      <div className="text-muted-foreground flex flex-col items-center gap-1 p-2 text-center">
                        <Film className="size-5" />
                        <span className="line-clamp-1 text-[10px]">
                          {item.durationSec !== null
                            ? formatVideoDuration(item.durationSec)
                            : t("videoLabel")}
                        </span>
                      </div>
                    )}
                    {!uploading && item.status !== "done" && (
                      <button
                        type="button"
                        aria-label={t("removeFile")}
                        onClick={() => removeItem(item.id)}
                        className="bg-background/85 text-foreground absolute top-1 right-1 grid size-5 place-items-center rounded-full"
                      >
                        <X className="size-3" />
                      </button>
                    )}
                    <div className="pointer-events-none absolute inset-x-1 bottom-1 flex items-center justify-between gap-1">
                      {item.status === "duplicate" ? (
                        <span className="bg-background/90 text-destructive truncate rounded px-1.5 py-0.5 text-[10px] font-medium">
                          {t("duplicateBadge")}
                        </span>
                      ) : item.status === "error" ? (
                        <span className="bg-background/90 text-destructive truncate rounded px-1.5 py-0.5 text-[10px] font-medium">
                          {t("failedBadge")}
                        </span>
                      ) : item.status === "done" ? (
                        <span className="bg-background/90 text-foreground inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium">
                          <Check className="size-2.5" />
                          {t("doneBadge")}
                        </span>
                      ) : item.status === "uploading" || item.status === "registering" ? (
                        <span className="bg-background/90 text-foreground inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium">
                          <Loader2 className="size-2.5 animate-spin" />
                        </span>
                      ) : item.reusableFromChat ? (
                        <span className="bg-background/90 text-dusk-ink truncate rounded px-1.5 py-0.5 text-[10px] font-medium">
                          {t("reusableShort")}
                        </span>
                      ) : item.takenAt || item.lat !== null ? (
                        <span className="bg-background/85 text-muted-foreground rounded px-1.5 py-0.5 text-[10px]">
                          EXIF
                        </span>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
              {items.length > MAX_MOMENT_PREVIEW_THUMBS && (
                <p className="text-muted-foreground text-xs">
                  {t("previewTruncatedNotice", {
                    count: items.length - MAX_MOMENT_PREVIEW_THUMBS,
                    shown: MAX_MOMENT_PREVIEW_THUMBS,
                  })}
                </p>
              )}
              {duplicateCount > 0 && (
                <p className="text-muted-foreground text-xs">
                  {t("duplicateSkippedNotice", { count: duplicateCount })}
                </p>
              )}
              <p className="text-muted-foreground text-xs">{t("batchMetaHint")}</p>
            </div>
          )}

          {singleMetaHint && (
            <p className="text-muted-foreground text-xs">
              {singleMetaHint === "detected"
                ? t("metaDetected")
                : singleMetaHint === "partial"
                  ? t("metaPartial")
                  : t("metaNone")}
            </p>
          )}

          {uploading && (
            <div className="flex flex-col gap-1">
              <div className="flex justify-between text-xs">
                <span className="text-muted-foreground">{t("uploading")}</span>
                <span className="text-foreground font-medium tabular-nums">
                  {doneCount} / {items.length - duplicateCount}
                </span>
              </div>
              <div className="bg-muted h-1.5 overflow-hidden rounded-full" aria-hidden>
                <div
                  className="bg-primary duration-base ease-standard h-full rounded-full transition-[width]"
                  style={{
                    width: `${
                      items.length - duplicateCount > 0
                        ? Math.min(100, (doneCount / (items.length - duplicateCount)) * 100)
                        : 0
                    }%`,
                  }}
                />
              </div>
            </div>
          )}

          <Input
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            placeholder={t("captionPlaceholder")}
          />

          {takenDate ? (
            <div className="flex flex-col gap-1.5">
              <DateField
                label={t("takenDateLabel")}
                value={takenDate}
                onChange={(next) => {
                  setTakenDate(next);
                  setExactTakenAt(null);
                }}
                alwaysShowYear
              />
              <div className="flex items-center justify-between gap-2">
                <label className="text-muted-foreground flex items-center gap-2 text-xs">
                  <span>{t("takenTimeOptionalLabel")}</span>
                  <input
                    type="time"
                    value={takenTime}
                    onChange={(e) => {
                      setTakenTime(e.target.value);
                      setExactTakenAt(null);
                    }}
                    className="border-input bg-background text-foreground rounded-md border px-2 py-1 text-xs tabular-nums"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setTakenDate("");
                    setTakenTime("");
                    setExactTakenAt(null);
                  }}
                  className="text-muted-foreground hover:text-foreground text-xs"
                >
                  {t("clearDate")}
                </button>
              </div>
            </div>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setTakenDate(localTodayValue())}
            >
              <Calendar className="size-4" />
              {t("setTakenDate")}
            </Button>
          )}

          <Input
            value={placeName}
            onChange={(e) => setPlaceName(e.target.value)}
            placeholder={t("placePlaceholder")}
          />

          <div className="flex flex-col gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setShowMapPicker((v) => !v)}
            >
              <MapPin className="size-4" />
              {point
                ? t("locationSelected", {
                    coords: `${point.lat.toFixed(3)}, ${point.lng.toFixed(3)}`,
                  })
                : t("pickLocation")}
            </Button>
            {showMapPicker && (
              <LocationPickerMap
                value={point}
                onChange={setPoint}
                initialCenter={me}
                onSelectPlaceName={(name) => setPlaceName((prev) => (prev.trim() ? prev : name))}
              />
            )}
          </div>

          {failedItems.length > 0 && !uploading ? (
            <Button
              type="button"
              size="lg"
              variant="outline"
              onClick={() => void runBatchUpload(new Set(failedItems.map((f) => f.id)))}
            >
              <RotateCcw className="size-4" />
              {t("retryFailedAction", { count: failedItems.length })}
            </Button>
          ) : (
            <Button
              type="button"
              size="lg"
              disabled={uploading || preparing || uploadableCount === 0}
              onClick={() => void runBatchUpload()}
            >
              {uploading ? (
                <Loader2 className="size-5 animate-spin" />
              ) : (
                <ImagePlus className="size-5" />
              )}
              {uploading
                ? activeChunk && activeChunk.total > 1
                  ? t("batchChunkUploadingAction", {
                      chunk: activeChunk.current,
                      chunks: activeChunk.total,
                      done: doneCount,
                      total: items.length - duplicateCount,
                    })
                  : t("batchUploadingAction", {
                      done: doneCount,
                      total: items.length - duplicateCount,
                    })
                : uploadableCount > 1
                  ? t("batchUploadAction", { count: uploadableCount })
                  : t("uploadAction")}
            </Button>
          )}
        </>
      )}
    </div>
  );
}

function MomentEditForm({
  moment,
  timeZone,
  onDone,
  onSaved,
}: {
  moment: EditableMoment;
  timeZone: string;
  onDone: () => void;
  onSaved: () => void;
}) {
  const trpc = useTRPC();
  const t = useTranslations("moments");
  const tm = useTranslations("memories");
  const { me } = useLocationSharing();

  const initialPrecision = moment.takenAtPrecision ?? "exact";
  const initialTakenDate = moment.takenAt
    ? momentDateInputValue(moment.takenAt, initialPrecision, timeZone)
    : "";
  const initialTakenTime = moment.takenAt
    ? momentTimeInputValue(moment.takenAt, initialPrecision, timeZone)
    : "";

  const [caption, setCaption] = useState(moment.caption ?? "");
  const [takenDate, setTakenDate] = useState(initialTakenDate);
  const [takenTime, setTakenTime] = useState(initialTakenTime);
  const [placeName, setPlaceName] = useState(moment.placeName ?? "");
  const [point, setPoint] = useState<LatLngPoint | null>(
    moment.lat !== null && moment.lng !== null ? { lat: moment.lat, lng: moment.lng } : null,
  );

  const needsSuggestion =
    moment.takenAt === null ||
    moment.lat === null ||
    moment.lng === null ||
    moment.metaStatus === "suspect";

  const oneSuggestionQuery = useQuery({
    ...trpc.moment.suggestionsForOne.queryOptions({ momentId: moment.id }),
    enabled: needsSuggestion,
  });
  const suggestion = oneSuggestionQuery.data?.suggestion ?? null;

  const updateMutation = useMutation(
    trpc.moment.update.mutationOptions({
      onSuccess: () => {
        onSaved();
        onDone();
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        const unchanged = takenDate === initialTakenDate && takenTime === initialTakenTime;
        const resolved = unchanged
          ? {
              takenAt: moment.takenAt ? new Date(moment.takenAt).toISOString() : null,
              takenAtPrecision: initialPrecision,
            }
          : takenDate
            ? composeMomentTakenAt(takenDate, takenTime, timeZone)
            : { takenAt: null, takenAtPrecision: "exact" as const };

        updateMutation.mutate({
          id: moment.id,
          caption: caption.trim() || null,
          takenAt: resolved.takenAt,
          takenAtPrecision: resolved.takenAtPrecision,
          lat: point?.lat ?? null,
          lng: point?.lng ?? null,
          placeName: placeName.trim() || null,
        });
      }}
    >
      <Input
        value={caption}
        onChange={(e) => setCaption(e.target.value)}
        placeholder={t("captionPlaceholder")}
      />

      {takenDate ? (
        <div className="flex flex-col gap-1.5">
          <DateField
            label={t("takenDateLabel")}
            value={takenDate}
            onChange={setTakenDate}
            alwaysShowYear
          />
          <div className="flex items-center justify-between gap-2">
            <label className="text-muted-foreground flex items-center gap-2 text-xs">
              <span>{t("takenTimeOptionalLabel")}</span>
              <input
                type="time"
                value={takenTime}
                onChange={(e) => setTakenTime(e.target.value)}
                className="border-input bg-background text-foreground rounded-md border px-2 py-1 text-xs tabular-nums"
              />
            </label>
            <button
              type="button"
              onClick={() => {
                setTakenDate("");
                setTakenTime("");
              }}
              className="text-muted-foreground hover:text-foreground inline-flex items-center gap-0.5 text-xs"
            >
              <X className="size-3" />
              {t("clearDate")}
            </button>
          </div>
        </div>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setTakenDate(localTodayValue())}
        >
          <Calendar className="size-4" />
          {t("setTakenDate")}
        </Button>
      )}

      {suggestion &&
        suggestion.suggestedLat !== null &&
        suggestion.suggestedLng !== null &&
        !point && (
          <div className="bg-muted/60 border-border flex flex-col items-start gap-2 rounded-lg border p-3 text-xs">
            <p className="text-foreground font-medium">
              {t("syncEditChipTitle", {
                source: suggestion.isFromPartner ? t("syncFromPartnerShort") : t("syncFromMe"),
                diff:
                  (suggestion.diffMinutes ?? 0) <= 0
                    ? t("syncDiffSameMinute")
                    : t("syncDiffMinutes", { minutes: suggestion.diffMinutes ?? 0 }),
              })}
            </p>
            <p className="text-muted-foreground">
              {suggestion.suggestedPlaceName?.trim() ||
                `${suggestion.suggestedLat.toFixed(4)}, ${suggestion.suggestedLng.toFixed(4)}`}
            </p>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => {
                setPoint({ lat: suggestion.suggestedLat!, lng: suggestion.suggestedLng! });
                if (suggestion.suggestedPlaceName?.trim() && !placeName.trim()) {
                  setPlaceName(suggestion.suggestedPlaceName.trim());
                }
              }}
            >
              <MapPin className="size-3.5" />
              {t("syncEditApply")}
            </Button>
          </div>
        )}

      <Input
        value={placeName}
        onChange={(e) => setPlaceName(e.target.value)}
        placeholder={t("placePlaceholder")}
      />

      <LocationPickerMap
        value={point}
        onChange={setPoint}
        initialCenter={me}
        onSelectPlaceName={(name) => setPlaceName((prev) => (prev.trim() ? prev : name))}
      />

      <Button type="submit" size="lg" disabled={updateMutation.isPending}>
        {tm("save")}
      </Button>
    </form>
  );
}
