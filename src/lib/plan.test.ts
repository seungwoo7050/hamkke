import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getSpaceEntitlement, isUnlimitedSpace, parseQuotaBypassEmails } from "./plan";
import { prisma } from "./prisma";

describe("parseQuotaBypassEmails", () => {
  it("쉼표로 구분된 이메일을 공백 제거·소문자 정규화·중복 제거한다", () => {
    expect(
      parseQuotaBypassEmails(" Alice@Example.com , bob@example.com, alice@example.com, "),
    ).toEqual(["alice@example.com", "bob@example.com"]);
    expect(parseQuotaBypassEmails("")).toEqual([]);
    expect(parseQuotaBypassEmails(undefined)).toEqual([]);
  });
});

describe("isUnlimitedSpace & getSpaceEntitlement (커플 Space 공유)", () => {
  let spaceId: string;
  let userAId: string;
  let userBId: string;
  let emailA: string;

  beforeEach(async () => {
    emailA = `vip-${randomUUID()}@example.com`;
    const space = await prisma.space.create({
      data: {
        status: "active",
        inviteCode: randomUUID().slice(0, 6).toUpperCase(),
        inviteCodeExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    });
    spaceId = space.id;
    const [a, b] = await Promise.all([
      prisma.user.create({ data: { email: emailA, spaceId } }),
      prisma.user.create({ data: { email: `partner-${randomUUID()}@example.com`, spaceId } }),
    ]);
    userAId = a.id;
    userBId = b.id;
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await prisma.user.deleteMany({ where: { id: { in: [userAId, userBId] } } });
    await prisma.space.delete({ where: { id: spaceId } });
  });

  it("환경변수가 비어 있으면 false를 반환한다", async () => {
    vi.stubEnv("QUOTA_BYPASS_EMAILS", "");
    expect(await isUnlimitedSpace(spaceId)).toBe(false);
    expect(await getSpaceEntitlement(spaceId)).toEqual({ premium: false, unlimited: false });
  });

  it("커플 중 한 명의 이메일만 등록해도 대소문자 무관하게 Space 전체가 무제한이 된다", async () => {
    vi.stubEnv("QUOTA_BYPASS_EMAILS", `other@example.com, ${emailA.toUpperCase()}`);
    expect(await isUnlimitedSpace(spaceId)).toBe(true);
    expect(await getSpaceEntitlement(spaceId)).toEqual({ premium: false, unlimited: true });
  });
});
