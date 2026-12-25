// 한국어 날짜·시각 표기를 로케일 데이터(ICU)에 의존하지 않고 @date-fns/tz·date-fns로 만든다.
//
// 왜: Intl의 "ko-KR" 포맷은 실행 환경의 ICU 데이터에 따라 결과가 달라진다 -
// 이 프로젝트의 서버(Node)는 "AM 12:08", 브라우저는 "오전 12:08"을 내서
// 하이드레이션이 깨졌고, 그동안은 시각 문구를 하이드레이션 이후에만 그리는
// 식으로 피해 왔다(첫 화면에서 시각이 한 박자 늦게 채워짐). 시간대 오프셋은
// @date-fns/tz의 tzOffset으로, 달력 일수·윤년·포맷은 date-fns로 계산하고 항상
// 명시적인 시간대(사용자 프로필의 IANA 타임존)를 받아 서버(UTC)와 브라우저가
// 같은 결과를 내게 한다.
import { tzOffset } from "@date-fns/tz";
import { differenceInCalendarDays, format, isLeapYear } from "date-fns";

export type YMD = { y: number; m: number; d: number };

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"] as const;

/** 특정 시간대에서 본 그 순간의 달력·시계 값. */
export function partsIn(date: Date, timeZone: string) {
  const shifted = new Date(date.getTime() + tzOffset(timeZone, date) * 60_000);
  return {
    y: shifted.getUTCFullYear(),
    m: shifted.getUTCMonth() + 1,
    d: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    weekday: shifted.getUTCDay(),
  };
}

/** 그 시간대의 "오늘" 날짜. */
export function todayIn(timeZone: string, now: Date): YMD {
  const { y, m, d } = partsIn(now, timeZone);
  return { y, m, d };
}

/**
 * 시각 없는 날짜 필드(기념일·카운트다운·만남 날짜). "YYYY-MM-DD" 입력이 UTC
 * 자정으로 저장되므로 UTC 기준 달력 값을 그대로 읽는다 - 로컬 시간대로 읽으면
 * 서울보다 늦은 시간대(뉴욕 등)에서 하루 앞 날짜가 된다.
 */
export function dateOnly(stored: Date | string): YMD {
  const date = new Date(stored);
  return { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate() };
}

/** from에서 to까지 며칠(음수면 이미 지남). */
export function daysBetween(from: YMD, to: YMD) {
  return differenceInCalendarDays(
    new Date(Date.UTC(to.y, to.m - 1, to.d)),
    new Date(Date.UTC(from.y, from.m - 1, from.d)),
  );
}

export function weekdayOf(ymd: YMD) {
  return WEEKDAYS[new Date(Date.UTC(ymd.y, ymd.m - 1, ymd.d)).getUTCDay()];
}

/** "11월 2일", 옵션에 따라 "2026년 11월 2일 (월)". */
export function formatYMD(ymd: YMD, opts: { year?: boolean; weekday?: boolean } = {}) {
  const base = `${opts.year ? `${ymd.y}년 ` : ""}${ymd.m}월 ${ymd.d}일`;
  return opts.weekday ? `${base} (${weekdayOf(ymd)})` : base;
}

/** "오후 3:12" */
export function formatTime(date: Date, timeZone: string) {
  const { hour, minute } = partsIn(date, timeZone);
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${hour < 12 ? "오전" : "오후"} ${h12}:${String(minute).padStart(2, "0")}`;
}

/** "9월 29일 (화) 오후 9:00" */
export function formatDateTime(date: Date, timeZone: string, opts: { weekday?: boolean } = {}) {
  const { y, m, d } = partsIn(date, timeZone);
  return `${formatYMD({ y, m, d }, { weekday: opts.weekday ?? true })} ${formatTime(date, timeZone)}`;
}

/** 채팅 날짜 구분선 - "오늘" · "어제" · "9월 29일 (화)". */
export function formatDayLabel(date: Date, timeZone: string, now: Date) {
  const target = todayIn(timeZone, date);
  const current = todayIn(timeZone, now);
  const diff = daysBetween(target, current);
  if (diff === 0) return "오늘";
  if (diff === 1) return "어제";
  return formatYMD(target, { weekday: true, year: target.y !== current.y });
}

/** 반복 기념일을 그해로 옮긴다. 2월 29일은 윤년이 아닌 해에 2월 28일(그 달 안에 머문다). */
function inYear(date: YMD, y: number): YMD {
  if (date.m === 2 && date.d === 29 && !isLeapYear(new Date(y, 0, 1))) {
    return { y, m: 2, d: 28 };
  }
  return { ...date, y };
}

/** 기념일의 다음 발생일 - 매년 반복이면 오늘 이후 가장 가까운 해로 옮긴다. */
export function nextOccurrence(date: YMD, recurring: boolean, today: YMD): YMD {
  if (!recurring) return date;
  const thisYear = inYear(date, today.y);
  return daysBetween(today, thisYear) >= 0 ? thisYear : inYear(date, today.y + 1);
}

/**
 * 그 시간대의 벽시계 값("2026-10-14T10:30")을 실제 순간(UTC)으로. 공항 현지
 * 시각으로 입력받는 비행 시각에 쓴다.
 */
export function fromZonedLocal(value: string, timeZone: string): Date {
  const [datePart, timePart = "00:00"] = value.split("T");
  const [y, m, d] = datePart.split("-").map(Number);
  const [hh, mm] = timePart.split(":").map(Number);
  const asUtc = Date.UTC(y, m - 1, d, hh, mm);
  const guess = new Date(asUtc - tzOffset(timeZone, new Date(asUtc)) * 60_000);
  return new Date(asUtc - tzOffset(timeZone, guess) * 60_000);
}

/** 그 시간대에서 본 "YYYY-MM-DDTHH:mm" - fromZonedLocal의 반대(수정 폼 채우기). */
export function toZonedLocal(date: Date, timeZone: string): string {
  const { y, m, d, hour, minute } = partsIn(date, timeZone);
  return format(new Date(y, m - 1, d, hour, minute), "yyyy-MM-dd'T'HH:mm");
}

/**
 * datetime-local input용 로컬 시각 문자열("YYYY-MM-DDTHH:mm").
 * toISOString()은 UTC라 그대로 쓰면 로컬 시간대만큼 어긋난다.
 */
export function toLocalInputValue(d: Date): string {
  return format(d, "yyyy-MM-dd'T'HH:mm");
}

export type MomentDatePrecision = "exact" | "dateOnly";

/**
 * 추억의 촬영일(takenAt)을 정밀도(exact/dateOnly)에 맞게 달력 날짜(YMD)로 변환한다.
 * - exact: 사용자 타임존(partsIn) 기준으로 읽어 KST 00:00~08:59 사진이 전날로 밀리는 버그를 막는다.
 * - dateOnly: 시각 없는 UTC 자정 저장값이므로 dateOnly(UTC Y/M/D)를 그대로 읽는다.
 */
export function momentYmd(
  stored: Date | string,
  precision: MomentDatePrecision = "exact",
  timeZone = "Asia/Seoul",
): YMD {
  if (precision === "dateOnly") return dateOnly(stored);
  const { y, m, d } = partsIn(new Date(stored), timeZone);
  return { y, m, d };
}

export function momentDateInputValue(
  stored: Date | string,
  precision: MomentDatePrecision = "exact",
  timeZone = "Asia/Seoul",
): string {
  const { y, m, d } = momentYmd(stored, precision, timeZone);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function momentTimeInputValue(
  stored: Date | string,
  precision: MomentDatePrecision = "exact",
  timeZone = "Asia/Seoul",
): string {
  if (precision === "dateOnly") return "";
  const { hour, minute } = partsIn(new Date(stored), timeZone);
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/**
 * 날짜("YYYY-MM-DD")와 선택 시각("HH:mm")을 저장용 ISO 문자열 + 정밀도로 조합한다.
 * - 시각이 비어 있으면 dateOnly(UTC 자정)로 저장해 21:00 KST 오매칭을 막는다.
 * - 시각이 있으면 사용자 타임존 벽시계 시각을 정확한 UTC 순간으로 변환한다.
 */
export function composeMomentTakenAt(
  dateStr: string,
  timeStr: string,
  timeZone = "Asia/Seoul",
): { takenAt: string; takenAtPrecision: MomentDatePrecision } {
  const trimmedTime = timeStr.trim();
  if (!trimmedTime) {
    return {
      takenAt: `${dateStr}T00:00:00.000Z`,
      takenAtPrecision: "dateOnly",
    };
  }
  return {
    takenAt: fromZonedLocal(`${dateStr}T${trimmedTime}`, timeZone).toISOString(),
    takenAtPrecision: "exact",
  };
}
