import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { prisma } from "@/lib/prisma";
import { generateInviteCode, inviteCodeExpiryDate } from "@/server/pairing/invite-code";
import { reserveInviteCodeAttempt } from "@/server/pairing/rate-limit";
import { protectedProcedure, router } from "../init";
import { translator } from "@/i18n/server";

export const pairingRouter = router({
  getStatus: protectedProcedure.query(async ({ ctx }) => {
    const spaceId = ctx.session.user.spaceId;
    if (!spaceId) {
      return { status: "none" as const };
    }

    const space = await prisma.space.findUniqueOrThrow({ where: { id: spaceId } });
    if (space.status === "active") {
      return { status: "active" as const, spaceId: space.id };
    }

    return {
      status: "pending" as const,
      inviteCode: space.inviteCode,
      inviteCodeExpiresAt: space.inviteCodeExpiresAt,
    };
  }),

  createInviteCode: protectedProcedure.mutation(async ({ ctx }) => {
    const userId = ctx.session.user.id;
    const existingSpaceId = ctx.session.user.spaceId;

    if (existingSpaceId) {
      const existing = await prisma.space.findUniqueOrThrow({ where: { id: existingSpaceId } });

      if (existing.status === "active") {
        throw new TRPCError({
          code: "CONFLICT",
          message: translator(ctx.locale)("errors.alreadyPaired"),
        });
      }

      if (existing.inviteCodeExpiresAt > new Date()) {
        return {
          inviteCode: existing.inviteCode,
          inviteCodeExpiresAt: existing.inviteCodeExpiresAt,
        };
      }

      // 코드가 만료됐을 뿐 Space 자체는 재사용 - 같은 Space에 새 코드만 발급
      const refreshed = await prisma.space.update({
        where: { id: existing.id },
        data: {
          inviteCode: generateInviteCode(),
          inviteCodeExpiresAt: inviteCodeExpiryDate(),
        },
      });
      return {
        inviteCode: refreshed.inviteCode,
        inviteCodeExpiresAt: refreshed.inviteCodeExpiresAt,
      };
    }

    const space = await prisma.$transaction(async (tx) => {
      const newSpace = await tx.space.create({
        data: {
          inviteCode: generateInviteCode(),
          inviteCodeExpiresAt: inviteCodeExpiryDate(),
        },
      });
      await tx.user.update({ where: { id: userId }, data: { spaceId: newSpace.id } });
      return newSpace;
    });

    return { inviteCode: space.inviteCode, inviteCodeExpiresAt: space.inviteCodeExpiresAt };
  }),

  cancelInviteCode: protectedProcedure.mutation(async ({ ctx }) => {
    const userId = ctx.session.user.id;
    const existingSpaceId = ctx.session.user.spaceId;
    if (!existingSpaceId) {
      return { canceled: false };
    }

    await prisma.$transaction(async (tx) => {
      const existing = await tx.space.findUnique({
        where: { id: existingSpaceId },
        select: { id: true, status: true, _count: { select: { members: true } } },
      });
      if (!existing) {
        await tx.user.update({ where: { id: userId }, data: { spaceId: null } });
        return;
      }
      if (existing.status !== "pending" || existing._count.members > 1) {
        throw new TRPCError({
          code: "CONFLICT",
          message: translator(ctx.locale)("errors.alreadyPaired"),
        });
      }
      await tx.user.update({ where: { id: userId }, data: { spaceId: null } });
      await tx.space.delete({ where: { id: existing.id } });
    });

    return { canceled: true };
  }),

  redeemInviteCode: protectedProcedure
    .input(z.object({ code: z.string().length(6) }))
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      const normalizedCode = input.code.toUpperCase();
      const existingSpaceId = ctx.session.user.spaceId;

      // 이미 활성 Space에 속해 있거나, 본인이 만든 코드를 스스로 입력하는 경우는 차단한다.
      // 반대로 양쪽 모두 코드를 만들어 버린(pending 단독) 상태라면 상대 코드를 입력할 때
      // 내 빈 대기 공간을 자동 정리하고 합류할 수 있게 열어 둔다.
      let pendingOwnSpaceId: string | null = null;
      if (existingSpaceId) {
        const existing = await prisma.space.findUnique({
          where: { id: existingSpaceId },
          select: {
            id: true,
            status: true,
            inviteCode: true,
            _count: { select: { members: true } },
          },
        });
        if (existing) {
          if (
            existing.status !== "pending" ||
            existing._count.members > 1 ||
            existing.inviteCode === normalizedCode
          ) {
            throw new TRPCError({
              code: "CONFLICT",
              message: translator(ctx.locale)("errors.alreadyInSpace"),
            });
          }
          pendingOwnSpaceId = existing.id;
        }
      }

      // 코드를 찾아보기 전에 먼저 막고, 이 입력을 실패 후보로 기록해 둔다(ARCHITECTURE.md §7).
      const attempt = await reserveInviteCodeAttempt(userId, ctx.ip, ctx.locale);
      // 추측이 틀린 경우(없는·이미 쓰인·만료된 코드)만 실패로 남긴다.
      let guessedWrong = false;
      const fail = (code: "NOT_FOUND" | "CONFLICT" | "PRECONDITION_FAILED", message: string) => {
        guessedWrong = true;
        return new TRPCError({ code, message });
      };

      let spaceId: string;
      try {
        const space = await prisma.space.findUnique({
          where: { inviteCode: normalizedCode },
        });
        if (!space) {
          throw fail("NOT_FOUND", translator(ctx.locale)("errors.inviteInvalid"));
        }
        if (space.status !== "pending") {
          throw fail("CONFLICT", translator(ctx.locale)("errors.inviteUsed"));
        }
        if (space.inviteCodeExpiresAt < new Date()) {
          throw fail("PRECONDITION_FAILED", translator(ctx.locale)("errors.inviteExpired"));
        }

        spaceId = await prisma.$transaction(async (tx) => {
          // 내 대기 공간에 방금 상대가 들어와 active가 됐다면 이중 연결을 막는다.
          if (pendingOwnSpaceId) {
            const mine = await tx.space.findUnique({
              where: { id: pendingOwnSpaceId },
              select: { status: true, _count: { select: { members: true } } },
            });
            if (mine && (mine.status !== "pending" || mine._count.members > 1)) {
              throw new TRPCError({
                code: "CONFLICT",
                message: translator(ctx.locale)("errors.alreadyPaired"),
              });
            }
          }

          // status가 여전히 pending일 때만 active로 전환 - 동시 입력 레이스 방지
          const { count } = await tx.space.updateMany({
            where: { id: space.id, status: "pending" },
            data: { status: "active" },
          });
          if (count === 0) {
            throw new TRPCError({
              code: "CONFLICT",
              message: translator(ctx.locale)("errors.inviteUsed"),
            });
          }
          await tx.user.update({ where: { id: userId }, data: { spaceId: space.id } });
          if (pendingOwnSpaceId) {
            await tx.space.delete({ where: { id: pendingOwnSpaceId } });
          }
          return space.id;
        });
      } finally {
        if (!guessedWrong) await attempt.release();
      }

      return { spaceId };
    }),
});
