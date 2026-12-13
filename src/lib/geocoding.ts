import "server-only";

export type PlaceResult = {
  id: string;
  name: string;
  displayName: string;
  lat: number;
  lng: number;
};

type NominatimItem = {
  place_id?: unknown;
  name?: unknown;
  display_name?: unknown;
  lat?: unknown;
  lon?: unknown;
};

const MAX_RESULTS = 5;
const DEFAULT_TIMEOUT_MS = 4000;
const CACHE_TTL_MS = 10 * 60_000;
const CACHE_MAX_ENTRIES = 200;

const cache = new Map<string, { expiresAt: number; results: PlaceResult[] }>();

export function clearPlaceSearchCache() {
  cache.clear();
}

function roundCoord(value: number) {
  return Number(value.toFixed(6));
}

/**
 * OpenStreetMap Nominatim(jsonv2) 응답 배열을 정규화하고 잘못된 좌표·중복 항목을 걸러낸다.
 */
export function parseNominatimResults(raw: unknown): PlaceResult[] {
  if (!Array.isArray(raw)) return [];

  const seen = new Set<string>();
  const results: PlaceResult[] = [];

  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as NominatimItem;

    const latNum = typeof item.lat === "number" ? item.lat : Number(item.lat);
    const lngNum = typeof item.lon === "number" ? item.lon : Number(item.lon);
    if (
      !Number.isFinite(latNum) ||
      !Number.isFinite(lngNum) ||
      latNum < -90 ||
      latNum > 90 ||
      lngNum < -180 ||
      lngNum > 180
    ) {
      continue;
    }

    const displayRaw = typeof item.display_name === "string" ? item.display_name.trim() : "";
    const nameRaw = typeof item.name === "string" ? item.name.trim() : "";
    const firstSegment = displayRaw ? (displayRaw.split(",")[0]?.trim() ?? "") : "";
    const name = nameRaw || firstSegment;
    if (!name) continue;

    const displayName = displayRaw || name;
    const lat = roundCoord(latNum);
    const lng = roundCoord(lngNum);
    const dedupeKey = `${name.toLowerCase()}@${lat.toFixed(4)},${lng.toFixed(4)}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const id =
      item.place_id !== undefined && item.place_id !== null
        ? String(item.place_id)
        : `${lat},${lng}`;

    results.push({ id, name, displayName, lat, lng });
    if (results.length >= MAX_RESULTS) break;
  }

  return results;
}

/**
 * OpenStreetMap Nominatim으로 장소·주소를 검색한다.
 * - Nominatim 사용 정책상 커스텀 User-Agent 헤더와 명시적 검색 트리거(자동완성 미사용)를 지킨다.
 * - 동일 질의의 반복 호출을 줄이기 위해 서버 메모리 TTL 캐시(10분)와 Next.js fetch 캐시를 함께 쓴다.
 */
export async function searchPlaces(
  query: string,
  { locale, timeoutMs = DEFAULT_TIMEOUT_MS }: { locale?: string | null; timeoutMs?: number } = {},
): Promise<PlaceResult[]> {
  const normalized = query.trim();
  if (normalized.length < 2) return [];

  const langKey = locale === "ko" ? "ko" : "en";
  const cacheKey = `${langKey}:${normalized.toLowerCase()}`;
  const now = Date.now();
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.results;
  }
  if (cached) {
    cache.delete(cacheKey);
  }

  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("q", normalized);
  url.searchParams.set("limit", String(MAX_RESULTS));
  url.searchParams.set("addressdetails", "0");

  const res = await fetch(url, {
    headers: {
      "User-Agent": "Hamkke/1.0 (+https://hamkke-sooty.vercel.app)",
      "Accept-Language": langKey === "ko" ? "ko,en" : "en,ko",
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(timeoutMs),
    next: { revalidate: 86400 },
  });

  if (!res.ok) {
    throw new Error(`장소 검색 실패: ${res.status}`);
  }

  const raw: unknown = await res.json();
  const results = parseNominatimResults(raw);

  if (cache.size >= CACHE_MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(cacheKey, { expiresAt: now + CACHE_TTL_MS, results });

  return results;
}
