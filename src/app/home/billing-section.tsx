"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Crown } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useFormat } from "@/i18n/use-format";
import { isNearLimit } from "@/lib/plan-usage";
import { useTRPC } from "@/trpc/client";
import { useCanCheckoutHere, useStartCheckout } from "./use-start-checkout";

// 구독 시작은 Checkout, 해지/결제수단 변경은 Customer Portal로 위임한다
// (ARCHITECTURE.md §6 - 자체 UI로 결제 로직을 구현하지 않는다). 설정성
// 기능이라 홈이 아니라 설정 시트의 한 줄로 둔다(DESIGN.md §4).
export function BillingSection() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const t = useTranslations("billing");
  const fmt = useFormat();
  const { data: subscription } = useQuery(trpc.billing.status.queryOptions());
  const { data: usage } = useQuery(trpc.billing.usage.queryOptions());
  const checkout = useStartCheckout();
  const canCheckout = useCanCheckoutHere();
  const portalMutation = useMutation(
    trpc.billing.createPortalSession.mutationOptions({
      onSuccess: ({ url }) => {
        window.location.assign(url);
      },
      onError: (err) =>
        toast.error(err.data?.code === "TOO_MANY_REQUESTS" ? err.message : t("portalFailed")),
    }),
  );
  const autoPruneMutation = useMutation(
    trpc.billing.setAutoPruneChatMedia.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries(trpc.billing.usage.queryFilter());
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  const hasStripeSub = subscription?.status === "active";
  const unlimited = usage?.unlimited === true;
  const premium = hasStripeSub || usage?.premium === true;
  // 유료 플랜이 닫혀 있으면(src/lib/plan.ts isPremiumOpen) 결제 버튼 대신 곧 열린다고만.
  // 사용량을 받기 전에는 버튼을 내지 않는다 - 닫혀 있을 때 잠깐 보였다 사라지지 않게.
  const open = usage?.open === true;

  const planTitle = unlimited ? t("unlimitedPlan") : premium ? t("premium") : t("free");
  const planSub = unlimited ? t("unlimitedPlanSub") : premium ? t("premiumSub") : t("freeSub");

  return (
    <div className="py-3">
      <div className="flex items-center gap-3">
        <Crown className="text-dusk-ink size-5" />
        <div className="flex-1">
          <p className="text-foreground text-base font-medium">{planTitle}</p>
          <p className="text-muted-foreground text-sm">{planSub}</p>
        </div>
        {hasStripeSub ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => portalMutation.mutate()}
            disabled={portalMutation.isPending}
          >
            {t("manage")}
          </Button>
        ) : unlimited ? null : open && canCheckout ? (
          <Button
            type="button"
            size="sm"
            onClick={() => void checkout.start()}
            disabled={checkout.pending}
          >
            {t("upgrade")}
          </Button>
        ) : !open && usage ? (
          <span className="text-muted-foreground text-sm">{t("soon")}</span>
        ) : null}
      </div>
      {usage && (
        // 한도에 부딪힌 뒤 토스트로 알던 걸 미리 보이게(PRD §3.5). 한도 근처면
        // 숫자만 ember로 - 경고 배너 대신 조용하게. 저장 공간은 프리미엄에도 상한이
        // 있어 두 요금제 모두 보여 주고, 무제한 우회 공간은 상한 바 없이 사용량만 표시한다.
        <dl className="mt-3 ml-8 flex flex-col gap-2">
          {[
            ...(usage.premium || usage.unlimited ? [] : usage.items).map((item) => ({
              key: item.key,
              item,
              value: `${item.used}/${item.limit}`,
            })),
            {
              key: "storage" as const,
              item: usage.storage,
              value:
                usage.storage.limit === null
                  ? `${fmt.bytes(usage.storage.used)} / ${t("unlimitedLabel")}`
                  : `${fmt.bytes(usage.storage.used)} / ${fmt.bytes(usage.storage.limit)}`,
            },
          ].map(({ key, item, value }) => {
            const near = isNearLimit(item);
            const limit = item.limit;
            return (
              <div key={key} className="flex flex-col gap-1">
                <div className="flex justify-between text-sm">
                  <dt className="text-muted-foreground">{t(`usage.${key}`)}</dt>
                  <dd className={near ? "text-primary font-semibold" : "text-foreground"}>
                    {value}
                  </dd>
                </div>
                {limit !== null && (
                  <div className="bg-muted h-1 overflow-hidden rounded-full" aria-hidden>
                    <div
                      className={`duration-slow ease-standard h-full rounded-full transition-[width] ${near ? "bg-primary" : "bg-dusk-ink/50"}`}
                      style={{ width: `${Math.min(100, (item.used / limit) * 100)}%` }}
                    />
                  </div>
                )}
              </div>
            );
          })}
          {usage.storage.used > 0 && (
            <p className="text-muted-foreground text-xs">
              {t("usage.breakdown", {
                moments: fmt.bytes(usage.storageBreakdown.moments),
                chat: fmt.bytes(usage.storageBreakdown.chatOnly),
              })}
            </p>
          )}
          <div className="border-border/60 mt-1 flex items-start justify-between gap-3 border-t pt-2.5">
            <div className="min-w-0 flex-1">
              <label
                htmlFor="auto-prune-chat-media"
                className="text-foreground block text-sm font-medium"
              >
                {t("autoPruneTitle")}
              </label>
              <p className="text-muted-foreground mt-0.5 text-xs leading-relaxed">
                {t("autoPruneDesc")}
              </p>
            </div>
            <Switch
              id="auto-prune-chat-media"
              checked={usage.autoPruneChatMedia}
              disabled={autoPruneMutation.isPending}
              onCheckedChange={(checked) => autoPruneMutation.mutate({ enabled: checked })}
            />
          </div>
        </dl>
      )}
    </div>
  );
}
