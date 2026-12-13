import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { distanceKm } from "@/lib/geo";
import { searchPlaces } from "@/lib/geocoding";
import { nextGeofenceState } from "@/lib/geofence";
import { prisma } from "@/lib/prisma";
import { sendPushToSpacePartner } from "@/lib/push";
import { broadcastToSpace } from "@/lib/supabase/broadcast";
import { router, spaceProcedure } from "../init";
import type { TRPCContext } from "../context";
import { translator } from "@/i18n/server";
import { consume, consumeOrThrow } from "@/server/rate-limit";
import {
  deleteLocationProvisions,
  LOCATION_NOTICE_PERIOD_MS,
  provisionSummary,
  recordLocationProvision,
} from "@/server/location-provision";
import {
  LOCATION_PING_RETENTION_MS,
  locationSendCheck,
  placeSearchCheck,
} from "@/server/request-limits";
import { reportError } from "@/lib/report-error";

type SpaceCtx = { space: { id: string }; session: NonNullable<TRPCContext["session"]> };

// 반경 재진입(밖→안) 때만 알림을 보내고, 반경 안에 머무는 동안은
// isInside=true로 남겨둬 중복 알림을 막는다. 안/밖 기준은 nextGeofenceState가
// GPS 흔들림을 감안해 정한다.
async function checkGeofenceArrivals(
  ctx: SpaceCtx,
  position: { lat: number; lng: number; accuracy?: number },
  partnerId: string | null,
) {
  const fences = await prisma.geofence.findMany({ where: { userId: ctx.session.user.id } });

  for (const fence of fences) {
    const distanceM = distanceKm(position, fence) * 1000;
    const isInside = nextGeofenceState(fence, distanceM, position.accuracy);
    if (isInside === fence.isInside) continue;

    // 같은 사람의 위치가 겹쳐 들어와도 상태를 바꾼 요청 하나만 알림을 보낸다.
    const { count } = await prisma.geofence.updateMany({
      where: { id: fence.id, isInside: fence.isInside },
      data: { isInside },
    });
    if (count === 0 || !isInside) continue;

    if (partnerId) await recordLocationProvision(ctx.session.user.id, partnerId, "arrival");
    await sendPushToSpacePartner(ctx.space.id, ctx.session.user.id, (t) => ({
      title: "Hamkke",
      body: t("push.geofence", { label: fence.label }),
    })).catch(reportError("push.geofence"));
  }
}

export const locationRouter = router({
  // 위치공유는 반드시 사용자가 명시적으로 켜야 한다(ARCHITECTURE.md §5).
  // 꺼짐 상태도 상대에게 알려야 지도에서 "위치공유 꺼짐"을 표시할 수 있다.
  //
  // 켜려면 위치기반서비스 이용약관 동의가 있어야 한다(위치정보법 §19①②: 제공받는 자·
  // 목적 고지와 동의, §19④: 30일 모아 통보 동의). 끄는 것은 동의 철회로 보고 동의
  // 기록과 위치 기록을 지운다 - 다시 켤 때는 동의를 새로 받는다(src/legal/location.*).
  setSharing: spaceProcedure
    .input(z.object({ enabled: z.boolean(), consent: z.boolean().optional() }))
    .mutation(async ({ ctx, input }) => {
      if (input.enabled && input.consent !== true) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: translator(ctx.locale)("errors.locationConsentRequired"),
        });
      }
      await prisma.user.update({
        where: { id: ctx.session.user.id },
        data: {
          locationSharingEnabled: input.enabled,
          locationConsentAt: input.enabled ? new Date() : null,
        },
      });
      // 끄면 지금까지의 위치 기록을 지운다. 기록은 공유가 켜져 있을 때만 읽히고(장면·
      // 날씨·상대 화면), 꺼진 동안엔 저장이 없어 아래 7일 정리도 돌지 않으므로, 남겨 두면
      // 마지막 한 주의 기록이 영영 남는다.
      if (!input.enabled) {
        await prisma.locationPing.deleteMany({ where: { userId: ctx.session.user.id } });
        await deleteLocationProvisions(ctx.session.user.id);
      }

      await broadcastToSpace(ctx.space.id, "location-sharing", {
        userId: ctx.session.user.id,
        enabled: input.enabled,
      });

      return { enabled: input.enabled };
    }),

  // 최근 30일 동안 내 위치가 상대에게 간 횟수 - 설정 시트에서 늘 볼 수 있게(30일마다
  // 모아 보내는 알림과 같은 내역, src/server/location-provision.ts).
  providedRecently: spaceProcedure.query(async ({ ctx }) => {
    const since = new Date(Date.now() - LOCATION_NOTICE_PERIOD_MS);
    const rows = await provisionSummary(ctx.session.user.id, since);
    return rows.reduce((sum, r) => sum + r.count, 0);
  }),

  mySharing: spaceProcedure.query(async ({ ctx }) => {
    const me = await prisma.user.findUniqueOrThrow({
      where: { id: ctx.session.user.id },
      select: { locationSharingEnabled: true },
    });
    return me.locationSharingEnabled;
  }),

  send: spaceProcedure
    .input(
      z.object({
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
        accuracy: z.number().nonnegative().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const me = await prisma.user.findUniqueOrThrow({
        where: { id: ctx.session.user.id },
        select: { locationSharingEnabled: true },
      });
      if (!me.locationSharingEnabled) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: translator(ctx.locale)("errors.sharingOff"),
        });
      }

      // 너무 잦은 전송은 저장·브로드캐스트·지오펜스 확인 없이 무시하고 마지막
      // 스냅샷을 돌려준다 - 오류로 돌려주면 정상 화면도 토스트가 뜰 수 있어서.
      const userId = ctx.session.user.id;
      if ((await consume(locationSendCheck(userId))) > 0) {
        const last = await prisma.locationPing.findFirst({
          where: { userId },
          orderBy: { capturedAt: "desc" },
        });
        if (last) return last;
      }

      const ping = await prisma.locationPing.create({
        data: {
          userId,
          lat: input.lat,
          lng: input.lng,
          accuracy: input.accuracy,
        },
      });
      // 보관 기간이 지난 스냅샷은 저장할 때마다 정리한다(스케줄러 없이). 공유는 켜 둔 채
      // 앱을 안 쓰는 사람의 기록도 지워지게 스페이스 두 사람 모두를 본다.
      await prisma.locationPing.deleteMany({
        where: {
          user: { spaceId: ctx.space.id },
          capturedAt: { lt: new Date(Date.now() - LOCATION_PING_RETENTION_MS) },
        },
      });

      await broadcastToSpace(ctx.space.id, "location", ping);
      // 브로드캐스트는 같은 스페이스의 상대에게 간다 - 제공 사실을 남긴다(위치정보법 §16②).
      const partner = await prisma.user.findFirst({
        where: { spaceId: ctx.space.id, id: { not: userId } },
        select: { id: true },
      });
      if (partner) await recordLocationProvision(userId, partner.id, "live");

      await checkGeofenceArrivals(ctx, input, partner?.id ?? null);

      return ping;
    }),

  // 페이지를 새로 열었을 때 상대의 현재 공유 상태 + 마지막 위치를 초기값으로
  // 쓴다. 이후 실시간 갱신은 Broadcast 구독으로 받는다.
  partnerStatus: spaceProcedure.query(async ({ ctx }) => {
    const partner = await prisma.user.findFirst({
      where: { spaceId: ctx.space.id, id: { not: ctx.session.user.id } },
      select: { id: true, locationSharingEnabled: true },
    });
    if (!partner) return null;

    const location = partner.locationSharingEnabled
      ? await prisma.locationPing.findFirst({
          where: { userId: partner.id },
          orderBy: { capturedAt: "desc" },
        })
      : null;

    if (location) await recordLocationProvision(partner.id, ctx.session.user.id, "latest");

    return { sharing: partner.locationSharingEnabled, location };
  }),

  // 지도 피커에서 장소명·주소를 검색한다(OpenStreetMap Nominatim 프록시).
  searchPlaces: spaceProcedure
    .input(z.object({ query: z.string().trim().min(2).max(100) }))
    .query(async ({ ctx, input }) => {
      await consumeOrThrow(placeSearchCheck(ctx.session.user.id), ctx.locale);
      try {
        return await searchPlaces(input.query, { locale: ctx.locale });
      } catch (err) {
        reportError("location.searchPlaces")(err);
        throw new TRPCError({
          code: "BAD_GATEWAY",
          message: translator(ctx.locale)("errors.placeSearchFailed"),
        });
      }
    }),
});
