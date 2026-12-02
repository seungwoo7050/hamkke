import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getSession } from "@/auth";
import { Logo } from "@/components/brand/logo";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { Button } from "@/components/ui/button";
import { isDemoModeEnabled } from "@/server/demo";
import { getCurrentPairingStatus } from "@/server/pairing/current-status";
import { startDemoAction } from "./actions";

export default async function DemoPage({ searchParams }: PageProps<"/demo">) {
  if (!isDemoModeEnabled()) {
    notFound();
  }

  const session = await getSession();
  if (session?.user) {
    const status = await getCurrentPairingStatus();
    redirect(status.status === "active" ? "/home" : "/onboarding");
  }

  const t = await getTranslations("demo");
  const { limited } = await searchParams;
  const limitedMinutes = typeof limited === "string" ? Number(limited) : NaN;

  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-8 px-6 py-12">
      <div className="flex items-center justify-between gap-3">
        <Logo className="text-xl" />
        <LocaleSwitcher />
      </div>

      <div className="flex flex-col gap-3">
        <h1 className="text-foreground text-3xl font-semibold tracking-tight">{t("title")}</h1>
        <p className="text-muted-foreground max-w-sm break-keep">{t("description")}</p>
      </div>

      <ul className="bg-muted/60 text-muted-foreground flex flex-col gap-2 rounded-2xl p-4 text-sm break-keep">
        <li>{t("pointPartner")}</li>
        <li>{t("pointBot")}</li>
        <li>{t("pointReset")}</li>
      </ul>

      {limitedMinutes > 0 && (
        <p role="alert" className="text-destructive text-sm">
          {t("rateLimited", { minutes: limitedMinutes })}
        </p>
      )}

      <form action={startDemoAction}>
        <Button type="submit" className="w-full">
          {t("start")}
        </Button>
      </form>

      <p className="text-muted-foreground text-center text-xs">
        <Link href="/login" className="text-foreground underline underline-offset-4">
          {t("backToLogin")}
        </Link>
      </p>
    </main>
  );
}
