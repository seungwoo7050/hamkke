"use server";

import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { auth, signOut } from "@/auth";
import { getRequestLocale } from "@/i18n/request-locale";
import { reportError } from "@/lib/report-error";
import { runAfterResponse } from "@/server/after-response";
import {
  cleanupExpiredDemos,
  createDemoSession,
  deleteDemoAccount,
  isDemoEmail,
  isDemoModeEnabled,
} from "@/server/demo";
import { clientIpFrom } from "@/server/magic-link-limit";
import { consume } from "@/server/rate-limit";
import { demoStartCheck } from "@/server/request-limits";

async function isHttpsRequest(): Promise<boolean> {
  const h = await headers();
  const proto = h.get("x-forwarded-proto")?.split(",")[0]?.trim();
  if (proto === "https") return true;
  if (proto === "http") return false;
  return Boolean(
    process.env.APP_URL?.startsWith("https://") || process.env.AUTH_URL?.startsWith("https://"),
  );
}

/**
 * 데모 세션을 발급하고 /home으로 이동한다.
 * GET 프리페치·크롤러에 의한 무분별한 DB 생성을 막기 위해 반드시 POST(Server Action)로만 호출한다.
 */
export async function startDemoAction() {
  if (!isDemoModeEnabled()) {
    notFound();
  }

  const h = await headers();
  const ip = clientIpFrom(h);
  if (ip) {
    const waitMs = await consume(demoStartCheck(ip));
    if (waitMs > 0) {
      redirect(`/demo?limited=${Math.max(1, Math.ceil(waitMs / 60_000))}`);
    }
  }

  const locale = await getRequestLocale();
  const { sessionToken, expires } = await createDemoSession(locale);
  await runAfterResponse(() => cleanupExpiredDemos().catch(reportError("demo.cleanup")));

  const secure = await isHttpsRequest();
  const cookieName = secure ? "__Secure-authjs.session-token" : "authjs.session-token";
  const jar = await cookies();
  jar.set(cookieName, sessionToken, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure,
    expires,
  });

  redirect("/home");
}

/** 데모 체험을 끝내고 임시 공간과 양쪽 임시 계정을 즉시 정리한 뒤 첫 화면으로 돌아간다. */
export async function exitDemoAction() {
  const session = await auth();
  if (session?.user?.id && isDemoEmail(session.user.email)) {
    await deleteDemoAccount(session.user.id);
  }
  await signOut({ redirectTo: "/" });
}
