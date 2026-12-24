"use client";

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  Calendar,
  Image as ImageIcon,
  MapPin,
  MessageCircle,
  ShieldCheck,
  Sparkles,
  UserRound,
  Zap,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { LATEST_PATCH, shouldShowPatchNotes, type PatchItemIcon } from "@/lib/changelog";
import { useTRPC } from "@/trpc/client";
import { useSpace } from "./space-context";

function ItemIcon({ icon }: { icon: PatchItemIcon }) {
  const cls = "text-dusk-ink size-4 shrink-0";
  switch (icon) {
    case "message":
      return <MessageCircle className={cls} />;
    case "calendar":
      return <Calendar className={cls} />;
    case "image":
      return <ImageIcon className={cls} />;
    case "zap":
      return <Zap className={cls} />;
    case "user":
      return <UserRound className={cls} />;
    case "shield":
      return <ShieldCheck className={cls} />;
    case "map":
      return <MapPin className={cls} />;
  }
}

export function PatchNotesDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("changelog");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto">
        <DialogHeader className="pb-2">
          <div className="mb-1 flex items-center gap-2">
            <span className="bg-primary/15 text-primary inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold">
              <Sparkles className="size-3.5" />v{LATEST_PATCH.version}
            </span>
          </div>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("subtitle")}</DialogDescription>
        </DialogHeader>

        <ul className="my-3 flex flex-col gap-3">
          {LATEST_PATCH.items.map((item) => (
            <li key={item.key} className="bg-muted/60 flex items-start gap-3 rounded-lg p-3">
              <span className="bg-background mt-0.5 grid size-8 shrink-0 place-items-center rounded-md">
                <ItemIcon icon={item.icon} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-foreground text-sm font-semibold">
                  {t(`items.${item.key}.title`)}
                </p>
                <p className="text-muted-foreground mt-0.5 text-xs leading-relaxed">
                  {t(`items.${item.key}.desc`)}
                </p>
              </div>
            </li>
          ))}
        </ul>

        <Button type="button" size="lg" className="w-full" onClick={() => onOpenChange(false)}>
          {t("confirm")}
        </Button>
      </DialogContent>
    </Dialog>
  );
}

/**
 * 첫 진입 시 계정 단위로 아직 보지 않은 최신 패치노트가 있으면 한 번만 띄운다.
 * 확인(닫기) 시 User.lastSeenPatchVersion을 기록해 다음 패치까지 다시 뜨지 않는다.
 */
export function PatchNotesAutoDialog({ isDemo }: { isDemo: boolean }) {
  const trpc = useTRPC();
  const { summary } = useSpace();
  const [open, setOpen] = useState(() =>
    shouldShowPatchNotes({
      userCreatedAt: summary.me.createdAt,
      lastSeenPatchVersion: summary.me.lastSeenPatchVersion,
      latestRelease: LATEST_PATCH,
      isDemo,
    }),
  );
  const [marked, setMarked] = useState(false);

  const markSeenMutation = useMutation(trpc.profile.markPatchSeen.mutationOptions());

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (!next && !marked) {
      setMarked(true);
      markSeenMutation.mutate({ version: LATEST_PATCH.version });
    }
  }

  return <PatchNotesDialog open={open} onOpenChange={handleOpenChange} />;
}
