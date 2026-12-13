// 사진(JPEG/PNG/WebP EXIF)과 영상(MP4/MOV ISOBMFF)에서 촬영 시각·GPS·원본 비율을
// 외부 패키지 없이 클라이언트에서 직접 추출한다.
// 대용량 영상(최대 100MB)은 전체를 메모리에 올리지 않고 최상위 박스 헤더만 점프해
// moov 박스만 부분 읽기(Blob.slice)한다.

export type ExtractedMediaMetadata = {
  takenAt: Date | null;
  lat: number | null;
  lng: number | null;
  width: number | null;
  height: number | null;
  durationSec: number | null;
};

type ParsedTimestampLocation = {
  takenAt: Date | null;
  lat: number | null;
  lng: number | null;
};

const MAX_MOOV_BYTES = 8 * 1024 * 1024;
const MAX_TOP_LEVEL_BOXES = 256;
// MP4/QuickTime creation_time 기준시(1904-01-01T00:00:00Z)와 Unix epoch(1970-01-01)의 초 차이.
const MAC_EPOCH_OFFSET_SEC = 2_082_844_800;

function isPlausibleDate(d: Date): boolean {
  if (Number.isNaN(d.getTime())) return false;
  const y = d.getUTCFullYear();
  const maxYear = new Date().getUTCFullYear() + 1;
  return y >= 1970 && y <= maxYear;
}

function isValidLatLng(lat: number, lng: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return false;
  // GPS 미초기화 기기가 종종 (0, 0)을 기록한다.
  if (Math.abs(lat) < 1e-6 && Math.abs(lng) < 1e-6) return false;
  return true;
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  const end = Math.min(bytes.length, offset + length);
  let out = "";
  for (let i = offset; i < end; i++) {
    const code = bytes[i];
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out;
}

/** EXIF "YYYY:MM:DD HH:MM:SS" + 선택 OffsetTime("+09:00") → Date. */
export function parseExifDate(raw: string, offset?: string): Date | null {
  const match = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(raw.trim());
  if (!match) return null;
  const [, ys, ms, ds, hs, mins, ss] = match;
  const y = Number(ys);
  const m = Number(ms);
  const d = Number(ds);
  const hh = Number(hs);
  const mm = Number(mins);
  const sec = Number(ss);
  if (m < 1 || m > 12 || d < 1 || d > 31 || hh > 23 || mm > 59 || sec > 59) return null;

  const cleanOffset = offset?.trim();
  let date: Date;
  if (cleanOffset && /^(?:Z|[+-]\d{2}:\d{2})$/.test(cleanOffset)) {
    date = new Date(`${ys}-${ms}-${ds}T${hs}:${mins}:${ss}${cleanOffset}`);
  } else {
    date = new Date(y, m - 1, d, hh, mm, sec);
  }
  return isPlausibleDate(date) ? date : null;
}

function readTiffString(
  view: DataView,
  bytes: Uint8Array,
  tiffStart: number,
  entryOffset: number,
  count: number,
  le: boolean,
): string {
  if (count <= 0) return "";
  const dataOffset = count <= 4 ? entryOffset + 8 : tiffStart + view.getUint32(entryOffset + 8, le);
  if (dataOffset < tiffStart || dataOffset >= bytes.length) return "";
  return readAscii(bytes, dataOffset, Math.min(count, 64));
}

function readGpsDms(
  view: DataView,
  tiffStart: number,
  valueOffset: number,
  count: number,
  le: boolean,
): number | null {
  if (count < 3) return null;
  const base = tiffStart + valueOffset;
  if (base < tiffStart || base + 24 > view.byteLength) return null;
  const parts: number[] = [];
  for (let i = 0; i < 3; i++) {
    const num = view.getUint32(base + i * 8, le);
    const den = view.getUint32(base + i * 8 + 4, le);
    if (den === 0) return null;
    parts.push(num / den);
  }
  return parts[0] + parts[1] / 60 + parts[2] / 3600;
}

function parseTiffExif(bytes: Uint8Array, tiffStart: number): ParsedTimestampLocation {
  const empty: ParsedTimestampLocation = { takenAt: null, lat: null, lng: null };
  if (tiffStart < 0 || tiffStart + 8 > bytes.length) return empty;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  const b0 = bytes[tiffStart];
  const b1 = bytes[tiffStart + 1];
  const le = b0 === 0x49 && b1 === 0x49;
  const be = b0 === 0x4d && b1 === 0x4d;
  if (!le && !be) return empty;
  if (view.getUint16(tiffStart + 2, le) !== 0x002a) return empty;

  const ifd0Offset = view.getUint32(tiffStart + 4, le);
  const ifd0Start = tiffStart + ifd0Offset;
  if (ifd0Start + 2 > bytes.length) return empty;

  let dateTime0: string | undefined;
  let exifIfdOffset: number | undefined;
  let gpsIfdOffset: number | undefined;

  const ifd0Count = view.getUint16(ifd0Start, le);
  for (let i = 0; i < ifd0Count; i++) {
    const entry = ifd0Start + 2 + i * 12;
    if (entry + 12 > bytes.length) break;
    const tag = view.getUint16(entry, le);
    const count = view.getUint32(entry + 4, le);
    if (tag === 0x0132) {
      dateTime0 = readTiffString(view, bytes, tiffStart, entry, count, le);
    } else if (tag === 0x8769) {
      exifIfdOffset = view.getUint32(entry + 8, le);
    } else if (tag === 0x8825) {
      gpsIfdOffset = view.getUint32(entry + 8, le);
    }
  }

  let dateOriginal: string | undefined;
  let createDate: string | undefined;
  let offsetOriginal: string | undefined;
  let offsetTime: string | undefined;

  if (exifIfdOffset !== undefined) {
    const exifStart = tiffStart + exifIfdOffset;
    if (exifStart >= tiffStart && exifStart + 2 <= bytes.length) {
      const countEntries = view.getUint16(exifStart, le);
      for (let i = 0; i < countEntries; i++) {
        const entry = exifStart + 2 + i * 12;
        if (entry + 12 > bytes.length) break;
        const tag = view.getUint16(entry, le);
        const count = view.getUint32(entry + 4, le);
        if (tag === 0x9003) {
          dateOriginal = readTiffString(view, bytes, tiffStart, entry, count, le);
        } else if (tag === 0x9004) {
          createDate = readTiffString(view, bytes, tiffStart, entry, count, le);
        } else if (tag === 0x9011) {
          offsetOriginal = readTiffString(view, bytes, tiffStart, entry, count, le);
        } else if (tag === 0x9010) {
          offsetTime = readTiffString(view, bytes, tiffStart, entry, count, le);
        }
      }
    }
  }

  const rawDate = dateOriginal || createDate || dateTime0;
  const takenAt = rawDate ? parseExifDate(rawDate, offsetOriginal || offsetTime) : null;

  let lat: number | null = null;
  let lng: number | null = null;

  if (gpsIfdOffset !== undefined) {
    const gpsStart = tiffStart + gpsIfdOffset;
    if (gpsStart >= tiffStart && gpsStart + 2 <= bytes.length) {
      let latRef = "N";
      let lngRef = "E";
      let latVal: number | null = null;
      let lngVal: number | null = null;

      const countEntries = view.getUint16(gpsStart, le);
      for (let i = 0; i < countEntries; i++) {
        const entry = gpsStart + 2 + i * 12;
        if (entry + 12 > bytes.length) break;
        const tag = view.getUint16(entry, le);
        const count = view.getUint32(entry + 4, le);
        if (tag === 0x0001) {
          latRef = readTiffString(view, bytes, tiffStart, entry, count, le).toUpperCase() || "N";
        } else if (tag === 0x0002) {
          latVal = readGpsDms(view, tiffStart, view.getUint32(entry + 8, le), count, le);
        } else if (tag === 0x0003) {
          lngRef = readTiffString(view, bytes, tiffStart, entry, count, le).toUpperCase() || "E";
        } else if (tag === 0x0004) {
          lngVal = readGpsDms(view, tiffStart, view.getUint32(entry + 8, le), count, le);
        }
      }

      if (latVal !== null && lngVal !== null) {
        const signedLat = latRef === "S" ? -latVal : latVal;
        const signedLng = lngRef === "W" ? -lngVal : lngVal;
        if (isValidLatLng(signedLat, signedLng)) {
          lat = Number(signedLat.toFixed(6));
          lng = Number(signedLng.toFixed(6));
        }
      }
    }
  }

  return { takenAt, lat, lng };
}

/** JPEG APP1 / PNG eXIf / WebP EXIF 버퍼에서 촬영일·GPS를 추출한다. */
export function parseExifFromBuffer(bytes: Uint8Array): ParsedTimestampLocation {
  const empty: ParsedTimestampLocation = { takenAt: null, lat: null, lng: null };
  if (bytes.length < 12) return empty;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // 1) JPEG (FF D8)
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 4 <= bytes.length) {
      if (bytes[offset] !== 0xff) break;
      // 패딩 0xFF 건너뛰기
      while (offset < bytes.length && bytes[offset] === 0xff) offset++;
      if (offset >= bytes.length) break;
      const marker = bytes[offset++];
      // SOS(0xDA)나 EOI(0xD9)에 도달하면 이미지 데이터 구간
      if (marker === 0xda || marker === 0xd9) break;
      if (offset + 2 > bytes.length) break;
      const segLen = view.getUint16(offset, false);
      if (segLen < 2 || offset + segLen > bytes.length) break;

      if (marker === 0xe1 && segLen >= 8 && readAscii(bytes, offset + 2, 4) === "Exif") {
        // "Exif\0\0" 뒤가 TIFF 헤더
        if (bytes[offset + 6] === 0 && bytes[offset + 7] === 0) {
          return parseTiffExif(bytes, offset + 8);
        }
      }
      offset += segLen;
    }
    return empty;
  }

  // 2) PNG (89 50 4E 47 0D 0A 1A 0A)
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    let offset = 8;
    while (offset + 12 <= bytes.length) {
      const chunkLen = view.getUint32(offset, false);
      const chunkType = readAscii(bytes, offset + 4, 4);
      const dataStart = offset + 8;
      if (dataStart + chunkLen > bytes.length) break;
      if (chunkType === "eXIf") {
        return parseTiffExif(bytes, dataStart);
      }
      if (chunkType === "IEND") break;
      offset = dataStart + chunkLen + 4; // +4 CRC
    }
    return empty;
  }

  // 3) WebP (RIFF .... WEBP)
  if (readAscii(bytes, 0, 4) === "RIFF" && readAscii(bytes, 8, 4) === "WEBP") {
    let offset = 12;
    while (offset + 8 <= bytes.length) {
      const chunkType = readAscii(bytes, offset, 4);
      const chunkLen = view.getUint32(offset + 4, true);
      const dataStart = offset + 8;
      if (dataStart + chunkLen > bytes.length) break;
      if (chunkType === "EXIF") {
        const hasPrefix =
          chunkLen >= 6 &&
          readAscii(bytes, dataStart, 4) === "Exif" &&
          bytes[dataStart + 4] === 0 &&
          bytes[dataStart + 5] === 0;
        return parseTiffExif(bytes, hasPrefix ? dataStart + 6 : dataStart);
      }
      // RIFF chunk는 짝수 경계로 패딩된다.
      offset = dataStart + chunkLen + (chunkLen % 2);
    }
  }

  return empty;
}

/** ISO 6709 좌표 문자열("+37.5665+126.9780/" 등) → { lat, lng }. */
export function parseIso6709(text: string): { lat: number; lng: number } | null {
  const match = /([+-]\d{2}(?:\.\d+)?)([+-]\d{3}(?:\.\d+)?)/.exec(text);
  if (!match) return null;
  const lat = Number(match[1]);
  const lng = Number(match[2]);
  if (!isValidLatLng(lat, lng)) return null;
  return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
}

function readBoxHeader(
  view: DataView,
  bytes: Uint8Array,
  offset: number,
  limit: number,
): { type: string; headerSize: number; boxSize: number } | null {
  if (offset + 8 > limit) return null;
  const size32 = view.getUint32(offset, false);
  const type = String.fromCharCode(
    bytes[offset + 4],
    bytes[offset + 5],
    bytes[offset + 6],
    bytes[offset + 7],
  );
  if (size32 === 0) {
    return { type, headerSize: 8, boxSize: limit - offset };
  }
  if (size32 === 1) {
    if (offset + 16 > limit) return null;
    const high = view.getUint32(offset + 8, false);
    const low = view.getUint32(offset + 12, false);
    const size64 = high * 2 ** 32 + low;
    if (size64 < 16 || offset + size64 > limit) return null;
    return { type, headerSize: 16, boxSize: size64 };
  }
  if (size32 < 8 || offset + size32 > limit) return null;
  return { type, headerSize: 8, boxSize: size32 };
}

/** MP4/MOV moov 박스 바이트에서 mvhd creation_time과 ©xyz/ISO6709 GPS를 추출한다. */
export function parseMp4MoovMetadata(moovBytes: Uint8Array): ParsedTimestampLocation {
  const result: ParsedTimestampLocation = { takenAt: null, lat: null, lng: null };
  if (moovBytes.length < 8) return result;
  const view = new DataView(moovBytes.buffer, moovBytes.byteOffset, moovBytes.byteLength);

  function scanChildren(start: number, end: number, depth: number) {
    if (depth > 6) return;
    let offset = start;
    let guard = 0;
    while (offset + 8 <= end && guard++ < 200) {
      const box = readBoxHeader(view, moovBytes, offset, end);
      if (!box) break;
      const payloadStart = offset + box.headerSize;
      const boxEnd = offset + box.boxSize;

      if (box.type === "mvhd" && !result.takenAt) {
        if (payloadStart + 8 <= boxEnd) {
          const version = moovBytes[payloadStart];
          let creationSec = 0;
          if (version === 0 && payloadStart + 8 <= boxEnd) {
            creationSec = view.getUint32(payloadStart + 4, false);
          } else if (version === 1 && payloadStart + 12 <= boxEnd) {
            const hi = view.getUint32(payloadStart + 4, false);
            const lo = view.getUint32(payloadStart + 8, false);
            creationSec = hi * 2 ** 32 + lo;
          }
          if (creationSec > MAC_EPOCH_OFFSET_SEC) {
            const d = new Date((creationSec - MAC_EPOCH_OFFSET_SEC) * 1000);
            if (isPlausibleDate(d)) result.takenAt = d;
          }
        }
      } else if (box.type === "\u00a9xyz" && result.lat === null) {
        // QuickTime ©xyz: [2B len][2B lang][UTF-8 ISO6709] 또는 raw UTF-8
        const raw = new TextDecoder("utf-8", { fatal: false }).decode(
          moovBytes.subarray(payloadStart, boxEnd),
        );
        const coords = parseIso6709(raw);
        if (coords) {
          result.lat = coords.lat;
          result.lng = coords.lng;
        }
      } else if (box.type === "moov" || box.type === "udta") {
        scanChildren(payloadStart, boxEnd, depth + 1);
      } else if (box.type === "meta") {
        // ISO BMFF meta는 4바이트 version/flags fullbox이고, QuickTime meta는 바로 하위 박스일 수 있다.
        const decoded = new TextDecoder("utf-8", { fatal: false }).decode(
          moovBytes.subarray(payloadStart, boxEnd),
        );
        if (result.lat === null && decoded.includes("ISO6709")) {
          const coords = parseIso6709(decoded);
          if (coords) {
            result.lat = coords.lat;
            result.lng = coords.lng;
          }
        }
        if (payloadStart + 4 < boxEnd) {
          const firstChild = readBoxHeader(view, moovBytes, payloadStart, boxEnd);
          const shiftedChild = readBoxHeader(view, moovBytes, payloadStart + 4, boxEnd);
          if (firstChild && /^[a-z0-9© ]{4}$/i.test(firstChild.type)) {
            scanChildren(payloadStart, boxEnd, depth + 1);
          } else if (shiftedChild) {
            scanChildren(payloadStart + 4, boxEnd, depth + 1);
          }
        }
      }

      offset = boxEnd;
    }
  }

  const root = readBoxHeader(view, moovBytes, 0, moovBytes.length);
  if (root && root.type === "moov") {
    scanChildren(root.headerSize, root.boxSize, 0);
  } else {
    scanChildren(0, moovBytes.length, 0);
  }

  return result;
}

/**
 * 대용량 영상(MP4/MOV)에서 전체 파일을 읽지 않고 최상위 ISOBMFF 박스 헤더만 점프해
 * moov 박스만 Blob.slice로 부분 읽기한다.
 */
export async function extractVideoBoxMetadata(file: Blob): Promise<ParsedTimestampLocation> {
  const empty: ParsedTimestampLocation = { takenAt: null, lat: null, lng: null };
  let offset = 0;
  let count = 0;
  while (offset + 8 <= file.size && count++ < MAX_TOP_LEVEL_BOXES) {
    const headerBuf = await file.slice(offset, Math.min(offset + 16, file.size)).arrayBuffer();
    const headerBytes = new Uint8Array(headerBuf);
    if (headerBytes.length < 8) break;
    const view = new DataView(headerBuf);
    const size32 = view.getUint32(0, false);
    const type = String.fromCharCode(
      headerBytes[4],
      headerBytes[5],
      headerBytes[6],
      headerBytes[7],
    );

    let boxSize: number;
    if (size32 === 0) {
      boxSize = file.size - offset;
    } else if (size32 === 1) {
      if (headerBytes.length < 16) break;
      boxSize = view.getUint32(8, false) * 2 ** 32 + view.getUint32(12, false);
      if (boxSize < 16) break;
    } else {
      if (size32 < 8) break;
      boxSize = size32;
    }

    if (type === "moov") {
      if (boxSize <= MAX_MOOV_BYTES) {
        const moovBuf = await file
          .slice(offset, Math.min(offset + boxSize, file.size))
          .arrayBuffer();
        return parseMp4MoovMetadata(new Uint8Array(moovBuf));
      }
      return empty;
    }
    offset += boxSize;
  }
  return empty;
}

function readImageDimensions(file: File): Promise<{ width: number; height: number } | null> {
  if (typeof window === "undefined" || typeof URL === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new window.Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(
        img.naturalWidth > 0 && img.naturalHeight > 0
          ? { width: img.naturalWidth, height: img.naturalHeight }
          : null,
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

function readVideoDimensions(
  file: File,
): Promise<{ width: number; height: number; durationSec: number | null } | null> {
  if (typeof document === "undefined" || typeof URL === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "metadata";
    video.muted = true;
    const done = (val: { width: number; height: number; durationSec: number | null } | null) => {
      URL.revokeObjectURL(url);
      resolve(val);
    };
    video.onloadedmetadata = () => {
      const durationSec =
        Number.isFinite(video.duration) && video.duration >= 0 ? Math.round(video.duration) : null;
      done(
        video.videoWidth > 0 && video.videoHeight > 0
          ? { width: video.videoWidth, height: video.videoHeight, durationSec }
          : null,
      );
    };
    video.onerror = () => done(null);
    video.src = url;
  });
}

/** 업로드 직전 사진·영상 파일에서 촬영일·GPS·해상도·길이를 안전하게 추출한다. */
export async function extractMediaMetadata(file: File): Promise<ExtractedMediaMetadata> {
  const empty: ExtractedMediaMetadata = {
    takenAt: null,
    lat: null,
    lng: null,
    width: null,
    height: null,
    durationSec: null,
  };
  try {
    if (file.type.startsWith("video/")) {
      const [boxMeta, dim] = await Promise.all([
        file.type === "video/mp4" || file.type === "video/quicktime"
          ? extractVideoBoxMetadata(file).catch(() => ({ takenAt: null, lat: null, lng: null }))
          : Promise.resolve({ takenAt: null, lat: null, lng: null }),
        readVideoDimensions(file),
      ]);
      return {
        takenAt: boxMeta.takenAt,
        lat: boxMeta.lat,
        lng: boxMeta.lng,
        width: dim?.width ?? null,
        height: dim?.height ?? null,
        durationSec: dim?.durationSec ?? null,
      };
    }

    if (file.type.startsWith("image/")) {
      const [buf, dim] = await Promise.all([
        file.arrayBuffer().catch(() => null),
        readImageDimensions(file),
      ]);
      const exif = buf
        ? parseExifFromBuffer(new Uint8Array(buf))
        : { takenAt: null, lat: null, lng: null };
      return {
        takenAt: exif.takenAt,
        lat: exif.lat,
        lng: exif.lng,
        width: dim?.width ?? null,
        height: dim?.height ?? null,
        durationSec: null,
      };
    }

    return empty;
  } catch {
    return empty;
  }
}
