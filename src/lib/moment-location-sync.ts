// 같은 스페이스 안에서 비슷한 시각·장소·시각적 유사도(64-bit dHash)를 바탕으로
// 비어 있거나 오기입이 의심(suspect)되는 촬영일·위치를 양방향으로 추천하는 순수 엔진.

import { momentYmd, type MomentDatePrecision } from "@/lib/datetime";
import { distanceKm } from "@/lib/geo";
import { bestVisualMatchDistance, type VisualEmbeddingMatch } from "@/lib/media-fingerprint";

export const LOCATION_SYNC_WINDOW_OPTIONS = [30, 60, 180] as const;
export type LocationSyncWindowMinutes = (typeof LOCATION_SYNC_WINDOW_OPTIONS)[number];
export const DEFAULT_LOCATION_SYNC_WINDOW_MINUTES: LocationSyncWindowMinutes = 60;

export type LocationSyncCandidate = {
  id: string;
  uploaderId: string;
  takenAt: Date | null;
  lat: number | null;
  lng: number | null;
  placeName: string | null;
  createdAt: Date;
};

export type LocationSuggestion = {
  momentId: string;
  anchorId: string;
  anchorUploaderId: string;
  isFromPartner: boolean;
  diffMinutes: number;
  lat: number;
  lng: number;
  placeName: string | null;
};

export type SuggestionCandidateMoment = LocationSyncCandidate & {
  takenAtPrecision?: "exact" | "dateOnly";
  metaStatus?: "normal" | "suspect" | "verified";
  metaFlaggedFields?: readonly string[];
  visualHashes?: readonly string[];
};

export type SuggestionPingInput = {
  userId: string;
  lat: number;
  lng: number;
  accuracy: number | null;
  capturedAt: Date;
};

export type SuggestionMeetupPinInput = {
  id: string;
  lat: number;
  lng: number;
  label: string;
  date: Date;
};

export type SuggestionFlightInput = {
  travelerId: string;
  departureAt: Date;
  arrivalAt: Date;
  fromLat: number;
  fromLng: number;
  toLat: number;
  toLng: number;
};

export type SuggestionReasonCode =
  | "same_uploader_time"
  | "partner_colocated_time"
  | "partner_unverified_time"
  | "location_ping_interpolated"
  | "same_day_cluster"
  | "spatial_visit_session"
  | "visual_match_cluster";

export type SuggestionConfidence = "high" | "medium" | "low";

export type DateCandidate = {
  takenAt: Date;
  anchorId: string;
  anchorCount: number;
  distanceKm: number;
  placeName: string | null;
};

export type MetadataSuggestion = {
  momentId: string;
  anchorId: string | null;
  anchorUploaderId: string | null;
  isFromPartner: boolean;
  reasonCode: SuggestionReasonCode;
  confidence: SuggestionConfidence;
  coLocationVerified: boolean;
  isOverwrite: boolean;
  diffMinutes: number | null;
  distanceKm: number | null;
  suggestedTakenAt: Date | null;
  suggestedTakenAtPrecision: "exact" | "dateOnly" | null;
  suggestedLat: number | null;
  suggestedLng: number | null;
  suggestedPlaceName: string | null;
  sessionPhotoCount?: number;
  dateCandidates?: DateCandidate[];
  visualDistance?: number | null;
};

const COLOCATION_WINDOW_MS = 12 * 60 * 60_000;
const MEETUP_COLOCATION_WINDOW_MS = 24 * 60 * 60_000;
const COLOCATION_RADIUS_KM = 50;
const PING_MAX_GAP_MS = 120 * 60_000;
const PING_MAX_ACCURACY_M = 500;
const CLUSTER_RADIUS_KM = 5;
const DATE_ANCHOR_RADIUS_KM = 2;
const VISIT_SESSION_GAP_MS = 48 * 60 * 60_000;
const VISUAL_MAX_HAMMING = 14;
const VISUAL_TOP_K = 8;
const VISUAL_STRONG_DIST = 8;

function dayKeyIn(date: Date, timeZone: string, precision: MomentDatePrecision = "exact"): string {
  const { y, m, d } = momentYmd(date, precision, timeZone);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/**
 * 촬영 시각(takenAt)은 있지만 위치(lat/lng)가 없는 사진·영상에 대해,
 * windowMinutes 이내에서 가장 가까운 시각의 위치 기록 사진을 매칭한다.
 * (기존 호출부·테스트와의 하위 호환을 위해 유지한다.)
 */
export function computeLocationSuggestions(
  moments: readonly LocationSyncCandidate[],
  windowMinutes: number = DEFAULT_LOCATION_SYNC_WINDOW_MINUTES,
): LocationSuggestion[] {
  const maxDiffMs = Math.max(0, windowMinutes) * 60_000;
  const targets: Array<LocationSyncCandidate & { takenAt: Date }> = [];
  const anchors: Array<LocationSyncCandidate & { takenAt: Date; lat: number; lng: number }> = [];

  for (const m of moments) {
    if (!m.takenAt) continue;
    if (m.lat !== null && m.lng !== null) {
      anchors.push(m as LocationSyncCandidate & { takenAt: Date; lat: number; lng: number });
    } else {
      targets.push(m as LocationSyncCandidate & { takenAt: Date });
    }
  }

  if (targets.length === 0 || anchors.length === 0) return [];

  const suggestions: Array<{ targetTakenAt: number; suggestion: LocationSuggestion }> = [];

  for (const target of targets) {
    const targetMs = target.takenAt.getTime();
    let best: (typeof anchors)[number] | null = null;
    let bestDiffMs = Number.POSITIVE_INFINITY;

    for (const anchor of anchors) {
      if (anchor.id === target.id) continue;
      const diffMs = Math.abs(targetMs - anchor.takenAt.getTime());
      if (diffMs > maxDiffMs) continue;

      if (!best) {
        best = anchor;
        bestDiffMs = diffMs;
        continue;
      }

      if (diffMs < bestDiffMs) {
        best = anchor;
        bestDiffMs = diffMs;
        continue;
      }
      if (diffMs > bestDiffMs) continue;

      const anchorIsPartner = anchor.uploaderId !== target.uploaderId;
      const bestIsPartner = best.uploaderId !== target.uploaderId;
      if (anchorIsPartner !== bestIsPartner) {
        if (anchorIsPartner) best = anchor;
        continue;
      }

      const anchorHasPlace = Boolean(anchor.placeName?.trim());
      const bestHasPlace = Boolean(best.placeName?.trim());
      if (anchorHasPlace !== bestHasPlace) {
        if (anchorHasPlace) best = anchor;
        continue;
      }

      if (anchor.id.localeCompare(best.id) < 0) {
        best = anchor;
      }
    }

    if (best) {
      suggestions.push({
        targetTakenAt: targetMs,
        suggestion: {
          momentId: target.id,
          anchorId: best.id,
          anchorUploaderId: best.uploaderId,
          isFromPartner: best.uploaderId !== target.uploaderId,
          diffMinutes: Math.round(bestDiffMs / 60_000),
          lat: best.lat,
          lng: best.lng,
          placeName: best.placeName,
        },
      });
    }
  }

  suggestions.sort((a, b) => {
    if (b.targetTakenAt !== a.targetTakenAt) return b.targetTakenAt - a.targetTakenAt;
    return b.suggestion.momentId.localeCompare(a.suggestion.momentId);
  });

  return suggestions.map((s) => s.suggestion);
}

function isPartnerCoLocated({
  uploaderId,
  anchorLat,
  anchorLng,
  anchorTimeMs,
  validMoments,
  meetupPins,
  pings,
  flights,
}: {
  uploaderId: string;
  anchorLat: number;
  anchorLng: number;
  anchorTimeMs: number;
  validMoments: readonly (SuggestionCandidateMoment & {
    takenAt: Date;
    lat: number;
    lng: number;
  })[];
  meetupPins: readonly SuggestionMeetupPinInput[];
  pings: readonly SuggestionPingInput[];
  flights: readonly SuggestionFlightInput[];
}): boolean {
  const anchorPt = { lat: anchorLat, lng: anchorLng };

  for (const m of validMoments) {
    if (m.uploaderId !== uploaderId) continue;
    if (Math.abs(m.takenAt.getTime() - anchorTimeMs) > COLOCATION_WINDOW_MS) continue;
    if (distanceKm({ lat: m.lat, lng: m.lng }, anchorPt) <= COLOCATION_RADIUS_KM) return true;
  }

  for (const pin of meetupPins) {
    if (Math.abs(pin.date.getTime() - anchorTimeMs) > MEETUP_COLOCATION_WINDOW_MS) continue;
    if (distanceKm({ lat: pin.lat, lng: pin.lng }, anchorPt) <= COLOCATION_RADIUS_KM) return true;
  }

  for (const ping of pings) {
    if (ping.userId !== uploaderId) continue;
    if (Math.abs(ping.capturedAt.getTime() - anchorTimeMs) > COLOCATION_WINDOW_MS) continue;
    if (distanceKm({ lat: ping.lat, lng: ping.lng }, anchorPt) <= COLOCATION_RADIUS_KM) return true;
  }

  for (const f of flights) {
    if (f.travelerId !== uploaderId) continue;
    if (
      anchorTimeMs >= f.departureAt.getTime() - COLOCATION_WINDOW_MS &&
      anchorTimeMs <= f.arrivalAt.getTime() + COLOCATION_WINDOW_MS
    ) {
      if (
        distanceKm({ lat: f.fromLat, lng: f.fromLng }, anchorPt) <= COLOCATION_RADIUS_KM ||
        distanceKm({ lat: f.toLat, lng: f.toLng }, anchorPt) <= COLOCATION_RADIUS_KM
      ) {
        return true;
      }
    }
  }

  return false;
}

function interpolateLocationFromPings(
  uploaderId: string,
  targetTimeMs: number,
  pings: readonly SuggestionPingInput[],
): { lat: number; lng: number; gapMinutes: number } | null {
  let before: SuggestionPingInput | null = null;
  let after: SuggestionPingInput | null = null;

  for (const p of pings) {
    if (p.userId !== uploaderId) continue;
    if (p.accuracy !== null && p.accuracy > PING_MAX_ACCURACY_M) continue;
    const t = p.capturedAt.getTime();
    if (t <= targetTimeMs) {
      if (!before || t > before.capturedAt.getTime()) before = p;
    } else {
      if (!after || t < after.capturedAt.getTime()) after = p;
    }
  }

  if (!before || !after) return null;
  const totalGapMs = after.capturedAt.getTime() - before.capturedAt.getTime();
  if (totalGapMs <= 0 || totalGapMs > PING_MAX_GAP_MS) return null;

  const ratio = (targetTimeMs - before.capturedAt.getTime()) / totalGapMs;
  return {
    lat: Number((before.lat + (after.lat - before.lat) * ratio).toFixed(6)),
    lng: Number((before.lng + (after.lng - before.lng) * ratio).toFixed(6)),
    gapMinutes: Math.round(
      Math.min(
        targetTimeMs - before.capturedAt.getTime(),
        after.capturedAt.getTime() - targetTimeMs,
      ) / 60_000,
    ),
  };
}

/**
 * 위치·날짜·시각 지문(dHash)을 결합한 양방향 메타데이터 추천 엔진.
 * - `suspect` 항목은 기준(anchor)에서 제외하고 대상(target)으로 포함한다.
 * - 장거리 커플(LDR) 환경에서 파트너 사진과 시간만 겹치는 경우 공존 증거를 확인해 오매칭을 막는다.
 */
export function computeMetadataSuggestions({
  moments,
  pings = [],
  meetupPins = [],
  flights = [],
  windowMinutes = DEFAULT_LOCATION_SYNC_WINDOW_MINUTES,
  timeZone = "Asia/Seoul",
  targetMomentIds,
  visualEmbeddingMatches,
}: {
  moments: readonly SuggestionCandidateMoment[];
  pings?: readonly SuggestionPingInput[];
  meetupPins?: readonly SuggestionMeetupPinInput[];
  flights?: readonly SuggestionFlightInput[];
  windowMinutes?: number;
  timeZone?: string;
  targetMomentIds?: ReadonlySet<string>;
  visualEmbeddingMatches?: ReadonlyMap<string, readonly VisualEmbeddingMatch[]>;
}): MetadataSuggestion[] {
  const maxDiffMs = Math.max(0, windowMinutes) * 60_000;

  const validAnchors = moments.filter(
    (m): m is SuggestionCandidateMoment & { takenAt: Date; lat: number; lng: number } =>
      m.metaStatus !== "suspect" && m.takenAt !== null && m.lat !== null && m.lng !== null,
  );
  const validAnchorById = new Map(validAnchors.map((a) => [a.id, a]));

  const results: Array<{ sortTime: number; suggestion: MetadataSuggestion }> = [];

  for (const target of moments) {
    if (targetMomentIds && !targetMomentIds.has(target.id)) continue;

    const isSuspect = target.metaStatus === "suspect";
    const flagged = new Set(target.metaFlaggedFields ?? []);
    const allSuspect = isSuspect && flagged.size === 0;

    const needsLocation =
      target.lat === null ||
      target.lng === null ||
      (isSuspect && (flagged.has("location") || allSuspect));
    const needsTakenAt =
      target.takenAt === null || (isSuspect && (flagged.has("takenAt") || allSuspect));

    if (!needsLocation && !needsTakenAt) continue;

    let emitted: MetadataSuggestion | null = null;

    // A. 위치 추천 (촬영일이 유효하고 신고되지 않았을 때)
    if (needsLocation && !needsTakenAt && target.takenAt) {
      const isOverwrite = target.lat !== null && target.lng !== null;

      if (target.takenAtPrecision === "dateOnly") {
        // dateOnly는 분 단위 창을 쓰지 않고 같은 달력 날짜의 공간 클러스터를 추천한다.
        const targetDay = dayKeyIn(target.takenAt, timeZone, "dateOnly");
        const sameDayAnchors = validAnchors.filter(
          (a) =>
            a.id !== target.id &&
            dayKeyIn(a.takenAt, timeZone, a.takenAtPrecision ?? "exact") === targetDay,
        );
        if (sameDayAnchors.length > 0) {
          const clusters: Array<{
            rep: (typeof sameDayAnchors)[number];
            count: number;
            selfCount: number;
          }> = [];
          for (const a of sameDayAnchors) {
            const match = clusters.find(
              (c) =>
                distanceKm({ lat: c.rep.lat, lng: c.rep.lng }, { lat: a.lat, lng: a.lng }) <=
                CLUSTER_RADIUS_KM,
            );
            if (match) {
              match.count++;
              if (a.uploaderId === target.uploaderId) match.selfCount++;
              if (!match.rep.placeName?.trim() && a.placeName?.trim()) match.rep = a;
            } else {
              clusters.push({
                rep: a,
                count: 1,
                selfCount: a.uploaderId === target.uploaderId ? 1 : 0,
              });
            }
          }
          clusters.sort((a, b) => {
            if (b.count !== a.count) return b.count - a.count;
            return b.selfCount - a.selfCount;
          });
          const top = clusters[0]!;
          emitted = {
            momentId: target.id,
            anchorId: top.rep.id,
            anchorUploaderId: top.rep.uploaderId,
            isFromPartner: top.rep.uploaderId !== target.uploaderId,
            reasonCode: "same_day_cluster",
            confidence: "medium",
            coLocationVerified: true,
            isOverwrite,
            diffMinutes: null,
            distanceKm: null,
            suggestedTakenAt: null,
            suggestedTakenAtPrecision: null,
            suggestedLat: top.rep.lat,
            suggestedLng: top.rep.lng,
            suggestedPlaceName: top.rep.placeName,
            sessionPhotoCount: top.count,
          };
        }
      } else {
        const targetMs = target.takenAt.getTime();
        let bestSelf: (typeof validAnchors)[number] | null = null;
        let bestSelfDiff = Number.POSITIVE_INFINITY;
        let bestPartner: (typeof validAnchors)[number] | null = null;
        let bestPartnerDiff = Number.POSITIVE_INFINITY;

        for (const a of validAnchors) {
          if (a.id === target.id || a.takenAtPrecision === "dateOnly") continue;
          const diffMs = Math.abs(targetMs - a.takenAt.getTime());
          if (diffMs > maxDiffMs) continue;

          if (a.uploaderId === target.uploaderId) {
            if (
              diffMs < bestSelfDiff ||
              (diffMs === bestSelfDiff &&
                Boolean(a.placeName?.trim()) &&
                !bestSelf?.placeName?.trim())
            ) {
              bestSelf = a;
              bestSelfDiff = diffMs;
            }
          } else {
            if (
              diffMs < bestPartnerDiff ||
              (diffMs === bestPartnerDiff &&
                Boolean(a.placeName?.trim()) &&
                !bestPartner?.placeName?.trim())
            ) {
              bestPartner = a;
              bestPartnerDiff = diffMs;
            }
          }
        }

        const pingInterp = interpolateLocationFromPings(target.uploaderId, targetMs, pings);
        const partnerCoLocated = bestPartner
          ? isPartnerCoLocated({
              uploaderId: target.uploaderId,
              anchorLat: bestPartner.lat,
              anchorLng: bestPartner.lng,
              anchorTimeMs: bestPartner.takenAt.getTime(),
              validMoments: validAnchors,
              meetupPins,
              pings,
              flights,
            })
          : false;

        if (bestSelf && (!bestPartner || !partnerCoLocated || bestSelfDiff <= bestPartnerDiff)) {
          emitted = {
            momentId: target.id,
            anchorId: bestSelf.id,
            anchorUploaderId: bestSelf.uploaderId,
            isFromPartner: false,
            reasonCode: "same_uploader_time",
            confidence: "high",
            coLocationVerified: true,
            isOverwrite,
            diffMinutes: Math.round(bestSelfDiff / 60_000),
            distanceKm: null,
            suggestedTakenAt: null,
            suggestedTakenAtPrecision: null,
            suggestedLat: bestSelf.lat,
            suggestedLng: bestSelf.lng,
            suggestedPlaceName: bestSelf.placeName,
          };
        } else if (pingInterp && (!bestPartner || !partnerCoLocated)) {
          emitted = {
            momentId: target.id,
            anchorId: null,
            anchorUploaderId: target.uploaderId,
            isFromPartner: false,
            reasonCode: "location_ping_interpolated",
            confidence: "high",
            coLocationVerified: true,
            isOverwrite,
            diffMinutes: pingInterp.gapMinutes,
            distanceKm: null,
            suggestedTakenAt: null,
            suggestedTakenAtPrecision: null,
            suggestedLat: pingInterp.lat,
            suggestedLng: pingInterp.lng,
            suggestedPlaceName: null,
          };
        } else if (bestPartner) {
          emitted = {
            momentId: target.id,
            anchorId: bestPartner.id,
            anchorUploaderId: bestPartner.uploaderId,
            isFromPartner: true,
            reasonCode: partnerCoLocated ? "partner_colocated_time" : "partner_unverified_time",
            confidence: partnerCoLocated ? "high" : "low",
            coLocationVerified: partnerCoLocated,
            isOverwrite,
            diffMinutes: Math.round(bestPartnerDiff / 60_000),
            distanceKm: null,
            suggestedTakenAt: null,
            suggestedTakenAtPrecision: null,
            suggestedLat: bestPartner.lat,
            suggestedLng: bestPartner.lng,
            suggestedPlaceName: bestPartner.placeName,
          };
        }
      }
    }

    // B. 날짜 추천 (위치가 유효하고 신고되지 않았으며 촬영일이 비어 있거나 suspect일 때)
    if (!emitted && needsTakenAt && !needsLocation && target.lat !== null && target.lng !== null) {
      const targetPt = { lat: target.lat, lng: target.lng };
      const maxCreatedMs = target.createdAt.getTime() + 5 * 60_000;
      const isOverwrite = target.takenAt !== null;

      type SpatialHit = {
        id: string;
        uploaderId: string | null;
        takenAt: Date;
        lat: number;
        lng: number;
        placeName: string | null;
        distKm: number;
      };
      const hits: SpatialHit[] = [];

      for (const a of validAnchors) {
        if (a.id === target.id || a.takenAt.getTime() > maxCreatedMs) continue;
        const dist = distanceKm(targetPt, { lat: a.lat, lng: a.lng });
        if (dist <= DATE_ANCHOR_RADIUS_KM) {
          hits.push({
            id: a.id,
            uploaderId: a.uploaderId,
            takenAt: a.takenAt,
            lat: a.lat,
            lng: a.lng,
            placeName: a.placeName,
            distKm: dist,
          });
        }
      }

      for (const pin of meetupPins) {
        if (pin.date.getTime() > maxCreatedMs) continue;
        const dist = distanceKm(targetPt, { lat: pin.lat, lng: pin.lng });
        if (dist <= DATE_ANCHOR_RADIUS_KM) {
          hits.push({
            id: pin.id,
            uploaderId: null,
            takenAt: pin.date,
            lat: pin.lat,
            lng: pin.lng,
            placeName: pin.label,
            distKm: dist,
          });
        }
      }

      if (hits.length > 0) {
        hits.sort((a, b) => a.takenAt.getTime() - b.takenAt.getTime());
        const sessions: SpatialHit[][] = [];
        for (const h of hits) {
          const lastSession = sessions[sessions.length - 1];
          const prev = lastSession?.[lastSession.length - 1];
          if (
            lastSession &&
            prev &&
            h.takenAt.getTime() - prev.takenAt.getTime() <= VISIT_SESSION_GAP_MS &&
            distanceKm({ lat: prev.lat, lng: prev.lng }, { lat: h.lat, lng: h.lng }) <=
              CLUSTER_RADIUS_KM
          ) {
            lastSession.push(h);
          } else {
            sessions.push([h]);
          }
        }

        const ranked = sessions
          .map((s) => {
            const bestHit = [...s].sort((a, b) => a.distKm - b.distKm)[0]!;
            return {
              rep: bestHit,
              count: s.length,
              minDist: bestHit.distKm,
            };
          })
          .sort((a, b) => {
            if (b.count !== a.count) return b.count - a.count;
            return a.minDist - b.minDist;
          })
          .slice(0, 3);

        const top = ranked[0]!;
        emitted = {
          momentId: target.id,
          anchorId: top.rep.id,
          anchorUploaderId: top.rep.uploaderId,
          isFromPartner: Boolean(top.rep.uploaderId && top.rep.uploaderId !== target.uploaderId),
          reasonCode: "spatial_visit_session",
          confidence: top.count >= 2 ? "high" : "medium",
          coLocationVerified: true,
          isOverwrite,
          diffMinutes: null,
          distanceKm: Number(top.minDist.toFixed(2)),
          suggestedTakenAt: top.rep.takenAt,
          suggestedTakenAtPrecision: "exact",
          suggestedLat: null,
          suggestedLng: null,
          suggestedPlaceName: top.rep.placeName,
          sessionPhotoCount: top.count,
          dateCandidates: ranked.map((r) => ({
            takenAt: r.rep.takenAt,
            anchorId: r.rep.id,
            anchorCount: r.count,
            distanceKm: Number(r.minDist.toFixed(2)),
            placeName: r.rep.placeName,
          })),
        };
      }
    }

    // C. 시각 유사도(64-bit dHash / Phase 2 임베딩) 추천 (둘 다 비었거나 시공간 매칭 실패 시)
    if (!emitted) {
      type VisualNeighbor = {
        anchor: (typeof validAnchors)[number];
        dist: number;
        weight: number;
      };
      const neighbors: VisualNeighbor[] = [];

      const extMatches = visualEmbeddingMatches?.get(target.id);
      if (extMatches && extMatches.length > 0) {
        for (const em of extMatches) {
          const anchor = validAnchorById.get(em.anchorId);
          if (!anchor || anchor.id === target.id) continue;
          const pseudoDist = Math.max(0, Math.round((1 - em.similarity) * 64));
          neighbors.push({ anchor, dist: pseudoDist, weight: em.similarity });
        }
      }

      const targetHashes = target.visualHashes ?? [];
      if (targetHashes.length > 0) {
        for (const anchor of validAnchors) {
          if (anchor.id === target.id || !anchor.visualHashes?.length) continue;
          const dist = bestVisualMatchDistance(targetHashes, anchor.visualHashes);
          if (dist !== null && dist <= VISUAL_MAX_HAMMING) {
            neighbors.push({ anchor, dist, weight: 1 / (1 + dist) });
          }
        }
      }

      if (neighbors.length > 0) {
        neighbors.sort((a, b) => a.dist - b.dist);
        const topK = neighbors.slice(0, VISUAL_TOP_K);

        const clusters: Array<{
          day: string;
          rep: VisualNeighbor;
          items: VisualNeighbor[];
          weightSum: number;
        }> = [];
        for (const n of topK) {
          const day = dayKeyIn(n.anchor.takenAt, timeZone, n.anchor.takenAtPrecision ?? "exact");
          const existing = clusters.find(
            (c) =>
              c.day === day &&
              distanceKm(
                { lat: c.rep.anchor.lat, lng: c.rep.anchor.lng },
                { lat: n.anchor.lat, lng: n.anchor.lng },
              ) <= CLUSTER_RADIUS_KM,
          );
          if (existing) {
            existing.items.push(n);
            existing.weightSum += n.weight;
            if (n.dist < existing.rep.dist) existing.rep = n;
          } else {
            clusters.push({ day, rep: n, items: [n], weightSum: n.weight });
          }
        }

        clusters.sort((a, b) => b.weightSum - a.weightSum);
        const topCluster = clusters[0]!;
        if (topCluster.rep.dist <= VISUAL_STRONG_DIST || topCluster.items.length >= 2) {
          const bestAnchor = topCluster.rep.anchor;
          const isOverwrite =
            (needsLocation && target.lat !== null && target.lng !== null) ||
            (needsTakenAt && target.takenAt !== null);
          emitted = {
            momentId: target.id,
            anchorId: bestAnchor.id,
            anchorUploaderId: bestAnchor.uploaderId,
            isFromPartner: bestAnchor.uploaderId !== target.uploaderId,
            reasonCode: "visual_match_cluster",
            confidence:
              topCluster.rep.dist <= 6 && topCluster.items.length >= 2 ? "high" : "medium",
            coLocationVerified: true,
            isOverwrite,
            diffMinutes: null,
            distanceKm: null,
            suggestedTakenAt: needsTakenAt ? bestAnchor.takenAt : null,
            suggestedTakenAtPrecision: needsTakenAt
              ? (bestAnchor.takenAtPrecision ?? "exact")
              : null,
            suggestedLat: needsLocation ? bestAnchor.lat : null,
            suggestedLng: needsLocation ? bestAnchor.lng : null,
            suggestedPlaceName: needsLocation ? bestAnchor.placeName : null,
            sessionPhotoCount: topCluster.items.length,
            visualDistance: topCluster.rep.dist,
          };
        }
      }
    }

    if (emitted) {
      results.push({
        sortTime: (target.takenAt ?? target.createdAt).getTime(),
        suggestion: emitted,
      });
    }
  }

  results.sort((a, b) => {
    if (b.sortTime !== a.sortTime) return b.sortTime - a.sortTime;
    return b.suggestion.momentId.localeCompare(a.suggestion.momentId);
  });

  return results.map((r) => r.suggestion);
}
