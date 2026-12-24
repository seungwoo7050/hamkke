"use client";

import { useMemo } from "react";
import { latLngBounds } from "leaflet";
import "leaflet/dist/leaflet.css";
import { useTranslations } from "next-intl";
import { AttributionControl, MapContainer, Marker, Popup, TileLayer } from "react-leaflet";
import { nearSideOf } from "@/lib/geo";
import { duskMarkerIcon, emberMarkerIcon } from "@/lib/map-markers";
import { getAtlasTileConfig, usePrefersDark } from "@/lib/map-tiles";

type LatLng = { lat: number; lng: number };

const DEFAULT_CENTER: LatLng = { lat: 36.5, lng: 127.8 };

// 2인 전용 앱이라 트래픽이 극히 적어 OpenStreetMap 공개 타일을 API 키 없이
// 바로 쓴다. 실제 배포 후 트래픽이 늘면 상용 타일(Mapbox 등)로 전환을
// 검토한다(docs/COMMIT_PLAN.md Phase 3 각주 참고).
// 두 사람이 모두 있으면 둘 다 보이게 범위를 맞추고(장거리라 한쪽 중심 고정
// 줌이면 상대가 화면 밖에 있다), 한 명뿐이면 그 사람 중심으로 가까이 본다.
export function LocationMap({
  me,
  partner: partnerRaw,
}: {
  me: LatLng | null;
  partner: LatLng | null;
}) {
  const t = useTranslations("common");
  const isDark = usePrefersDark();
  const tileConfig = useMemo(() => getAtlasTileConfig(isDark), [isDark]);
  // 상대 핀은 내 쪽으로 경도를 이어 붙여 그린다 - 날짜변경선을 사이에 두면
  // 범위가 지구 반대편으로 잡히고 두 핀이 화면 양 끝에 붙는다.
  const partner = me && partnerRaw ? nearSideOf(me, partnerRaw) : partnerRaw;
  const center = me ?? partner ?? DEFAULT_CENTER;
  const hasAnyPoint = me !== null || partner !== null;
  const bounds =
    me && partner ? latLngBounds([me.lat, me.lng], [partner.lat, partner.lng]).pad(0.3) : undefined;

  const key = useMemo(
    () => `${me?.lat},${me?.lng}-${partner?.lat},${partner?.lng}`,
    [me?.lat, me?.lng, partner?.lat, partner?.lng],
  );

  return (
    <div className="shadow-soft overflow-hidden rounded-2xl ring-1 ring-black/8 dark:ring-white/10">
      <MapContainer
        key={key}
        // react-leaflet은 center/zoom이 있으면 bounds를 무시하므로 둘 중 하나만 준다.
        {...(bounds
          ? { bounds }
          : { center: [center.lat, center.lng], zoom: hasAnyPoint ? 11 : 6 })}
        scrollWheelZoom
        className="hamkke-map hamkke-atlas h-64 w-full"
        zoomControl
        attributionControl={false}
        minZoom={1}
        worldCopyJump
      >
        <TileLayer
          key={isDark ? "dark" : "light"}
          attribution={tileConfig.attribution}
          url={tileConfig.url}
          maxZoom={tileConfig.maxZoom}
          maxNativeZoom={tileConfig.maxNativeZoom}
        />
        {tileConfig.labelUrl && (
          <TileLayer
            key={isDark ? "dark-ref" : "light-ref"}
            url={tileConfig.labelUrl}
            maxZoom={tileConfig.maxZoom}
            maxNativeZoom={tileConfig.maxNativeZoom}
            zIndex={2}
          />
        )}
        <AttributionControl position="bottomright" prefix={false} />
        {me && (
          <Marker position={[me.lat, me.lng]} icon={emberMarkerIcon}>
            <Popup>{t("me")}</Popup>
          </Marker>
        )}
        {partner && (
          <Marker position={[partner.lat, partner.lng]} icon={duskMarkerIcon}>
            <Popup>{t("partner")}</Popup>
          </Marker>
        )}
      </MapContainer>
    </div>
  );
}
