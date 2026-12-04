import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

// Vercel 서버리스 인스턴스가 여럿 떠도 Supabase Free Session pooler(5432,
// pool_size=15)의 동시 클라이언트 한도를 넘지 않도록 서버리스에서는 인스턴스당
// 커넥션을 1개로 제한한다(모든 $transaction 호출부가 내부 tx만 사용해 데드락 없음).
// 유휴 커넥션은 2초 뒤 빠르게 회수하고(allowExitOnIdle), 프로덕션에서도 warm 인스턴스
// 전역 싱글톤을 유지해 모듈 재평가 시 풀이 중복 생성되지 않게 한다.
const isServerless = Boolean(process.env.VERCEL);

const adapter = new PrismaPg({
  connectionString: process.env.DATABASE_URL,
  max: isServerless ? 1 : 5,
  idleTimeoutMillis: isServerless ? 2_000 : 10_000,
  allowExitOnIdle: true,
});

export const prisma = globalForPrisma.prisma ?? new PrismaClient({ adapter });

globalForPrisma.prisma = prisma;
