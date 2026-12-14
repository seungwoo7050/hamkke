import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";

/** 트랜잭션 안에서도 같은 함수를 쓰도록 받는 DB 클라이언트(기본은 전역 prisma). */
export type Db = Prisma.TransactionClient;

// 무료 티어 한도(PRD.md §3.5). 정확한 숫자는 상품 정책에 없어 합리적
// 기본값으로 정했다 - 가격 정책이 바뀌면 이 상수만 조정하면 된다.
export const FREE_TIER_LIMITS = {
  moments: 30,
  meetupPins: 20,
  activeCapsules: 3,
} as const;

// 스페이스별 첨부 파일 총 저장 용량(바이트). 프리미엄도 상한을 둔다 - 한 스페이스가
// 저장소를 개인 클라우드처럼 쓰는 것을 막기 위해서라 넉넉하게 잡았다.
export const STORAGE_LIMIT_BYTES = {
  free: 1 * 1024 * 1024 * 1024,
  premium: 20 * 1024 * 1024 * 1024,
} as const;

/**
 * 유료 플랜을 팔고 있는지(2026-10-04 결정: 결제는 만들어 두되 닫은 채 출시한다).
 * 닫혀 있으면 결제 시작을 거절하고, 무료 한도는 그대로 두되 "프리미엄으로 늘리세요"
 * 대신 "곧 열려요"로 안내한다. 이미 구독 중인 스페이스의 혜택은 이 값과 상관없다.
 * 운영에서 열 때는 환경변수 PREMIUM_OPEN=1(.env.example).
 */
export function isPremiumOpen() {
  return process.env.PREMIUM_OPEN === "1";
}

export async function isPremiumSpace(spaceId: string, db: Db = prisma) {
  const subscription = await db.subscription.findUnique({ where: { spaceId } });
  return subscription?.status === "active";
}

/**
 * 쉼표로 구분된 QUOTA_BYPASS_EMAILS 환경변수를 정규화해 반환한다.
 * 비어 있으면 빈 배열을 돌려줘 일반 요청에서 불필요한 DB 조회를 막는다.
 */
export function parseQuotaBypassEmails(raw = process.env.QUOTA_BYPASS_EMAILS): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const email = part.trim().toLowerCase();
    if (email) seen.add(email);
  }
  return [...seen];
}

/**
 * 스페이스 멤버 중 한 명이라도 QUOTA_BYPASS_EMAILS에 포함되면
 * 해당 커플 공간(Space) 전체에 저장 용량·추억·캡슐·만남 지도 무제한 권한을 부여한다.
 */
export async function isUnlimitedSpace(spaceId: string, db: Db = prisma) {
  const emails = parseQuotaBypassEmails();
  if (emails.length === 0) return false;
  const hit = await db.user.findFirst({
    where: {
      spaceId,
      OR: emails.map((email) => ({ email: { equals: email, mode: "insensitive" } })),
    },
    select: { id: true },
  });
  return Boolean(hit);
}

/** 스페이스의 실제 유료 구독 여부(premium)와 테스트/운영 무제한 우회 여부(unlimited). */
export async function getSpaceEntitlement(spaceId: string, db: Db = prisma) {
  const [premium, unlimited] = await Promise.all([
    isPremiumSpace(spaceId, db),
    isUnlimitedSpace(spaceId, db),
  ]);
  return { premium, unlimited };
}

// 무료 한도의 "예약 캡슐" = 열리는 때가 아직 오지 않은 캡슐. deliveredAt(상대가
// 처음 열어 본 시각)으로 세면 때가 지났어도 상대가 앱을 열기 전까지 한도를
// 차지한다. 게이팅(capsule.create)과 사용량 표시(billing.usage)가 함께 쓴다.
export function countPendingCapsules(spaceId: string, now: Date = new Date()) {
  return prisma.capsule.count({ where: { spaceId, deliverAt: { gt: now } } });
}
