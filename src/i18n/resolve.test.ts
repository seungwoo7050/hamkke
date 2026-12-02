import { describe, expect, it } from "vitest";
import { pickLocale } from "./resolve";

describe("언어 결정(PRD §3.8)", () => {
  it("내가 고른 언어(DB)가 쿠키·기기 언어보다 먼저", () => {
    expect(pickLocale({ userLocale: "en", cookieLocale: "ko", acceptLanguage: "ko-KR" })).toBe(
      "en",
    );
  });
  it("DB 언어가 없으면 쿠키 선택 언어가 기기 언어보다 먼저", () => {
    expect(pickLocale({ userLocale: null, cookieLocale: "en", acceptLanguage: "ko-KR" })).toBe(
      "en",
    );
  });
  it("고르지 않았으면 기기 언어", () => {
    expect(
      pickLocale({ userLocale: null, cookieLocale: null, acceptLanguage: "en-GB,en;q=0.9" }),
    ).toBe("en");
  });
  it("지원하지 않는 값은 무시하고 한국어", () => {
    expect(pickLocale({ userLocale: "fr", cookieLocale: "ja", acceptLanguage: "fr-FR" })).toBe(
      "ko",
    );
    expect(pickLocale({})).toBe("ko");
  });
});
