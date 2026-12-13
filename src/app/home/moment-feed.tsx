"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Image from "next/image";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { TRPCClientError } from "@trpc/client";
import type { inferRouterOutputs } from "@trpc/server";
import {
  AlertCircle,
  ArrowUpDown,
  Calendar,
  ImagePlus,
  Loader2,
  Map as MapIcon,
  MapPin,
  Pencil,
  Play,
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
import { putToPresignedUrl, validateMediaFile } from "@/lib/upload-client";
import { IMAGE_TYPES, VIDEO_TYPES } from "@/lib/upload-limits";
import type { AppRouter } from "@/server/trpc/routers/_app";
import { useTRPC } from "@/trpc/client";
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
    items: Moment[];
    index: number;
  } | null>(null);
  const [editing, setEditing] = useState<Moment | null>(null);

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

  function invalidateMoments() {
    void queryClient.invalidateQueries(trpc.moment.pathFilter());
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
  const [scanning, setScanning] = useState(false);

  const moments = useMemo(
    () => listQuery.data?.pages.flatMap((page) => page.moments) ?? [],
    [listQuery.data],
  );
  const missingMetaCount = listQuery.data?.pages[0]?.missingMetaCount ?? 0;
  const unscannedMissingCount = listQuery.data?.pages[0]?.unscannedMissingCount ?? 0;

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

// presigned PUT 패턴 + 클라이언트 EXIF/MP4 메타데이터 자동 추출 2단계 폼.
function MomentForm({ onDone, onCreated }: { onDone: () => void; onCreated: () => void }) {
  const trpc = useTRPC();
  const t = useTranslations("moments");
  const { me } = useLocationSharing();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewKind, setPreviewKind] = useState<"image" | "video" | null>(null);
  const [caption, setCaption] = useState("");
  const [takenDate, setTakenDate] = useState<string>("");
  const [exactTakenAt, setExactTakenAt] = useState<Date | null>(null);
  const [placeName, setPlaceName] = useState("");
  const [point, setPoint] = useState<LatLngPoint | null>(null);
  const [showMapPicker, setShowMapPicker] = useState(false);
  const [dimensions, setDimensions] = useState<{
    width: number | null;
    height: number | null;
    durationSec: number | null;
  }>({ width: null, height: null, durationSec: null });
  const [metaHint, setMetaHint] = useState<"detected" | "partial" | "none" | null>(null);
  const [uploading, setUploading] = useState(false);

  const createUploadUrlMutation = useMutation(trpc.moment.createUploadUrl.mutationOptions());
  const createMutation = useMutation(trpc.moment.create.mutationOptions());

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    const checked = validateMediaFile(file);
    if (!checked.ok) {
      toast.error(
        checked.reason === "type"
          ? t("mediaTypes")
          : t(checked.kind === "video" ? "videoTooLarge" : "imageTooLarge", { mb: checked.maxMb }),
      );
      return;
    }

    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setSelectedFile(file);
    setPreviewUrl(URL.createObjectURL(file));
    setPreviewKind(checked.kind);

    const meta = await extractMediaMetadata(file);
    setDimensions({
      width: meta.width,
      height: meta.height,
      durationSec: meta.durationSec,
    });
    if (meta.takenAt) {
      setExactTakenAt(meta.takenAt);
      setTakenDate(ymdToValue(meta.takenAt));
    } else {
      setExactTakenAt(null);
      setTakenDate("");
    }
    if (meta.lat !== null && meta.lng !== null) {
      setPoint({ lat: meta.lat, lng: meta.lng });
    } else {
      setPoint(null);
    }

    if (meta.takenAt && meta.lat !== null) setMetaHint("detected");
    else if (meta.takenAt || meta.lat !== null) setMetaHint("partial");
    else setMetaHint("none");
  }

  async function handleUpload() {
    if (!selectedFile) return;
    const checked = validateMediaFile(selectedFile);
    if (!checked.ok) return;

    setUploading(true);
    try {
      const { uploadUrl, key } = await createUploadUrlMutation.mutateAsync({
        contentType: checked.contentType,
        size: selectedFile.size,
      });
      await putToPresignedUrl(uploadUrl, selectedFile, selectedFile.type);

      // EXIF에서 읽은 정확한 시각이 있고 날짜를 바꾸지 않았다면 그 시각을 유지,
      // 직접 고른 날짜면 시간대 경계 밀림 방지를 위해 UTC 정오로 저장한다.
      const resolvedTakenAt = takenDate
        ? exactTakenAt && ymdToValue(exactTakenAt) === takenDate
          ? exactTakenAt.toISOString()
          : `${takenDate}T12:00:00.000Z`
        : null;

      await createMutation.mutateAsync({
        key,
        caption: caption.trim() || undefined,
        takenAt: resolvedTakenAt,
        lat: point?.lat ?? null,
        lng: point?.lng ?? null,
        placeName: placeName.trim() || null,
        width: dimensions.width,
        height: dimensions.height,
        durationSec: dimensions.durationSec,
      });
      onCreated();
      onDone();
    } catch (err) {
      toast.error(err instanceof TRPCClientError ? err.message : t("uploadFailed"));
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <UpgradeHint usageKey="moments" />
      <input
        ref={fileInputRef}
        type="file"
        accept={[...IMAGE_TYPES, ...VIDEO_TYPES].join(",")}
        className="hidden"
        onChange={(e) => void handleFileSelect(e)}
      />

      {!selectedFile ? (
        <Button
          type="button"
          size="lg"
          disabled={uploading}
          onClick={() => fileInputRef.current?.click()}
        >
          <ImagePlus className="size-5" /> {t("choose")}
        </Button>
      ) : (
        <>
          {previewUrl && (
            <div className="bg-muted relative flex max-h-56 justify-center overflow-hidden rounded-lg">
              {previewKind === "video" ? (
                <video
                  src={previewUrl}
                  muted
                  playsInline
                  controls
                  className="max-h-56 w-auto object-contain"
                />
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={previewUrl}
                  alt={t("altDefault")}
                  className="max-h-56 w-auto object-contain"
                />
              )}
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t("changeFile")}
                className="bg-background/85 absolute top-2 right-2"
                onClick={() => fileInputRef.current?.click()}
              >
                <ImagePlus className="size-3.5" />
              </Button>
            </div>
          )}

          {metaHint && (
            <p className="text-muted-foreground text-xs">
              {metaHint === "detected"
                ? t("metaDetected")
                : metaHint === "partial"
                  ? t("metaPartial")
                  : t("metaNone")}
            </p>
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

          <Button type="button" size="lg" disabled={uploading} onClick={() => void handleUpload()}>
            <ImagePlus className="size-5" /> {uploading ? t("uploading") : t("uploadAction")}
          </Button>
        </>
      )}
    </div>
  );
}

function MomentEditForm({
  moment,
  onDone,
  onSaved,
}: {
  moment: Moment;
  onDone: () => void;
  onSaved: () => void;
}) {
  const trpc = useTRPC();
  const t = useTranslations("moments");
  const tm = useTranslations("memories");
  const { me } = useLocationSharing();

  const [caption, setCaption] = useState(moment.caption ?? "");
  const [takenDate, setTakenDate] = useState(() =>
    moment.takenAt ? ymdToValue(moment.takenAt) : "",
  );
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
        updateMutation.mutate({
          id: moment.id,
          caption: caption.trim() || null,
          takenAt: takenDate ? `${takenDate}T12:00:00.000Z` : null,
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
