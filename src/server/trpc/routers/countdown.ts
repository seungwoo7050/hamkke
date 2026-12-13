import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { router, spaceProcedure } from "../init";

const countdownFields = z.object({
  title: z.string().trim().min(1).max(100),
  targetDate: z.coerce.date(),
});

export const countdownRouter = router({
  list: spaceProcedure.query(({ ctx }) =>
    prisma.countdown.findMany({ where: { spaceId: ctx.space.id }, orderBy: { targetDate: "asc" } }),
  ),

  create: spaceProcedure
    .input(countdownFields)
    .mutation(({ ctx, input }) =>
      prisma.countdown.create({ data: { spaceId: ctx.space.id, ...input } }),
    ),

  update: spaceProcedure
    .input(countdownFields.extend({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const { id, ...data } = input;
      const existing = await prisma.countdown.findFirst({
        where: { id, spaceId: ctx.space.id },
        select: { id: true },
      });
      if (!existing) throw new TRPCError({ code: "NOT_FOUND" });
      return prisma.countdown.update({ where: { id: existing.id }, data });
    }),

  delete: spaceProcedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {
    await prisma.countdown.deleteMany({ where: { id: input.id, spaceId: ctx.space.id } });
    return { ok: true };
  }),
});
