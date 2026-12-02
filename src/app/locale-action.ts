"use server";

import { cookies } from "next/headers";
import { getSession } from "@/auth";
import { isLocale, LOCALE_COOKIE, type Locale } from "@/i18n/config";
import { prisma } from "@/lib/prisma";

const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

/**
 * 비로그인·온보딩·홈 어디서나 화면 언어를 전환한다.
 * 쿠키에 저장해 첫 화면부터 즉시 반영하고, 로그인 상태라면 DB(User.locale)도 동기화한다.
 */
export async function setLocaleAction(locale: Locale): Promise<void> {
  if (!isLocale(locale)) return;

  const jar = await cookies();
  jar.set(LOCALE_COOKIE, locale, {
    path: "/",
    sameSite: "lax",
    maxAge: ONE_YEAR_SECONDS,
  });

  const session = await getSession();
  if (session?.user?.id) {
    await prisma.user.update({
      where: { id: session.user.id },
      data: { locale },
    });
  }
}
