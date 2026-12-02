import { getTranslations } from "next-intl/server";
import { exitDemoAction } from "@/app/demo/actions";

export async function DemoBanner() {
  const t = await getTranslations("demo");

  return (
    <div
      role="status"
      className="bg-muted/80 text-muted-foreground border-border flex shrink-0 items-center justify-between gap-3 border-b px-4 py-2 text-xs"
    >
      <span className="truncate">{t("banner")}</span>
      <form action={exitDemoAction}>
        <button
          type="submit"
          className="text-foreground shrink-0 font-medium underline underline-offset-4"
        >
          {t("exit")}
        </button>
      </form>
    </div>
  );
}
