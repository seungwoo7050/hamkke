import { z } from "zod";
import type { RewindMomentInput, TravelTrip } from "./travel-rewind";

export const SHARE_COMMENT_MAX_LENGTH = 300;
export const SHARE_TEXT_PREVIEW_MAX_LENGTH = 120;

export const momentShareSnapshotSchema = z.object({
  momentId: z.string().min(1),
  placeName: z.string().nullable(),
  takenAt: z.string().nullable(),
  takenAtPrecision: z.enum(["exact", "dateOnly"]).default("exact"),
  caption: z.string().nullable(),
  mediaKind: z.enum(["image", "video"]),
  hasLocation: z.boolean().optional(),
});

export type MomentShareSnapshot = z.infer<typeof momentShareSnapshotSchema>;

export const tripShareSnapshotSchema = z.object({
  anchorMomentId: z.string().min(1),
  title: z.string().nullable(),
  startAt: z.string(),
  endAt: z.string(),
  momentCount: z.number().int().positive(),
  stopCount: z.number().int().positive(),
  totalDistanceKm: z.number().nonnegative(),
  coverMomentIds: z.array(z.string().min(1)).min(1).max(3),
});

export type TripShareSnapshot = z.infer<typeof tripShareSnapshotSchema>;

export type ResolvedMomentShare = {
  kind: "moment";
  momentId: string;
  comment: string | null;
  placeName: string | null;
  takenAt: string | null;
  takenAtPrecision: "exact" | "dateOnly";
  caption: string | null;
  mediaKind: "image" | "video";
  thumbUrl: string | null;
  thumbIsVideo: boolean;
  hasLocation: boolean;
  width: number | null;
  height: number | null;
  isDeleted: boolean;
};

export type ResolvedTripShareThumb = {
  momentId: string;
  url: string;
  isVideo: boolean;
  mediaKind: "image" | "video";
  width: number | null;
  height: number | null;
};

export type ResolvedTripShare = {
  kind: "trip";
  anchorMomentId: string;
  comment: string | null;
  title: string | null;
  startAt: string;
  endAt: string;
  momentCount: number;
  stopCount: number;
  totalDistanceKm: number;
  coverMomentIds: string[];
  thumbs: ResolvedTripShareThumb[];
  isDeleted: boolean;
};

export type ResolvedChatShare = ResolvedMomentShare | ResolvedTripShare;

export function truncateShareText(
  text: string | null | undefined,
  maxLen = SHARE_TEXT_PREVIEW_MAX_LENGTH,
): string | null {
  if (!text) return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
}

export function pickTripAnchorMomentId(trip: TravelTrip): string {
  return trip.stops[0]?.coverMoment.id ?? trip.stops[0]?.moments[0]?.id ?? "";
}

/**
 * 여정의 첫·중간·마지막 스팟을 우선으로 대표 순간 최대 3개를 고른다.
 * 썸네일이나 이미지가 있는 순간을 우선 선택해 채팅 카드 시각 밀도를 높인다.
 */
export function pickTripCoverMoments(trip: TravelTrip, maxCount = 3): RewindMomentInput[] {
  if (maxCount <= 0 || trip.stops.length === 0) return [];

  const picked: RewindMomentInput[] = [];
  const seenIds = new Set<string>();

  const addIfNew = (m: RewindMomentInput | undefined) => {
    if (!m || seenIds.has(m.id) || picked.length >= maxCount) return;
    seenIds.add(m.id);
    picked.push(m);
  };

  const stopIndices: number[] = [];
  if (trip.stops.length === 1) {
    stopIndices.push(0);
  } else if (trip.stops.length === 2) {
    stopIndices.push(0, 1);
  } else {
    stopIndices.push(0, Math.floor((trip.stops.length - 1) / 2), trip.stops.length - 1);
  }

  for (const idx of stopIndices) {
    const stop = trip.stops[idx];
    if (!stop) continue;
    addIfNew(stop.coverMoment);
  }

  if (picked.length < maxCount) {
    const candidates: RewindMomentInput[] = [];
    for (const stop of trip.stops) {
      candidates.push(stop.coverMoment, ...stop.moments);
    }
    candidates.sort((a, b) => {
      const aHasThumb = Boolean(a.thumbUrl) || a.mediaKind === "image" ? 0 : 1;
      const bHasThumb = Boolean(b.thumbUrl) || b.mediaKind === "image" ? 0 : 1;
      return aHasThumb - bHasThumb;
    });
    for (const m of candidates) {
      if (picked.length >= maxCount) break;
      addIfNew(m);
    }
  }

  return picked;
}

export function buildTripShareSnapshotFromTrip(trip: TravelTrip): TripShareSnapshot {
  const anchorMomentId = pickTripAnchorMomentId(trip);
  const covers = pickTripCoverMoments(trip, 3);
  const coverMomentIds = covers.length > 0 ? covers.map((m) => m.id) : [anchorMomentId];

  return {
    anchorMomentId,
    title: trip.title,
    startAt: new Date(trip.startAt).toISOString(),
    endAt: new Date(trip.endAt).toISOString(),
    momentCount: trip.momentCount,
    stopCount: trip.stops.length,
    totalDistanceKm: Number(trip.totalDistanceKm.toFixed(1)),
    coverMomentIds,
  };
}

export function buildMomentShareDeepLink(momentId: string, hasLocation = true): string {
  const encoded = encodeURIComponent(momentId);
  if (!hasLocation) {
    return `/home/memories?tab=past&moment=${encoded}`;
  }
  return `/home/memories?moment=${encoded}&view=map`;
}

export function buildTripShareDeepLink(anchorMomentId: string): string {
  return `/home/memories?rewind=${encodeURIComponent(anchorMomentId)}`;
}

/**
 * moment_share / trip_share 메시지 목록에서 조회해야 할 고유 momentId를 수집한다.
 */
export function collectShareMomentIds(
  rows: ReadonlyArray<{ type: string; sharePayload?: unknown }>,
): string[] {
  const ids = new Set<string>();
  for (const row of rows) {
    if (row.type === "moment_share") {
      const parsed = momentShareSnapshotSchema.safeParse(row.sharePayload);
      if (parsed.success) ids.add(parsed.data.momentId);
    } else if (row.type === "trip_share") {
      const parsed = tripShareSnapshotSchema.safeParse(row.sharePayload);
      if (parsed.success) {
        ids.add(parsed.data.anchorMomentId);
        for (const id of parsed.data.coverMomentIds) ids.add(id);
      }
    }
  }
  return [...ids];
}
