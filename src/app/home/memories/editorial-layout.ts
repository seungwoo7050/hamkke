import { momentYmd, type MomentDatePrecision } from "@/lib/datetime";

export type EditorialMoment = {
  id: string;
  mediaKind: "image" | "video";
  caption: string | null;
  takenAt: Date | string | null;
  takenAtPrecision?: MomentDatePrecision;
  createdAt: Date | string;
  placeName: string | null;
  width: number | null;
  height: number | null;
};

export type EditorialRow<T extends EditorialMoment> =
  | { kind: "feature"; item: T; ratio: number }
  | { kind: "trio"; items: [T, T, T]; flip: boolean }
  | { kind: "duo"; items: [T, T]; ratio: number };

export type EditorialBlock<T extends EditorialMoment> = {
  key: string;
  rows: EditorialRow<T>[];
  estimatedHeightPx: number;
};

export type StoryChapter<T extends EditorialMoment> = {
  key: string;
  yearMonthLabel: string | null;
  placeSummary: string | null;
  totalCount: number;
  blocks: EditorialBlock<T>[];
};

export const EDITORIAL_BLOCK_SIZE = 10;

export function clampedHeightRatio(m: Pick<EditorialMoment, "width" | "height" | "mediaKind">) {
  if (m.width && m.height && m.width > 0 && m.height > 0) {
    const hOverW = m.height / m.width;
    return Math.min(16 / 9, Math.max(9 / 16, hOverW));
  }
  return m.mediaKind === "video" ? 1.25 : 1;
}

/** 피처 카드 비율은 너무 길거나 납작하지 않게 [5/8, 5/4] (0.625 ~ 1.25)로 정돈한다. */
function featureRatio(m: Pick<EditorialMoment, "width" | "height" | "mediaKind">) {
  return Math.min(1.25, Math.max(0.625, clampedHeightRatio(m)));
}

function duoAlignedRatio(a: EditorialMoment, b: EditorialMoment) {
  const ra = clampedHeightRatio(a);
  const rb = clampedHeightRatio(b);
  if (ra < 0.92 && rb < 0.92) return 0.75; // 4:3 가로 듀오
  if (ra > 1.08 || rb > 1.08) return 1.25; // 4:5 세로 듀오
  return 1; // 1:1 정방 듀오
}

export function summarizeChapterPlaces(
  items: readonly Pick<EditorialMoment, "placeName">[],
  formatPlacesMore: (first: string, restCount: number) => string,
): string | null {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const item of items) {
    const trimmed = item.placeName?.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      unique.push(trimmed);
    }
  }
  if (unique.length === 0) return null;
  if (unique.length === 1) return unique[0]!;
  if (unique.length === 2) return `${unique[0]} · ${unique[1]}`;
  return formatPlacesMore(unique[0]!, unique.length - 1);
}

export function partitionBlockRows<T extends EditorialMoment>(
  chunk: readonly T[],
  isLeadBlock: boolean,
): EditorialRow<T>[] {
  const rows: EditorialRow<T>[] = [];
  let i = 0;
  let trioCount = 0;

  while (i < chunk.length) {
    const rem = chunk.length - i;
    const current = chunk[i]!;
    const hasCaption = Boolean(current.caption?.trim());

    if ((i === 0 && isLeadBlock) || rem === 1 || (hasCaption && rem !== 2 && rem !== 4)) {
      rows.push({ kind: "feature", item: current, ratio: featureRatio(current) });
      i += 1;
      continue;
    }

    if (rem === 3 || rem >= 5) {
      rows.push({
        kind: "trio",
        items: [chunk[i]!, chunk[i + 1]!, chunk[i + 2]!],
        flip: trioCount % 2 === 1,
      });
      trioCount += 1;
      i += 3;
      continue;
    }

    rows.push({
      kind: "duo",
      items: [chunk[i]!, chunk[i + 1]!],
      ratio: duoAlignedRatio(chunk[i]!, chunk[i + 1]!),
    });
    i += 2;
  }

  return rows;
}

function estimateBlockHeightPx<T extends EditorialMoment>(
  rows: readonly EditorialRow<T>[],
): number {
  const contentWidth = 390;
  let total = 0;
  for (const row of rows) {
    if (row.kind === "feature") {
      const metaExtra = row.item.caption?.trim() || row.item.placeName?.trim() ? 64 : 0;
      total += Math.round(contentWidth * row.ratio) + metaExtra + 10;
    } else if (row.kind === "trio") {
      // 58% 폭의 세로 카드(좌) vs 정방 2개 적층(우)
      total += Math.round(contentWidth * 0.42 * 2 + 6) + 10;
    } else {
      const hasMeta = row.items.some((it) => Boolean(it.caption?.trim()));
      total += Math.round(((contentWidth - 6) / 2) * row.ratio) + (hasMeta ? 24 : 0) + 10;
    }
  }
  return Math.max(180, total);
}

export function buildStoryChapters<T extends EditorialMoment>(
  moments: readonly T[],
  {
    sort,
    timeZone = "Asia/Seoul",
    formatYearMonth,
    formatPlacesMore,
  }: {
    sort: "takenAt" | "createdAt";
    timeZone?: string;
    formatYearMonth: (y: number, m: number) => string;
    formatPlacesMore: (first: string, restCount: number) => string;
  },
): StoryChapter<T>[] {
  if (moments.length === 0) return [];

  const rawGroups: Array<{ key: string; yearMonthLabel: string | null; items: T[] }> = [];

  if (sort !== "takenAt") {
    rawGroups.push({ key: "all", yearMonthLabel: null, items: [...moments] });
  } else {
    const byMonth = new Map<string, { key: string; yearMonthLabel: string; items: T[] }>();
    for (const m of moments) {
      const ymd = m.takenAt
        ? momentYmd(m.takenAt, m.takenAtPrecision ?? "exact", timeZone)
        : momentYmd(m.createdAt, "exact", timeZone);
      const key = `${ymd.y}-${String(ymd.m).padStart(2, "0")}`;
      let group = byMonth.get(key);
      if (!group) {
        group = { key, yearMonthLabel: formatYearMonth(ymd.y, ymd.m), items: [] };
        byMonth.set(key, group);
      }
      group.items.push(m);
    }
    rawGroups.push(...byMonth.values());
  }

  return rawGroups.map((group) => {
    const blocks: EditorialBlock<T>[] = [];
    for (let start = 0; start < group.items.length; start += EDITORIAL_BLOCK_SIZE) {
      const chunk = group.items.slice(start, start + EDITORIAL_BLOCK_SIZE);
      const rows = partitionBlockRows(chunk, start === 0);
      blocks.push({
        key: `${group.key}:${chunk[0]!.id}:${chunk.length}`,
        rows,
        estimatedHeightPx: estimateBlockHeightPx(rows),
      });
    }
    return {
      key: group.key,
      yearMonthLabel: group.yearMonthLabel,
      placeSummary: summarizeChapterPlaces(group.items, formatPlacesMore),
      totalCount: group.items.length,
      blocks,
    };
  });
}
