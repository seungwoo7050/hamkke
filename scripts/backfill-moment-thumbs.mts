import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { PrismaPg } from "@prisma/adapter-pg";
import { config as loadEnv } from "dotenv";
import { PrismaClient } from "../src/generated/prisma/client";

const execFileAsync = promisify(execFile);
const MAX_THUMB_BYTES = 250 * 1024;

/**
 * 운영 DB/R2에 이미 쌓인 레거시 추억(thumbUrl = null)을 로컬에서 일괄 썸네일화하는 CLI.
 * Vercel 서버 대역폭을 거치지 않고 개발자 환경에서 R2 ↔ 로컬 sips/ffmpeg/cwebp로 640px WebP를 만든다.
 *
 * 사용법:
 *   npx tsx scripts/backfill-moment-thumbs.mts --env=.env.vercel --dry-run
 *   npx tsx scripts/backfill-moment-thumbs.mts --env=.env.vercel --limit=1000 --concurrency=6
 *   npx tsx scripts/backfill-moment-thumbs.mts --space=<spaceId>
 */
function parseArgs(argv: string[]) {
  let dryRun = false;
  let limit = 1000;
  let concurrency = 6;
  let spaceId: string | undefined;
  let envPath: string | undefined;

  for (const arg of argv) {
    if (arg === "--dry-run") dryRun = true;
    else if (arg.startsWith("--limit=")) limit = Math.max(1, Number(arg.slice("--limit=".length)));
    else if (arg.startsWith("--concurrency="))
      concurrency = Math.max(1, Math.min(16, Number(arg.slice("--concurrency=".length))));
    else if (arg.startsWith("--space=")) spaceId = arg.slice("--space=".length).trim() || undefined;
    else if (arg.startsWith("--env=")) envPath = arg.slice("--env=".length).trim() || undefined;
  }
  return { dryRun, limit, concurrency, spaceId, envPath };
}

function detectExtension(bytes: Uint8Array, mediaKind: "image" | "video"): string {
  if (mediaKind === "video") return ".mp4";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return ".jpg";
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return ".png";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return ".webp";
  }
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return ".gif";
  }
  return ".bin";
}

async function fileNonEmpty(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

async function renderJpeg640(
  inPath: string,
  tmpJpg: string,
  ext: string,
  mediaKind: "image" | "video",
): Promise<void> {
  const scaleFilter = "scale='min(640,iw)':'min(640,ih)':force_original_aspect_ratio=decrease";

  if (mediaKind === "video") {
    try {
      await execFileAsync(
        "ffmpeg",
        [
          "-y",
          "-ss",
          "0.1",
          "-i",
          inPath,
          "-frames:v",
          "1",
          "-vf",
          scaleFilter,
          "-q:v",
          "3",
          tmpJpg,
        ],
        { timeout: 20_000 },
      );
      if (await fileNonEmpty(tmpJpg)) return;
    } catch {
      // 0.1초보다 짧은 영상 등은 -ss 없이 0프레임으로 재시도한다.
    }
    await execFileAsync(
      "ffmpeg",
      ["-y", "-i", inPath, "-frames:v", "1", "-vf", scaleFilter, "-q:v", "3", tmpJpg],
      { timeout: 20_000 },
    );
    if (!(await fileNonEmpty(tmpJpg))) throw new Error("ffmpeg produced empty video poster");
    return;
  }

  if (process.platform === "darwin" && (ext === ".jpg" || ext === ".png")) {
    try {
      await execFileAsync(
        "/usr/bin/sips",
        ["-Z", "640", "-s", "format", "jpeg", "-s", "formatOptions", "82", inPath, "--out", tmpJpg],
        { timeout: 15_000 },
      );
      if (await fileNonEmpty(tmpJpg)) return;
    } catch {
      // sips 실패 시 ffmpeg로 폴백한다.
    }
  }

  await execFileAsync(
    "ffmpeg",
    ["-y", "-i", inPath, "-frames:v", "1", "-vf", scaleFilter, "-q:v", "3", tmpJpg],
    { timeout: 15_000 },
  );
  if (!(await fileNonEmpty(tmpJpg))) throw new Error("ffmpeg produced empty image thumbnail");
}

async function encodeWebpOrJpeg(
  tmpJpg: string,
  outWebp: string,
): Promise<{ bytes: Uint8Array; contentType: "image/webp" | "image/jpeg" }> {
  try {
    await execFileAsync("cwebp", ["-quiet", "-q", "78", tmpJpg, "-o", outWebp], {
      timeout: 15_000,
    });
    let webpBytes = await readFile(outWebp);
    if (webpBytes.byteLength > MAX_THUMB_BYTES) {
      await execFileAsync("cwebp", ["-quiet", "-q", "60", tmpJpg, "-o", outWebp], {
        timeout: 15_000,
      });
      webpBytes = await readFile(outWebp);
    }
    if (webpBytes.byteLength > 0 && webpBytes.byteLength <= MAX_THUMB_BYTES) {
      return { bytes: webpBytes, contentType: "image/webp" };
    }
  } catch {
    // cwebp 미지원·실패 시 JPEG로 안전 폴백한다.
  }

  const jpgBytes = await readFile(tmpJpg);
  if (jpgBytes.byteLength === 0 || jpgBytes.byteLength > MAX_THUMB_BYTES) {
    throw new Error(`Thumbnail size out of range: ${jpgBytes.byteLength}B`);
  }
  return { bytes: jpgBytes, contentType: "image/jpeg" };
}

async function main() {
  const { dryRun, limit, concurrency, spaceId, envPath } = parseArgs(process.argv.slice(2));
  const resolvedEnv = envPath ?? process.env.DOTENV_CONFIG_PATH ?? ".env";
  loadEnv({ path: resolvedEnv, quiet: true });

  const databaseUrl = process.env.DATABASE_URL;
  const bucket = process.env.R2_BUCKET_NAME;
  if (!databaseUrl || !bucket || !process.env.R2_ACCOUNT_ID || !process.env.R2_ACCESS_KEY_ID) {
    throw new Error(`DATABASE_URL 및 R2_* 환경 변수가 필요합니다 (env: ${resolvedEnv}).`);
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
    requestChecksumCalculation: "WHEN_REQUIRED",
  });

  const where = {
    ...(spaceId ? { spaceId } : {}),
    thumbUrl: null,
  };

  const rows = await prisma.moment.findMany({
    where,
    orderBy: [{ createdAt: "desc" }],
    take: limit,
    select: { id: true, spaceId: true, mediaUrl: true, mediaKind: true },
  });

  console.log(`[backfill-thumbs] 대상 ${rows.length}건 (dryRun=${dryRun}, env=${resolvedEnv})`);
  if (dryRun || rows.length === 0) {
    await prisma.$disconnect();
    return;
  }

  const workDir = await mkdtemp(join(tmpdir(), "hamkke-thumbs-"));
  let cursor = 0;
  let ok = 0;
  let failed = 0;
  let totalThumbBytes = 0;
  const failedItems: Array<{ id: string; reason: string }> = [];

  async function worker() {
    while (cursor < rows.length) {
      const idx = cursor++;
      const row = rows[idx]!;
      let inPath = join(workDir, `${row.id}.bin`);
      const tmpJpg = join(workDir, `${row.id}.tmp.jpg`);
      const outWebp = join(workDir, `${row.id}.webp`);

      try {
        const obj = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: row.mediaUrl }));
        if (!obj.Body) throw new Error("Empty R2 body");
        const bytes = await obj.Body.transformToByteArray();
        const ext = detectExtension(bytes, row.mediaKind);
        inPath = join(workDir, `${row.id}${ext}`);
        await writeFile(inPath, bytes);

        await renderJpeg640(inPath, tmpJpg, ext, row.mediaKind);
        const { bytes: thumbBytes, contentType } = await encodeWebpOrJpeg(tmpJpg, outWebp);
        const thumbKey = `moments/${row.spaceId}/t/${randomUUID()}`;

        await s3.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: thumbKey,
            Body: thumbBytes,
            ContentType: contentType,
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
        totalThumbBytes += thumbBytes.byteLength;
        const done = ok + failed;
        if (rows.length <= 10 || done % 25 === 0 || done === rows.length) {
          console.log(
            `  [${done}/${rows.length}] ok=${ok} fail=${failed} (last ${contentType} ${Math.round(thumbBytes.byteLength / 1024)}KB)`,
          );
        }
      } catch (err) {
        failed += 1;
        const reason = err instanceof Error ? err.message : String(err);
        failedItems.push({ id: row.id, reason });
        console.warn(`  fail ${row.id}: ${reason}`);
      } finally {
        await rm(inPath, { force: true });
        await rm(tmpJpg, { force: true });
        await rm(outWebp, { force: true });
      }
    }
  }

  try {
    const workerCount = Math.min(concurrency, rows.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    const remaining = await prisma.moment.count({ where });
    const avgKb = ok > 0 ? Math.round(totalThumbBytes / ok / 1024) : 0;
    console.log(
      `[backfill-thumbs] 완료: 성공 ${ok}건(평균 ${avgKb}KB, 총 ${(totalThumbBytes / (1024 * 1024)).toFixed(2)}MB), 실패 ${failed}건, 남은 thumbUrl=null ${remaining}건`,
    );
    if (failedItems.length > 0) {
      console.log("[backfill-thumbs] 실패 목록:", JSON.stringify(failedItems));
    }
  } finally {
    await rm(workDir, { recursive: true, force: true });
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
