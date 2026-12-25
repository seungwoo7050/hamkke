import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { scanSpaceMissingMoments, type MomentRangeReader } from "./moment-backfill";

function concat(...arrays: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = arrays.reduce((sum, a) => sum + a.length, 0);
  const out = new Uint8Array(new ArrayBuffer(total));
  let pos = 0;
  for (const a of arrays) {
    out.set(a, pos);
    pos += a.length;
  }
  return out;
}

function ascii(s: string): Uint8Array {
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

function makeBox(type: string, payload: Uint8Array): Uint8Array {
  const header = new Uint8Array(8);
  new DataView(header.buffer).setUint32(0, 8 + payload.length, false);
  for (let i = 0; i < 4; i++) header[4 + i] = type.charCodeAt(i);
  return concat(header, payload);
}

/** DateTimeOriginal + 서울 GPS + SOF0(1200x1600)가 담긴 최소 JPEG 바이트를 만든다. */
function makeExifJpeg(offsetStr: string | null = "+09:00"): Uint8Array {
  const dateStr = ascii("2025:06:01 15:30:00\0");
  const tzStr = offsetStr ? ascii(`${offsetStr}\0`) : null;
  const tiff = new Uint8Array(256);
  const v = new DataView(tiff.buffer);
  tiff[0] = 0x49;
  tiff[1] = 0x49;
  v.setUint16(2, 0x002a, true);
  v.setUint32(4, 8, true);

  // IFD0: ExifIFD(0x8769) + GPSIFD(0x8825)
  v.setUint16(8, 2, true);
  v.setUint16(10, 0x8769, true);
  v.setUint16(12, 4, true);
  v.setUint32(14, 1, true);
  v.setUint32(18, 40, true);

  v.setUint16(22, 0x8825, true);
  v.setUint16(24, 4, true);
  v.setUint32(26, 1, true);
  v.setUint32(30, 96, true);

  // ExifIFD at 40: DateTimeOriginal(0x9003) + optional OffsetTimeOriginal(0x9011)
  v.setUint16(40, tzStr ? 2 : 1, true);
  v.setUint16(42, 0x9003, true);
  v.setUint16(44, 2, true);
  v.setUint32(46, dateStr.length, true);
  v.setUint32(50, 170, true);

  if (tzStr) {
    v.setUint16(54, 0x9011, true);
    v.setUint16(56, 2, true);
    v.setUint32(58, tzStr.length, true);
    v.setUint32(62, 192, true);
  }

  // GPS IFD at 96: N 37°34'0", E 126°58'40.8"
  v.setUint16(96, 4, true);
  v.setUint16(98, 0x0001, true);
  v.setUint16(100, 2, true);
  v.setUint32(102, 2, true);
  tiff[106] = "N".charCodeAt(0);

  v.setUint16(110, 0x0002, true);
  v.setUint16(112, 5, true);
  v.setUint32(114, 3, true);
  v.setUint32(118, 200, true);

  v.setUint16(122, 0x0003, true);
  v.setUint16(124, 2, true);
  v.setUint32(126, 2, true);
  tiff[130] = "E".charCodeAt(0);

  v.setUint16(134, 0x0004, true);
  v.setUint16(136, 5, true);
  v.setUint32(138, 3, true);
  v.setUint32(142, 224, true);

  tiff.set(dateStr, 170);
  if (tzStr) tiff.set(tzStr, 192);
  // lat: 37, 34, 0
  v.setUint32(200, 37, true);
  v.setUint32(204, 1, true);
  v.setUint32(208, 34, true);
  v.setUint32(212, 1, true);
  v.setUint32(216, 0, true);
  v.setUint32(220, 1, true);
  // lng: 126, 58, 40.8
  v.setUint32(224, 126, true);
  v.setUint32(228, 1, true);
  v.setUint32(232, 58, true);
  v.setUint32(236, 1, true);
  v.setUint32(240, 408, true);
  v.setUint32(244, 10, true);

  const app1Body = concat(ascii("Exif\0\0"), tiff);
  const app1Hdr = new Uint8Array(4);
  app1Hdr[0] = 0xff;
  app1Hdr[1] = 0xe1;
  new DataView(app1Hdr.buffer).setUint16(2, app1Body.length + 2, false);

  const sof0 = new Uint8Array(11);
  sof0[0] = 0xff;
  sof0[1] = 0xc0;
  new DataView(sof0.buffer).setUint16(2, 9, false);
  sof0[4] = 8;
  new DataView(sof0.buffer).setUint16(5, 1600, false);
  new DataView(sof0.buffer).setUint16(7, 1200, false);

  return concat(
    new Uint8Array([0xff, 0xd8]),
    app1Hdr,
    app1Body,
    sof0,
    new Uint8Array([0xff, 0xd9]),
  );
}

function makePortraitMov(): Uint8Array {
  const unixSec = Math.floor(Date.UTC(2025, 7, 10, 8, 0, 0) / 1000);
  const mvhd = new Uint8Array(24);
  const mv = new DataView(mvhd.buffer);
  mv.setUint32(4, unixSec + 2_082_844_800, false);
  mv.setUint32(12, 1000, false);
  mv.setUint32(16, 12_000, false);

  const tkhd = new Uint8Array(84);
  const tv = new DataView(tkhd.buffer);
  tv.setInt32(40, 0, false);
  tv.setInt32(44, 0x00010000, false);
  tv.setInt32(52, -0x00010000, false);
  tv.setInt32(56, 0, false);
  tv.setUint32(76, 1920 << 16, false);
  tv.setUint32(80, 1080 << 16, false);

  const xyz = ascii("+35.6762+139.6503/");
  const xyzPayload = concat(new Uint8Array([0, xyz.length, 0x15, 0xc7]), xyz);
  const moov = makeBox(
    "moov",
    concat(
      makeBox("mvhd", mvhd),
      makeBox("trak", makeBox("tkhd", tkhd)),
      makeBox("udta", makeBox("\u00a9xyz", xyzPayload)),
    ),
  );
  return concat(
    makeBox("ftyp", ascii("qt  \0\0\0\0")),
    makeBox("mdat", new Uint8Array(32 * 1024)),
    moov,
  );
}

function makeMemoryReader(objects: Record<string, Uint8Array>): {
  reader: MomentRangeReader;
  bytesReadByKey: Record<string, number>;
} {
  const bytesReadByKey: Record<string, number> = {};
  const reader: MomentRangeReader = {
    async head(key) {
      const buf = objects[key];
      return buf ? { size: buf.length, contentType: "application/octet-stream" } : null;
    },
    async readRange(key, start, endInclusive) {
      const buf = objects[key];
      if (!buf) return null;
      const slice = buf.subarray(start, Math.min(buf.length, endInclusive + 1));
      bytesReadByKey[key] = (bytesReadByKey[key] ?? 0) + slice.length;
      return slice;
    },
  };
  return { reader, bytesReadByKey };
}

describe("moment-backfill (통합)", () => {
  let userId: string;
  let spaceId: string;

  beforeEach(async () => {
    const user = await prisma.user.create({
      data: { email: `test-backfill-${randomUUID()}@example.com` },
    });
    userId = user.id;
    const space = await prisma.space.create({
      data: {
        status: "active",
        inviteCode: randomUUID().slice(0, 6).toUpperCase(),
        inviteCodeExpiresAt: new Date(Date.now() + 3600_000),
      },
    });
    spaceId = space.id;
    await prisma.user.update({ where: { id: userId }, data: { spaceId } });
  });

  afterEach(async () => {
    await prisma.moment.deleteMany({ where: { spaceId } });
    await prisma.user.delete({ where: { id: userId } });
    await prisma.space.delete({ where: { id: spaceId } });
  });

  it("기존 JPEG·MOV를 Range 읽기로 백필하고 사용자 입력값은 덮어쓰지 않으며 2회차엔 재스캔하지 않는다", async () => {
    const jpeg = makeExifJpeg();
    const mov = makePortraitMov();
    const emptyPng = new Uint8Array([1, 2, 3, 4]);
    const manualDate = new Date("2024-01-01T12:00:00.000Z");

    const imgRow = await prisma.moment.create({
      data: {
        spaceId,
        uploaderId: userId,
        mediaUrl: `moments/${spaceId}/legacy.jpg`,
        mediaKind: "image",
        mediaSize: jpeg.length,
        takenAt: manualDate, // 사용자가 직접 고친 날짜는 유지돼야 한다.
      },
    });
    const movRow = await prisma.moment.create({
      data: {
        spaceId,
        uploaderId: userId,
        mediaUrl: `moments/${spaceId}/legacy.mov`,
        mediaKind: "video",
        mediaSize: mov.length,
      },
    });
    const noExifRow = await prisma.moment.create({
      data: {
        spaceId,
        uploaderId: userId,
        mediaUrl: `moments/${spaceId}/empty.png`,
        mediaKind: "image",
        mediaSize: emptyPng.length,
      },
    });

    const { reader, bytesReadByKey } = makeMemoryReader({
      [imgRow.mediaUrl]: jpeg,
      [movRow.mediaUrl]: mov,
      [noExifRow.mediaUrl]: emptyPng,
    });

    const first = await scanSpaceMissingMoments({ spaceId, reader });
    expect(first).toEqual({ scanned: 3, updated: 2, failed: 0, remaining: 0 });

    const savedImg = await prisma.moment.findUniqueOrThrow({ where: { id: imgRow.id } });
    expect(savedImg.takenAt?.toISOString()).toBe(manualDate.toISOString());
    expect(savedImg.takenAtSource).toBeNull();
    expect(savedImg.lat).toBeCloseTo(37.5667, 3);
    expect(savedImg.lng).toBeCloseTo(126.978, 3);
    expect(savedImg.locationSource).toBe("exif");
    expect(savedImg.width).toBe(1200);
    expect(savedImg.height).toBe(1600);
    expect(savedImg.metadataScannedAt).not.toBeNull();

    const savedMov = await prisma.moment.findUniqueOrThrow({ where: { id: movRow.id } });
    expect(savedMov.takenAt?.toISOString()).toBe("2025-08-10T08:00:00.000Z");
    expect(savedMov.takenAtSource).toBe("exif");
    expect(savedMov.locationSource).toBe("exif");
    expect(savedMov.lat).toBeCloseTo(35.6762, 3);
    expect(savedMov.width).toBe(1080);
    expect(savedMov.height).toBe(1920);
    expect(savedMov.durationSec).toBe(12);
    expect(bytesReadByKey[movRow.mediaUrl]).toBeLessThan(2048);

    const savedEmpty = await prisma.moment.findUniqueOrThrow({ where: { id: noExifRow.id } });
    expect(savedEmpty.metadataScannedAt).not.toBeNull();

    // 2회차 실행 시 EXIF 없던 파일까지 모두 마커 처리되어 재스캔 0건.
    const second = await scanSpaceMissingMoments({ spaceId, reader });
    expect(second).toEqual({ scanned: 0, updated: 0, failed: 0, remaining: 0 });
  });

  it("OffsetTime이 없는 EXIF 사진은 업로더의 User.timezone을 기준으로 촬영 시각을 복원한다", async () => {
    await prisma.user.update({ where: { id: userId }, data: { timezone: "America/New_York" } });
    const jpegNoOffset = makeExifJpeg(null);
    const row = await prisma.moment.create({
      data: {
        spaceId,
        uploaderId: userId,
        mediaUrl: `moments/${spaceId}/ny-no-offset.jpg`,
        mediaKind: "image",
        mediaSize: jpegNoOffset.length,
      },
    });
    const { reader } = makeMemoryReader({ [row.mediaUrl]: jpegNoOffset });
    const res = await scanSpaceMissingMoments({ spaceId, reader });
    expect(res).toEqual({ scanned: 1, updated: 1, failed: 0, remaining: 0 });

    const saved = await prisma.moment.findUniqueOrThrow({ where: { id: row.id } });
    // 2025-06-01 15:30:00 America/New_York (EDT, -04:00) -> 19:30:00Z
    expect(saved.takenAt?.toISOString()).toBe("2025-06-01T19:30:00.000Z");
    expect(saved.takenAtPrecision).toBe("exact");
    expect(saved.takenAtSource).toBe("exif");
  });

  it("스토리지 읽기 오류 시 metadataScanFailedAt을 기록해 무한 재시도 루프를 막는다", async () => {
    const row = await prisma.moment.create({
      data: {
        spaceId,
        uploaderId: userId,
        mediaUrl: `moments/${spaceId}/flaky.jpg`,
        mediaKind: "image",
        mediaSize: 1024,
      },
    });
    const failingReader: MomentRangeReader = {
      async head() {
        throw new Error("R2 503");
      },
      async readRange() {
        throw new Error("R2 503");
      },
    };

    const res = await scanSpaceMissingMoments({ spaceId, reader: failingReader });
    expect(res).toEqual({ scanned: 0, updated: 0, failed: 1, remaining: 0 });
    const reloaded = await prisma.moment.findUniqueOrThrow({ where: { id: row.id } });
    expect(reloaded.metadataScannedAt).toBeNull();
    expect(reloaded.metadataScanFailedAt).not.toBeNull();

    const second = await scanSpaceMissingMoments({ spaceId, reader: failingReader });
    expect(second).toEqual({ scanned: 0, updated: 0, failed: 0, remaining: 0 });
  });
});
