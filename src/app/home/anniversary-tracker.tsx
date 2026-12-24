"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { Gift, Heart, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DateField, localTodayValue } from "@/components/ui/date-field";
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from "@/components/ui/drawer";
import { Input } from "@/components/ui/input";
import { RollingNumber } from "@/components/ui/rolling-number";
import { useFormat } from "@/i18n/use-format";
import { dateOnly, daysBetween, nextOccurrence, todayIn } from "@/lib/datetime";
import { useNow } from "@/lib/use-now";
import type { AppRouter } from "@/server/trpc/routers/_app";
import { useTRPC } from "@/trpc/client";
import { EmptyRow, LoadingRow, Row, Section } from "./memories/section";
import { useMyTimeZone } from "./space-context";

type AnniversaryItem = inferRouterOutputs<AppRouter>["anniversary"]["list"][number];

function ymdToValue(stored: Date | string) {
  const { y, m, d } = dateOnly(stored);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// 정확한 시각 push 스케줄러가 아직 없어 "다가오는 기념일"은 매 렌더링마다
// 내 시간대의 오늘 기준으로 다시 계산한다(src/lib/datetime.ts).
// 매년 반복 기념일이라도 최초 시작 연도(예: 2022년 3월 14일 · 매년 · 4주년)를 함께 보여준다.
export function AnniversaryTracker({ openAdd = false }: { openAdd?: boolean }) {
  const trpc = useTRPC();
  const t = useTranslations("anniversary");
  const tm = useTranslations("memories");
  const fmt = useFormat();
  const myTz = useMyTimeZone();
  const now = useNow();
  const listQuery = useQuery(trpc.anniversary.list.queryOptions());
  const [editing, setEditing] = useState<AnniversaryItem | null>(null);
  const deleteMutation = useMutation(
    trpc.anniversary.delete.mutationOptions({ onSuccess: () => listQuery.refetch() }),
  );

  const sorted = useMemo(() => {
    if (!listQuery.data) return [];
    const today = todayIn(myTz, now);
    return [...listQuery.data]
      .map((a) => {
        const origin = dateOnly(a.date);
        const occurrence = nextOccurrence(origin, a.recurring, today);
        return { ...a, origin, occurrence, days: daysBetween(today, occurrence) };
      })
      .filter((a) => a.days >= 0)
      .sort((a, b) => a.days - b.days);
  }, [listQuery.data, myTz, now]);

  return (
    <Section
      title={t("title")}
      addTitle={t("addTitle")}
      defaultAddOpen={openAdd}
      renderAdd={(close) => <AnniversaryForm onDone={close} onSaved={() => listQuery.refetch()} />}
    >
      {listQuery.isPending ? (
        <LoadingRow />
      ) : sorted.length === 0 ? (
        <EmptyRow>{t("empty")}</EmptyRow>
      ) : (
        sorted.map((a) => {
          const originStr = fmt.ymd(a.origin, { year: true });
          const years = a.occurrence.y - a.origin.y;
          const sub = a.recurring
            ? years > 0
              ? t("everyYearCount", { date: originStr, count: fmt.ordinal(years) })
              : t("everyYear", { date: originStr })
            : fmt.ymd(a.occurrence, { year: true });

          return (
            <div
              key={a.id}
              role="button"
              tabIndex={0}
              className="block w-full cursor-pointer text-left"
              onClick={() => setEditing(a)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setEditing(a);
                }
              }}
              aria-label={tm("edit", { title: a.title })}
            >
              <Row
                icon={
                  a.recurring ? (
                    <Gift className="text-dusk-ink size-5" />
                  ) : (
                    <Heart className="text-ember size-5" />
                  )
                }
                title={a.title}
                sub={sub}
                end={
                  <>
                    <span className="text-dusk-ink text-sm font-semibold">
                      <RollingNumber value={a.days} format={(n) => fmt.dday(n)} />
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={tm("delete", { title: a.title })}
                      className="text-muted-foreground"
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteMutation.mutate({ id: a.id });
                      }}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </>
                }
              />
            </div>
          );
        })
      )}
      <Drawer open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DrawerContent>
          <DrawerHeader className="pb-4">
            <DrawerTitle>{t("editTitle")}</DrawerTitle>
          </DrawerHeader>
          {editing && (
            <AnniversaryForm
              key={editing.id}
              initial={editing}
              onDone={() => setEditing(null)}
              onSaved={() => listQuery.refetch()}
            />
          )}
        </DrawerContent>
      </Drawer>
    </Section>
  );
}

function AnniversaryForm({
  initial,
  onDone,
  onSaved,
}: {
  initial?: AnniversaryItem;
  onDone: () => void;
  onSaved: () => void;
}) {
  const trpc = useTRPC();
  const t = useTranslations("anniversary");
  const tm = useTranslations("memories");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [date, setDate] = useState(() => (initial ? ymdToValue(initial.date) : localTodayValue()));
  const [recurring, setRecurring] = useState(initial?.recurring ?? true);

  const createMutation = useMutation(
    trpc.anniversary.create.mutationOptions({
      onSuccess: () => {
        onSaved();
        onDone();
      },
    }),
  );
  const updateMutation = useMutation(
    trpc.anniversary.update.mutationOptions({
      onSuccess: () => {
        onSaved();
        onDone();
      },
    }),
  );
  const pending = createMutation.isPending || updateMutation.isPending;

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!title.trim()) return;
        if (initial) {
          updateMutation.mutate({ id: initial.id, title: title.trim(), date, recurring });
        } else {
          createMutation.mutate({ title: title.trim(), date, recurring });
        }
      }}
    >
      <Input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder={t("placeholder")}
      />
      <DateField label={t("dateLabel")} value={date} onChange={setDate} alwaysShowYear />
      <label className="text-foreground flex items-center gap-2 text-sm">
        <Checkbox checked={recurring} onCheckedChange={(checked) => setRecurring(!!checked)} />
        {t("recurring")}
      </label>
      <Button type="submit" size="lg" disabled={!title.trim() || pending}>
        {initial ? tm("save") : tm("add")}
      </Button>
    </form>
  );
}
