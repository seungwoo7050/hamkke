"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { TRPCClientError } from "@trpc/client";
import {
  ArrowRight,
  Check,
  Film,
  Image as ImageIcon,
  Loader2,
  MapPin,
  Play,
  Send,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Input } from "@/components/ui/input";
import { useFormat } from "@/i18n/use-format";
import {
  buildTripShareSnapshotFromTrip,
  pickTripCoverMoments,
  SHARE_COMMENT_MAX_LENGTH,
} from "@/lib/chat-share";
import { momentYmd } from "@/lib/datetime";
import { classifyMediaOrientation } from "@/lib/media-aspect";
import { triggerLightHaptic } from "@/lib/motion";
import type { TravelTrip } from "@/lib/travel-rewind";
import { useTRPC } from "@/trpc/client";
import type { MapMoment } from "./moment-map";

export type ChatShareTarget =
  { kind: "moment"; moment: MapMoment } | { kind: "trip"; trip: TravelTrip };

function ChatShareSheetBody({
  target,
  timeZone,
  onClose,
}: {
  target: ChatShareTarget;
  timeZone: string;
  onClose: () => void;
}) {
  const t = useTranslations("moments");
  const fmt = useFormat();
  const router = useRouter();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [comment, setComment] = useState("");
  const [sent, setSent] = useState(false);
  const [naturalDims, setNaturalDims] = useState<Record<string, { w: number; h: number }>>({});

  const shareMomentMutation = useMutation(
    trpc.chat.shareMoment.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries(trpc.chat.pathFilter());
        triggerLightHaptic();
        setSent(true);
      },
      onError: (err) => {
        toast.error(err instanceof TRPCClientError ? err.message : t("shareFailed"));
      },
    }),
  );

  const shareTripMutation = useMutation(
    trpc.chat.shareTrip.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries(trpc.chat.pathFilter());
        triggerLightHaptic();
        setSent(true);
      },
      onError: (err) => {
        toast.error(err instanceof TRPCClientError ? err.message : t("shareFailed"));
      },
    }),
  );

  const isPending = shareMomentMutation.isPending || shareTripMutation.isPending;

  function handleSend() {
    if (isPending || sent) return;
    const trimmed = comment.trim();
    if (target.kind === "moment") {
      shareMomentMutation.mutate({
        momentId: target.moment.id,
        comment: trimmed || undefined,
      });
    } else {
      const snap = buildTripShareSnapshotFromTrip(target.trip);
      shareTripMutation.mutate({
        anchorMomentId: snap.anchorMomentId,
        comment: trimmed || undefined,
        title: snap.title,
        startAt: snap.startAt,
        endAt: snap.endAt,
        momentCount: snap.momentCount,
        stopCount: snap.stopCount,
        totalDistanceKm: snap.totalDistanceKm,
        coverMomentIds: snap.coverMomentIds,
      });
    }
  }

  if (sent) {
    return (
      <div className="flex flex-col items-center gap-4 py-4 text-center">
        <span className="bg-primary/12 text-primary grid size-11 place-items-center rounded-full">
          <Check className="size-5" />
        </span>
        <p className="text-foreground text-base font-semibold">{t("sharedToChatToast")}</p>
        <div className="flex w-full gap-2">
          <Button type="button" variant="outline" className="flex-1 rounded-xl" onClick={onClose}>
            {t("continueViewingAction")}
          </Button>
          <Button
            type="button"
            className="flex-1 rounded-xl"
            onClick={() => {
              onClose();
              router.push("/home/chat");
            }}
          >
            <span>{t("goToChatAction")}</span>
            <ArrowRight className="size-4" />
          </Button>
        </div>
      </div>
    );
  }

  const tripCovers = target.kind === "trip" ? pickTripCoverMoments(target.trip, 3) : [];
  const momentDateLabel =
    target.kind === "moment"
      ? fmt.ymd(
          momentYmd(
            target.moment.takenAt ?? target.moment.createdAt,
            target.moment.takenAt ? (target.moment.takenAtPrecision ?? "exact") : "exact",
            timeZone,
          ),
          { year: true },
        )
      : null;

  const tripDateLabel =
    target.kind === "trip"
      ? (() => {
          const s = momentYmd(new Date(target.trip.startAt), "exact", timeZone);
          const e = momentYmd(new Date(target.trip.endAt), "exact", timeZone);
          const sText = fmt.ymd(s, { year: true });
          const eText = fmt.ymd(e, { year: s.y !== e.y });
          return s.y === e.y && s.m === e.m && s.d === e.d ? sText : `${sText} – ${eText}`;
        })()
      : null;

  const momentOrientation =
    target.kind === "moment"
      ? classifyMediaOrientation(
          target.moment.width ?? naturalDims[target.moment.id]?.w,
          target.moment.height ?? naturalDims[target.moment.id]?.h,
        )
      : null;
  const momentHasLocation =
    target.kind === "moment" &&
    ((target.moment.lat !== null && target.moment.lng !== null) ||
      Boolean(target.moment.placeName?.trim()));

  const singleTripCover = target.kind === "trip" && tripCovers.length === 1 ? tripCovers[0]! : null;
  const singleTripCoverOrientation = singleTripCover
    ? classifyMediaOrientation(
        singleTripCover.width ?? naturalDims[singleTripCover.id]?.w,
        singleTripCover.height ?? naturalDims[singleTripCover.id]?.h,
      )
    : null;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        handleSend();
      }}
      className="flex flex-col gap-3.5"
    >
      {target.kind === "moment" ? (
        <div className="border-border/70 bg-card flex items-center gap-3 rounded-2xl border p-2.5">
          <div
            className={cn(
              "bg-muted relative shrink-0 overflow-hidden rounded-xl ring-1 ring-black/8 dark:ring-white/12",
              momentOrientation === "landscape" ? "aspect-[4/3] w-20" : "aspect-[3/4] w-14",
            )}
          >
            {target.moment.thumbUrl || target.moment.mediaKind === "image" ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={target.moment.thumbUrl ?? target.moment.mediaUrl}
                alt={target.moment.caption ?? t("altDefault")}
                onLoad={(e) => {
                  if (target.moment.width != null && target.moment.height != null) return;
                  const img = e.currentTarget;
                  if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                    setNaturalDims((prev) =>
                      prev[target.moment.id]
                        ? prev
                        : {
                            ...prev,
                            [target.moment.id]: { w: img.naturalWidth, h: img.naturalHeight },
                          },
                    );
                  }
                }}
                className="size-full object-cover"
              />
            ) : (
              <span className="grid size-full place-items-center bg-zinc-900 text-zinc-50">
                <Film className="size-5 opacity-80" />
              </span>
            )}
            {target.moment.mediaKind === "video" && target.moment.thumbUrl && (
              <span className="absolute right-1 bottom-1 grid size-4 place-items-center rounded-full bg-zinc-900/70 text-zinc-50">
                <Play className="ml-0.5 size-2.5 fill-current" />
              </span>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-foreground flex items-center gap-1 text-xs font-semibold">
              {momentHasLocation ? (
                <MapPin className="text-ember size-3.5 shrink-0" />
              ) : (
                <ImageIcon className="text-primary size-3.5 shrink-0" />
              )}
              <span className="truncate">
                {target.moment.placeName?.trim() ||
                  (target.moment.lat != null && target.moment.lng != null
                    ? `${target.moment.lat.toFixed(4)}, ${target.moment.lng.toFixed(4)}`
                    : t("altDefault"))}
              </span>
            </p>
            {momentDateLabel && (
              <p className="text-muted-foreground mt-0.5 text-[11px] tabular-nums">
                {momentDateLabel}
              </p>
            )}
            {target.moment.caption && (
              <p className="text-muted-foreground mt-1 truncate text-xs">{target.moment.caption}</p>
            )}
          </div>
        </div>
      ) : (
        <div className="border-border/70 bg-card flex flex-col gap-2.5 rounded-2xl border p-3">
          {tripCovers.length > 0 && (
            <div
              className={cn(
                "grid gap-1.5",
                tripCovers.length === 1
                  ? singleTripCoverOrientation === "landscape"
                    ? "w-full grid-cols-1"
                    : "mx-auto w-full max-w-36 grid-cols-1"
                  : tripCovers.length === 2
                    ? "mx-auto w-full max-w-72 grid-cols-2"
                    : "w-full grid-cols-3",
              )}
            >
              {tripCovers.map((m) => {
                const src = m.thumbUrl ?? (m.mediaKind === "image" ? m.mediaUrl : null);
                const isSingleLandscape =
                  tripCovers.length === 1 && singleTripCoverOrientation === "landscape";
                return (
                  <div
                    key={m.id}
                    className={cn(
                      "bg-muted relative overflow-hidden rounded-lg ring-1 ring-black/8 dark:ring-white/12",
                      isSingleLandscape ? "aspect-[4/3] max-h-44 w-full" : "aspect-[3/4] w-full",
                    )}
                  >
                    {src ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={src}
                        alt=""
                        onLoad={(e) => {
                          if (m.width != null && m.height != null) return;
                          const img = e.currentTarget;
                          if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                            setNaturalDims((prev) =>
                              prev[m.id]
                                ? prev
                                : {
                                    ...prev,
                                    [m.id]: { w: img.naturalWidth, h: img.naturalHeight },
                                  },
                            );
                          }
                        }}
                        className="size-full object-cover"
                      />
                    ) : (
                      <span className="grid size-full place-items-center bg-zinc-900 text-zinc-50">
                        <Film className="size-4 opacity-80" />
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          <div className="min-w-0">
            <p className="text-foreground flex items-center gap-1.5 text-sm font-semibold">
              <Play className="text-primary size-3.5 shrink-0 fill-current" />
              <span className="truncate">
                {target.trip.title?.trim() || t("rewindTripDefault", { index: 1 })}
              </span>
            </p>
            {tripDateLabel && (
              <p className="text-muted-foreground mt-0.5 text-[11px] tabular-nums">
                {tripDateLabel}
              </p>
            )}
            <p className="text-muted-foreground mt-1 text-xs tabular-nums">
              {t("shareTripSummary", {
                stops: target.trip.stops.length,
                count: target.trip.momentCount,
                distance: fmt.distance(Math.round(target.trip.totalDistanceKm)),
              })}
            </p>
          </div>
        </div>
      )}

      <Input
        value={comment}
        onChange={(e) => setComment(e.target.value)}
        maxLength={SHARE_COMMENT_MAX_LENGTH}
        placeholder={t("shareCommentPlaceholder")}
        disabled={isPending}
      />

      <Button type="submit" className="w-full rounded-xl" disabled={isPending}>
        {isPending ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
        <span>{isPending ? t("shareSending") : t("shareSendAction")}</span>
      </Button>
    </form>
  );
}

export function ChatShareSheet({
  target,
  timeZone,
  onClose,
}: {
  target: ChatShareTarget | null;
  timeZone: string;
  onClose: () => void;
}) {
  const t = useTranslations("moments");
  const targetKey = target
    ? target.kind === "moment"
      ? `m:${target.moment.id}`
      : `t:${target.trip.id}`
    : "empty";

  return (
    <Drawer
      shouldScaleBackground={false}
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DrawerContent>
        <div className="chat-scrollbar min-h-0 flex-1 overflow-y-auto">
          <DrawerHeader className="pb-3">
            <DrawerTitle>
              {target?.kind === "trip" ? t("shareSheetTripTitle") : t("shareSheetMomentTitle")}
            </DrawerTitle>
            <DrawerDescription>{t("shareSheetDesc")}</DrawerDescription>
          </DrawerHeader>
          {target && (
            <ChatShareSheetBody
              key={targetKey}
              target={target}
              timeZone={timeZone}
              onClose={onClose}
            />
          )}
        </div>
      </DrawerContent>
    </Drawer>
  );
}
