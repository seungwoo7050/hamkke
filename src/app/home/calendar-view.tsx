"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { Calendar, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DateTimeField } from "@/components/ui/date-field";
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from "@/components/ui/drawer";
import { Input } from "@/components/ui/input";
import { type Formatters } from "@/i18n/format";
import { useFormat } from "@/i18n/use-format";
import { daysBetween, todayIn, toLocalInputValue } from "@/lib/datetime";
import { useNow } from "@/lib/use-now";
import type { AppRouter } from "@/server/trpc/routers/_app";
import { useTRPC } from "@/trpc/client";
import { EmptyRow, LoadingRow, Row, Section } from "./memories/section";
import { useMyTimeZone, usePartnerName, useSpace } from "./space-context";

type CalendarEventItem = inferRouterOutputs<AppRouter>["calendar"]["list"][number];

function hoursFromNow(h: number) {
  const d = new Date();
  d.setMinutes(0, 0, 0);
  d.setHours(d.getHours() + h);
  return toLocalInputValue(d);
}

// 상대 쪽은 시각만 - 날짜가 내 쪽과 달라질 때만 요일을 붙인다(한 줄에 담기게).
function formatPartner(fmt: Formatters, date: Date, myTz: string, partnerTz: string) {
  const mine = todayIn(myTz, date);
  const theirs = todayIn(partnerTz, date);
  const time = fmt.time(date, partnerTz);
  return daysBetween(mine, theirs) === 0 ? time : `${fmt.weekday(theirs)} ${time}`;
}

// 달력 그리드 대신 다가오는 순 리스트로 단순화했다(PRD.md §3.4 범위).
// 같은 일정을 두 사람 시간대로 나란히 보여준다 - "양쪽 시간대 자동 변환".
export function CalendarView() {
  const trpc = useTRPC();
  const myTz = useMyTimeZone();
  const { summary } = useSpace();
  const partnerTz = summary.partner?.timezone ?? null;
  const partnerName = usePartnerName();
  const t = useTranslations("calendar");
  const tm = useTranslations("memories");
  const fmt = useFormat();

  const listQuery = useQuery(trpc.calendar.list.queryOptions());
  const [editing, setEditing] = useState<CalendarEventItem | null>(null);
  const deleteMutation = useMutation(
    trpc.calendar.delete.mutationOptions({ onSuccess: () => listQuery.refetch() }),
  );

  const now = useNow();
  const upcoming = useMemo(
    () => (listQuery.data ?? []).filter((e) => new Date(e.endAt) >= now),
    [listQuery.data, now],
  );

  return (
    <Section
      title={t("title")}
      addTitle={t("addTitle")}
      renderAdd={(close) => <CalendarForm onDone={close} onSaved={() => listQuery.refetch()} />}
    >
      {listQuery.isPending ? (
        <LoadingRow />
      ) : upcoming.length === 0 ? (
        <EmptyRow>{t("empty")}</EmptyRow>
      ) : (
        upcoming.map((event) => {
          const start = new Date(event.startAt);
          const mine = fmt.dateTime(start, myTz);
          const theirs =
            partnerTz && partnerTz !== myTz
              ? ` · ${t("partnerTime", {
                  name: partnerName,
                  time: formatPartner(fmt, start, myTz, partnerTz),
                })}`
              : "";
          return (
            <div
              key={event.id}
              role="button"
              tabIndex={0}
              className="block w-full cursor-pointer text-left"
              onClick={() => setEditing(event)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setEditing(event);
                }
              }}
              aria-label={tm("edit", { title: event.title })}
            >
              <Row
                icon={<Calendar className="text-dusk-ink size-5" />}
                title={event.title}
                sub={`${mine}${theirs}`}
                end={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={tm("delete", { title: event.title })}
                    className="text-muted-foreground"
                    onClick={(e) => {
                      e.stopPropagation();
                      deleteMutation.mutate({ id: event.id });
                    }}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                }
              />
            </div>
          );
        })
      )}
      <Drawer open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DrawerContent>
          <div className="overflow-y-auto">
            <DrawerHeader className="pb-4">
              <DrawerTitle>{t("editTitle")}</DrawerTitle>
            </DrawerHeader>
            {editing && (
              <CalendarForm
                key={editing.id}
                initial={editing}
                onDone={() => setEditing(null)}
                onSaved={() => listQuery.refetch()}
              />
            )}
          </div>
        </DrawerContent>
      </Drawer>
    </Section>
  );
}

function CalendarForm({
  initial,
  onDone,
  onSaved,
}: {
  initial?: CalendarEventItem;
  onDone: () => void;
  onSaved: () => void;
}) {
  const trpc = useTRPC();
  const t = useTranslations("calendar");
  const tm = useTranslations("memories");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [startAt, setStartAt] = useState(() =>
    initial ? toLocalInputValue(new Date(initial.startAt)) : hoursFromNow(1),
  );
  const [endAt, setEndAt] = useState(() =>
    initial ? toLocalInputValue(new Date(initial.endAt)) : hoursFromNow(2),
  );
  // 시작을 옮기면 끝도 같은 길이만큼 따라 옮긴다 - 날짜를 바꿨는데 끝이 그대로면
  // "끝이 시작보다 앞"이 되어 저장이 거절됐다(실제 검증 중 발견).
  function changeStart(next: string) {
    const duration = new Date(endAt).getTime() - new Date(startAt).getTime();
    setStartAt(next);
    setEndAt(toLocalInputValue(new Date(new Date(next).getTime() + Math.max(duration, 0))));
  }

  const createMutation = useMutation(
    trpc.calendar.create.mutationOptions({
      onSuccess: () => {
        onSaved();
        onDone();
      },
      onError: () => toast.error(t("saveFailed")),
    }),
  );
  const updateMutation = useMutation(
    trpc.calendar.update.mutationOptions({
      onSuccess: () => {
        onSaved();
        onDone();
      },
      onError: () => toast.error(t("saveFailed")),
    }),
  );
  const pending = createMutation.isPending || updateMutation.isPending;

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!title.trim()) return;
        const payload = {
          title: title.trim(),
          startAt: new Date(startAt).toISOString(),
          endAt: new Date(endAt).toISOString(),
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        };
        if (initial) updateMutation.mutate({ id: initial.id, ...payload });
        else createMutation.mutate(payload);
      }}
    >
      <Input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder={t("placeholder")}
      />
      <DateTimeField label={t("start")} value={startAt} onChange={changeStart} />
      <DateTimeField label={t("end")} value={endAt} onChange={setEndAt} />
      <Button type="submit" size="lg" disabled={!title.trim() || pending}>
        {initial ? tm("save") : tm("add")}
      </Button>
    </form>
  );
}
