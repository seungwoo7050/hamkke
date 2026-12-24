import "dotenv/config";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";

const execFileAsync = promisify(execFile);

/**
 * 운영 DB/R2에 이미 쌓인 레거시 추억(thumbUrl = null)을 로컬에서 1회 일괄 생성하는 CLI.
 * Vercel 서버 대역폭을 거치지 않고 개발자 환경에서 R2 ↔ 로컬 ffmpeg로 640px WebP를 만든다.
 *
 * 사용법:
 *   npx tsx scripts/backfill-moment-thumbs.mts --dry-run
 *   npx tsx scripts/backfill-moment-thumbs.mts --limit=200
 *   npx tsx scripts/backfill-moment-thumbs.mts --space=<spaceId>
 */
function parseArgs(argv: string[]) {
  let dryRun = false;
  let limit = 500;
  let spaceId: string | undefined;
  for (const arg of argv) {
    if (arg === "--dry-run") dryRun = true;
    else if (arg.startsWith("--limit=")) limit = Math.max(1, Number(arg.slice("--limit=".length)));
    else if (arg.startsWith("--space=")) spaceId = arg.slice("--space=".length).trim() || undefined;
  }
  return { dryRun, limit, spaceId };
}

async function main() {
  const { dryRun, limit, spaceId } = parseArgs(process.argv.slice(2));
  const databaseUrl = process.env.DATABASE_URL;
  const bucket = process.env.R2_BUCKET_NAME;
  if (!databaseUrl || !bucket) {
    throw new Error("DATABASE_URL 및 R2_* 환경 변수가 필요합니다.");
  }

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: databaseUrl }),
  });
  const s3 = new S3Client({
    region: "auto",
    endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID!,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
    },
  });

  const rows = await prisma.moment.findMany({
    where: {
      ...(spaceId ? { spaceId } : {}),
      thumbUrl: null,
    },
    orderBy: [{ createdAt: "desc" }],
    take: limit,
    select: { id: true, spaceId: true, mediaUrl: true, mediaKind: true },
  });

  console.log(`[backfill-thumbs] 대상 ${rows.length}건 (dryRun=${dryRun})`);
  if (dryRun || rows.length === 0) {
    await prisma.$disconnect();
    return;
  }

  const workDir = await mkdtemp(join(tmpdir(), "hamkke-thumbs-"));
  let ok = 0;
  let failed = 0;

  try {
    for (const row of rows) {
      const inPath = join(workDir, `${row.id}.in`);
      const outPath = join(workDir, `${row.id}.webp`);
      try {
        const obj = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: row.mediaUrl }));
        if (!obj.Body) throw new Error("Empty R2 body");
        const bytes = await obj.Body.transformToByteArray();
        await writeFile(inPath, bytes);

        const args =
          row.mediaKind === "video"
            ? [
                "-y",
                "-ss",
                "0.1",
                "-i",
                inPath,
                "-frames:v",
                "1",
                "-vf",
                "scale='min(640,iw)':'min(640,ih)':force_original_aspect_ratio=decrease",
                "-c:v",
                "libwebp",
                "-quality",
                "78",
                outPath,
              ]
            : [
                "-y",
                "-i",
                inPath,
                "-frames:v",
                "1",
                "-vf",
                "scale='min(640,iw)':'min(640,ih)':force_original_aspect_ratio=decrease",
                "-c:v",
                "libwebp",
                "-quality",
                "78",
                outPath,
              ];

        await execFileAsync("ffmpeg", args, { timeout: 15_000 });
        const thumbBytes = await readFile(outPath);
        const thumbKey = `moments/${row.spaceId}/t/${randomUUID()}`;

        await s3.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: thumbKey,
            Body: thumbBytes,
            ContentType: "image/webp",
          }),
        );

        await prisma.moment.update({
          where: { id: row.id },
          data: {
            thumbUrl: thumbKey,
            thumbSize: thumbBytes.byteLength,
            thumbAttemptedAt: new Date(),
          },
        });
        ok += 1;
        console.log(`  ok   ${row.id} -> ${thumbKey} (${thumbBytes.byteLength}B)`);
      } catch (err) {
        failed += 1;
        console.warn(`  fail ${row.id}:`, err instanceof Error ? err.message : err);
      } finally {
        await rm(inPath, { force: true });
        await rm(outPath, { force: true });
      }
    }
  } finally {
    await rm(workDir, { recursive: true, force: true });
    await prisma.$disconnect();
  }

  console.log(`[backfill-thumbs] 완료: 성공 ${ok}건, 실패 ${failed}건`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
