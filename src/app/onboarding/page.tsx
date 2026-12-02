import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getSession } from "@/auth";
import { SceneIllustration } from "@/components/brand/scene-illustration";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { getCurrentPairingStatus } from "@/server/pairing/current-status";
import { PairingPanel } from "./pairing-panel";

export default async function OnboardingPage() {
  const session = await getSession();
  if (!session?.user) {
    redirect("/login");
  }

  const status = await getCurrentPairingStatus();
  if (status.status === "active") {
    redirect("/home");
  }
  const t = await getTranslations("onboarding");

  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-8 px-6 py-12">
      <div className="flex justify-end">
        <LocaleSwitcher />
      </div>
      {/* 떨어져 있어도 휴대폰 너머로 실이 이어진 두 사람 - 연결하면 나란히 앉는다. */}
      <div className="bg-sky-day/55 ring-border/70 dark:bg-muted/60 w-full max-w-md overflow-hidden rounded-3xl p-4 ring-1">
        <SceneIllustration scene="apart" sizes="(min-width: 30rem) 28rem, 100vw" priority />
      </div>
      <div className="flex flex-col gap-3">
        <h1 className="text-foreground text-3xl font-semibold tracking-tight">{t("title")}</h1>
        <p className="text-muted-foreground max-w-sm">{t("description")}</p>
      </div>

      <PairingPanel initialStatus={status} />
    </main>
  );
}
