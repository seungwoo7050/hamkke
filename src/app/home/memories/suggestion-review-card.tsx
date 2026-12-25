"use client";

import type { inferRouterOutputs } from "@trpc/server";
import { motion } from "motion/react";
import { AlertTriangle, ArrowRight, Check, Film, MapPin, Pencil, Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { useFormat } from "@/i18n/use-format";
import { momentYmd } from "@/lib/datetime";
import type { AnomalyGroup } from "@/lib/moment-meta-anomaly";
import { SPRING_SNAPPY, triggerLightHaptic, useReducedMotionSafe } from "@/lib/motion";
import type { AppRouter } from "@/server/trpc/routers/_app";

export type ReviewOverviewOutput = inferRouterOutputs<AppRouter>["moment"]["reviewOverview"];
export type ReviewAnomalyItem = ReviewOverviewOutput["anomalies"][number];
export type ReviewSuggestionItem = ReviewOverviewOutput["suggestions"][number];

function formatCompactMomentDate(
  date: Date | string | null | undefined,
  precision: "exact" | "dateOnly" | null | undefined,
  timeZone: string,
  fmt: ReturnType<typeof useFormat>,
): string | null {
  if (!date) return null;
  const p = precision ?? "exact";
  const ymd = momentYmd(date, p, timeZone);
  const day = fmt.ymd(ymd, { year: true });
  return p === "dateOnly" ? day : `${day} ${fmt.time(new Date(date), timeZone)}`;
}

export function AnomalyGroupStackCard({
  group,
  applying,
  onFixAll,
  onReviewGroup,
  onVerifyAll,
}: {
  group: AnomalyGroup<ReviewAnomalyItem>;
  applying?: boolean;
  onFixAll?: (group: AnomalyGroup<ReviewAnomalyItem>) => void;
  onReviewGroup: (group: AnomalyGroup<ReviewAnomalyItem>) => void;
  onVerifyAll: (group: AnomalyGroup<ReviewAnomalyItem>) => void;
}) {
  const t = useTranslations("moments");
  const reduced = useReducedMotionSafe();
  const count = group.items.length;
  const previews = group.items.slice(0, 3);
  const hoursLabel =
    group.suggestedOffsetHours != null
      ? group.suggestedOffsetHours > 0
        ? `+${group.suggestedOffsetHours}`
        : String(group.suggestedOffsetHours)
      : "±?";

  const title =
    group.code === "timezone_shift_suspect"
      ? t("anomalyGroupTimezoneShift", { count, hours: hoursLabel })
      : group.code === "future_taken_at"
        ? t("anomalyGroupFutureTakenAt", { count })
        : group.code === "implausible_past"
          ? t("anomalyGroupImplausiblePast", { count })
          : group.code === "impossible_travel"
            ? t("anomalyGroupImpossibleTravel", { count })
            : t("anomalyGroupBatchOutlier", { count });

  const canFixAll =
    Boolean(onFixAll) &&
    group.suggestedOffsetHours !== null &&
    group.items.some((i) => i.momentTakenAt != null);

  return (
    <motion.div
      layout={!reduced}
      initial={reduced ? false : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.96 }}
      transition={SPRING_SNAPPY}
      className="bg-background/90 flex items-center gap-2.5 rounded-2xl p-1.5 pr-2.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.22)] ring-1 ring-black/8 backdrop-blur-xl ring-inset dark:ring-white/12"
    >
      <button
        type="button"
        onClick={() => {
          triggerLightHaptic();
          onReviewGroup(group);
        }}
        className="flex min-w-0 flex-1 touch-manipulation items-center gap-2.5 text-left active:scale-[0.99]"
      >
        <div className="flex shrink-0 items-center">
          {previews.map((item, idx) => (
            <div
              key={item.momentId}
              className={cn(
                "bg-muted relative size-11 shrink-0 overflow-hidden rounded-[10px] ring-1 ring-black/10 ring-inset dark:ring-white/12",
                idx > 0 && "-ml-3.5 shadow-sm",
              )}
              style={{ zIndex: previews.length - idx }}
            >
              {item.momentKind === "video" && !item.momentThumbUrl ? (
                <span className="text-muted-foreground grid size-full place-items-center">
                  <Film className="size-3.5" />
                </span>
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={item.momentThumbUrl} alt="" className="size-full object-cover" />
              )}
            </div>
          ))}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums",
                group.severity === "high"
                  ? "bg-destructive/15 text-destructive"
                  : "bg-accent/35 text-foreground",
              )}
            >
              <AlertTriangle className="size-2.5" />
              {count}
            </span>
            <p className="text-foreground truncate text-xs font-semibold">{title}</p>
          </div>
        </div>
      </button>

      <div className="flex shrink-0 items-center gap-1">
        {canFixAll ? (
          <Button
            type="button"
            size="xs"
            disabled={applying}
            className="touch-manipulation tabular-nums active:scale-[0.97]"
            onClick={() => {
              triggerLightHaptic();
              onFixAll?.(group);
            }}
          >
            <Sparkles className="size-3" />
            {t("anomalyGroupFixAll", { count })}
          </Button>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="touch-manipulation tabular-nums active:scale-[0.97]"
            onClick={() => {
              triggerLightHaptic();
              onReviewGroup(group);
            }}
          >
            {t("anomalyGroupReview", { count })}
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={applying}
          className="touch-manipulation active:scale-[0.97]"
          onClick={() => {
            triggerLightHaptic();
            onVerifyAll(group);
          }}
        >
          <Check className="size-3" />
          {t("anomalyGroupAllLookRight")}
        </Button>
      </div>
    </motion.div>
  );
}

export function AnomalyReviewCard({
  anomaly,
  timeZone,
  applying,
  onApplyFix,
  onEdit,
  onVerify,
}: {
  anomaly: ReviewAnomalyItem;
  timeZone: string;
  applying?: boolean;
  onApplyFix?: (anomaly: ReviewAnomalyItem) => void;
  onEdit: (momentId: string) => void;
  onVerify: (momentId: string) => void;
}) {
  const t = useTranslations("moments");
  const fmt = useFormat();
  const reduced = useReducedMotionSafe();
  const primary = anomaly.items[0]!;
  const tzOffset = anomaly.items.find((i) => i.suggestedOffsetHours != null)?.suggestedOffsetHours;

  const title =
    primary.code === "future_taken_at"
      ? t("anomalyFutureTakenAt")
      : primary.code === "implausible_past"
        ? t("anomalyImplausiblePast")
        : primary.code === "impossible_travel"
          ? t("anomalyImpossibleTravel")
          : primary.code === "timezone_shift_suspect"
            ? t("anomalyTimezoneShift", {
                hours: tzOffset != null ? (tzOffset > 0 ? `+${tzOffset}` : String(tzOffset)) : "±?",
              })
            : t("anomalyBatchOutlier");

  const currentLabel =
    primary.field === "takenAt"
      ? (formatCompactMomentDate(
          anomaly.momentTakenAt,
          anomaly.momentTakenAtPrecision,
          timeZone,
          fmt,
        ) ?? t("missingDateBadge"))
      : anomaly.momentPlaceName?.trim() ||
        (anomaly.momentLat != null && anomaly.momentLng != null
          ? `${anomaly.momentLat.toFixed(3)}, ${anomaly.momentLng.toFixed(3)}`
          : t("missingLocationBadge"));

  const canQuickFix = Boolean(onApplyFix && tzOffset != null && anomaly.momentTakenAt != null);

  return (
    <motion.div
      layout={!reduced}
      initial={reduced ? false : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.96 }}
      transition={SPRING_SNAPPY}
      className="bg-background/90 flex items-center gap-2.5 rounded-2xl p-1.5 pr-2.5 ring-1 ring-black/8 ring-inset dark:ring-white/12"
    >
      <div className="bg-muted relative size-12 shrink-0 overflow-hidden rounded-[10px]">
        {anomaly.momentKind === "video" && !anomaly.momentThumbUrl ? (
          <span className="text-muted-foreground grid size-full place-items-center">
            <Film className="size-4" />
          </span>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={anomaly.momentThumbUrl} alt="" className="size-full object-cover" />
        )}
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold",
              primary.severity === "high"
                ? "bg-destructive/15 text-destructive"
                : "bg-accent/35 text-foreground",
            )}
          >
            <AlertTriangle className="size-2.5" />
            {title}
          </span>
        </div>
        <p className="text-muted-foreground mt-0.5 truncate text-[11px] tabular-nums">
          {currentLabel}
        </p>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {canQuickFix && (
          <Button
            type="button"
            size="xs"
            disabled={applying}
            className="touch-manipulation active:scale-[0.97]"
            onClick={() => {
              triggerLightHaptic();
              onApplyFix?.(anomaly);
            }}
          >
            <Sparkles className="size-3" />
            {t("anomalyApplyFix")}
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="touch-manipulation active:scale-[0.97]"
          onClick={() => onEdit(anomaly.momentId)}
        >
          <Pencil className="size-3" />
          {t("editShort")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="touch-manipulation active:scale-[0.97]"
          onClick={() => {
            triggerLightHaptic();
            onVerify(anomaly.momentId);
          }}
        >
          <Check className="size-3" />
          {t("looksRightAction")}
        </Button>
      </div>
    </motion.div>
  );
}

export function SuggestionReviewCard({
  suggestion,
  checked,
  selectedDateIndex,
  partnerName,
  timeZone,
  onToggle,
  onSelectDateCandidate,
}: {
  suggestion: ReviewSuggestionItem;
  checked: boolean;
  selectedDateIndex: number;
  partnerName: string;
  timeZone: string;
  onToggle: () => void;
  onSelectDateCandidate: (idx: number) => void;
}) {
  const t = useTranslations("moments");
  const fmt = useFormat();

  const dateCandidates = suggestion.dateCandidates ?? [];
  const chosenDate =
    dateCandidates[selectedDateIndex]?.takenAt ?? suggestion.suggestedTakenAt ?? null;

  const reasonLabel = (() => {
    switch (suggestion.reasonCode) {
      case "same_uploader_time":
        return `${t("syncFromMe")} · ${
          (suggestion.diffMinutes ?? 0) <= 0
            ? t("syncDiffSameMinute")
            : t("syncDiffMinutes", { minutes: suggestion.diffMinutes ?? 0 })
        }`;
      case "partner_colocated_time":
      case "partner_unverified_time":
        return `${t("syncFromPartner", { name: partnerName })} · ${
          (suggestion.diffMinutes ?? 0) <= 0
            ? t("syncDiffSameMinute")
            : t("syncDiffMinutes", { minutes: suggestion.diffMinutes ?? 0 })
        }`;
      case "location_ping_interpolated":
        return t("reasonPingInterpolated");
      case "same_day_cluster":
        return t("reasonSameDayCluster", { count: suggestion.sessionPhotoCount ?? 1 });
      case "spatial_visit_session":
        return t("reasonVisitSession", { count: suggestion.sessionPhotoCount ?? 1 });
      case "visual_match_cluster":
        return t("reasonVisualMatch");
    }
  })();

  const confidenceBadge =
    suggestion.confidence === "high"
      ? { label: t("confidenceHigh"), cls: "bg-success/15 text-foreground" }
      : suggestion.confidence === "medium"
        ? { label: t("confidenceMedium"), cls: "bg-dusk/15 text-dusk-ink" }
        : { label: t("confidenceLow"), cls: "bg-accent/35 text-foreground" };

  const afterPlace =
    suggestion.suggestedPlaceName?.trim() ||
    (suggestion.suggestedLat != null && suggestion.suggestedLng != null
      ? `${suggestion.suggestedLat.toFixed(4)}, ${suggestion.suggestedLng.toFixed(4)}`
      : null);
  const afterDate = formatCompactMomentDate(
    chosenDate,
    suggestion.suggestedTakenAtPrecision,
    timeZone,
    fmt,
  );
  const afterSummary = [afterPlace, afterDate].filter(Boolean).join(" · ");

  const beforePlace =
    suggestion.momentPlaceName?.trim() ||
    (suggestion.momentLat != null && suggestion.momentLng != null
      ? `${suggestion.momentLat.toFixed(3)}, ${suggestion.momentLng.toFixed(3)}`
      : null);
  const beforeDate = formatCompactMomentDate(
    suggestion.momentTakenAt,
    suggestion.momentTakenAtPrecision,
    timeZone,
    fmt,
  );
  const beforeSummary = [beforePlace, beforeDate].filter(Boolean).join(" · ");

  return (
    <div className="bg-background/90 flex flex-col gap-1.5 rounded-2xl p-1.5 ring-1 ring-black/8 ring-inset dark:ring-white/12">
      <label className="flex cursor-pointer items-center gap-2 pr-1">
        <input
          type="checkbox"
          checked={checked}
          onChange={() => {
            triggerLightHaptic();
            onToggle();
          }}
          className="accent-primary ml-1 size-4 shrink-0"
        />

        <div className="flex shrink-0 items-center gap-1">
          {suggestion.momentKind === "video" && !suggestion.momentThumbUrl ? (
            <span className="bg-muted text-muted-foreground grid size-10 place-items-center rounded-[10px]">
              <Film className="size-4" />
            </span>
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={suggestion.momentThumbUrl}
              alt=""
              className="bg-muted size-10 rounded-[10px] object-cover"
            />
          )}
          {suggestion.anchorThumbUrl && (
            <>
              <ArrowRight className="text-muted-foreground size-3 shrink-0" />
              {suggestion.anchorKind === "video" && !suggestion.anchorThumbUrl ? (
                <span className="bg-muted text-muted-foreground grid size-10 place-items-center rounded-[10px]">
                  <Film className="size-4" />
                </span>
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={suggestion.anchorThumbUrl}
                  alt=""
                  className="bg-muted size-10 rounded-[10px] object-cover"
                />
              )}
            </>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-foreground truncate text-xs font-semibold tabular-nums">
              {afterSummary || t("hasLocation")}
            </span>
            <span
              className={cn(
                "shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium",
                confidenceBadge.cls,
              )}
            >
              {confidenceBadge.label}
            </span>
          </div>

          {suggestion.isOverwrite && beforeSummary && (
            <p className="text-muted-foreground mt-0.5 flex items-center gap-1 truncate text-[11px] tabular-nums">
              <span className="line-through opacity-75">{beforeSummary}</span>
              <ArrowRight className="size-2.5 shrink-0" />
              <span className="text-foreground font-medium">{afterSummary}</span>
            </p>
          )}

          <p className="text-muted-foreground mt-0.5 flex items-center gap-1 truncate text-[11px]">
            <MapPin className="size-2.5 shrink-0" />
            <span className="truncate">{reasonLabel}</span>
          </p>

          {!suggestion.coLocationVerified && (
            <p className="text-dusk-ink mt-0.5 text-[10px] font-medium">
              {t("ldrUnverifiedWarning")}
            </p>
          )}
        </div>
      </label>

      {dateCandidates.length > 1 && (
        <div className="flex flex-wrap items-center gap-1 pl-7">
          {dateCandidates.map((cand, idx) => {
            const active = idx === selectedDateIndex;
            const label = fmt.ymd(momentYmd(cand.takenAt, "exact", timeZone), { year: true });
            return (
              <button
                key={`${cand.anchorId}-${idx}`}
                type="button"
                onClick={() => {
                  triggerLightHaptic();
                  onSelectDateCandidate(idx);
                }}
                className={cn(
                  "duration-fast ease-standard touch-manipulation rounded-full px-2 py-0.5 text-[10px] font-medium transition-colors active:scale-[0.97]",
                  active
                    ? "bg-primary text-primary-foreground font-semibold"
                    : "bg-muted text-muted-foreground hover:text-foreground",
                )}
              >
                {label} ({cand.anchorCount})
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
