import { describe, expect, it } from "vitest";
import {
  extractImageMetadataFromBytes,
  extractVideoBoxMetadata,
  extractVideoMetadataFromSource,
  parseExifDate,
  parseExifFromBuffer,
  parseImageDimensionsFromBytes,
  parseIso6709,
  parseMp4MoovDetails,
  parseMp4MoovMetadata,
} from "./media-metadata";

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

/** 최소 TIFF EXIF 페이로드(DateTimeOriginal + OffsetTimeOriginal + GPS)를 생성한다. */
function buildTiffPayload({
  le,
  dateTimeOriginal,
  offsetTimeOriginal,
  lat,
  lng,
}: {
  le: boolean;
  dateTimeOriginal: string;
  offsetTimeOriginal?: string;
  lat: { ref: "N" | "S"; d: number; m: number; s: number };
  lng: { ref: "E" | "W"; d: number; m: number; s: number };
}): Uint8Array {
  const buf = new ArrayBuffer(512);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);

  // TIFF Header (8B)
  bytes[0] = le ? 0x49 : 0x4d;
  bytes[1] = le ? 0x49 : 0x4d;
  view.setUint16(2, 0x002a, le);
  view.setUint32(4, 8, le);

  // IFD0 at 8: 2 entries (ExifIFD 0x8769, GPSInfo 0x8825)
  const exifIfdOffset = 8 + 2 + 2 * 12 + 4; // 38
  const exifEntryCount = offsetTimeOriginal ? 2 : 1;
  const gpsIfdOffset = exifIfdOffset + 2 + exifEntryCount * 12 + 4;
  let dataCursor = gpsIfdOffset + 2 + 4 * 12 + 4;

  const writeStr = (str: string) => {
    const start = dataCursor;
    const raw = ascii(`${str}\0`);
    bytes.set(raw, start);
    dataCursor += raw.length;
    return { start, len: raw.length };
  };

  const writeRationals = (vals: [number, number][]) => {
    const start = dataCursor;
    for (const [num, den] of vals) {
      view.setUint32(dataCursor, num, le);
      view.setUint32(dataCursor + 4, den, le);
      dataCursor += 8;
    }
    return start;
  };

  // IFD0
  view.setUint16(8, 2, le);
  view.setUint16(10, 0x8769, le);
  view.setUint16(12, 4, le);
  view.setUint32(14, 1, le);
  view.setUint32(18, exifIfdOffset, le);

  view.setUint16(22, 0x8825, le);
  view.setUint16(24, 4, le);
  view.setUint32(26, 1, le);
  view.setUint32(30, gpsIfdOffset, le);
  view.setUint32(34, 0, le);

  // ExifIFD
  view.setUint16(exifIfdOffset, exifEntryCount, le);
  const dt = writeStr(dateTimeOriginal);
  let ePos = exifIfdOffset + 2;
  view.setUint16(ePos, 0x9003, le);
  view.setUint16(ePos + 2, 2, le);
  view.setUint32(ePos + 4, dt.len, le);
  view.setUint32(ePos + 8, dt.start, le);
  ePos += 12;
  if (offsetTimeOriginal) {
    const off = writeStr(offsetTimeOriginal);
    view.setUint16(ePos, 0x9011, le);
    view.setUint16(ePos + 2, 2, le);
    view.setUint32(ePos + 4, off.len, le);
    view.setUint32(ePos + 8, off.start, le);
  }

  // GPSInfoIFD
  const latData = writeRationals([
    [lat.d, 1],
    [lat.m, 1],
    [Math.round(lat.s * 100), 100],
  ]);
  const lngData = writeRationals([
    [lng.d, 1],
    [lng.m, 1],
    [Math.round(lng.s * 100), 100],
  ]);

  view.setUint16(gpsIfdOffset, 4, le);
  let gPos = gpsIfdOffset + 2;
  // 0x0001 GPSLatitudeRef (inline 2 bytes)
  view.setUint16(gPos, 0x0001, le);
  view.setUint16(gPos + 2, 2, le);
  view.setUint32(gPos + 4, 2, le);
  bytes[gPos + 8] = lat.ref.charCodeAt(0);
  bytes[gPos + 9] = 0;
  gPos += 12;
  // 0x0002 GPSLatitude
  view.setUint16(gPos, 0x0002, le);
  view.setUint16(gPos + 2, 5, le);
  view.setUint32(gPos + 4, 3, le);
  view.setUint32(gPos + 8, latData, le);
  gPos += 12;
  // 0x0003 GPSLongitudeRef
  view.setUint16(gPos, 0x0003, le);
  view.setUint16(gPos + 2, 2, le);
  view.setUint32(gPos + 4, 2, le);
  bytes[gPos + 8] = lng.ref.charCodeAt(0);
  bytes[gPos + 9] = 0;
  gPos += 12;
  // 0x0004 GPSLongitude
  view.setUint16(gPos, 0x0004, le);
  view.setUint16(gPos + 2, 5, le);
  view.setUint32(gPos + 4, 3, le);
  view.setUint32(gPos + 8, lngData, le);

  return bytes.slice(0, dataCursor);
}

function wrapJpeg(tiff: Uint8Array): Uint8Array {
  const payload = concat(ascii("Exif\0\0"), tiff);
  const segLen = payload.length + 2;
  const header = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, (segLen >> 8) & 0xff, segLen & 0xff]);
  return concat(header, payload, new Uint8Array([0xff, 0xd9]));
}

function wrapPng(tiff: Uint8Array): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunkHeader = new Uint8Array(8);
  new DataView(chunkHeader.buffer).setUint32(0, tiff.length, false);
  chunkHeader.set(ascii("eXIf"), 4);
  const crc = new Uint8Array(4);
  const iend = new Uint8Array([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0, 0, 0, 0]);
  return concat(sig, chunkHeader, tiff, crc, iend);
}

function wrapWebp(tiff: Uint8Array): Uint8Array {
  const pad = tiff.length % 2 === 1 ? new Uint8Array([0]) : new Uint8Array(0);
  const chunkHeader = new Uint8Array(8);
  chunkHeader.set(ascii("EXIF"), 0);
  new DataView(chunkHeader.buffer).setUint32(4, tiff.length, true);
  const body = concat(ascii("WEBP"), chunkHeader, tiff, pad);
  const riff = new Uint8Array(8);
  riff.set(ascii("RIFF"), 0);
  new DataView(riff.buffer).setUint32(4, body.length, true);
  return concat(riff, body);
}

function makeBox(type: string, payload: Uint8Array): Uint8Array {
  const size = 8 + payload.length;
  const header = new Uint8Array(8);
  new DataView(header.buffer).setUint32(0, size, false);
  for (let i = 0; i < 4; i++) header[4 + i] = type.charCodeAt(i);
  return concat(header, payload);
}

describe("media-metadata 파서", () => {
  it("parseExifDate는 오프셋 유무와 잘못된 날짜를 구분한다", () => {
    const withTz = parseExifDate("2025:04:10 14:30:00", "+09:00");
    expect(withTz?.toISOString()).toBe("2025-04-10T05:30:00.000Z");
    expect(parseExifDate("0000:00:00 00:00:00")).toBeNull();
    expect(parseExifDate("not-a-date")).toBeNull();
  });

  it("OffsetTime이 없는 EXIF 날짜는 fallbackTimeZone(Asia/Seoul, America/New_York)으로 해석하고 명시적 오프셋을 우선한다", () => {
    const seoul = parseExifDate("2025:04:10 14:30:25", undefined, "Asia/Seoul");
    expect(seoul?.toISOString()).toBe("2025-04-10T05:30:25.000Z");

    const nyWinter = parseExifDate("2025:01:15 09:00:10", undefined, "America/New_York");
    expect(nyWinter?.toISOString()).toBe("2025-01-15T14:00:10.000Z");

    // 명시적 OffsetTime이 있으면 fallbackTimeZone보다 우선한다.
    const explicitWins = parseExifDate("2025:04:10 14:30:00", "-04:00", "Asia/Seoul");
    expect(explicitWins?.toISOString()).toBe("2025-04-10T18:30:00.000Z");

    // 잘못된 타임존 문자열이어도 예외를 던지지 않는다.
    const invalidTz = parseExifDate("2025:04:10 14:30:00", undefined, "Invalid/Zone");
    expect(invalidTz).not.toBeNull();

    // extractImageMetadataFromBytes도 fallbackTimeZone을 전달한다.
    const tiffNoOffset = buildTiffPayload({
      le: true,
      dateTimeOriginal: "2025:05:12 00:30:00",
      lat: { ref: "N", d: 37, m: 33, s: 59.4 },
      lng: { ref: "E", d: 126, m: 58, s: 40.8 },
    });
    const extracted = extractImageMetadataFromBytes(wrapJpeg(tiffNoOffset), "Asia/Seoul");
    expect(extracted.takenAt?.toISOString()).toBe("2025-05-11T15:30:00.000Z");
  });

  it("JPEG Little-Endian EXIF에서 촬영일과 서울 GPS를 추출한다", () => {
    const tiff = buildTiffPayload({
      le: true,
      dateTimeOriginal: "2025:05:12 18:45:00",
      offsetTimeOriginal: "+09:00",
      lat: { ref: "N", d: 37, m: 33, s: 59.4 },
      lng: { ref: "E", d: 126, m: 58, s: 40.8 },
    });
    const parsed = parseExifFromBuffer(wrapJpeg(tiff));
    expect(parsed.takenAt?.toISOString()).toBe("2025-05-12T09:45:00.000Z");
    expect(parsed.lat).toBeCloseTo(37.5665, 3);
    expect(parsed.lng).toBeCloseTo(126.978, 3);
  });

  it("JPEG Big-Endian EXIF에서 서반구/남반구 부호(S/W)를 정확히 반영한다", () => {
    const tiff = buildTiffPayload({
      le: false,
      dateTimeOriginal: "2024:11:03 09:00:00",
      offsetTimeOriginal: "-05:00",
      lat: { ref: "S", d: 33, m: 52, s: 7.68 },
      lng: { ref: "W", d: 74, m: 0, s: 21.6 },
    });
    const parsed = parseExifFromBuffer(wrapJpeg(tiff));
    expect(parsed.takenAt?.toISOString()).toBe("2024-11-03T14:00:00.000Z");
    expect(parsed.lat).toBeCloseTo(-33.8688, 3);
    expect(parsed.lng).toBeCloseTo(-74.006, 3);
  });

  it("PNG eXIf 청크와 WebP EXIF 청크도 파싱한다", () => {
    const tiff = buildTiffPayload({
      le: true,
      dateTimeOriginal: "2025:08:20 12:00:00",
      offsetTimeOriginal: "+09:00",
      lat: { ref: "N", d: 35, m: 40, s: 34.32 },
      lng: { ref: "E", d: 139, m: 39, s: 1.08 },
    });

    const pngParsed = parseExifFromBuffer(wrapPng(tiff));
    expect(pngParsed.takenAt?.toISOString()).toBe("2025-08-20T03:00:00.000Z");
    expect(pngParsed.lat).toBeCloseTo(35.6762, 3);

    const webpParsed = parseExifFromBuffer(wrapWebp(tiff));
    expect(webpParsed.takenAt?.toISOString()).toBe("2025-08-20T03:00:00.000Z");
    expect(webpParsed.lng).toBeCloseTo(139.6503, 3);
  });

  it("ISO 6709 문자열을 위경도로 변환하고 (0, 0)은 제외한다", () => {
    expect(parseIso6709("+37.5665+126.9780+035.0/")).toEqual({ lat: 37.5665, lng: 126.978 });
    expect(parseIso6709("+40.7128-074.0060/")).toEqual({ lat: 40.7128, lng: -74.006 });
    expect(parseIso6709("+00.0000+000.0000/")).toBeNull();
  });

  it("MP4/MOV 끝부분 moov 박스만 점프 읽기해 mvhd creation_time과 ©xyz 좌표를 추출한다", async () => {
    const unixSec = Math.floor(Date.UTC(2025, 6, 15, 10, 20, 0) / 1000);
    const macSec = unixSec + 2_082_844_800;
    const mvhdPayload = new Uint8Array(16);
    new DataView(mvhdPayload.buffer).setUint32(4, macSec, false);

    const xyzStr = ascii("+37.5665+126.9780/");
    const xyzPayload = concat(new Uint8Array([0, xyzStr.length, 0x15, 0xc7]), xyzStr);
    const udta = makeBox("udta", makeBox("\u00a9xyz", xyzPayload));
    const moov = makeBox("moov", concat(makeBox("mvhd", mvhdPayload), udta));

    // 직접 파서 검증
    const direct = parseMp4MoovMetadata(moov);
    expect(direct.takenAt?.toISOString()).toBe("2025-07-15T10:20:00.000Z");
    expect(direct.lat).toBe(37.5665);
    expect(direct.lng).toBe(126.978);

    // ftyp + 큰 mdat 뒤에 moov가 놓인 파일 구조(iPhone .mov 패턴) 스트리밍 점프 검증
    const ftyp = makeBox("ftyp", ascii("qt  \0\0\0\0"));
    const mdat = makeBox("mdat", new Uint8Array(64 * 1024));
    const blob = new Blob([concat(ftyp, mdat, moov)]);
    const streamed = await extractVideoBoxMetadata(blob);
    expect(streamed.takenAt?.toISOString()).toBe("2025-07-15T10:20:00.000Z");
    expect(streamed.lat).toBe(37.5665);
    expect(streamed.lng).toBe(126.978);
  });

  it("손상되거나 비어 있는 바이트에서 예외를 던지지 않고 null을 돌려준다", () => {
    expect(parseExifFromBuffer(new Uint8Array([]))).toEqual({
      takenAt: null,
      lat: null,
      lng: null,
    });
    expect(parseExifFromBuffer(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x02]))).toEqual({
      takenAt: null,
      lat: null,
      lng: null,
    });
    expect(parseMp4MoovMetadata(new Uint8Array([0, 0, 0, 1, 0, 0, 0, 0]))).toEqual({
      takenAt: null,
      lat: null,
      lng: null,
    });
  });

  it("PNG IHDR, JPEG SOF0(+EXIF 회전 6 스왑), WebP VP8X에서 픽셀 크기를 추출한다", () => {
    // PNG IHDR (800 x 1200)
    const ihdr = new Uint8Array(25);
    const ihdrView = new DataView(ihdr.buffer);
    ihdrView.setUint32(0, 13, false);
    ihdr.set(ascii("IHDR"), 4);
    ihdrView.setUint32(8, 800, false);
    ihdrView.setUint32(12, 1200, false);
    const pngBytes = concat(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ihdr);
    expect(parseImageDimensionsFromBytes(pngBytes)).toEqual({ width: 800, height: 1200 });

    // JPEG: APP1(EXIF Orientation = 6, 90도 회전) + SOF0(4032 x 3024) -> 세로 3024 x 4032
    const tiffOri = new Uint8Array(26);
    const tView = new DataView(tiffOri.buffer);
    tiffOri[0] = 0x49;
    tiffOri[1] = 0x49;
    tView.setUint16(2, 0x002a, true);
    tView.setUint32(4, 8, true);
    tView.setUint16(8, 1, true); // 1 IFD0 entry
    tView.setUint16(10, 0x0112, true); // Orientation
    tView.setUint16(12, 3, true); // SHORT
    tView.setUint32(14, 1, true);
    tView.setUint16(18, 6, true); // 90 deg CW
    const app1Body = concat(ascii("Exif\0\0"), tiffOri);
    const app1Hdr = new Uint8Array(4);
    app1Hdr[0] = 0xff;
    app1Hdr[1] = 0xe1;
    new DataView(app1Hdr.buffer).setUint16(2, app1Body.length + 2, false);
    const sof0 = new Uint8Array(11);
    sof0[0] = 0xff;
    sof0[1] = 0xc0;
    const sofView = new DataView(sof0.buffer);
    sofView.setUint16(2, 9, false);
    sof0[4] = 8;
    sofView.setUint16(5, 3024, false); // raw height
    sofView.setUint16(7, 4032, false); // raw width
    const jpegBytes = concat(
      new Uint8Array([0xff, 0xd8]),
      app1Hdr,
      app1Body,
      sof0,
      new Uint8Array([0xff, 0xd9]),
    );
    expect(parseImageDimensionsFromBytes(jpegBytes)).toEqual({ width: 3024, height: 4032 });

    // WebP VP8X (1080 x 1920)
    const vp8x = new Uint8Array(30);
    vp8x.set(ascii("RIFF"), 0);
    new DataView(vp8x.buffer).setUint32(4, 22, true);
    vp8x.set(ascii("WEBP"), 8);
    vp8x.set(ascii("VP8X"), 12);
    new DataView(vp8x.buffer).setUint32(16, 10, true);
    const wMinus1 = 1080 - 1;
    const hMinus1 = 1920 - 1;
    vp8x[24] = wMinus1 & 0xff;
    vp8x[25] = (wMinus1 >> 8) & 0xff;
    vp8x[26] = (wMinus1 >> 16) & 0xff;
    vp8x[27] = hMinus1 & 0xff;
    vp8x[28] = (hMinus1 >> 8) & 0xff;
    vp8x[29] = (hMinus1 >> 16) & 0xff;
    expect(parseImageDimensionsFromBytes(vp8x)).toEqual({ width: 1080, height: 1920 });

    const extracted = extractImageMetadataFromBytes(jpegBytes);
    expect(extracted.width).toBe(3024);
    expect(extracted.height).toBe(4032);
  });

  it("MP4/MOV moov에서 재생시간(mvhd)과 회전 보정 해상도(tkhd)를 SliceableSource 점프 읽기로 추출한다", async () => {
    const unixSec = Math.floor(Date.UTC(2025, 9, 2, 11, 0, 0) / 1000);
    const mvhd = new Uint8Array(24);
    const mvhdView = new DataView(mvhd.buffer);
    mvhdView.setUint32(4, unixSec + 2_082_844_800, false);
    mvhdView.setUint32(12, 1000, false); // timescale = 1000
    mvhdView.setUint32(16, 14_600, false); // 14.6s -> 15s

    // tkhd v0 (84 bytes): 1920x1080 + 90도 회전 행렬 -> 세로 1080x1920
    const tkhd = new Uint8Array(84);
    const tkhdView = new DataView(tkhd.buffer);
    tkhdView.setInt32(40, 0, false); // a = 0
    tkhdView.setInt32(44, 0x00010000, false); // b = 1.0
    tkhdView.setInt32(52, -0x00010000, false); // c = -1.0
    tkhdView.setInt32(56, 0, false); // d = 0
    tkhdView.setUint32(76, 1920 << 16, false);
    tkhdView.setUint32(80, 1080 << 16, false);

    const trak = makeBox("trak", makeBox("tkhd", tkhd));
    const moov = makeBox("moov", concat(makeBox("mvhd", mvhd), trak));

    const direct = parseMp4MoovDetails(moov);
    expect(direct.durationSec).toBe(15);
    expect(direct.width).toBe(1080);
    expect(direct.height).toBe(1920);

    const fileBytes = concat(
      makeBox("ftyp", ascii("mp42\0\0\0\0")),
      makeBox("mdat", new Uint8Array(32 * 1024)),
      moov,
    );
    let totalBytesRead = 0;
    const streamed = await extractVideoMetadataFromSource({
      size: fileBytes.length,
      readSlice: async (start, end) => {
        const slice = fileBytes.subarray(start, end);
        totalBytesRead += slice.length;
        return slice;
      },
    });
    expect(streamed.takenAt?.toISOString()).toBe("2025-10-02T11:00:00.000Z");
    expect(streamed.durationSec).toBe(15);
    expect(streamed.width).toBe(1080);
    expect(streamed.height).toBe(1920);
    // mdat(32KB)를 건너뛰고 헤더 + moov만 읽었는지 확인
    expect(totalBytesRead).toBeLessThan(2048);
  });
});
