import { afterEach, describe, expect, it, vi } from "vitest";
import { clearPlaceSearchCache, parseNominatimResults, searchPlaces } from "./geocoding";

afterEach(() => {
  clearPlaceSearchCache();
  vi.unstubAllGlobals();
});

describe("parseNominatimResults", () => {
  it("유효한 Nominatim 응답을 정규화하고 name이 없으면 display_name 첫 구간을 쓴다", () => {
    const results = parseNominatimResults([
      {
        place_id: 101,
        name: "Brooklyn Bridge",
        display_name: "Brooklyn Bridge, New York, USA",
        lat: "40.7060855",
        lon: "-73.9968643",
      },
      {
        place_id: 102,
        name: "",
        display_name: "성수역, 성동구, 서울특별시, 대한민국",
        lat: "37.544581",
        lon: "127.055961",
      },
    ]);

    expect(results).toEqual([
      {
        id: "101",
        name: "Brooklyn Bridge",
        displayName: "Brooklyn Bridge, New York, USA",
        lat: 40.706086,
        lng: -73.996864,
      },
      {
        id: "102",
        name: "성수역",
        displayName: "성수역, 성동구, 서울특별시, 대한민국",
        lat: 37.544581,
        lng: 127.055961,
      },
    ]);
  });

  it("잘못된 좌표·중복 항목을 걸러내고 최대 5건까지만 반환한다", () => {
    const raw = [
      { place_id: 1, name: "BadLat", display_name: "BadLat", lat: "95", lon: "10" },
      { place_id: 2, name: "NaN", display_name: "NaN", lat: "abc", lon: "10" },
      { place_id: 3, name: "Paris", display_name: "Paris, France", lat: "48.8566", lon: "2.3522" },
      {
        place_id: 4,
        name: "paris",
        display_name: "Paris, Île-de-France",
        lat: "48.85661",
        lon: "2.35221",
      },
      { place_id: 5, name: "A", display_name: "A", lat: "1", lon: "1" },
      { place_id: 6, name: "B", display_name: "B", lat: "2", lon: "2" },
      { place_id: 7, name: "C", display_name: "C", lat: "3", lon: "3" },
      { place_id: 8, name: "D", display_name: "D", lat: "4", lon: "4" },
      { place_id: 9, name: "E", display_name: "E", lat: "5", lon: "5" },
    ];

    const results = parseNominatimResults(raw);
    expect(results).toHaveLength(5);
    expect(results.map((r) => r.name)).toEqual(["Paris", "A", "B", "C", "D"]);
  });
});

describe("searchPlaces", () => {
  it("User-Agent·Accept-Language 헤더를 붙여 조회하고 동일 질의는 캐시로 재사용한다", async () => {
    const calls: { url: URL; headers: Record<string, string> }[] = [];
    vi.stubGlobal("fetch", async (url: URL, init?: RequestInit) => {
      calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
      return Response.json([
        {
          place_id: 55,
          name: "Tokyo Tower",
          display_name: "Tokyo Tower, Minato, Tokyo, Japan",
          lat: "35.6585805",
          lon: "139.7454329",
        },
      ]);
    });

    const first = await searchPlaces("  Tokyo Tower  ", { locale: "en" });
    const second = await searchPlaces("tokyo tower", { locale: "en" });

    expect(calls).toHaveLength(1);
    expect(calls[0].headers["User-Agent"]).toContain("Hamkke/1.0");
    expect(calls[0].headers["Accept-Language"]).toBe("en,ko");
    expect(first).toEqual(second);
    expect(first[0]?.name).toBe("Tokyo Tower");
  });

  it("2글자 미만 질의는 외부 요청 없이 빈 배열을 돌려준다", async () => {
    const spy = vi.fn();
    vi.stubGlobal("fetch", spy);
    expect(await searchPlaces("a")).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });

  it("HTTP 오류나 타임아웃 시 예외를 던진다", async () => {
    vi.stubGlobal("fetch", async () => new Response("rate limited", { status: 429 }));
    await expect(searchPlaces("Seoul")).rejects.toThrow("장소 검색 실패: 429");

    vi.stubGlobal(
      "fetch",
      (_url: URL, init?: RequestInit) =>
        new Promise((_, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
        }),
    );
    await expect(searchPlaces("Busan", { timeoutMs: 40 })).rejects.toThrow();
  });
});
