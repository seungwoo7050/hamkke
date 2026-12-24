"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { Hourglass, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { DateField, localTodayValue } from "@/components/ui/date-field";
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from "@/components/ui/drawer";
import { Input } from "@/components/ui/input";
import { RollingNumber } from "@/components/ui/rolling-number";
import { useFormat } from "@/i18n/use-format";
import { dateOnly, daysBetween, todayIn } from "@/lib/datetime";
import { useNow } from "@/lib/use-now";
import type { AppRouter } from "@/server/trpc/routers/_app";
import { useTRPC } from "@/trpc/client";
import { EmptyRow, LoadingRow, Row, Section } from "./memories/section";
import { useMyTimeZone } from "./space-context";

type CountdownItem = inferRouterOutputs<AppRouter>["countdown"]["list"][number];

function ymdToValue(stored: Date | string) {
  const { y, m, d } = dateOnly(stored);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// PRD.md §3.4 "다음 만남까지 카운트다운" - 가장 가까운 목표일 하나를 크게
// (DESIGN.md §2 M3 Expressive 크기 대비), 나머지는 작은 줄로.
export function CountdownTracker({ openAdd = false }: { openAdd?: boolean }) {
  const trpc = useTRPC();
  const t = useTranslations("countdown");
  const tm = useTranslations("memories");
  const fmt = useFormat();
  const myTz = useMyTimeZone();
  const now = useNow();
  const listQuery = useQuery(trpc.countdown.list.queryOptions());
  const [editing, setEditing] = useState<CountdownItem | null>(null);
  const deleteMutation = useMutation(
    trpc.countdown.delete.mutationOptions({ onSuccess: () => listQuery.refetch() }),
  );

  const upcoming = useMemo(() => {
    if (!listQuery.data) return [];
    const today = todayIn(myTz, now);
    return listQuery.data
      .map((c) => {
        const target = dateOnly(c.targetDate);
        return { ...c, target, days: daysBetween(today, target) };
      })
      .filter((c) => c.days >= 0)
      .sort((a, b) => a.days - b.days);
  }, [listQuery.data, myTz, now]);

  const [next, ...rest] = upcoming;

  return (
    <Section
      title={t("title")}
      addTitle={t("addTitle")}
      defaultAddOpen={openAdd}
      renderAdd={(close) => <CountdownForm onDone={close} onSaved={() => listQuery.refetch()} />}
    >
      {listQuery.isPending ? (
        <LoadingRow />
      ) : next ? (
        <div
          role="button"
          tabIndex={0}
          aria-label={tm("edit", { title: next.title })}
          onClick={() => setEditing(next)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setEditing(next);
            }
          }}
          className="bg-sky-dusk duration-fast cursor-pointer touch-manipulation rounded-2xl p-5 text-left transition-transform active:scale-[0.99]"
        >
          <p className="text-dusk-ink text-sm font-medium">{next.title}</p>
          <p className="text-foreground mt-1 text-5xl font-bold tracking-tight">
            <RollingNumber value={next.days} format={(n) => fmt.ddayBig(n)} />
          </p>
          <div className="mt-1 flex items-center justify-between">
            <p className="text-muted-foreground text-sm">
              {fmt.ymd(next.target, { weekday: true, year: true })}
            </p>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={tm("delete", { title: next.title })}
              className="text-muted-foreground"
              onClick={(e) => {
                e.stopPropagation();
                deleteMutation.mutate({ id: next.id });
              }}
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        </div>
      ) : (
        <EmptyRow>{t("empty")}</EmptyRow>
      )}
      {rest.map((c) => (
        <div
          key={c.id}
          role="button"
          tabIndex={0}
          className="block w-full cursor-pointer text-left"
          onClick={() => setEditing(c)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setEditing(c);
            }
          }}
          aria-label={tm("edit", { title: c.title })}
        >
          <Row
            icon={<Hourglass className="text-dusk-ink size-5" />}
            title={c.title}
            sub={fmt.ymd(c.target, { year: true })}
            end={
              <>
                <span className="text-dusk-ink text-sm font-semibold">
                  <RollingNumber value={c.days} format={(n) => fmt.dday(n)} />
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={tm("delete", { title: c.title })}
                  className="text-muted-foreground"
                  onClick={(e) => {
                    e.stopPropagation();
                    deleteMutation.mutate({ id: c.id });
                  }}
                >
                  <Trash2 className="size-4" />
                </Button>
              </>
            }
          />
        </div>
      ))}
      <Drawer open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DrawerContent>
          <DrawerHeader className="pb-4">
            <DrawerTitle>{t("editTitle")}</DrawerTitle>
          </DrawerHeader>
          {editing && (
            <CountdownForm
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

function CountdownForm({
  initial,
  onDone,
  onSaved,
}: {
  initial?: CountdownItem;
  onDone: () => void;
  onSaved: () => void;
}) {
  const trpc = useTRPC();
  const t = useTranslations("countdown");
  const tm = useTranslations("memories");
  const [title, setTitle] = useState(() => initial?.title ?? t("defaultTitle"));
  const [targetDate, setTargetDate] = useState(() =>
    initial ? ymdToValue(initial.targetDate) : localTodayValue(),
  );
  const createMutation = useMutation(
    trpc.countdown.create.mutationOptions({
      onSuccess: () => {
        onSaved();
        onDone();
      },
    }),
  );
  const updateMutation = useMutation(
    trpc.countdown.update.mutationOptions({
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
          updateMutation.mutate({ id: initial.id, title: title.trim(), targetDate });
        } else {
          createMutation.mutate({ title: title.trim(), targetDate });
        }
      }}
    >
      <Input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder={t("placeholder")}
      />
      <DateField
        label={t("dateLabel")}
        value={targetDate}
        onChange={setTargetDate}
        alwaysShowYear
      />
      <Button type="submit" size="lg" disabled={!title.trim() || pending}>
        {initial ? tm("save") : tm("add")}
      </Button>
    </form>
  );
}
