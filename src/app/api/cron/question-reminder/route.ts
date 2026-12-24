import { timingSafeEqual } from "node:crypto";
import { connection } from "next/server";
import { DEFAULT_LOCALE, isLocale } from "@/i18n/config";
import { formatters } from "@/i18n/format";
import { translator } from "@/i18n/server";
import { localDateKey, resolveQuestionTimeZone } from "@/lib/daily-question";
import { prisma } from "@/lib/prisma";
import { sendPushToUser } from "@/lib/push";
import { reportError } from "@/lib/report-error";
import { isLikelySleeping } from "@/lib/timezone";
import { isDemoEmail } from "@/server/demo";

const LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
const NO_STORE = { "Cache-Control": "no-store" };

function verifyBearer(authHeader: string | null, secret: string) {
  if (!authHeader?.startsWith("Bearer ")) return false;
  const provided = Buffer.from(authHeader.slice("Bearer ".length));
  const expected = Buffer.from(secret);
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
}

/**
 * 선택적 크론 리마인더 엔드포인트.
 * 외부 스케줄러(Vercel Cron 등)가 주기적으로 호출하면, 최근 7일 내 한쪽만 답하고
 * 미답변 상대의 로컬 날짜가 넘어간 질문을 찾아 비수면 시간대(07:00~23:00)에
 * 1회만 사서함 도착 푸시를 보낸다.
 */
async function handle(request: Request) {
  await connection();
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) {
    return Response.json({ error: "cron_disabled" }, { status: 503, headers: NO_STORE });
  }
  if (!verifyBearer(request.headers.get("authorization"), secret)) {
    return Response.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE });
  }

  const now = new Date();
  const since = new Date(now.getTime() - LOOKBACK_MS);

  const candidates = await prisma.dailyAnswer.findMany({
    where: {
      remindedAt: null,
      createdAt: { gte: since },
      space: { status: "active" },
    },
    select: {
      id: true,
      spaceId: true,
      userId: true,
      dateKey: true,
      space: {
        select: {
          members: {
            select: {
              id: true,
              name: true,
              email: true,
              timezone: true,
              locale: true,
              deviceLocale: true,
            },
          },
        },
      },
    },
  });

  if (candidates.length === 0) {
    return Response.json({ checked: 0, notifiedUsers: 0, markedAnswers: 0 }, { headers: NO_STORE });
  }

  // 같은 (spaceId, dateKey)에 상대 답변이 이미 있는지 한 번에 확인한다.
  const spaceIds = Array.from(new Set(candidates.map((c) => c.spaceId)));
  const dateKeys = Array.from(new Set(candidates.map((c) => c.dateKey)));
  const allOnDates = await prisma.dailyAnswer.findMany({
    where: { spaceId: { in: spaceIds }, dateKey: { in: dateKeys } },
    select: { spaceId: true, dateKey: true, userId: true },
  });
  const countBySpaceDate = new Map<string, number>();
  for (const row of allOnDates) {
    const key = `${row.spaceId}:${row.dateKey}`;
    countBySpaceDate.set(key, (countBySpaceDate.get(key) ?? 0) + 1);
  }

  type PendingNotification = {
    recipientId: string;
    recipientLocale: string | null;
    senderName: string | null;
    answerIds: string[];
  };

  const pendingByRecipient = new Map<string, PendingNotification>();

  for (const row of candidates) {
    if ((countBySpaceDate.get(`${row.spaceId}:${row.dateKey}`) ?? 0) !== 1) continue;
    const members = row.space.members;
    if (members.length < 2) continue;
    if (members.some((m) => isDemoEmail(m.email))) continue;

    const sender = members.find((m) => m.id === row.userId);
    const recipient = members.find((m) => m.id !== row.userId);
    if (!sender || !recipient) continue;

    const recipientTz = resolveQuestionTimeZone(recipient.timezone);
    const recipientToday = localDateKey(now, recipientTz);
    // 수신자 기준 아직 오늘이거나 미래 날짜면 사서함에 들어오지 않았으므로 건너뛴다.
    if (row.dateKey >= recipientToday) continue;
    // 장거리 파트너의 수면 시간대(23:00~07:00)에는 깨우지 않고 다음 실행에 보낸다.
    if (isLikelySleeping(recipientTz, now)) continue;

    const existing = pendingByRecipient.get(recipient.id);
    if (existing) {
      existing.answerIds.push(row.id);
    } else {
      pendingByRecipient.set(recipient.id, {
        recipientId: recipient.id,
        recipientLocale: recipient.locale ?? recipient.deviceLocale,
        senderName: sender.name,
        answerIds: [row.id],
      });
    }
  }

  let notifiedUsers = 0;
  let markedAnswers = 0;

  for (const entry of pendingByRecipient.values()) {
    // 동시 크론 실행 시 중복 발송을 막기 위해 remindedAt: null 조건으로 먼저 원자 마킹한다.
    const claimed = await prisma.dailyAnswer.updateMany({
      where: { id: { in: entry.answerIds }, remindedAt: null },
      data: { remindedAt: now },
    });
    if (claimed.count === 0) continue;

    markedAnswers += claimed.count;
    notifiedUsers += 1;

    const locale = isLocale(entry.recipientLocale) ? entry.recipientLocale : DEFAULT_LOCALE;
    const t = translator(locale);
    const fmt = formatters(locale);
    const name = entry.senderName?.trim() || t("push.partnerFallback");
    await sendPushToUser(entry.recipientId, {
      title: "Hamkke",
      body: t("push.questionRemind", {
        ...fmt.particles(name),
        count: claimed.count,
      }),
    }).catch(reportError("cron.questionReminder"));
  }

  return Response.json(
    { checked: candidates.length, notifiedUsers, markedAnswers },
    { headers: NO_STORE },
  );
}

export async function GET(request: Request) {
  return handle(request);
}

export async function POST(request: Request) {
  return handle(request);
}
