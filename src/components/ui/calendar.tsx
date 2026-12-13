"use client";

import * as React from "react";
import { DayPicker, type DayPickerProps } from "@daypicker/react";
import { enUS, ko } from "@daypicker/react/locale";
import { useLocale } from "next-intl";
import { cn } from "cn";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";

/**
 * 달력(DESIGN.md §5 - shadcn/ui calendar와 같은 구조: DayPicker에 토큰 클래스만
 * 입힘). 연·월 드롭다운(captionLayout="dropdown")을 기본 활성화해 먼 과거의
 * 기념일이나 촬영일도 12개월씩 넘기지 않고 바로 이동할 수 있다.
 */
// 달력의 월·요일 이름은 DayPicker 자체 로케일을 쓴다(src/i18n/config.ts의 언어마다 하나).
const DAYPICKER_LOCALES = { ko, en: enUS } as const;

const DEFAULT_START_MONTH = new Date(1950, 0);

function Calendar({
  className,
  classNames,
  captionLayout = "dropdown",
  startMonth = DEFAULT_START_MONTH,
  endMonth,
  ...props
}: DayPickerProps) {
  const locale = useLocale();
  const resolvedEndMonth = React.useMemo(
    () => endMonth ?? new Date(new Date().getFullYear() + 20, 11),
    [endMonth],
  );
  return (
    <DayPicker
      locale={DAYPICKER_LOCALES[locale]}
      showOutsideDays
      captionLayout={captionLayout}
      startMonth={startMonth}
      endMonth={resolvedEndMonth}
      className={cn("text-foreground w-full", className)}
      classNames={{
        months: "relative",
        month: "flex flex-col gap-3",
        month_caption: "flex h-9 items-center pr-20 px-1 text-base font-semibold",
        dropdowns: "flex items-center gap-1.5",
        dropdown_root:
          "border-input bg-background hover:bg-muted focus-within:border-ring focus-within:ring-ring/50 duration-fast ease-standard relative inline-flex h-8 items-center rounded-md border px-2 text-sm font-semibold transition-colors focus-within:ring-3",
        dropdown: "absolute inset-0 size-full cursor-pointer opacity-0",
        caption_label: "pointer-events-none inline-flex items-center gap-1 select-none",
        nav: "absolute top-0 right-0 flex items-center gap-1",
        button_previous:
          "hover:bg-muted duration-fast ease-standard grid size-9 place-items-center rounded-md transition-colors disabled:opacity-40",
        button_next:
          "hover:bg-muted duration-fast ease-standard grid size-9 place-items-center rounded-md transition-colors disabled:opacity-40",
        month_grid: "w-full border-collapse",
        weekdays: "flex",
        weekday: "text-muted-foreground flex-1 pb-1 text-center text-xs font-medium",
        week: "flex",
        day: "flex-1 p-0.5 text-center",
        day_button:
          "duration-fast ease-standard mx-auto grid size-10 place-items-center rounded-full text-sm transition-colors hover:bg-muted focus-visible:ring-ring/50 outline-none focus-visible:ring-3",
        selected:
          "[&>button]:bg-primary [&>button]:text-primary-foreground [&>button]:font-semibold [&>button]:hover:bg-primary",
        today: "[&>button]:text-primary [&>button]:font-semibold",
        outside: "text-muted-foreground opacity-50",
        disabled: "opacity-30 [&>button]:pointer-events-none",
        ...classNames,
      }}
      components={{
        Chevron: ({ orientation }) =>
          orientation === "down" ? (
            <ChevronDown className="text-muted-foreground size-3.5" />
          ) : orientation === "left" ? (
            <ChevronLeft className="size-5" />
          ) : (
            <ChevronRight className="size-5" />
          ),
      }}
      {...props}
    />
  );
}

export { Calendar };
