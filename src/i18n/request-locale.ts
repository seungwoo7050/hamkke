import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { getSession } from "@/auth";
import { LOCALE_COOKIE } from "./config";
import { pickLocale } from "./resolve";

/** 이 요청의 언어 - 한 요청 안에서는 한 번만 계산한다. */
export const getRequestLocale = cache(async () => {
  const [session, jar, h] = await Promise.all([getSession(), cookies(), headers()]);
  return pickLocale({
    userLocale: session?.user?.locale,
    cookieLocale: jar.get(LOCALE_COOKIE)?.value,
    acceptLanguage: h.get("accept-language"),
  });
});
