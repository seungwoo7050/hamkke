import { describe, expect, it } from "vitest";
import { MESSAGES } from "@/i18n/messages";
import {
  DAILY_QUESTIONS,
  isValidDateKey,
  localDateKey,
  nextLocalMidnight,
  questionForDateKey,
  shiftDateKey,
  utcDateKey,
} from "./daily-question";

describe("하루 한 질문 선택", () => {
  it("UTC 날짜 기준이라 시간대가 다른 두 시각도 같은 날이면 같은 키가 된다", () => {
    // 서울 오전 8시 = UTC 전날 23시, 런던 자정 = UTC 당일 0시 - 서로 다른 UTC 날
    expect(utcDateKey(new Date("2026-09-27T23:00:00+09:00"))).toBe("2026-09-27");
    expect(utcDateKey(new Date("2026-09-27T08:00:00+09:00"))).toBe("2026-09-26");
  });

  it("localDateKey는 각 사용자의 IANA 시간대 기준 날짜를 반환한다", () => {
    // 2026-12-24T15:30:00Z = 서울 2026-12-25 00:30, 뉴욕 2026-12-24 10:30, 런던 2026-12-24 15:30
    const instant = new Date("2026-12-24T15:30:00Z");
    expect(localDateKey(instant, "Asia/Seoul")).toBe("2026-12-25");
    expect(localDateKey(instant, "America/New_York")).toBe("2026-12-24");
    expect(localDateKey(instant, "Europe/London")).toBe("2026-12-24");
    expect(localDateKey(instant, null)).toBe("2026-12-24");
  });

  it("nextLocalMidnight는 미국·유럽 서머타임(DST) 전환일의 23시간/25시간 하루를 정확히 계산한다", () => {
    // 미국 봄 DST 시작일(2026-03-08): 02:00 -> 03:00 (23시간짜리 하루)
    // 2026-03-08 00:30 EST = 2026-03-08T05:30:00Z -> 다음 자정(00:00 EDT)은 22시간 30분 뒤
    const usSpring = new Date("2026-03-08T05:30:00Z");
    expect(nextLocalMidnight(usSpring, "America/New_York").toISOString()).toBe(
      "2026-03-09T04:00:00.000Z",
    );
    expect(
      (nextLocalMidnight(usSpring, "America/New_York").getTime() - usSpring.getTime()) / 3_600_000,
    ).toBe(22.5);

    // 미국 가을 DST 종료일(2026-11-01): 02:00 -> 01:00 (25시간짜리 하루)
    // 2026-11-01 00:30 EDT = 2026-11-01T04:30:00Z -> 다음 자정(00:00 EST)은 24시간 30분 뒤
    const usFall = new Date("2026-11-01T04:30:00Z");
    expect(nextLocalMidnight(usFall, "America/New_York").toISOString()).toBe(
      "2026-11-02T05:00:00.000Z",
    );
    expect(
      (nextLocalMidnight(usFall, "America/New_York").getTime() - usFall.getTime()) / 3_600_000,
    ).toBe(24.5);

    // 영국 봄 DST 시작일(2026-03-29): GMT(UTC+0) -> BST(UTC+1)
    const ukSpring = new Date("2026-03-29T00:30:00Z");
    expect(nextLocalMidnight(ukSpring, "Europe/London").toISOString()).toBe(
      "2026-03-29T23:00:00.000Z",
    );

    // 연말 경계(서울 2026-12-31 23:00 KST -> 2027-01-01 00:00 KST)
    const seoulNewYearEve = new Date("2026-12-31T23:00:00+09:00");
    expect(nextLocalMidnight(seoulNewYearEve, "Asia/Seoul").toISOString()).toBe(
      "2026-12-31T15:00:00.000Z",
    );
  });

  it("isValidDateKey와 shiftDateKey는 달력 경계를 올바르게 처리한다", () => {
    expect(isValidDateKey("2026-12-24")).toBe(true);
    expect(isValidDateKey("2026-02-29")).toBe(false);
    expect(isValidDateKey("2024-02-29")).toBe(true);
    expect(isValidDateKey("2026-13-01")).toBe(false);
    expect(isValidDateKey("bad")).toBe(false);

    expect(shiftDateKey("2026-01-01", -1)).toBe("2025-12-31");
    expect(shiftDateKey("2026-12-31", 1)).toBe("2027-01-01");
  });

  it("같은 날짜는 항상 같은 질문, 다음 날은 다음 질문", () => {
    const today = questionForDateKey("2026-09-27");
    expect(questionForDateKey("2026-09-27")).toBe(today);

    const i = DAILY_QUESTIONS.indexOf(today);
    expect(questionForDateKey("2026-09-28")).toBe(
      DAILY_QUESTIONS[(i + 1) % DAILY_QUESTIONS.length],
    );
  });

  it("목록 길이만큼 지나면 처음으로 돌아온다", () => {
    const start = Date.parse("2026-09-27T00:00:00Z");
    const later = new Date(start + DAILY_QUESTIONS.length * 24 * 60 * 60 * 1000);
    expect(questionForDateKey(utcDateKey(later))).toBe(questionForDateKey("2026-09-27"));
  });

  it("key는 중복되지 않는다", () => {
    const keys = DAILY_QUESTIONS.map((q) => q.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("모든 질문에 모든 언어의 문장이 있다", () => {
    for (const locale of Object.keys(MESSAGES) as (keyof typeof MESSAGES)[]) {
      const texts = MESSAGES[locale].questions as Record<string, string>;
      for (const q of DAILY_QUESTIONS) expect(texts[q.key], `${locale} ${q.key}`).toBeTruthy();
    }
  });
});
