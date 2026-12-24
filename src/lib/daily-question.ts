import { fromZonedLocal, todayIn } from "./datetime";
import { validTimeZoneOrNull } from "./timezone";

// 하루 한 질문(PRD §3.2) 내장 목록. 콘텐츠 운영(관리자 화면·DB 시드) 없이
// 이 배열 순서대로 순환한다. 질문 문장은 언어마다 messages/*.json의
// questions.<key>에 있다(PRD §3.8 - 두 사람이 같은 질문을 각자의 언어로 본다).
// key는 DailyAnswer.questionKey로 저장되므로 **기존 항목의 key·순서를 바꾸거나 지우지 말고 끝에만 추가한다** - 순서가
// 바뀌면 지난 날짜의 질문이 다른 질문으로 보이게 된다.
export const DAILY_QUESTIONS = [
  { key: "q001" },
  { key: "q002" },
  { key: "q003" },
  { key: "q004" },
  { key: "q005" },
  { key: "q006" },
  { key: "q007" },
  { key: "q008" },
  { key: "q009" },
  { key: "q010" },
  { key: "q011" },
  { key: "q012" },
  { key: "q013" },
  { key: "q014" },
  { key: "q015" },
  { key: "q016" },
  { key: "q017" },
  { key: "q018" },
  { key: "q019" },
  { key: "q020" },
  { key: "q021" },
  { key: "q022" },
  { key: "q023" },
  { key: "q024" },
  { key: "q025" },
  { key: "q026" },
  { key: "q027" },
  { key: "q028" },
  { key: "q029" },
  { key: "q030" },
] as const;

export type DailyQuestion = (typeof DAILY_QUESTIONS)[number];

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function formatDateKey(y: number, m: number, d: number) {
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** 유효한 IANA 시간대가 없으면 UTC로 폴백한다. */
export function resolveQuestionTimeZone(timeZone: string | null | undefined) {
  return validTimeZoneOrNull(timeZone) ?? "UTC";
}

/** UTC 날짜 키(YYYY-MM-DD). */
export function utcDateKey(date: Date) {
  return date.toISOString().slice(0, 10);
}

/**
 * 사용자의 IANA 로컬 시간대 기준 오늘 날짜 키(YYYY-MM-DD).
 * @date-fns/tz의 tzOffset을 통해 미국·유럽 서머타임(DST)을 자동 반영한다.
 */
export function localDateKey(date: Date, timeZone: string | null | undefined) {
  const tz = resolveQuestionTimeZone(timeZone);
  const { y, m, d } = todayIn(tz, date);
  return formatDateKey(y, m, d);
}

/**
 * 사용자의 로컬 자정(익일 00:00)에 해당하는 정확한 UTC 시각.
 * DST 전환일(23시간/25시간 하루)에도 실제 남은 시간을 정확히 계산한다.
 */
export function nextLocalMidnight(date: Date, timeZone: string | null | undefined) {
  const tz = resolveQuestionTimeZone(timeZone);
  const { y, m, d } = todayIn(tz, date);
  const nextUtc = new Date(Date.UTC(y, m - 1, d + 1));
  const nextKey = nextUtc.toISOString().slice(0, 10);
  return fromZonedLocal(`${nextKey}T00:00`, tz);
}

/** YYYY-MM-DD 형식과 실제 달력 존재 여부(예: 2월 30일 거부)를 검증한다. */
export function isValidDateKey(dateKey: string) {
  const match = DATE_KEY_RE.exec(dateKey);
  if (!match) return false;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d;
}

/** dateKey에서 지정한 일수만큼 이동한 YYYY-MM-DD 키를 돌려준다. */
export function shiftDateKey(dateKey: string, days: number) {
  const [y, m, d] = dateKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function questionForDateKey(dateKey: string): DailyQuestion {
  const dayNumber = Math.floor(Date.parse(`${dateKey}T00:00:00Z`) / DAY_MS);
  const index =
    ((dayNumber % DAILY_QUESTIONS.length) + DAILY_QUESTIONS.length) % DAILY_QUESTIONS.length;
  return DAILY_QUESTIONS[index];
}

export function questionByKey(key: string): DailyQuestion | undefined {
  return DAILY_QUESTIONS.find((q) => q.key === key);
}
