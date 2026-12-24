"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Image from "next/image";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { TRPCClientError } from "@trpc/client";
import type { inferRouterOutputs } from "@trpc/server";
import {
  AlertCircle,
  ArrowRight,
  ArrowUpDown,
  Calendar,
  Check,
  Film,
  ImagePlus,
  Loader2,
  Map as MapIcon,
  MapPin,
  Pencil,
  Play,
  RotateCcw,
  ScanSearch,
  Trash2,
  X,
} from "lucide-react";
import { cn } from "cn";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import type { LatLngPoint } from "@/components/location-picker-map";
import { MediaLightbox, type LightboxItem } from "@/components/media-lightbox";
import { Button } from "@/components/ui/button";
import { DateField, localTodayValue } from "@/components/ui/date-field";
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from "@/components/ui/drawer";
import { Input } from "@/components/ui/input";
import { useFormat } from "@/i18n/use-format";
import { dateOnly } from "@/lib/datetime";
import { extractMediaMetadata } from "@/lib/media-metadata";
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
  type VideoType,
} from "@/lib/upload-limits";
import type { AppRouter } from "@/server/trpc/routers/_app";
import { useTRPC, useTRPCClient } from "@/trpc/client";
import { useLocationSharing } from "./location-context";
import { EmptyRow, LoadingRow, LoadMore, Section } from "./memories/section";
import { usePartnerName, useSpace } from "./space-context";
import { UpgradeHint } from "./upgrade-hint";

const LocationPickerMap = dynamic(
  () => import("@/components/location-picker-map").then((m) => m.LocationPickerMap),
  { ssr: false },
);
const MomentMap = dynamic(() => import("./moment-map").then((m) => m.MomentMap), { ssr: false });

type Moment = inferRouterOutputs<AppRouter>["moment"]["list"]["moments"][number];
type MapMomentPoint = inferRouterOutputs<AppRouter>["moment"]["mapPoints"][number];
type EditableMoment = MapMomentPoint;
type LocationSuggestionItem =
  inferRouterOutputs<AppRouter>["moment"]["locationSuggestions"]["suggestions"][number];
type ViewMode = "gallery" | "map" | "missingMeta";
type SortMode = "takenAt" | "createdAt";

function ymdToValue(stored: Date | string) {
  const { y, m, d } = dateOnly(stored);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function formatVideoDuration(sec: number) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/**
 * 원본 비율을 자연스럽게 유지하되 지나치게 길거나 납작한 비율은 [9/16, 16/9] 안으로 고정.
 * width/height가 없는 기존 데이터는 기본 1:1(또는 영상은 4:5)로 두고 로드 시 자연 비율을 반영한다.
 */
function clampedHeightRatio(m: Pick<Moment, "width" | "height" | "mediaKind">) {
  if (m.width && m.height && m.width > 0 && m.height > 0) {
    const hOverW = m.height / m.width;
    return Math.min(16 / 9, Math.max(9 / 16, hOverW));
  }
  return m.mediaKind === "video" ? 1.25 : 1;
}

/** 시간순을 해치지 않으면서 두 열의 높이를 균형 있게 채우는 2열 Masonry 분배. */
function splitIntoTwoColumns(items: Moment[]): [Moment[], Moment[]] {
  const left: Moment[] = [];
  const right: Moment[] = [];
  let leftH = 0;
  let rightH = 0;
  for (const item of items) {
    const h = clampedHeightRatio(item);
    if (leftH <= rightH) {
      left.push(item);
      leftH += h;
    } else {
      right.push(item);
      rightH += h;
    }
  }
  return [left, right];
}

export function MomentFeed() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { currentUserId } = useSpace();
  const partnerName = usePartnerName();
  const t = useTranslations("moments");
  const tc = useTranslations("common");
  const fmt = useFormat();

  const [view, setView] = useState<ViewMode>("gallery");
  const [sort, setSort] = useState<SortMode>("takenAt");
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
  const listQuery = useInfiniteQuery(
    trpc.moment.list.infiniteQueryOptions(
      { limit: 20, sort, filter },
      { getNextPageParam: (last) => last.nextCursor },
    ),
  );
  const mapQuery = useQuery({
    ...trpc.moment.mapPoints.queryOptions(),
    enabled: view === "map",
  });
  const suggestionsQuery = useQuery({
    ...trpc.moment.locationSuggestions.queryOptions({ windowMinutes: syncWindow }),
    enabled: view === "missingMeta" || editing !== null,
  });

  function invalidateMoments() {
    void queryClient.invalidateQueries(trpc.moment.pathFilter());
    void queryClient.invalidateQueries(trpc.billing.usage.queryFilter());
  }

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
  const suggestions = useMemo(
    () => suggestionsQuery.data?.suggestions ?? [],
    [suggestionsQuery.data?.suggestions],
  );
  const selectedSuggestions = useMemo(
    () => suggestions.filter((s) => !excludedSuggestionIds.has(s.momentId)),
    [suggestions, excludedSuggestionIds],
  );
  const editingSuggestion = useMemo(
    () => (editing ? (suggestions.find((s) => s.momentId === editing.id) ?? null) : null),
    [editing, suggestions],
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

  // 촬영일순일 때는 연·월별로 묶어 타임라인처럼 읽히게 한다.
  const groups = useMemo(() => {
    if (sort !== "takenAt") {
      return moments.length > 0
        ? [{ key: "all", label: null as string | null, items: moments }]
        : [];
    }
    const map = new Map<string, { key: string; label: string; items: Moment[] }>();
    for (const m of moments) {
      const ymd = dateOnly(m.takenAt ?? m.createdAt);
      const key = `${ymd.y}-${String(ymd.m).padStart(2, "0")}`;
      let group = map.get(key);
      if (!group) {
        group = { key, label: fmt.yearMonth(ymd.y, ymd.m), items: [] };
        map.set(key, group);
      }
      group.items.push(m);
    }
    return [...map.values()];
  }, [moments, sort, fmt]);

  const lightboxItems = useMemo<LightboxItem[]>(() => {
    if (!lightboxState) return [];
    return lightboxState.items.map((m) => ({
      id: m.id,
      url: m.mediaUrl,
      kind: m.mediaKind,
      caption: m.caption,
      uploaderLabel: m.uploaderId === currentUserId ? tc("me") : partnerName,
      takenAt: m.takenAt,
      createdAt: m.createdAt,
      placeName: m.placeName,
      lat: m.lat,
      lng: m.lng,
      canEdit: true,
      canDelete: m.uploaderId === currentUserId,
    }));
  }, [lightboxState, currentUserId, tc, partnerName]);

  function openGalleryLightbox(momentId: string) {
    const idx = moments.findIndex((m) => m.id === momentId);
    if (idx >= 0) setLightboxState({ items: moments, index: idx });
  }

  function openMapLightbox(momentId: string) {
    const pts = mapQuery.data ?? [];
    const idx = pts.findIndex((m) => m.id === momentId);
    if (idx >= 0) setLightboxState({ items: pts, index: idx });
  }

  return (
    <Section
      title={t("title")}
      addTitle={t("addTitle")}
      renderAdd={(close) => <MomentForm onDone={close} onCreated={invalidateMoments} />}
    >
      {/* 보기/필터 + 정렬 컨트롤 바 */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="tablist"
          aria-label={t("viewMode")}
        >
          <button
            type="button"
            role="tab"
            aria-selected={view === "gallery"}
            onClick={() => setView("gallery")}
            className={cn(
              "duration-fast ease-standard rounded-full px-3 py-1.5 text-xs font-medium transition-colors",
              view === "gallery"
                ? "bg-primary text-primary-foreground font-semibold"
                : "bg-muted text-muted-foreground hover:text-foreground",
            )}
          >
            {t("viewGallery")}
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
          <button
            type="button"
            role="tab"
            aria-selected={view === "missingMeta"}
            onClick={() => setView("missingMeta")}
            className={cn(
              "duration-fast ease-standard inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium transition-colors",
              view === "missingMeta"
                ? "bg-primary text-primary-foreground font-semibold"
                : "bg-muted text-muted-foreground hover:text-foreground",
            )}
          >
            <AlertCircle className="size-3.5" />
            {missingMetaCount > 0
              ? t("viewMissingCount", { count: missingMetaCount })
              : t("viewMissing")}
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
                          {s.momentKind === "video" ? (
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
                          {s.anchorKind === "video" ? (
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
                  onClick={() =>
                    applySuggestionsMutation.mutate({
                      items: selectedSuggestions.map((s) => ({
                        momentId: s.momentId,
                        anchorId: s.anchorId,
                      })),
                    })
                  }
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
          <LoadingRow />
        ) : (mapQuery.data?.length ?? 0) === 0 ? (
          <div className="bg-muted/60 flex flex-col items-start gap-2 rounded-lg p-4">
            <p className="text-muted-foreground text-sm">{t("mapEmpty")}</p>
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
          <MomentMap points={mapQuery.data ?? []} onOpenMoment={openMapLightbox} />
        )
      ) : listQuery.isPending ? (
        <LoadingRow />
      ) : moments.length === 0 ? (
        <EmptyRow>{view === "missingMeta" ? t("missingEmpty") : t("empty")}</EmptyRow>
      ) : (
        <div className="flex flex-col gap-5">
          {groups.map((group) => {
            const [leftCol, rightCol] = splitIntoTwoColumns(group.items);
            return (
              <div key={group.key} className="flex flex-col gap-2">
                {group.label && (
                  <h3 className="text-muted-foreground text-xs font-semibold tracking-wide">
                    {group.label}
                  </h3>
                )}
                <div className="grid grid-cols-2 items-start gap-2">
                  <div className="flex flex-col gap-2">
                    {leftCol.map((m) => (
                      <MomentTile
                        key={m.id}
                        moment={m}
                        mine={m.uploaderId === currentUserId}
                        highlightMissing={view === "missingMeta"}
                        onOpen={() => openGalleryLightbox(m.id)}
                        onEdit={() => setEditing(m)}
                        onDelete={(id) => deleteMutation.mutate({ id })}
                      />
                    ))}
                  </div>
                  <div className="flex flex-col gap-2">
                    {rightCol.map((m) => (
                      <MomentTile
                        key={m.id}
                        moment={m}
                        mine={m.uploaderId === currentUserId}
                        highlightMissing={view === "missingMeta"}
                        onOpen={() => openGalleryLightbox(m.id)}
                        onEdit={() => setEditing(m)}
                        onDelete={(id) => deleteMutation.mutate({ id })}
                      />
                    ))}
                  </div>
                </div>
              </div>
            );
          })}
          <LoadMore
            hasMore={listQuery.hasNextPage}
            loading={listQuery.isFetchingNextPage}
            onLoad={() => void listQuery.fetchNextPage()}
          />
        </div>
      )}

      <MediaLightbox
        items={lightboxItems}
        index={lightboxState?.index ?? null}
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
                suggestion={editingSuggestion}
                partnerName={partnerName}
                onDone={() => setEditing(null)}
                onSaved={invalidateMoments}
              />
            )}
          </div>
        </DrawerContent>
      </Drawer>
    </Section>
  );
}

function MomentTile({
  moment,
  mine,
  highlightMissing,
  onOpen,
  onEdit,
  onDelete,
}: {
  moment: Moment;
  mine: boolean;
  highlightMissing: boolean;
  onOpen: () => void;
  onEdit: () => void;
  onDelete: (id: string) => void;
}) {
  const t = useTranslations("moments");
  const fmt = useFormat();
  // 기존에 width/height가 저장되지 않은 미디어는 브라우저 로드 시 자연 비율을 감지해 잘림을 줄인다.
  const [detectedRatio, setDetectedRatio] = useState<number | null>(null);
  const ratio = detectedRatio ?? clampedHeightRatio(moment);
  const missingDate = moment.takenAt === null;
  const missingLocation = moment.lat === null || moment.lng === null;
  const hasMissing = missingDate || missingLocation;

  return (
    <figure className="group bg-muted relative overflow-hidden rounded-lg after:pointer-events-none after:absolute after:inset-0 after:rounded-lg after:ring-1 after:ring-black/8 after:ring-inset dark:after:ring-white/10">
      <button
        type="button"
        onClick={onOpen}
        aria-label={moment.caption ?? t("viewOriginal")}
        className="relative block w-full overflow-hidden text-left"
        style={{ aspectRatio: `1 / ${ratio}` }}
      >
        {moment.mediaKind === "video" ? (
          <>
            <video
              src={moment.mediaUrl}
              aria-label={moment.caption ?? t("videoLabel")}
              muted
              playsInline
              preload="metadata"
              onLoadedMetadata={(e) => {
                if (moment.width && moment.height) return;
                const v = e.currentTarget;
                if (v.videoWidth > 0 && v.videoHeight > 0) {
                  setDetectedRatio(
                    Math.min(16 / 9, Math.max(9 / 16, v.videoHeight / v.videoWidth)),
                  );
                }
              }}
              className="pointer-events-none size-full bg-zinc-900 object-cover"
            />
            <span
              aria-hidden
              className="absolute inset-0 grid place-items-center bg-zinc-900/20 text-zinc-50"
            >
              <span className="grid size-10 place-items-center rounded-full bg-zinc-900/65">
                <Play className="ml-0.5 size-4 fill-current" />
              </span>
            </span>
            {moment.durationSec != null && moment.durationSec > 0 && (
              <span className="absolute right-2 bottom-2 rounded-md bg-zinc-900/70 px-1.5 py-0.5 text-[11px] font-medium text-zinc-50 tabular-nums">
                {formatVideoDuration(moment.durationSec)}
              </span>
            )}
          </>
        ) : (
          <Image
            src={moment.mediaUrl}
            alt={moment.caption ?? t("altDefault")}
            width={400}
            height={Math.round(400 * ratio)}
            unoptimized
            onLoad={(e) => {
              if (moment.width && moment.height) return;
              const img = e.currentTarget;
              if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                setDetectedRatio(
                  Math.min(16 / 9, Math.max(9 / 16, img.naturalHeight / img.naturalWidth)),
                );
              }
            }}
            className="size-full object-cover"
          />
        )}

        {(moment.caption || moment.placeName) && !highlightMissing && (
          <figcaption className="pointer-events-none absolute inset-x-0 bottom-0 bg-linear-to-t from-zinc-900/70 to-transparent px-2.5 pt-8 pb-2 text-xs text-zinc-50">
            {moment.caption && <p className="truncate font-medium">{moment.caption}</p>}
            {moment.placeName && (
              <p className="flex items-center gap-0.5 truncate text-[11px] text-zinc-200">
                <MapPin className="size-3 shrink-0" />
                {moment.placeName}
              </p>
            )}
          </figcaption>
        )}
      </button>

      {/* 메타데이터 누락 표시 (날짜 또는 위치 비어 있음) */}
      {hasMissing && (
        <button
          type="button"
          onClick={onEdit}
          aria-label={t("editMeta")}
          className="absolute top-1.5 left-1.5 inline-flex items-center gap-1 rounded-full bg-zinc-900/65 px-2 py-1 text-[11px] font-medium text-zinc-50"
        >
          {missingDate && <Calendar className="size-3" />}
          {missingLocation && <MapPin className="size-3" />}
          {highlightMissing && <span>{t("addInfo")}</span>}
        </button>
      )}

      {/* 호버/포커스 보조 버튼 */}
      <div className="duration-fast ease-standard absolute top-1.5 right-1.5 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="bg-background/85"
          aria-label={t("editMeta")}
          onClick={onEdit}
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
            onClick={() => onDelete(moment.id)}
          >
            <Trash2 className="size-3.5" />
          </Button>
        )}
      </div>

      {highlightMissing && (
        <div className="bg-background/95 flex items-center justify-between gap-2 px-2.5 py-2 text-xs">
          <span className="text-muted-foreground truncate">
            {moment.takenAt
              ? fmt.ymd(dateOnly(moment.takenAt), { year: true })
              : t("missingDateBadge")}
            {" · "}
            {moment.lat !== null
              ? (moment.placeName ?? t("hasLocation"))
              : t("missingLocationBadge")}
          </span>
          <Button type="button" variant="ghost" size="xs" onClick={onEdit}>
            {t("editShort")}
          </Button>
        </div>
      )}
    </figure>
  );
}

type MomentQueueStatus = "queued" | "duplicate" | "uploading" | "registering" | "done" | "error";

type MomentQueueItem = {
  id: string;
  file: File;
  kind: "image" | "video";
  contentType: ImageType | VideoType;
  previewUrl: string | null;
  fileHash: string | null;
  reusableFromChat: boolean;
  takenAt: Date | null;
  lat: number | null;
  lng: number | null;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  status: MomentQueueStatus;
  error?: string;
};

// presigned PUT 패턴 + 최대 30개 다중 선택 + 순차 SHA-256 중복 방지 + EXIF/MP4 자동 추출 폼.
function MomentForm({ onDone, onCreated }: { onDone: () => void; onCreated: () => void }) {
  const trpc = useTRPC();
  const trpcClient = useTRPCClient();
  const t = useTranslations("moments");
  const { me } = useLocationSharing();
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

  function trackPreviewUrl(file: File, kind: "image" | "video"): string | null {
    // 다중 선택 시 30개 <video> 디코더 부하를 막기 위해 이미지만 썸네일 URL을 만든다.
    if (kind === "video") return null;
    const url = URL.createObjectURL(file);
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

      // 모바일 메모리 피크를 단일 파일로 묶기 위해 SHA-256과 EXIF/MP4 추출을 순차 실행하고,
      // 썸네일 ObjectURL은 앞 MAX_MOMENT_PREVIEW_THUMBS(24)개까지만 생성한다.
      for (let i = 0; i < validEntries.length; i++) {
        const entry = validEntries[i]!;
        const fileHash = await computeFileSha256(entry.file);
        setPreparingProgress({ done: i + 1, total: validEntries.length });
        if (fileHash && existingHashes.has(fileHash)) {
          intraDupCount++;
          continue;
        }
        if (fileHash) existingHashes.add(fileHash);
        const meta = await extractMediaMetadata(entry.file);
        const slotIndex = items.length + prepared.length;
        const canPreview = slotIndex < MAX_MOMENT_PREVIEW_THUMBS;
        const previewUrl = !canPreview
          ? null
          : entry.kind === "image" || (items.length === 0 && validEntries.length === 1)
            ? (() => {
                const u = URL.createObjectURL(entry.file);
                objectUrlsRef.current.add(u);
                return u;
              })()
            : trackPreviewUrl(entry.file, entry.kind);
        prepared.push({
          id: `${Date.now()}-${i}-${entry.file.name}`,
          file: entry.file,
          kind: entry.kind,
          contentType: entry.contentType,
          previewUrl,
          fileHash,
          takenAt: meta.takenAt,
          lat: meta.lat,
          lng: meta.lng,
          width: meta.width,
          height: meta.height,
          durationSec: meta.durationSec,
        });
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

      // 단일 파일 선택 시 기존 폼 UX와 동일하게 EXIF 날짜·좌표를 입력 칸에 채워 준다.
      if (merged.length === 1) {
        const only = merged[0]!;
        if (only.takenAt) {
          setExactTakenAt(only.takenAt);
          setTakenDate(ymdToValue(only.takenAt));
        } else {
          setExactTakenAt(null);
          setTakenDate("");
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

    const fallbackTakenAt = takenDate
      ? exactTakenAt && ymdToValue(exactTakenAt) === takenDate
        ? exactTakenAt.toISOString()
        : `${takenDate}T12:00:00.000Z`
      : null;

    const releaseWakeLock = await acquireScreenWakeLock();
    try {
      const results = await runChunkedUploadQueue(targets, {
        chunkSize: MOMENT_BATCH_CHUNK_SIZE,
        concurrency: 3,
        onChunkStart: (chunkIdx, totalChunks) => {
          setActiveChunk({ current: chunkIdx + 1, total: totalChunks });
        },
        onChunkComplete: (
          _chunkIdx: number,
          totalChunks: number,
          chunkResults: ReadonlyArray<{ ok: boolean }>,
        ) => {
          if (totalChunks > 1 && chunkResults.some((r) => r.ok)) {
            onCreated();
          }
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
            return { shared: true as const, fileHash: item.fileHash };
          }
          const { uploadUrl, key } = await createUploadUrlMutation.mutateAsync({
            contentType: item.contentType,
            size: item.file.size,
            fileHash: item.fileHash ?? undefined,
          });
          await putToPresignedUrl(uploadUrl, item.file, item.file.type);
          return { shared: false as const, key, fileHash: item.fileHash };
        },
        register: async (item, uploaded) => {
          // 단일 파일일 때는 사용자가 바꾼 값을 우선하고, 다중 파일일 때는 파일 자체 EXIF를 우선 보존한다.
          const isSingle = items.length === 1;
          const resolvedTakenAt = isSingle
            ? fallbackTakenAt
            : (item.takenAt?.toISOString() ?? fallbackTakenAt);
          const resolvedLat = isSingle ? (point?.lat ?? null) : (item.lat ?? point?.lat ?? null);
          const resolvedLng = isSingle ? (point?.lng ?? null) : (item.lng ?? point?.lng ?? null);
          const metaPayload = {
            caption: caption.trim() || undefined,
            takenAt: resolvedTakenAt,
            lat: resolvedLat,
            lng: resolvedLng,
            placeName: placeName.trim() || null,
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
              {singleItem.kind === "video" && singleItem.previewUrl ? (
                <video
                  src={singleItem.previewUrl}
                  muted
                  playsInline
                  controls
                  className="max-h-56 w-auto object-contain"
                />
              ) : singleItem.previewUrl ? (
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
            <div className="flex flex-col gap-1">
              <DateField
                label={t("takenDateLabel")}
                value={takenDate}
                onChange={(next) => {
                  setTakenDate(next);
                  setExactTakenAt(null);
                }}
                alwaysShowYear
              />
              <button
                type="button"
                onClick={() => {
                  setTakenDate("");
                  setExactTakenAt(null);
                }}
                className="text-muted-foreground hover:text-foreground self-end text-xs"
              >
                {t("clearDate")}
              </button>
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
  suggestion,
  partnerName,
  onDone,
  onSaved,
}: {
  moment: EditableMoment;
  suggestion: LocationSuggestionItem | null;
  partnerName: string;
  onDone: () => void;
  onSaved: () => void;
}) {
  const trpc = useTRPC();
  const t = useTranslations("moments");
  const tm = useTranslations("memories");
  const { me } = useLocationSharing();

  const initialTakenDate = moment.takenAt ? ymdToValue(moment.takenAt) : "";
  const [caption, setCaption] = useState(moment.caption ?? "");
  const [takenDate, setTakenDate] = useState(initialTakenDate);
  const [placeName, setPlaceName] = useState(moment.placeName ?? "");
  const [point, setPoint] = useState<LatLngPoint | null>(
    moment.lat !== null && moment.lng !== null ? { lat: moment.lat, lng: moment.lng } : null,
  );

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
        // 날짜를 바꾸지 않았으면 원본 EXIF의 시·분·초(takenAt)를 그대로 보존한다.
        const resolvedTakenAt =
          takenDate === initialTakenDate
            ? moment.takenAt
              ? new Date(moment.takenAt).toISOString()
              : null
            : takenDate
              ? `${takenDate}T12:00:00.000Z`
              : null;
        updateMutation.mutate({
          id: moment.id,
          caption: caption.trim() || null,
          takenAt: resolvedTakenAt,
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
        <div className="flex flex-col gap-1">
          <DateField
            label={t("takenDateLabel")}
            value={takenDate}
            onChange={setTakenDate}
            alwaysShowYear
          />
          <button
            type="button"
            onClick={() => setTakenDate("")}
            className="text-muted-foreground hover:text-foreground inline-flex items-center gap-0.5 self-end text-xs"
          >
            <X className="size-3" />
            {t("clearDate")}
          </button>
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

      {suggestion && !point && (
        <div className="bg-muted/60 border-border flex flex-col items-start gap-2 rounded-lg border p-3 text-xs">
          <p className="text-foreground font-medium">
            {t("syncEditChipTitle", {
              source: suggestion.isFromPartner
                ? t("syncFromPartner", { name: partnerName })
                : t("syncFromMe"),
              diff:
                suggestion.diffMinutes <= 0
                  ? t("syncDiffSameMinute")
                  : t("syncDiffMinutes", { minutes: suggestion.diffMinutes }),
            })}
          </p>
          <p className="text-muted-foreground">
            {suggestion.placeName?.trim() ||
              `${suggestion.lat.toFixed(4)}, ${suggestion.lng.toFixed(4)}`}
          </p>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => {
              setPoint({ lat: suggestion.lat, lng: suggestion.lng });
              if (suggestion.placeName?.trim() && !placeName.trim()) {
                setPlaceName(suggestion.placeName.trim());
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
