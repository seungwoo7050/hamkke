"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { TRPCClientError } from "@trpc/client";
import type { inferRouterOutputs } from "@trpc/server";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertCircle,
  ArrowUpDown,
  Calendar,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Film,
  Flag,
  Grid3X3,
  ImagePlus,
  LayoutTemplate,
  Loader2,
  Map as MapIcon,
  MapPin,
  Plus,
  RotateCcw,
  ScanSearch,
  Sparkles,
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
import { RollingNumber } from "@/components/ui/rolling-number";
import { useFormat } from "@/i18n/use-format";
import {
  composeMomentTakenAt,
  momentDateInputValue,
  momentTimeInputValue,
  momentYmd,
} from "@/lib/datetime";
import { computeImageVisualHashes } from "@/lib/media-fingerprint";
import { extractMediaMetadata } from "@/lib/media-metadata";
import {
  extractVideoPosterAndHashes,
  generateImageThumbnail,
  yieldToMain,
} from "@/lib/media-thumbnail";
import {
  getEditSuggestionVisibility,
  getSuggestionDiffDescriptor,
} from "@/lib/moment-edit-suggestion";
import { groupMetadataAnomalies, type AnomalyGroup } from "@/lib/moment-meta-anomaly";
import {
  DEFAULT_LOCATION_SYNC_WINDOW_MINUTES,
  LOCATION_SYNC_WINDOW_OPTIONS,
  type LocationSyncWindowMinutes,
} from "@/lib/moment-location-sync";
import { SPRING_SNAPPY, triggerLightHaptic, useReducedMotionSafe } from "@/lib/motion";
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
import { ChatShareSheet } from "./chat-share-sheet";
import { useLocationSharing } from "./location-context";
import { BulkMetaActionBar } from "./memories/bulk-meta-action-bar";
import { buildStoryChapters } from "./memories/editorial-layout";
import {
  CompactPhotoGrid,
  EditorialSkeleton,
  InfiniteScrollSentinel,
  MissingMetaGrid,
  StoryChapterList,
} from "./memories/moment-gallery";
import { EmptyRow } from "./memories/section";
import {
  AnomalyGroupStackCard,
  AnomalyReviewCard,
  SuggestionReviewCard,
  type ReviewAnomalyItem,
} from "./memories/suggestion-review-card";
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
type ViewMode = "story" | "grid" | "map" | "needsReview";
type ReviewFilter = "needsReview" | "missingMeta" | "suspect";
type SortMode = "takenAt" | "createdAt";

function formatVideoDuration(sec: number) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function MomentFeed({
  initialMomentId,
  initialView,
  initialRewindMomentId,
}: {
  initialMomentId?: string;
  initialView?: "map";
  initialRewindMomentId?: string;
} = {}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { currentUserId } = useSpace();
  const userTimeZone = useMyTimeZone();
  const partnerName = usePartnerName();
  const { me } = useLocationSharing();
  const reduced = useReducedMotionSafe();
  const t = useTranslations("moments");
  const tc = useTranslations("common");
  const fmt = useFormat();

  const [addOpen, setAddOpen] = useState(false);
  const [view, setView] = useState<ViewMode>(() =>
    initialView === "map" || Boolean(initialRewindMomentId) ? "map" : "story",
  );
  const [reviewFilter, setReviewFilter] = useState<ReviewFilter>("needsReview");
  const [sort, setSort] = useState<SortMode>("takenAt");
  const [focusMomentId, setFocusMomentId] = useState<string | null>(() =>
    initialView === "map" && initialMomentId ? initialMomentId : null,
  );
  const [lightboxState, setLightboxState] = useState<{
    items: EditableMoment[];
    index: number;
  } | null>(null);
  const [dismissedInitialMoment, setDismissedInitialMoment] = useState(false);
  const [editing, setEditing] = useState<EditableMoment | null>(null);
  const [sharingMoment, setSharingMoment] = useState<EditableMoment | null>(null);
  const [syncWindow, setSyncWindow] = useState<LocationSyncWindowMinutes>(
    DEFAULT_LOCATION_SYNC_WINDOW_MINUTES,
  );
  const [suggestionSelection, setSuggestionSelection] = useState<Record<string, boolean>>({});
  const [selectedDateIdxByMoment, setSelectedDateIdxByMoment] = useState<Record<string, number>>(
    {},
  );
  const [selectMode, setSelectMode] = useState(false);
  const [selectedMomentIds, setSelectedMomentIds] = useState<Set<string>>(() => new Set());
  const lastSelectedIdRef = useRef<string | null>(null);
  const [anomaliesExpandedOverride, setAnomaliesExpandedOverride] = useState<boolean | null>(null);
  const [inspectAnomalyGroupKey, setInspectAnomalyGroupKey] = useState<string | null>(null);

  const filter = view === "needsReview" ? reviewFilter : "all";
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
  const reviewQuery = useQuery({
    ...trpc.moment.reviewOverview.queryOptions({ windowMinutes: syncWindow }),
    enabled: view === "needsReview",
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
    trpc.moment.applyMetadataSuggestions.mutationOptions({
      onSuccess: () => {
        setSuggestionSelection({});
        invalidateMoments();
      },
      onError: (err) => toast.error(err.message || t("syncApplyFailed")),
    }),
  );
  const flagMutation = useMutation(
    trpc.moment.flagMetadata.mutationOptions({
      onSuccess: () => {
        invalidateMoments();
        toast(t("flaggedMovedToast"));
      },
      onError: (err) => toast.error(err.message),
    }),
  );
  const verifyMutation = useMutation(
    trpc.moment.verifyMetadata.mutationOptions({
      onSuccess: () => {
        invalidateMoments();
      },
      onError: (err) => toast.error(err.message),
    }),
  );
  const bulkUpdateMutation = useMutation(
    trpc.moment.bulkUpdate.mutationOptions({
      onSuccess: () => invalidateMoments(),
      onError: (err) => toast.error(err.message),
    }),
  );
  const bulkShiftMutation = useMutation(
    trpc.moment.bulkShiftTime.mutationOptions({
      onSuccess: () => invalidateMoments(),
      onError: (err) => toast.error(err.message),
    }),
  );
  const bulkFlagMutation = useMutation(
    trpc.moment.bulkFlagMetadata.mutationOptions({
      onSuccess: () => invalidateMoments(),
      onError: (err) => toast.error(err.message),
    }),
  );
  const [scanning, setScanning] = useState(false);

  const moments = useMemo(
    () => listQuery.data?.pages.flatMap((page) => page.moments) ?? [],
    [listQuery.data],
  );
  const missingMetaCount = listQuery.data?.pages[0]?.missingMetaCount ?? 0;
  const suspectMetaCount = listQuery.data?.pages[0]?.suspectMetaCount ?? 0;
  const needsReviewCount = listQuery.data?.pages[0]?.needsReviewCount ?? missingMetaCount;
  const quickCheckCount = listQuery.data?.pages[0]?.quickCheckCount ?? suspectMetaCount;
  const totalReviewAttentionCount =
    listQuery.data?.pages[0]?.totalAttentionCount ?? needsReviewCount;
  const unscannedMissingCount = listQuery.data?.pages[0]?.unscannedMissingCount ?? 0;
  const locatedCount = useMemo(
    () => moments.filter((m) => m.lat !== null && m.lng !== null).length,
    [moments],
  );

  useThumbnailBackfill({
    moments,
    enabled: view === "story" || view === "grid" || view === "needsReview",
    onBackfilled: handleThumbBackfilled,
  });

  const anomalies = useMemo(() => reviewQuery.data?.anomalies ?? [], [reviewQuery.data?.anomalies]);
  const anomalyGroups = useMemo(() => groupMetadataAnomalies(anomalies), [anomalies]);
  const inspectedAnomalyGroup = useMemo(
    () =>
      inspectAnomalyGroupKey
        ? (anomalyGroups.find((g) => g.key === inspectAnomalyGroupKey) ?? null)
        : null,
    [anomalyGroups, inspectAnomalyGroupKey],
  );
  const defaultAnomaliesCollapsed =
    reviewFilter === "needsReview" &&
    (anomalyGroups.length > 2 || anomalies.length > 5) &&
    missingMetaCount > 0;
  const anomaliesExpanded =
    reviewFilter === "suspect" ? true : (anomaliesExpandedOverride ?? !defaultAnomaliesCollapsed);
  const suggestions = useMemo(
    () => reviewQuery.data?.suggestions ?? [],
    [reviewQuery.data?.suggestions],
  );
  const isSuggestionChecked = useCallback(
    (s: (typeof suggestions)[number]) => {
      if (s.momentId in suggestionSelection) return Boolean(suggestionSelection[s.momentId]);
      // 장거리 공존 증거 없는 파트너 추천은 기본 체크 해제
      return s.coLocationVerified;
    },
    [suggestionSelection],
  );
  const selectedSuggestions = useMemo(
    () => suggestions.filter(isSuggestionChecked),
    [suggestions, isSuggestionChecked],
  );

  function syncWindowLabel(minutes: LocationSyncWindowMinutes) {
    if (minutes === 30) return t("syncWindow30");
    if (minutes === 180) return t("syncWindow180");
    return t("syncWindow60");
  }

  function toggleSuggestion(momentId: string, currentChecked: boolean) {
    setSuggestionSelection((prev) => ({ ...prev, [momentId]: !currentChecked }));
  }

  function toggleMomentSelection(id: string, shiftKey = false) {
    if (shiftKey && lastSelectedIdRef.current && lastSelectedIdRef.current !== id) {
      const startIdx = moments.findIndex((m) => m.id === lastSelectedIdRef.current);
      const endIdx = moments.findIndex((m) => m.id === id);
      if (startIdx >= 0 && endIdx >= 0) {
        const [lo, hi] = startIdx < endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
        setSelectedMomentIds((prev) => {
          const next = new Set(prev);
          for (let i = lo; i <= hi; i++) {
            next.add(moments[i]!.id);
          }
          return next;
        });
        lastSelectedIdRef.current = id;
        return;
      }
    }
    setSelectedMomentIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    lastSelectedIdRef.current = id;
  }

  function toggleChapterSelection(ids: string[]) {
    if (ids.length === 0) return;
    setSelectedMomentIds((prev) => {
      const next = new Set(prev);
      const allSelected = ids.every((id) => next.has(id));
      for (const id of ids) {
        if (allSelected) next.delete(id);
        else next.add(id);
      }
      return next;
    });
    lastSelectedIdRef.current = ids[ids.length - 1] ?? null;
  }

  function toggleSelectAllLoaded() {
    if (moments.length === 0) return;
    setSelectedMomentIds((prev) => {
      const allSelected = moments.every((m) => prev.has(m.id));
      if (allSelected) return new Set();
      return new Set(moments.map((m) => m.id));
    });
  }

  function clearBulkSelection() {
    setSelectMode(false);
    setSelectedMomentIds(new Set());
    lastSelectedIdRef.current = null;
  }

  async function handleQuickFixAnomaly(anomaly: ReviewAnomalyItem) {
    const tzOffset = anomaly.items.find(
      (i) => i.suggestedOffsetHours != null,
    )?.suggestedOffsetHours;
    if (tzOffset == null) return;
    await bulkShiftMutation.mutateAsync({
      ids: [anomaly.momentId],
      offsetMinutes: tzOffset * 60,
    });
    toast(t("anomalyFixedToast"));
  }

  async function handleFixAnomalyGroup(group: AnomalyGroup<ReviewAnomalyItem>) {
    if (group.suggestedOffsetHours == null) return;
    const offsetMinutes = group.suggestedOffsetHours * 60;
    const ids = group.items.filter((i) => i.momentTakenAt != null).map((i) => i.momentId);
    if (ids.length === 0) return;

    let updated = 0;
    for (const batch of chunkArray(ids, 100)) {
      const res = await bulkShiftMutation.mutateAsync({ ids: batch, offsetMinutes });
      updated += res.updated;
    }
    if (updated > 0) {
      toast(t("anomalyGroupFixedToast", { count: updated }), {
        action: {
          label: t("undoAction"),
          onClick: () => {
            void (async () => {
              let reverted = 0;
              for (const batch of chunkArray(ids, 100)) {
                const res = await bulkShiftMutation.mutateAsync({
                  ids: batch,
                  offsetMinutes: -offsetMinutes,
                });
                reverted += res.updated;
              }
              if (reverted > 0) {
                toast(t("anomalyGroupUndoneToast", { count: reverted }));
              }
            })();
          },
        },
      });
    }
  }

  async function handleVerifyAnomalyGroup(group: AnomalyGroup<ReviewAnomalyItem>) {
    const ids = group.items.map((i) => i.momentId);
    if (ids.length === 0) return;
    let updated = 0;
    for (const batch of chunkArray(ids, 100)) {
      const res = await verifyMutation.mutateAsync({ ids: batch });
      updated += res.updated;
    }
    if (updated > 0) {
      toast(t("bulkVerifiedToast", { count: updated }));
    }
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

  const needsDeepLinkFallback =
    Boolean(initialMomentId) &&
    initialView !== "map" &&
    !dismissedInitialMoment &&
    !listQuery.isPending &&
    !moments.some((m) => m.id === initialMomentId);

  const deepLinkMomentQuery = useQuery({
    ...trpc.moment.byId.queryOptions({ id: initialMomentId ?? "" }),
    enabled: needsDeepLinkFallback,
  });

  const initialLightboxState = useMemo(() => {
    if (!initialMomentId || initialView === "map" || dismissedInitialMoment) return null;
    const idx = moments.findIndex((m) => m.id === initialMomentId);
    if (idx >= 0) return { items: moments, index: idx };
    if (deepLinkMomentQuery.data) {
      return { items: [deepLinkMomentQuery.data], index: 0 };
    }
    return null;
  }, [initialMomentId, initialView, dismissedInitialMoment, moments, deepLinkMomentQuery.data]);

  const activeLightboxState = lightboxState ?? initialLightboxState;

  const lightboxItems = useMemo<LightboxItem[]>(() => {
    if (!activeLightboxState) return [];
    return activeLightboxState.items.map((m) => ({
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
  }, [activeLightboxState, currentUserId, tc, partnerName]);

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
          {moments.length > 0 && view !== "needsReview" && (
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
      {view === "needsReview" ? (
        <div className="mb-3 flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => {
                clearBulkSelection();
                setView("story");
              }}
              className="text-muted-foreground -ml-2"
            >
              <ChevronLeft className="size-4" />
              {t("backToGallery")}
            </Button>
            <div className="flex items-center gap-1">
              {selectMode && moments.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => {
                    triggerLightHaptic();
                    toggleSelectAllLoaded();
                  }}
                >
                  {moments.every((m) => selectedMomentIds.has(m.id))
                    ? t("deselectAllLoaded")
                    : t("selectAllLoaded")}
                </Button>
              )}
              <Button
                type="button"
                variant={selectMode ? "secondary" : "ghost"}
                size="xs"
                onClick={() => {
                  triggerLightHaptic();
                  if (selectMode) clearBulkSelection();
                  else setSelectMode(true);
                }}
              >
                <CheckSquare className="size-3.5" />
                {selectMode ? t("bulkDoneSelect") : t("bulkSelectBtn")}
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
          </div>

          <div
            role="tablist"
            aria-label={t("reviewFilterLabel")}
            className="bg-muted inline-flex self-start rounded-full p-1 ring-1 ring-black/6 ring-inset dark:ring-white/10"
          >
            {(
              [
                {
                  id: "needsReview" as const,
                  label: t("reviewTabAllLabel"),
                  count: totalReviewAttentionCount,
                },
                {
                  id: "suspect" as const,
                  label: t("reviewTabQuickCheckLabel"),
                  count: quickCheckCount,
                },
                {
                  id: "missingMeta" as const,
                  label: t("reviewTabMissingLabel"),
                  count: missingMetaCount,
                },
              ] as const
            ).map((tab) => {
              const active = reviewFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    triggerLightHaptic();
                    setReviewFilter(tab.id);
                  }}
                  className={cn(
                    "relative touch-manipulation rounded-full px-3 py-1 text-xs font-medium transition-colors active:scale-[0.97]",
                    active ? "text-primary-foreground font-semibold" : "text-muted-foreground",
                  )}
                >
                  {active && (
                    <motion.span
                      layoutId={reduced ? undefined : "review-filter-pill"}
                      transition={SPRING_SNAPPY}
                      className="bg-primary absolute inset-0 rounded-full"
                    />
                  )}
                  <span className="relative z-10 inline-flex items-center gap-1 tabular-nums">
                    <span>{tab.label}</span>
                    <RollingNumber value={tab.count} className="opacity-85" />
                  </span>
                </button>
              );
            })}
          </div>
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
              onClick={() => {
                clearBulkSelection();
                setView("map");
              }}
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
            <div className="flex items-center gap-1">
              {selectMode && moments.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => {
                    triggerLightHaptic();
                    toggleSelectAllLoaded();
                  }}
                >
                  {moments.every((m) => selectedMomentIds.has(m.id))
                    ? t("deselectAllLoaded")
                    : t("selectAllLoaded")}
                </Button>
              )}
              <Button
                type="button"
                variant={selectMode ? "secondary" : "ghost"}
                size="xs"
                onClick={() => {
                  triggerLightHaptic();
                  if (selectMode) clearBulkSelection();
                  else setSelectMode(true);
                }}
              >
                <CheckSquare className="size-3.5" />
                {selectMode ? t("bulkDoneSelect") : t("bulkSelectBtn")}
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
          )}
        </div>
      )}

      {/* 조건부 조용한 1줄 정리 배너 */}
      {totalReviewAttentionCount > 0 && view !== "needsReview" && view !== "map" && (
        <button
          type="button"
          onClick={() => setView("needsReview")}
          className="bg-muted/70 hover:bg-muted duration-fast ease-standard mb-4 flex w-full touch-manipulation items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 text-left text-xs transition-colors active:scale-[0.99]"
        >
          <span className="text-foreground flex min-w-0 items-center gap-2 font-medium">
            <AlertCircle className="text-dusk-ink size-4 shrink-0" />
            <span className="truncate">
              {t("needsReviewBannerPrefix")}
              <RollingNumber value={totalReviewAttentionCount} className="font-semibold" />
              {t("needsReviewBannerSuffix")}
            </span>
          </span>
          <ChevronRight className="text-muted-foreground size-4 shrink-0" />
        </button>
      )}

      {view === "needsReview" && unscannedMissingCount > 0 && (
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

      {view === "needsReview" && missingMetaCount > 0 && (
        <p className="text-muted-foreground mb-3 text-xs leading-relaxed">{t("mobileGpsHint")}</p>
      )}

      {view === "needsReview" && reviewFilter !== "missingMeta" && anomalyGroups.length > 0 && (
        <div className="border-border bg-muted/50 mb-3 flex flex-col gap-2 rounded-2xl border p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <Sparkles className="text-dusk-ink size-4 shrink-0" />
              <span className="text-foreground truncate text-xs font-semibold tabular-nums">
                {reviewFilter === "needsReview"
                  ? t("anomalySummaryBar", {
                      groups: anomalyGroups.length,
                      items: anomalies.length,
                    })
                  : t("anomalySectionTitle")}
              </span>
            </div>
            {reviewFilter === "needsReview" && (
              <button
                type="button"
                aria-expanded={anomaliesExpanded}
                onClick={() => {
                  triggerLightHaptic();
                  setAnomaliesExpandedOverride((prev) => !(prev ?? !defaultAnomaliesCollapsed));
                }}
                className="text-muted-foreground hover:text-foreground inline-flex shrink-0 touch-manipulation items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors active:scale-[0.97]"
              >
                <span>{anomaliesExpanded ? t("anomalyCollapse") : t("anomalyExpand")}</span>
                {anomaliesExpanded ? (
                  <ChevronUp className="size-3.5" />
                ) : (
                  <ChevronDown className="size-3.5" />
                )}
              </button>
            )}
          </div>

          <AnimatePresence initial={false}>
            {anomaliesExpanded && (
              <motion.div
                key="anomaly-group-list"
                initial={reduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={reduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
                transition={SPRING_SNAPPY}
                className="overflow-hidden"
              >
                <div
                  className={cn(
                    "flex flex-col gap-1.5",
                    reviewFilter === "needsReview" &&
                      "chat-scrollbar max-h-64 overflow-y-auto pr-1",
                  )}
                >
                  {(reviewFilter === "needsReview" ? anomalyGroups.slice(0, 3) : anomalyGroups).map(
                    (group) => (
                      <AnomalyGroupStackCard
                        key={group.key}
                        group={group}
                        applying={bulkShiftMutation.isPending || verifyMutation.isPending}
                        onFixAll={(g) => void handleFixAnomalyGroup(g)}
                        onReviewGroup={(g) => setInspectAnomalyGroupKey(g.key)}
                        onVerifyAll={(g) => void handleVerifyAnomalyGroup(g)}
                      />
                    ),
                  )}
                </div>

                {reviewFilter === "needsReview" && anomalyGroups.length > 3 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="text-muted-foreground hover:text-foreground mt-1.5 w-full touch-manipulation active:scale-[0.97]"
                    onClick={() => {
                      triggerLightHaptic();
                      setReviewFilter("suspect");
                    }}
                  >
                    {t("anomalyViewAllInTab", { count: anomalyGroups.length })}
                  </Button>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}

      {view === "needsReview" &&
        needsReviewCount > 0 &&
        (reviewQuery.data?.hasAnyLocatedMoments || suggestions.length > 0) && (
          <div className="border-border bg-muted/50 mb-3 flex flex-col gap-2.5 rounded-2xl border p-3">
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
                      setSuggestionSelection({});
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
                      const next: Record<string, boolean> = {};
                      const selectAll = selectedSuggestions.length < suggestions.length;
                      for (const s of suggestions) next[s.momentId] = selectAll;
                      setSuggestionSelection(next);
                    }}
                  >
                    {selectedSuggestions.length === suggestions.length
                      ? t("syncDeselectAll")
                      : t("syncSelectAll")}
                  </button>
                </div>

                <div className="chat-scrollbar flex max-h-72 flex-col gap-1.5 overflow-y-auto pr-1">
                  {suggestions.map((s) => {
                    const checked = isSuggestionChecked(s);
                    return (
                      <SuggestionReviewCard
                        key={s.momentId}
                        suggestion={s}
                        checked={checked}
                        selectedDateIndex={selectedDateIdxByMoment[s.momentId] ?? 0}
                        partnerName={partnerName}
                        timeZone={userTimeZone}
                        onToggle={() => toggleSuggestion(s.momentId, checked)}
                        onSelectDateCandidate={(idx) =>
                          setSelectedDateIdxByMoment((prev) => ({ ...prev, [s.momentId]: idx }))
                        }
                      />
                    );
                  })}
                </div>

                <Button
                  type="button"
                  size="sm"
                  disabled={selectedSuggestions.length === 0 || applySuggestionsMutation.isPending}
                  onClick={async () => {
                    const batches = chunkArray(
                      selectedSuggestions.map((s) => {
                        const dateIdx = selectedDateIdxByMoment[s.momentId] ?? 0;
                        const chosenDate =
                          s.dateCandidates?.[dateIdx]?.takenAt ?? s.suggestedTakenAt ?? null;
                        return {
                          momentId: s.momentId,
                          anchorId: s.anchorId,
                          suggestedTakenAt: chosenDate,
                          suggestedTakenAtPrecision: s.suggestedTakenAtPrecision ?? undefined,
                          suggestedLat: s.suggestedLat,
                          suggestedLng: s.suggestedLng,
                          suggestedPlaceName: s.suggestedPlaceName,
                          source:
                            s.reasonCode === "visual_match_cluster"
                              ? ("inferred" as const)
                              : ("synced" as const),
                          allowOverwrite: s.isOverwrite,
                        };
                      }),
                      100,
                    );
                    let totalApplied = 0;
                    for (const items of batches) {
                      const res = await applySuggestionsMutation.mutateAsync({ items });
                      totalApplied += res.applied;
                    }
                    if (totalApplied > 0) {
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
            {needsReviewCount > 0 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setView("needsReview")}
              >
                <MapPin className="size-4" />
                {t("fillMissingCta", { count: needsReviewCount })}
              </Button>
            )}
          </div>
        ) : (
          <MomentMap
            points={mapQuery.data ?? []}
            focusMomentId={focusMomentId}
            autoRewindMomentId={initialRewindMomentId ?? null}
            modalOpen={lightboxState !== null || editing !== null || sharingMoment !== null}
            onFocusHandled={() => setFocusMomentId(null)}
            onOpenMoment={openMapLightbox}
            onEditMoment={handleEditMoment}
          />
        )
      ) : listQuery.isPending ? (
        <EditorialSkeleton />
      ) : moments.length === 0 ? (
        view === "needsReview" && anomalies.length > 0 ? null : (
          <EmptyRow>{view === "needsReview" ? t("missingEmpty") : t("empty")}</EmptyRow>
        )
      ) : (
        <div className="flex flex-col gap-5">
          {view === "story" ? (
            <StoryChapterList
              chapters={chapters}
              currentUserId={currentUserId}
              meLabel={tc("me")}
              partnerName={partnerName}
              selectable={selectMode}
              selectedIds={selectedMomentIds}
              onToggleSelect={toggleMomentSelection}
              onToggleChapterSelect={toggleChapterSelection}
              onOpen={openGalleryLightbox}
            />
          ) : view === "grid" ? (
            <CompactPhotoGrid
              moments={moments}
              selectable={selectMode}
              selectedIds={selectedMomentIds}
              onToggleSelect={toggleMomentSelection}
              onOpen={openGalleryLightbox}
            />
          ) : (
            <MissingMetaGrid
              moments={moments}
              currentUserId={currentUserId}
              selectable={selectMode}
              selectedIds={selectedMomentIds}
              onToggleSelect={toggleMomentSelection}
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

      {selectMode && view !== "map" && (
        <BulkMetaActionBar
          selectedCount={selectedMomentIds.size}
          firstPreviewMoment={
            moments.find((m) => selectedMomentIds.has(m.id) && m.takenAt !== null) ?? null
          }
          timeZone={userTimeZone}
          initialCenter={me}
          pending={
            bulkUpdateMutation.isPending ||
            bulkShiftMutation.isPending ||
            bulkFlagMutation.isPending ||
            verifyMutation.isPending
          }
          onClearSelection={clearBulkSelection}
          onBulkUpdateDate={async ({ takenAt, takenAtPrecision }) => {
            const batches = chunkArray([...selectedMomentIds], 100);
            let updated = 0;
            for (const ids of batches) {
              const res = await bulkUpdateMutation.mutateAsync({
                ids,
                takenAt,
                takenAtPrecision,
              });
              updated += res.updated;
            }
            toast(t("bulkUpdatedToast", { count: updated }));
            clearBulkSelection();
          }}
          onBulkClearDate={async () => {
            const batches = chunkArray([...selectedMomentIds], 100);
            let updated = 0;
            for (const ids of batches) {
              const res = await bulkUpdateMutation.mutateAsync({
                ids,
                takenAt: null,
              });
              updated += res.updated;
            }
            toast(t("bulkClearedDateToast", { count: updated }));
            clearBulkSelection();
          }}
          onBulkUpdatePlace={async ({ lat, lng, placeName }) => {
            const batches = chunkArray([...selectedMomentIds], 100);
            let updated = 0;
            for (const ids of batches) {
              const res = await bulkUpdateMutation.mutateAsync({
                ids,
                lat,
                lng,
                placeName,
              });
              updated += res.updated;
            }
            toast(t("bulkUpdatedToast", { count: updated }));
            clearBulkSelection();
          }}
          onBulkShiftTime={async (offsetMinutes) => {
            const batches = chunkArray([...selectedMomentIds], 100);
            let updated = 0;
            for (const ids of batches) {
              const res = await bulkShiftMutation.mutateAsync({ ids, offsetMinutes });
              updated += res.updated;
            }
            toast(t("bulkShiftedToast", { count: updated }));
            clearBulkSelection();
          }}
          onBulkFlagMetadata={async (fields) => {
            const batches = chunkArray([...selectedMomentIds], 100);
            let updated = 0;
            for (const ids of batches) {
              const res = await bulkFlagMutation.mutateAsync({ ids, fields });
              updated += res.updated;
            }
            toast(t("bulkFlaggedToast", { count: updated }));
            clearBulkSelection();
          }}
          onBulkVerify={async () => {
            const batches = chunkArray([...selectedMomentIds], 100);
            let updated = 0;
            for (const ids of batches) {
              const res = await verifyMutation.mutateAsync({ ids });
              updated += res.updated;
            }
            toast(t("bulkVerifiedToast", { count: updated }));
            clearBulkSelection();
          }}
        />
      )}

      <MediaLightbox
        items={lightboxItems}
        index={activeLightboxState?.index ?? null}
        timeZone={userTimeZone}
        onIndexChange={(nextIndex) =>
          setLightboxState((prev) => ({
            items: prev?.items ?? activeLightboxState?.items ?? moments,
            index: nextIndex,
          }))
        }
        onClose={() => {
          setLightboxState(null);
          setDismissedInitialMoment(true);
        }}
        onEdit={(item) => {
          const found = activeLightboxState?.items.find((m) => m.id === item.id) ?? null;
          if (found) {
            setLightboxState(null);
            setDismissedInitialMoment(true);
            setEditing(found);
          }
        }}
        onDelete={(item) => deleteMutation.mutate({ id: item.id })}
        onFlag={(item, fields) => {
          flagMutation.mutate({ id: item.id, fields });
        }}
        onShareToChat={(item) => {
          const found = activeLightboxState?.items.find((m) => m.id === item.id) ?? null;
          if (found) {
            setLightboxState(null);
            setDismissedInitialMoment(true);
            setSharingMoment(found);
          }
        }}
        onShowOnMap={(item) => {
          if (item.lat == null || item.lng == null) return;
          setLightboxState(null);
          setDismissedInitialMoment(true);
          setFocusMomentId(item.id);
          setView("map");
        }}
      />

      <Drawer
        open={inspectedAnomalyGroup !== null}
        onOpenChange={(open) => !open && setInspectAnomalyGroupKey(null)}
      >
        <DrawerContent>
          <div className="overflow-y-auto">
            <DrawerHeader className="pb-3">
              <DrawerTitle>{t("anomalySectionTitle")}</DrawerTitle>
            </DrawerHeader>
            {inspectedAnomalyGroup && (
              <div className="chat-scrollbar flex max-h-[60dvh] flex-col gap-1.5 overflow-y-auto px-4 pb-6">
                <AnimatePresence initial={false}>
                  {inspectedAnomalyGroup.items.map((anom) => (
                    <AnomalyReviewCard
                      key={anom.momentId}
                      anomaly={anom}
                      timeZone={userTimeZone}
                      applying={bulkShiftMutation.isPending}
                      onApplyFix={(a) => void handleQuickFixAnomaly(a)}
                      onEdit={(id) => {
                        const found = moments.find((m) => m.id === id) ?? anom.moment;
                        setInspectAnomalyGroupKey(null);
                        if (found) setEditing(found);
                      }}
                      onVerify={(id) => void verifyMutation.mutateAsync({ ids: [id] })}
                    />
                  ))}
                </AnimatePresence>
              </div>
            )}
          </div>
        </DrawerContent>
      </Drawer>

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

      <ChatShareSheet
        target={sharingMoment ? { kind: "moment", moment: sharingMoment } : null}
        timeZone={userTimeZone}
        onClose={() => setSharingMoment(null)}
      />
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
  const fmt = useFormat();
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
  const flagMutation = useMutation(
    trpc.moment.flagMetadata.mutationOptions({
      onSuccess: () => {
        onSaved();
        toast(t("flaggedMovedToast"));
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
      <div className="bg-muted/60 flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs">
        <span className="text-muted-foreground inline-flex items-center gap-1.5 font-medium">
          <Flag className="size-3.5" />
          {t("flagStripLabel")}
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={flagMutation.isPending}
            onClick={() => {
              triggerLightHaptic();
              flagMutation.mutate({ id: moment.id, fields: ["takenAt"] });
            }}
            className="bg-background hover:bg-muted touch-manipulation rounded-full px-2.5 py-1 font-medium ring-1 ring-black/8 active:scale-[0.97] dark:ring-white/12"
          >
            {t("flagDateBtn")}
          </button>
          <button
            type="button"
            disabled={flagMutation.isPending}
            onClick={() => {
              triggerLightHaptic();
              flagMutation.mutate({ id: moment.id, fields: ["location"] });
            }}
            className="bg-background hover:bg-muted touch-manipulation rounded-full px-2.5 py-1 font-medium ring-1 ring-black/8 active:scale-[0.97] dark:ring-white/12"
          >
            {t("flagLocationBtn")}
          </button>
          <button
            type="button"
            disabled={flagMutation.isPending}
            onClick={() => {
              triggerLightHaptic();
              flagMutation.mutate({ id: moment.id, fields: ["takenAt", "location"] });
            }}
            className="bg-background hover:bg-muted touch-manipulation rounded-full px-2.5 py-1 font-medium ring-1 ring-black/8 active:scale-[0.97] dark:ring-white/12"
          >
            {t("flagBothBtn")}
          </button>
        </div>
      </div>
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

      {(() => {
        if (!suggestion) return null;
        const vis = getEditSuggestionVisibility(suggestion, {
          hasPoint: Boolean(point),
          hasTakenDate: Boolean(takenDate),
          metaStatus: moment.metaStatus,
        });
        if (!vis.visible) return null;

        const desc = getSuggestionDiffDescriptor(suggestion);
        const diffLabel =
          desc.kind === "sameMinute"
            ? t("syncDiffSameMinute")
            : desc.kind === "minutes"
              ? t("syncDiffMinutes", { minutes: desc.minutes })
              : desc.kind === "visualMatch"
                ? t("reasonVisualMatch")
                : desc.kind === "sameDay"
                  ? t("editSuggestionReasonSameDay")
                  : desc.kind === "visitSession"
                    ? t("editSuggestionReasonVisitSession")
                    : desc.kind === "pingInterpolated"
                      ? t("reasonPingInterpolated")
                      : t("editSuggestionReasonTzOffset");

        const sourceLabel = suggestion.isFromPartner ? t("syncFromPartnerShort") : t("syncFromMe");
        const titleKey =
          vis.canSuggestLocation && vis.canSuggestDate
            ? "syncEditChipTitleBoth"
            : vis.canSuggestDate
              ? "syncEditChipTitleDate"
              : "syncEditChipTitle";
        const applyKey =
          vis.canSuggestLocation && vis.canSuggestDate
            ? "syncEditApplyBoth"
            : vis.canSuggestDate
              ? "syncEditApplyDate"
              : "syncEditApply";

        const placePreview = vis.canSuggestLocation
          ? suggestion.suggestedPlaceName?.trim() ||
            `${suggestion.suggestedLat!.toFixed(4)}, ${suggestion.suggestedLng!.toFixed(4)}`
          : null;
        const datePrec = suggestion.suggestedTakenAtPrecision ?? "exact";
        const datePreview =
          vis.canSuggestDate && suggestion.suggestedTakenAt
            ? (() => {
                const day = fmt.ymd(momentYmd(suggestion.suggestedTakenAt, datePrec, timeZone), {
                  year: true,
                });
                return datePrec === "dateOnly"
                  ? day
                  : `${day} ${fmt.time(new Date(suggestion.suggestedTakenAt), timeZone)}`;
              })()
            : null;
        const previewLine = [placePreview, datePreview].filter(Boolean).join(" · ");

        return (
          <div className="bg-muted/60 border-border flex flex-col items-start gap-2 rounded-lg border p-3 text-xs">
            <p className="text-foreground font-medium">
              {t(titleKey, { source: sourceLabel, diff: diffLabel })}
            </p>
            {previewLine && <p className="text-muted-foreground tabular-nums">{previewLine}</p>}
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => {
                if (vis.canSuggestLocation) {
                  setPoint({ lat: suggestion.suggestedLat!, lng: suggestion.suggestedLng! });
                  if (
                    suggestion.suggestedPlaceName?.trim() &&
                    (!placeName.trim() || moment.metaStatus === "suspect")
                  ) {
                    setPlaceName(suggestion.suggestedPlaceName.trim());
                  }
                }
                if (vis.canSuggestDate && suggestion.suggestedTakenAt) {
                  setTakenDate(
                    momentDateInputValue(suggestion.suggestedTakenAt, datePrec, timeZone),
                  );
                  setTakenTime(
                    momentTimeInputValue(suggestion.suggestedTakenAt, datePrec, timeZone),
                  );
                }
              }}
            >
              {vis.canSuggestLocation ? (
                <MapPin className="size-3.5" />
              ) : (
                <Calendar className="size-3.5" />
              )}
              {t(applyKey)}
            </Button>
          </div>
        );
      })()}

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
