import "server-only";
import { randomBytes } from "node:crypto";
import { TRPCError } from "@trpc/server";
import type { Locale } from "@/i18n/config";
import { translator } from "@/i18n/server";
import { localDateKey, questionForDateKey, shiftDateKey } from "@/lib/daily-question";
import { prisma } from "@/lib/prisma";
import { broadcastToSpace } from "@/lib/supabase/broadcast";
import { generateInviteCode } from "@/server/pairing/invite-code";

export const DEMO_EMAIL_DOMAIN = "demo.hamkke.local";
export const DEMO_TTL_MS = 24 * 60 * 60 * 1000;
// Auth.js 기본 session.maxAge(30일)와 맞춰 첫 auth()에서 불필요한 updateSession 쓰기를 막는다.
// 실제 24시간 만료 정리는 Space.createdAt 기준 cleanupExpiredDemos와 쿠키 expires가 맡는다.
const AUTH_SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * 데모 모드는 환경변수 DEMO_MODE=true일 때만 열린다.
 * 운영 배포에서 비워 두면 /demo 라우트와 /login 보조 링크가 완전히 비활성화된다.
 */
export function isDemoModeEnabled(): boolean {
  return process.env.DEMO_MODE === "true";
}

export function isDemoEmail(email: string | null | undefined): boolean {
  return Boolean(email && email.endsWith(`@${DEMO_EMAIL_DOMAIN}`));
}

export function isDemoBotEmail(email: string | null | undefined): boolean {
  return Boolean(email && email.startsWith("bot-") && email.endsWith(`@${DEMO_EMAIL_DOMAIN}`));
}

export function assertNotDemoUser(
  email: string | null | undefined,
  locale: string | null | undefined,
): void {
  if (!isDemoEmail(email)) return;
  throw new TRPCError({
    code: "FORBIDDEN",
    message: translator(locale)("errors.demoRestricted"),
  });
}

type DemoSeedCopy = {
  visitorName: string;
  partnerName: string;
  visitorTz: string;
  partnerTz: string;
  visitorCoords: { lat: number; lng: number };
  partnerCoords: { lat: number; lng: number };
  flight: { number: string; from: string; to: string; durationHours: number };
  messages: Array<{ from: "visitor" | "partner"; hoursAgo: number; text: string }>;
  partnerDailyAnswer: string;
  partnerYesterdayAnswer: string;
  countdownTitle: string;
  anniversaryTitle: string;
  calendarTitle: string;
  unlockedCapsule: string;
  flightCapsule: string;
  meetupPin: { label: string; lat: number; lng: number };
};

const DEMO_SEEDS: Record<Locale, DemoSeedCopy> = {
  ko: {
    visitorName: "민수",
    partnerName: "서연",
    visitorTz: "Asia/Seoul",
    partnerTz: "Europe/London",
    visitorCoords: { lat: 37.5665, lng: 126.978 },
    partnerCoords: { lat: 51.5072, lng: -0.1276 },
    flight: { number: "KE908", from: "LHR", to: "ICN", durationHours: 12 },
    messages: [
      {
        from: "partner",
        hoursAgo: 5,
        text: "런던은 지금 비가 살짝 내려. 거기는 오늘 날씨 어때?",
      },
      {
        from: "visitor",
        hoursAgo: 4.5,
        text: "서울은 맑아! 퇴근길에 커피 한 잔 사 들고 걸었어.",
      },
      {
        from: "partner",
        hoursAgo: 3,
        text: "좋겠다. 나도 다음 달 귀국 비행기 표 보면서 계속 카운트다운 중이야.",
      },
      {
        from: "partner",
        hoursAgo: 0.5,
        text: "오늘의 질문도 먼저 답해 뒀어. 너도 답하면 내 거 바로 열려!",
      },
    ],
    partnerDailyAnswer:
      "아침에 창문 열었을 때 햇빛이 딱 예뻐서 제일 먼저 네 생각이 났어. 같이 걸으면 좋겠다 싶었거든.",
    partnerYesterdayAnswer:
      "어제 저녁에 같이 걷던 길 노래가 카페에서 나와서 한참 서서 들었어. 네 답도 궁금해!",
    countdownTitle: "인천공항 마중",
    anniversaryTitle: "우리가 처음 만난 날",
    calendarTitle: "주말 영상통화 & 영화 보기",
    unlockedCapsule:
      "시차 때문에 어긋나는 날도 있지만, 아침에 눈 떴을 때 네 메시지가 와 있으면 하루가 든든해. 곧 보자!",
    flightCapsule: "드디어 도착했어! 짐 찾고 게이트 앞에서 바로 만나자.",
    meetupPin: { label: "제주 애월 바다", lat: 33.4622, lng: 126.3112 },
  },
  en: {
    visitorName: "Alex",
    partnerName: "Mina",
    visitorTz: "America/New_York",
    partnerTz: "Asia/Tokyo",
    visitorCoords: { lat: 40.7128, lng: -74.006 },
    partnerCoords: { lat: 35.6762, lng: 139.6503 },
    flight: { number: "JL006", from: "HND", to: "JFK", durationHours: 13 },
    messages: [
      {
        from: "partner",
        hoursAgo: 5,
        text: "It's drizzling a little in Tokyo tonight. How's the weather over there?",
      },
      {
        from: "visitor",
        hoursAgo: 4.5,
        text: "Sunny here! Grabbed a coffee on my walk back.",
      },
      {
        from: "partner",
        hoursAgo: 3,
        text: "Sounds lovely. I keep checking our flight countdown every morning.",
      },
      {
        from: "partner",
        hoursAgo: 0.5,
        text: "I already answered today's question — once you reply, mine unlocks!",
      },
    ],
    partnerDailyAnswer:
      "When the morning light hit the window earlier, you were the very first person on my mind.",
    partnerYesterdayAnswer:
      "Our favorite song came on at a coffee shop yesterday evening and I stood still just to listen. Curious about yours!",
    countdownTitle: "Airport pickup at JFK",
    anniversaryTitle: "The day we first met",
    calendarTitle: "Weekend video call & movie",
    unlockedCapsule:
      "Even with the time difference, waking up to a note from you always makes my day. See you soon!",
    flightCapsule: "Just landed! Grabbing my bag now — see you at the gate.",
    meetupPin: { label: "Kyoto Riverside Walk", lat: 35.0116, lng: 135.7681 },
  },
};

const BOT_CHAT_RULES: Record<Locale, Array<{ pattern: RegExp; replies: readonly string[] }>> = {
  ko: [
    {
      pattern: /(안녕|하이|좋은\s*아침|잘\s*잤|굿모닝)/i,
      replies: [
        "안녕! 오늘 하루는 어때? 난 방금 네 생각하고 있었어.",
        "잘 지냈어? 네 메시지 보니까 기분이 확 좋아진다.",
      ],
    },
    {
      pattern: /(보고\s*싶|그리워|생각나)/i,
      replies: [
        "나도 엄청 보고 싶어. 비행기 날까지 금방 올 거야!",
        "나도 방금 네 사진 보고 있었는데, 딱 맞춰 연락했네.",
      ],
    },
    {
      pattern: /(밥|먹었|커피|저녁|점심|아침|배고파)/i,
      replies: [
        "맛있는 거 챙겨 먹어! 다음엔 꼭 같은 테이블에서 같이 먹자.",
        "오 맛있겠다. 나도 잠시 뒤에 따뜻한 거 마시려고!",
      ],
    },
    {
      pattern: /(잘\s*자|졸려|피곤|굿나잇|수고)/i,
      replies: [
        "오늘도 고생 많았어. 푹 쉬고 내일 또 얘기하자!",
        "일찍 누워서 푹 자! 내일 아침에 또 메시지 남겨 둘게.",
      ],
    },
    {
      pattern: /(비행기|공항|여행|만나|디데이)/i,
      replies: [
        "공항에서 보자마자 제일 먼저 안아 줄게. 벌써 설렌다!",
        "기억 탭에 비행기랑 캡슐도 걸어 뒀어. 그날만 기다리는 중이야.",
      ],
    },
    {
      pattern: /(사랑|좋아해|하트|♥|❤️)/i,
      replies: [
        "나도 많이 좋아해! 떨어져 있어도 늘 같은 편이야.",
        "갑자기 심쿵하네. 나도 오늘따라 더 보고 싶어.",
      ],
    },
  ],
  en: [
    {
      pattern: /\b(hi|hello|hey|morning|good morning)\b/i,
      replies: [
        "Hey! How's your day going? I was just thinking about you.",
        "Hi there! Seeing your message always brightens my day.",
      ],
    },
    {
      pattern: /\b(miss|missing|thinking of)\b/i,
      replies: [
        "I miss you so much too. Only a couple of weeks left until the flight!",
        "I was literally just looking at our old photos — great timing.",
      ],
    },
    {
      pattern: /\b(food|eat|ate|coffee|lunch|dinner|breakfast|hungry)\b/i,
      replies: [
        "Make sure you eat well! Can't wait to share a meal in person again.",
        "That sounds good — I'm about to make myself a warm drink too.",
      ],
    },
    {
      pattern: /\b(sleep|sleepy|tired|night|goodnight)\b/i,
      replies: [
        "You worked hard today. Get some good rest and let's talk tomorrow!",
        "Sleep tight! I'll leave you a note for when you wake up.",
      ],
    },
    {
      pattern: /\b(flight|airport|trip|meet|countdown)\b/i,
      replies: [
        "I'm already counting the hours until we meet at the gate!",
        "I linked a capsule note to my flight too — it unlocks right when I land.",
      ],
    },
    {
      pattern: /\b(love|heart)\b|♥|❤️/i,
      replies: [
        "Love you too! Distance doesn't change a thing.",
        "You just made my whole day. Missing you extra right now.",
      ],
    },
  ],
};

const BOT_FALLBACK_REPLIES: Record<Locale, readonly string[]> = {
  ko: [
    "응응, 계속 얘기해 줘! 시차가 있어도 이렇게 바로 주고받으니까 좋다.",
    "진짜? 그 얘기 좀 더 들려줘. 지금 딱 여유 있어서 다 읽고 있어.",
    "고마워, 네가 이렇게 소소한 하루를 나눠 줄 때가 제일 좋아.",
    "방금 웃었어. 떨어져 있어도 같이 있는 기분이 드네.",
  ],
  en: [
    "Tell me more! Even with the time difference, chatting like this feels so close.",
    "Really? I'm all ears right now — love hearing about your day.",
    "Thank you for sharing the little moments with me. They mean a lot.",
    "That made me smile. It really feels like we're in the same room.",
  ],
};

const BOT_QUESTION_REACTION: Record<Locale, string> = {
  ko: "오늘의 질문 답 봤어! 네 답 보니까 괜히 마음이 따뜻해진다.",
  en: "Just read your answer to today's question — it really warmed my heart!",
};

const BOT_SHARE_REPLIES: Record<
  "moment_share" | "trip_share",
  Record<Locale, readonly string[]>
> = {
  moment_share: {
    ko: [
      "이 사진 볼 때마다 그때 기분이 살아나네. 보내줘서 고마워!",
      "여기 진짜 좋았지! 우리 조만간 또 이런 데 가자.",
    ],
    en: [
      "Seeing this photo brings back that whole moment. Thanks for sharing!",
      "I loved this spot! Let's go somewhere like this again soon.",
    ],
  },
  trip_share: {
    ko: [
      "우리 여행 리와인드 보니까 벌써 다음 여행도 같이 가고 싶다!",
      "발자취 따라가니까 그때 기억이 하나하나 다 떠오르네. 진짜 좋았어.",
    ],
    en: [
      "Watching our trip rewind makes me want to plan our next getaway already!",
      "Tracing those stops brings every single memory right back.",
    ],
  },
};

/**
 * 방문자의 메시지 내용과 현재 언어(ko/en)에 맞춰 규칙 기반 파트너 답장을 고른다.
 * 외부 LLM 없이 결정론적으로 동작해 데모 환경에서도 비용·지연이 없다.
 */
export function pickBotChatReply(input: string, locale: Locale, seedIndex = 0): string {
  const rules = BOT_CHAT_RULES[locale];
  for (const rule of rules) {
    if (rule.pattern.test(input)) {
      return rule.replies[Math.abs(seedIndex) % rule.replies.length];
    }
  }
  const pool = BOT_FALLBACK_REPLIES[locale];
  return pool[Math.abs(seedIndex) % pool.length];
}

function resolveDemoLocale(locale: string | null | undefined): Locale {
  return locale === "en" ? "en" : "ko";
}

/**
 * 24시간이 지난 임시 데모 공간과 양쪽 임시 계정을 정리한다.
 * 새 데모 세션이 열릴 때 가볍게 호출해 별도 크론 없이 테이블 비대화를 막는다.
 */
export async function cleanupExpiredDemos(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - DEMO_TTL_MS);
  const expiredSpaces = await prisma.space.findMany({
    where: {
      createdAt: { lt: cutoff },
      members: { some: { email: { endsWith: `@${DEMO_EMAIL_DOMAIN}` } } },
    },
    select: {
      id: true,
      members: { select: { id: true, email: true } },
    },
    take: 20,
  });

  for (const space of expiredSpaces) {
    const memberIds = space.members.map((m) => m.id);
    const subjects = [
      ...memberIds,
      ...space.members.map((m) => m.email).filter((e): e is string => Boolean(e)),
    ];
    await prisma.$transaction([
      prisma.rateLimitHit.deleteMany({ where: { subject: { in: subjects } } }),
      prisma.space.delete({ where: { id: space.id } }),
      prisma.user.deleteMany({ where: { id: { in: memberIds } } }),
    ]);
  }

  return expiredSpaces.length;
}

/** 데모 사용자가 "체험 종료"를 눌렀을 때 임시 공간과 양쪽 계정을 즉시 정리한다. */
export async function deleteDemoAccount(userId: string): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, spaceId: true },
  });
  if (!user || !isDemoEmail(user.email)) return;

  if (!user.spaceId) {
    await prisma.user.delete({ where: { id: user.id } });
    return;
  }

  const members = await prisma.user.findMany({
    where: { spaceId: user.spaceId },
    select: { id: true, email: true },
  });
  const memberIds = members.map((m) => m.id);
  const subjects = [
    ...memberIds,
    ...members.map((m) => m.email).filter((e): e is string => Boolean(e)),
  ];

  await prisma.$transaction([
    prisma.rateLimitHit.deleteMany({ where: { subject: { in: subjects } } }),
    prisma.space.delete({ where: { id: user.spaceId } }),
    prisma.user.deleteMany({ where: { id: { in: memberIds } } }),
  ]);
}

/**
 * 방문자 전용 임시 데모 공간 + 봇 파트너 + 샘플 데이터 + Auth.js DB 세션을 생성한다.
 * 생성 직후 반환된 sessionToken을 쿠키에 실으면 로그인·페어링 없이 /home에 진입한다.
 */
export async function createDemoSession(locale: Locale, now = new Date()) {
  const seed = DEMO_SEEDS[locale];
  const suffix = randomBytes(6).toString("hex");
  const sessionToken = randomBytes(32).toString("hex");
  const expires = new Date(now.getTime() + DEMO_TTL_MS);
  const dbSessionExpires = new Date(now.getTime() + AUTH_SESSION_MAX_AGE_MS);
  const todayKey = localDateKey(now, seed.visitorTz);
  const todayQuestion = questionForDateKey(todayKey);
  const yesterdayKey = shiftDateKey(todayKey, -1);
  const yesterdayQuestion = questionForDateKey(yesterdayKey);

  const meetupDate = new Date(now.getTime() + 14 * DAY_MS);
  const departureDate = new Date(
    Date.UTC(meetupDate.getUTCFullYear(), meetupDate.getUTCMonth(), meetupDate.getUTCDate()),
  );
  const scheduledDepartureAt = new Date(departureDate.getTime() + 10 * HOUR_MS);
  const scheduledArrivalAt = new Date(
    scheduledDepartureAt.getTime() + seed.flight.durationHours * HOUR_MS,
  );

  const anniversaryDate = new Date(
    Date.UTC(now.getUTCFullYear() - 1, now.getUTCMonth(), Math.min(now.getUTCDate(), 28)),
  );
  const calendarStart = new Date(now.getTime() + DAY_MS + 2 * HOUR_MS);
  const calendarEnd = new Date(calendarStart.getTime() + 2 * HOUR_MS);
  const pastMeetupDate = new Date(now.getTime() - 90 * DAY_MS);

  const visitorEmail = `demo-${suffix}@${DEMO_EMAIL_DOMAIN}`;
  const partnerEmail = `bot-${suffix}@${DEMO_EMAIL_DOMAIN}`;

  const result = await prisma.$transaction(async (tx) => {
    const space = await tx.space.create({
      data: {
        status: "active",
        inviteCode: generateInviteCode(),
        inviteCodeExpiresAt: expires,
        members: {
          create: [
            {
              email: visitorEmail,
              name: seed.visitorName,
              locale,
              deviceLocale: locale,
              timezone: seed.visitorTz,
              locationSharingEnabled: true,
              locationConsentAt: now,
              sessions: {
                create: {
                  sessionToken,
                  expires: dbSessionExpires,
                },
              },
              locationPings: {
                create: {
                  lat: seed.visitorCoords.lat,
                  lng: seed.visitorCoords.lng,
                  accuracy: 50,
                  capturedAt: new Date(now.getTime() - 10 * 60 * 1000),
                },
              },
            },
            {
              email: partnerEmail,
              name: seed.partnerName,
              locale,
              deviceLocale: locale,
              timezone: seed.partnerTz,
              locationSharingEnabled: true,
              locationConsentAt: now,
              locationPings: {
                create: {
                  lat: seed.partnerCoords.lat,
                  lng: seed.partnerCoords.lng,
                  accuracy: 50,
                  capturedAt: new Date(now.getTime() - 15 * 60 * 1000),
                },
              },
            },
          ],
        },
        countdowns: {
          create: {
            title: seed.countdownTitle,
            targetDate: meetupDate,
          },
        },
        anniversaries: {
          create: {
            title: seed.anniversaryTitle,
            date: anniversaryDate,
            recurring: true,
          },
        },
        meetupPins: {
          create: {
            label: seed.meetupPin.label,
            lat: seed.meetupPin.lat,
            lng: seed.meetupPin.lng,
            date: pastMeetupDate,
          },
        },
      },
      select: {
        id: true,
        members: { select: { id: true, email: true } },
      },
    });

    const visitor = space.members.find((m) => m.email === visitorEmail)!;
    const partner = space.members.find((m) => m.email === partnerEmail)!;

    const flight = await tx.flight.create({
      data: {
        spaceId: space.id,
        travelerId: partner.id,
        flightNumber: seed.flight.number,
        departureDate,
        fromIata: seed.flight.from,
        toIata: seed.flight.to,
        scheduledDepartureAt,
        scheduledArrivalAt,
        status: "scheduled",
        source: "manual",
      },
    });

    await Promise.all([
      tx.message.createMany({
        data: seed.messages.map((m) => {
          const createdAt = new Date(now.getTime() - m.hoursAgo * HOUR_MS);
          return {
            spaceId: space.id,
            senderId: m.from === "visitor" ? visitor.id : partner.id,
            type: "text" as const,
            content: m.text,
            createdAt,
            readAt: m.from === "visitor" ? new Date(createdAt.getTime() + 5 * 60 * 1000) : null,
          };
        }),
      }),
      tx.touch.create({
        data: {
          spaceId: space.id,
          senderId: partner.id,
          createdAt: new Date(now.getTime() - 40 * 60 * 1000),
        },
      }),
      tx.dailyAnswer.createMany({
        data: [
          {
            spaceId: space.id,
            userId: partner.id,
            dateKey: todayKey,
            questionKey: todayQuestion.key,
            content: seed.partnerDailyAnswer,
            createdAt: new Date(now.getTime() - 35 * 60 * 1000),
          },
          {
            spaceId: space.id,
            userId: partner.id,
            dateKey: yesterdayKey,
            questionKey: yesterdayQuestion.key,
            content: seed.partnerYesterdayAnswer,
            createdAt: new Date(now.getTime() - 26 * HOUR_MS),
          },
        ],
      }),
      tx.calendarEvent.create({
        data: {
          spaceId: space.id,
          createdBy: partner.id,
          title: seed.calendarTitle,
          startAt: calendarStart,
          endAt: calendarEnd,
          timezone: seed.partnerTz,
        },
      }),
      tx.capsule.createMany({
        data: [
          {
            spaceId: space.id,
            senderId: partner.id,
            content: seed.unlockedCapsule,
            deliverAt: new Date(now.getTime() - 2 * HOUR_MS),
            createdAt: new Date(now.getTime() - 2 * DAY_MS),
          },
          {
            spaceId: space.id,
            senderId: partner.id,
            content: seed.flightCapsule,
            deliverAt: scheduledArrivalAt,
            flightId: flight.id,
            createdAt: new Date(now.getTime() - HOUR_MS),
          },
        ],
      }),
    ]);

    return { spaceId: space.id, userId: visitor.id, botId: partner.id };
  });

  return { ...result, sessionToken, expires };
}

async function findDemoBotPartner(spaceId: string, senderId: string) {
  const partner = await prisma.user.findFirst({
    where: { spaceId, id: { not: senderId } },
    select: { id: true, email: true },
  });
  if (!partner || !isDemoBotEmail(partner.email)) return null;
  return partner;
}

/**
 * 데모 공간에서 사용자가 채팅을 보내면 봇 파트너가 읽음 처리 + 언어 맞춤 답장을 보낸다.
 * 일반 사용자 공간에서는 아무 작업도 하지 않는다.
 */
export async function replyAsDemoBotToChat(params: {
  spaceId: string;
  senderId: string;
  content: string;
  locale: string | null | undefined;
  kind?: "text" | "moment_share" | "trip_share";
}) {
  const bot = await findDemoBotPartner(params.spaceId, params.senderId);
  if (!bot) return null;

  const locale = resolveDemoLocale(params.locale);
  const readAt = new Date();
  await prisma.message.updateMany({
    where: { spaceId: params.spaceId, senderId: params.senderId, readAt: null },
    data: { readAt },
  });
  await broadcastToSpace(params.spaceId, "read", {
    readAt: readAt.toISOString(),
    readBy: bot.id,
  });

  const count = await prisma.message.count({
    where: { spaceId: params.spaceId, senderId: bot.id },
  });
  const replyText =
    params.kind === "moment_share" || params.kind === "trip_share"
      ? BOT_SHARE_REPLIES[params.kind][locale][
          count % BOT_SHARE_REPLIES[params.kind][locale].length
        ]!
      : pickBotChatReply(params.content, locale, count);
  const reply = await prisma.message.create({
    data: {
      spaceId: params.spaceId,
      senderId: bot.id,
      type: "text",
      content: replyText,
      createdAt: new Date(Date.now() + 200),
    },
  });
  await broadcastToSpace(params.spaceId, "message", {
    ...reply,
    replyTo: null,
    reactions: [],
    share: null,
  });
  return reply;
}

/** 데모 공간에서 사용자가 터치를 보내면 봇 파트너가 맞터치로 응답한다. */
export async function replyAsDemoBotToTouch(params: { spaceId: string; senderId: string }) {
  const bot = await findDemoBotPartner(params.spaceId, params.senderId);
  if (!bot) return null;

  const touch = await prisma.touch.create({
    data: {
      spaceId: params.spaceId,
      senderId: bot.id,
      createdAt: new Date(Date.now() + 200),
    },
  });
  await broadcastToSpace(params.spaceId, "touch", touch);
  return touch;
}

/** 데모 공간에서 사용자가 오늘의 질문에 답하면 봇 파트너가 대화로 짧은 반응을 남긴다. */
export async function replyAsDemoBotToQuestion(params: {
  spaceId: string;
  senderId: string;
  locale: string | null | undefined;
}) {
  const bot = await findDemoBotPartner(params.spaceId, params.senderId);
  if (!bot) return null;

  const locale = resolveDemoLocale(params.locale);
  const reply = await prisma.message.create({
    data: {
      spaceId: params.spaceId,
      senderId: bot.id,
      type: "text",
      content: BOT_QUESTION_REACTION[locale],
      createdAt: new Date(Date.now() + 200),
    },
  });
  await broadcastToSpace(params.spaceId, "message", reply);
  return reply;
}
