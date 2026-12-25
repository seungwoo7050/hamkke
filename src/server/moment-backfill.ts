import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import {
  extractImageMetadataFromBytes,
  extractVideoMetadataFromSource,
  type ExtractedMediaMetadata,
} from "@/lib/media-metadata";
import { prisma } from "@/lib/prisma";
import { headUpload, readObjectRange } from "@/lib/r2";

export type MomentRangeReader = {
  head(key: string): Promise<{ size: number; contentType: string } | null>;
  readRange(key: string, start: number, endInclusive: number): Promise<Uint8Array | null>;
};

const r2RangeReader: MomentRangeReader = {
  head: headUpload,
  readRange: readObjectRange,
};

// JPEG EXIF·SOF 및 PNG/WebP 헤더는 대부분 파일 앞 256KiB 안에 들어 있다.
const IMAGE_HEADER_READ_BYTES = 256 * 1024;
const DEFAULT_SCAN_BATCH = 20;
const SCAN_CONCURRENCY = 4;

const DEFAULT_EXIF_FALLBACK_TIMEZONE = "Asia/Seoul";

/**
 * R2 원본 오브젝트 전체를 내려받지 않고 Range 요청(이미지 앞부분 256KiB, 영상 ISOBMFF
 * 헤더 점프 + moov 박스)만으로 촬영일·GPS·원본 해상도·길이를 추출한다.
 */
export async function extractMomentMetadataFromStorage(
  moment: { mediaUrl: string; mediaKind: "image" | "video"; mediaSize: number | null },
  reader: MomentRangeReader = r2RangeReader,
  fallbackTimeZone: string = DEFAULT_EXIF_FALLBACK_TIMEZONE,
): Promise<ExtractedMediaMetadata | null> {
  if (moment.mediaKind === "image") {
    const end =
      moment.mediaSize && moment.mediaSize > 0
        ? Math.min(moment.mediaSize, IMAGE_HEADER_READ_BYTES) - 1
        : IMAGE_HEADER_READ_BYTES - 1;
    const bytes = await reader.readRange(moment.mediaUrl, 0, end);
    if (!bytes || bytes.length === 0) return null;
    return extractImageMetadataFromBytes(bytes, fallbackTimeZone);
  }

  const totalSize =
    moment.mediaSize && moment.mediaSize > 0
      ? moment.mediaSize
      : ((await reader.head(moment.mediaUrl))?.size ?? 0);
  if (totalSize <= 0) return null;

  return extractVideoMetadataFromSource({
    size: totalSize,
    readSlice: async (start, end) => {
      if (end <= start) return new Uint8Array(0);
      return (await reader.readRange(moment.mediaUrl, start, end - 1)) ?? new Uint8Array(0);
    },
  });
}

export const UNSCANNED_MISSING_WHERE = (spaceId: string): Prisma.MomentWhereInput => ({
  spaceId,
  metadataScannedAt: null,
  metadataScanFailedAt: null,
  OR: [{ takenAt: null }, { lat: null }, { lng: null }],
});

/**
 * 스페이스 내 미스캔 기존 사진·영상 중 최대 limit건을 R2 Range 읽기로 1회 추출·보완한다.
 * - 사용자가 이미 입력한 값은 절대 덮어쓰지 않는다(null 컬럼만 채움).
 * - 원본에 EXIF/GPS가 없더라도 스캔이 완료되면 metadataScannedAt을 기록해 재스캔을 막는다.
 * - 읽기·파싱 오류 시 metadataScanFailedAt을 기록해 깨진 오브젝트가 무한 재시도되지 않게 한다.
 */
export async function scanSpaceMissingMoments({
  spaceId,
  limit = DEFAULT_SCAN_BATCH,
  reader = r2RangeReader,
}: {
  spaceId: string;
  limit?: number;
  reader?: MomentRangeReader;
}): Promise<{ scanned: number; updated: number; failed: number; remaining: number }> {
  const candidates = await prisma.moment.findMany({
    where: UNSCANNED_MISSING_WHERE(spaceId),
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit,
    select: {
      id: true,
      mediaUrl: true,
      mediaKind: true,
      mediaSize: true,
      takenAt: true,
      lat: true,
      lng: true,
      width: true,
      height: true,
      durationSec: true,
      uploader: { select: { timezone: true } },
    },
  });

  let scanned = 0;
  let updated = 0;
  let failed = 0;
  let cursor = 0;

  async function worker() {
    while (cursor < candidates.length) {
      const row = candidates[cursor++];
      try {
        const tz = row.uploader.timezone?.trim() || DEFAULT_EXIF_FALLBACK_TIMEZONE;
        const meta = await extractMomentMetadataFromStorage(row, reader, tz);
        const data: Prisma.MomentUpdateInput = { metadataScannedAt: new Date() };
        let filledAny = false;

        if (meta) {
          if (row.takenAt === null && meta.takenAt) {
            data.takenAt = meta.takenAt;
            data.takenAtPrecision = "exact";
            data.takenAtSource = "exif";
            filledAny = true;
          }
          if (row.lat === null && row.lng === null && meta.lat !== null && meta.lng !== null) {
            data.lat = meta.lat;
            data.lng = meta.lng;
            data.locationSource = "exif";
            filledAny = true;
          }
          if (
            row.width === null &&
            row.height === null &&
            meta.width !== null &&
            meta.height !== null
          ) {
            data.width = meta.width;
            data.height = meta.height;
            filledAny = true;
          }
          if (row.durationSec === null && meta.durationSec !== null) {
            data.durationSec = meta.durationSec;
            filledAny = true;
          }
        }

        await prisma.moment.update({ where: { id: row.id }, data });
        scanned++;
        if (filledAny) updated++;
      } catch {
        await prisma.moment
          .update({
            where: { id: row.id },
            data: { metadataScanFailedAt: new Date() },
          })
          .catch(() => {});
        failed++;
      }
    }
  }

  const workerCount = Math.min(SCAN_CONCURRENCY, candidates.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const remaining = await prisma.moment.count({ where: UNSCANNED_MISSING_WHERE(spaceId) });
  return { scanned, updated, failed, remaining };
}
