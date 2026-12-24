import { describe, expect, it } from "vitest";
import {
  buildStoryChapters,
  EDITORIAL_BLOCK_SIZE,
  summarizeChapterPlaces,
  type EditorialMoment,
} from "./editorial-layout";

function makeMoment(id: string, overrides: Partial<EditorialMoment> = {}): EditorialMoment {
  return {
    id,
    mediaKind: "image",
    caption: null,
    takenAt: "2026-04-12T10:00:00.000Z",
    createdAt: "2026-04-12T10:00:00.000Z",
    placeName: null,
    width: 1200,
    height: 1600,
    ...overrides,
  };
}

describe("summarizeChapterPlaces", () => {
  const formatMore = (first: string, rest: number) => `${first} 외 ${rest}곳`;

  it("장소명을 중복 없이 1·2·3+곳 형식으로 요약한다", () => {
    expect(summarizeChapterPlaces([], formatMore)).toBeNull();
    expect(
      summarizeChapterPlaces([{ placeName: "성수동" }, { placeName: "성수동" }], formatMore),
    ).toBe("성수동");
    expect(
      summarizeChapterPlaces([{ placeName: "성수동" }, { placeName: "연남동" }], formatMore),
    ).toBe("성수동 · 연남동");
    expect(
      summarizeChapterPlaces(
        [{ placeName: "성수동" }, { placeName: "연남동" }, { placeName: "북촌" }],
        formatMore,
      ),
    ).toBe("성수동 외 2곳");
  });
});

describe("buildStoryChapters", () => {
  const formatYearMonth = (y: number, m: number) => `${y}년 ${m}월`;
  const formatMore = (first: string, rest: number) => `${first} 외 ${rest}곳`;

  it("촬영일순일 때 연·월별 챕터와 10개 단위 불변 블록으로 나눈다", () => {
    const april = Array.from({ length: 12 }, (_, i) =>
      makeMoment(`apr-${i}`, {
        takenAt: "2026-04-12T10:00:00.000Z",
        placeName: i === 0 ? "도쿄" : null,
      }),
    );
    const march = [
      makeMoment("mar-0", { takenAt: "2026-03-01T10:00:00.000Z", caption: "봄 산책" }),
      makeMoment("mar-1", { takenAt: "2026-03-01T11:00:00.000Z" }),
    ];

    const chapters = buildStoryChapters([...april, ...march], {
      sort: "takenAt",
      formatYearMonth,
      formatPlacesMore: formatMore,
    });

    expect(chapters).toHaveLength(2);
    expect(chapters[0]!.yearMonthLabel).toBe("2026년 4월");
    expect(chapters[0]!.placeSummary).toBe("도쿄");
    expect(chapters[0]!.totalCount).toBe(12);
    expect(chapters[0]!.blocks).toHaveLength(2);
    expect(chapters[0]!.blocks[0]!.rows[0]?.kind).toBe("feature");
    // 10개 리드 블록: feature(1) + trio(3) + trio(3) + trio(3)
    expect(chapters[0]!.blocks[0]!.rows.map((r) => r.kind)).toEqual([
      "feature",
      "trio",
      "trio",
      "trio",
    ]);
    // 모든 아이템 순서는 원본과 100% 일치
    const flattened = chapters[0]!.blocks.flatMap((b) =>
      b.rows.flatMap((r) => (r.kind === "feature" ? [r.item.id] : r.items.map((x) => x.id))),
    );
    expect(flattened).toEqual(april.map((m) => m.id));
    expect(EDITORIAL_BLOCK_SIZE).toBe(10);
  });

  it("뒤에 새 페이지 항목이 추가돼도 앞선 10개 블록의 key와 배치는 변하지 않는다", () => {
    const base = Array.from({ length: 10 }, (_, i) => makeMoment(`m-${i}`));
    const firstRender = buildStoryChapters(base, {
      sort: "takenAt",
      formatYearMonth,
      formatPlacesMore: formatMore,
    });
    const appended = buildStoryChapters([...base, makeMoment("m-10"), makeMoment("m-11")], {
      sort: "takenAt",
      formatYearMonth,
      formatPlacesMore: formatMore,
    });

    expect(appended[0]!.blocks[0]).toEqual(firstRender[0]!.blocks[0]);
  });
});
