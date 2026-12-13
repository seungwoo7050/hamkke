"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Check, LogOut, MapPin, Pencil, Sparkles, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from "@/components/ui/drawer";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { LEGAL_SLUGS } from "@/legal/slugs";
import { LATEST_PATCH } from "@/lib/changelog";
import { useTRPC } from "@/trpc/client";
import { signOutAction } from "./actions";
import { BillingSection } from "./billing-section";
import { DeleteAccountSection } from "./delete-account-section";
import { GeofenceManager } from "./geofence-manager";
import { LanguageSection } from "./language-section";
import { useLocationSharing } from "./location-context";
import { NotificationSection } from "./notification-section";
import { PatchNotesDialog } from "./patch-notes-dialog";
import { PersonAvatar } from "./person-avatar";
import { displayName, usePartnerName, useSpace } from "./space-context";

// 설정성 기능(위치공유·도착 알림 장소·구독·로그아웃)은 탭이나 홈 본문에 두지
// 않고 우상단 아바타에서 여는 이 시트에만 모은다(DESIGN.md §4, Calm
// Technology - 거의 안 쓰는 것은 시야 밖으로).
export function SettingsSheet() {
  const { summary } = useSpace();
  const { sharing, toggleSharing, togglePending } = useLocationSharing();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [patchNotesOpen, setPatchNotesOpen] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(summary.me.name ?? "");
  const [savedName, setSavedName] = useState<string | null>(null);
  const tl = useTranslations("legal");
  const trpc = useTRPC();
  // 위치 제공 내역(위치정보법 §19) - 30일마다 알림으로도 보내지만 언제든 여기서 본다.
  // 시트가 닫혀 있는 첫 마운트에서는 조회하지 않고, 설정 시트를 열었을 때만 불러온다.
  const provided = useQuery({
    ...trpc.location.providedRecently.queryOptions(),
    enabled: open && sharing,
  });
  const t = useTranslations("settings");
  const tc = useTranslations("common");
  const myName = savedName ?? displayName(summary.me, tc("me"));
  const partnerName = usePartnerName();

  const setNameMutation = useMutation(
    trpc.profile.setName.mutationOptions({
      onSuccess: ({ name }) => {
        setSavedName(name);
        setEditingName(false);
        toast(t("nameSaved"));
        router.refresh();
      },
      onError: () => toast.error(t("nameFailed")),
    }),
  );

  function startEditName() {
    setNameDraft(savedName ?? summary.me.name ?? "");
    setEditingName(true);
  }

  return (
    <>
      <Drawer
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setEditingName(false);
        }}
      >
        <DrawerTrigger aria-label={t("open")} className="rounded-full">
          <PersonAvatar person={summary.me} who="me" fallback={tc("me")} />
        </DrawerTrigger>
        <DrawerContent>
          <div className="overflow-y-auto">
            <DrawerHeader className="flex-row items-center gap-3 pb-3">
              <PersonAvatar person={summary.me} who="me" size={48} fallback={tc("me")} />
              <div className="min-w-0 flex-1">
                {editingName ? (
                  <form
                    className="flex items-center gap-1.5"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!nameDraft.trim()) return;
                      setNameMutation.mutate({ name: nameDraft.trim() });
                    }}
                  >
                    <Input
                      value={nameDraft}
                      onChange={(e) => setNameDraft(e.target.value)}
                      maxLength={30}
                      placeholder={t("namePlaceholder")}
                      aria-label={t("nameLabel")}
                      className="h-9 text-sm"
                      autoFocus
                    />
                    <Button
                      type="submit"
                      size="icon-sm"
                      aria-label={t("nameSave")}
                      disabled={!nameDraft.trim() || setNameMutation.isPending}
                    >
                      <Check className="size-4" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("nameCancel")}
                      onClick={() => setEditingName(false)}
                    >
                      <X className="size-4" />
                    </Button>
                  </form>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <DrawerTitle className="truncate">{myName}</DrawerTitle>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t("editName")}
                      className="text-muted-foreground shrink-0"
                      onClick={startEditName}
                    >
                      <Pencil className="size-3.5" />
                    </Button>
                  </div>
                )}
                <DrawerDescription>{t("together", { name: partnerName })}</DrawerDescription>
              </div>
            </DrawerHeader>

            <div className="divide-muted flex flex-col divide-y">
              <label className="flex items-center gap-3 py-3">
                <MapPin className="text-dusk-ink size-5" />
                <div className="flex-1">
                  <p className="text-foreground text-base font-medium">{t("locationSharing")}</p>
                  <p className="text-muted-foreground text-sm">
                    {t("locationSharingSub", { name: partnerName })}
                  </p>
                  {sharing && provided.data ? (
                    <p className="text-muted-foreground text-xs">
                      {t("locationProvided", { name: partnerName, count: provided.data })}
                    </p>
                  ) : null}
                </div>
                <Switch
                  checked={sharing}
                  disabled={togglePending}
                  onCheckedChange={() => void toggleSharing()}
                />
              </label>
              <GeofenceManager />
              <NotificationSection />
              <LanguageSection />
              <BillingSection />
              <div className="py-2">
                <Button
                  type="button"
                  variant="ghost"
                  className="-mx-3.5 w-[calc(100%+1.75rem)] justify-start"
                  onClick={() => {
                    setOpen(false);
                    setPatchNotesOpen(true);
                  }}
                >
                  <Sparkles className="text-dusk-ink size-5" />
                  <span>{t("whatsNew", { version: LATEST_PATCH.version })}</span>
                </Button>
              </div>
              <form action={signOutAction} className="py-2">
                <Button type="submit" variant="ghost" className="text-destructive -mx-3.5">
                  <LogOut className="size-5" /> {t("signOut")}
                </Button>
              </form>
              <div className="pb-2">
                <DeleteAccountSection partnerName={summary.partner ? partnerName : undefined} />
              </div>
              {/* 정책 문서는 시트 맨 아래 조용한 링크로(설정성 정보, DESIGN.md §4). */}
              <nav
                aria-label={tl("others")}
                className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 pt-3 pb-2 text-xs"
              >
                {LEGAL_SLUGS.map((slug) => (
                  <Link
                    key={slug}
                    href={`/legal/${slug}`}
                    className="underline-offset-4 hover:underline"
                  >
                    {tl(slug)}
                  </Link>
                ))}
              </nav>
            </div>
          </div>
        </DrawerContent>
      </Drawer>
      <PatchNotesDialog open={patchNotesOpen} onOpenChange={setPatchNotesOpen} />
    </>
  );
}
