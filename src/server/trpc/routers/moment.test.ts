// 실제 R2에 왕복한다.
import { randomUUID } from "node:crypto";
import { DeleteObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasR2 } from "@/test/services";
import { prisma } from "@/lib/prisma";
import { headUpload } from "@/lib/r2";
import { deleteThumbIfUnreferenced, deleteUploadIfUnreferenced } from "@/server/uploads";
import { createCallerFactory } from "../init";
import { appRouter } from "./_app";

const createCaller = createCallerFactory(appRouter);

async function callerFor(userId: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  return createCaller({
    session: {
      user: { id: user.id, spaceId: user.spaceId, name: null, email: null, image: null },
      expires: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    },
    baseUrl: "http://localhost:3000",
  });
}

async function deleteR2Object(key: string) {
  const s3 = new S3Client({
    region: "auto",
    endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID!,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
    },
  });
  // 업로드 키(pending/…)와 등록 후 옮겨진 정식 키를 둘 다 지운다(없는 키 삭제도 성공).
  for (const k of [key, key.replace(/^pending\//, "")]) {
    await s3.send(new DeleteObjectCommand({ Bucket: process.env.R2_BUCKET_NAME, Key: k }));
  }
}

// 실제 R2 왕복(업로드·HeadObject·삭제)이 여러 번이라 기본 5초로는 빠듯하다.
describe("moment 라우터 (통합)", { timeout: 30_000 }, () => {
  let userAId: string;
  let spaceId: string;

  beforeEach(async () => {
    const a = await prisma.user.create({
      data: { email: `test-moment-a-${randomUUID()}@example.com` },
    });
    userAId = a.id;

    const space = await prisma.space.create({
      data: {
        status: "active",
        inviteCode: randomUUID().slice(0, 6).toUpperCase(),
        inviteCodeExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    });
    spaceId = space.id;
    await prisma.user.update({ where: { id: userAId }, data: { spaceId } });
  });

  afterEach(async () => {
    await prisma.moment.deleteMany({ where: { spaceId } });
    await prisma.user.delete({ where: { id: userAId } });
    await prisma.space.delete({ where: { id: spaceId } });
  });

  it.skipIf(!hasR2)(
    "업로드 URL로 실제 R2에 올리고, create/list가 접근 가능한 signed URL을 돌려준다",
    async () => {
      const caller = await callerFor(userAId);

      const fakeImageBytes = new Uint8Array([1, 2, 3, 4]);
      const { uploadUrl, key } = await caller.moment.createUploadUrl({
        contentType: "image/png",
        size: fakeImageBytes.length,
      });

      const uploadRes = await fetch(uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": "image/png" },
        body: fakeImageBytes,
      });
      expect(uploadRes.ok).toBe(true);

      const moment = await caller.moment.create({ key, caption: "오늘의 하늘" });
      expect(moment.caption).toBe("오늘의 하늘");
      expect(moment.mediaUrl).toMatch(/^https:\/\/.*\.r2\.cloudflarestorage\.com\//);

      const downloadRes = await fetch(moment.mediaUrl);
      expect(downloadRes.ok).toBe(true);
      expect(new Uint8Array(await downloadRes.arrayBuffer())).toEqual(fakeImageBytes);

      const { moments } = await caller.moment.list({});
      const listed = moments.find((m) => m.id === moment.id)!;
      expect(listed.mediaUrl).toMatch(/^https:\/\/.*\.r2\.cloudflarestorage\.com\//);

      await deleteR2Object(key);
    },
  );

  it.skipIf(!hasR2)("영상도 올려 등록하면 실제로 올라간 형식으로 영상(video)이 된다", async () => {
    const caller = await callerFor(userAId);
    const bytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);
    const { uploadUrl, key } = await caller.moment.createUploadUrl({
      contentType: "video/mp4",
      size: bytes.length,
    });
    const res = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": "video/mp4" },
      body: bytes,
    });
    expect(res.ok).toBe(true);

    const moment = await caller.moment.create({ key });
    expect(moment.mediaKind).toBe("video");
    const listed = (await caller.moment.list({})).moments.find((m) => m.id === moment.id)!;
    expect(listed.mediaKind).toBe("video");

    await deleteR2Object(key);
  });

  it("크기 상한은 종류마다 다르다(사진 10MB, 영상 100MB)", async () => {
    const caller = await callerFor(userAId);
    const mb = 1024 * 1024;
    await expect(
      caller.moment.createUploadUrl({ contentType: "image/jpeg", size: 11 * mb }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller.moment.createUploadUrl({ contentType: "video/mp4", size: 50 * mb }),
    ).resolves.toMatchObject({ key: expect.stringMatching(/^pending\/moments\//) });
    await expect(
      caller.moment.createUploadUrl({ contentType: "video/quicktime", size: 101 * mb }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it.skipIf(!hasR2)("cursor 페이지네이션이 동작한다", async () => {
    const caller = await callerFor(userAId);
    const keys: string[] = [];
    for (let i = 0; i < 3; i++) {
      const { uploadUrl, key } = await caller.moment.createUploadUrl({
        contentType: "image/png",
        size: 1,
      });
      await fetch(uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": "image/png" },
        body: new Uint8Array([i]),
      });
      await caller.moment.create({ key });
      keys.push(key);
    }

    const page1 = await caller.moment.list({ limit: 2 });
    expect(page1.moments).toHaveLength(2);
    expect(page1.nextCursor).toBeDefined();

    const page2 = await caller.moment.list({ limit: 2, cursor: page1.nextCursor });
    expect(page2.moments).toHaveLength(1);

    await Promise.all(keys.map(deleteR2Object));
  });

  it.skipIf(!hasR2)("삭제하면 목록에서 사라진다", async () => {
    const caller = await callerFor(userAId);
    const { uploadUrl, key } = await caller.moment.createUploadUrl({
      contentType: "image/png",
      size: 1,
    });
    await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": "image/png" },
      body: new Uint8Array([1]),
    });
    const moment = await caller.moment.create({ key });

    await caller.moment.delete({ id: moment.id });
    expect((await caller.moment.list({})).moments).toHaveLength(0);
    // R2 파일도 함께 지워진다(정식 경로, 임시 경로 모두).
    expect(await headUpload(key.replace(/^pending\//, ""))).toBeNull();
    expect(await headUpload(key)).toBeNull();
  });

  // 화면은 올린 사람에게만 삭제 버튼을 보인다. 서버도 같은 규칙이어야 상대가
  // API로 내 사진을 지울 수 없다(캡슐의 보낸 사람 규칙과 같다).
  it("같은 스페이스의 상대도 내가 올린 사진은 지울 수 없다", async () => {
    const partner = await prisma.user.create({
      data: { email: `test-moment-p-${randomUUID()}@example.com`, spaceId },
    });
    try {
      const moment = await prisma.moment.create({
        data: { spaceId, uploaderId: userAId, mediaUrl: `moments/${spaceId}/${randomUUID()}` },
      });

      await (await callerFor(partner.id)).moment.delete({ id: moment.id });

      expect(await prisma.moment.findUnique({ where: { id: moment.id } })).not.toBeNull();
    } finally {
      await prisma.user.delete({ where: { id: partner.id } });
    }
  });

  it("촬영일 우선 정렬, 정보 미입력 필터, 메타데이터 수정, 미디어맵 동선 순서를 지원한다", async () => {
    const caller = await callerFor(userAId);
    // 업로드 순서(createdAt)와 촬영일(takenAt)이 다른 3개 행을 직접 시드한다.
    const mOlderTaken = await prisma.moment.create({
      data: {
        spaceId,
        uploaderId: userAId,
        mediaUrl: `moments/${spaceId}/meta-1`,
        caption: "도쿄 여행",
        takenAt: new Date("2024-05-01T10:00:00Z"),
        lat: 35.6762,
        lng: 139.6503,
        placeName: "도쿄",
        width: 1080,
        height: 1920,
        createdAt: new Date("2026-10-03T00:00:00Z"),
      },
    });
    const mNoMeta = await prisma.moment.create({
      data: {
        spaceId,
        uploaderId: userAId,
        mediaUrl: `moments/${spaceId}/meta-2`,
        caption: "메타 없음",
        createdAt: new Date("2026-10-02T00:00:00Z"),
      },
    });
    const mNewerTaken = await prisma.moment.create({
      data: {
        spaceId,
        uploaderId: userAId,
        mediaUrl: `moments/${spaceId}/meta-3`,
        caption: "서울 한강",
        takenAt: new Date("2025-09-15T12:00:00Z"),
        lat: 37.5665,
        lng: 126.978,
        placeName: "서울",
        createdAt: new Date("2026-10-01T00:00:00Z"),
      },
    });

    // 촬영일순(COALESCE(takenAt, createdAt) DESC): mNoMeta(2026-10-02) -> mNewerTaken(2025-09-15) -> mOlderTaken(2024-05-01)
    const byTaken = await caller.moment.list({ sort: "takenAt", limit: 2 });
    expect(byTaken.moments.map((m) => m.id)).toEqual([mNoMeta.id, mNewerTaken.id]);
    expect(byTaken.missingMetaCount).toBe(1);
    expect(byTaken.nextCursor).toBe(mNewerTaken.id);

    const byTakenPage2 = await caller.moment.list({
      sort: "takenAt",
      limit: 2,
      cursor: byTaken.nextCursor,
    });
    expect(byTakenPage2.moments.map((m) => m.id)).toEqual([mOlderTaken.id]);
    expect(byTakenPage2.nextCursor).toBeUndefined();

    // 올린순(createdAt DESC): mOlderTaken -> mNoMeta -> mNewerTaken
    const byCreated = await caller.moment.list({ sort: "createdAt" });
    expect(byCreated.moments.map((m) => m.id)).toEqual([
      mOlderTaken.id,
      mNoMeta.id,
      mNewerTaken.id,
    ]);

    // 정보 미입력 필터
    const missing = await caller.moment.list({ filter: "missingMeta" });
    expect(missing.moments.map((m) => m.id)).toEqual([mNoMeta.id]);

    // 미디어맵 동선 순서(촬영일 ASC): 도쿄(2024) -> 서울(2025)
    const mapPoints = await caller.moment.mapPoints();
    expect(mapPoints.map((m) => m.id)).toEqual([mOlderTaken.id, mNewerTaken.id]);

    // 메타데이터 수정으로 mNoMeta의 촬영일·위치를 채우면 missingMetaCount가 0이 된다.
    const updated = await caller.moment.update({
      id: mNoMeta.id,
      caption: "부산 바다",
      takenAt: "2026-08-01T09:00:00Z",
      lat: 35.1796,
      lng: 129.0756,
      placeName: "부산",
    });
    expect(updated.placeName).toBe("부산");
    expect((await caller.moment.list({ filter: "missingMeta" })).missingMetaCount).toBe(0);
    expect((await caller.moment.mapPoints()).map((m) => m.id)).toEqual([
      mOlderTaken.id,
      mNewerTaken.id,
      mNoMeta.id,
    ]);

    // 위도만 보내고 경도를 빼면 BAD_REQUEST
    await expect(
      caller.moment.update({ id: mNoMeta.id, lat: 37.5, lng: null }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("스페이스 멤버가 아니면 호출할 수 없다(spaceProcedure)", async () => {
    const outsider = await prisma.user.create({
      data: { email: `test-moment-b-${randomUUID()}@example.com` },
    });
    try {
      const caller = await callerFor(outsider.id);
      await expect(
        caller.moment.createUploadUrl({ contentType: "image/png", size: 1 }),
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    } finally {
      await prisma.user.delete({ where: { id: outsider.id } });
    }
  });

  it("무료 티어는 사진 개수 한도를 넘으면 업로드 URL 발급 자체를 거부한다", async () => {
    // 실제 R2 업로드 없이 개수만 채운다 - createUploadUrl은 count만 본다.
    await prisma.moment.createMany({
      data: Array.from({ length: 30 }, (_, i) => ({
        spaceId,
        uploaderId: userAId,
        mediaUrl: `moments/${spaceId}/fake-${i}`,
      })),
    });

    const caller = await callerFor(userAId);
    await expect(
      caller.moment.createUploadUrl({ contentType: "image/png", size: 1 }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("유료 플랜이 닫혀 있으면 한도 안내가 프리미엄을 권하지 않고 곧 열린다고 말한다", async () => {
    await prisma.moment.createMany({
      data: Array.from({ length: 30 }, (_, i) => ({
        spaceId,
        uploaderId: userAId,
        mediaUrl: `moments/${spaceId}/fake-${i}`,
      })),
    });
    const caller = await callerFor(userAId);
    const tryUpload = () =>
      caller.moment.createUploadUrl({ contentType: "image/png", size: 1 }).catch((e: Error) => e);

    vi.stubEnv("PREMIUM_OPEN", "");
    const closed = (await tryUpload()) as Error;
    expect(closed.message).toContain("곧 열려요");
    expect(closed.message).not.toContain("프리미엄으로");

    vi.stubEnv("PREMIUM_OPEN", "1");
    expect(((await tryUpload()) as Error).message).toContain("프리미엄으로");
    vi.unstubAllEnvs();
  });

  it("프리미엄이면 한도를 넘어도 업로드 URL을 발급받는다", async () => {
    await prisma.moment.createMany({
      data: Array.from({ length: 30 }, (_, i) => ({
        spaceId,
        uploaderId: userAId,
        mediaUrl: `moments/${spaceId}/fake-${i}`,
      })),
    });
    await prisma.subscription.create({
      data: {
        spaceId,
        stripeCustomerId: `cus_fake_${randomUUID()}`,
        stripeSubscriptionId: `sub_fake_${randomUUID()}`,
        plan: "premium",
        status: "active",
        currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      },
    });

    const caller = await callerFor(userAId);
    const { key } = await caller.moment.createUploadUrl({ contentType: "image/png", size: 1 });
    expect(key).toContain(spaceId);

    await prisma.subscription.deleteMany({ where: { spaceId } });
  });

  it.skipIf(!hasR2)(
    "올리지 않은 파일이나 다른 스페이스의 파일로는 사진을 등록할 수 없다",
    async () => {
      const caller = await callerFor(userAId);
      const { key } = await caller.moment.createUploadUrl({ contentType: "image/png", size: 1 });
      await expect(caller.moment.create({ key })).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await expect(
        caller.moment.create({ key: `moments/other-space/${randomUUID()}` }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(await prisma.moment.count({ where: { spaceId } })).toBe(0);
    },
  );

  it.skipIf(!hasR2)("업로드 주소를 미리 받아 두어도 한도에 이르면 등록을 거부한다", async () => {
    const caller = await callerFor(userAId);
    const { uploadUrl, key } = await caller.moment.createUploadUrl({
      contentType: "image/png",
      size: 1,
    });
    await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": "image/png" },
      body: new Uint8Array([1]),
    });
    await prisma.moment.createMany({
      data: Array.from({ length: 30 }, (_, i) => ({
        spaceId,
        uploaderId: userAId,
        mediaUrl: `moments/${spaceId}/fake-${i}`,
      })),
    });

    await expect(caller.moment.create({ key })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await deleteR2Object(key);
  });

  it.skipIf(!hasR2)("업로드는 임시 경로에 올라가고, 등록하면 정식 경로로 옮겨진다", async () => {
    const caller = await callerFor(userAId);
    const { uploadUrl, key } = await caller.moment.createUploadUrl({
      contentType: "image/png",
      size: 1,
    });
    expect(key).toMatch(new RegExp(`^pending/moments/${spaceId}/`));
    await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": "image/png" },
      body: new Uint8Array([1]),
    });

    const moment = await caller.moment.create({ key });
    const stored = await prisma.moment.findUniqueOrThrow({ where: { id: moment.id } });
    expect(stored.mediaUrl).toBe(key.replace(/^pending\//, ""));
    expect(await headUpload(key)).toBeNull();
    expect(await headUpload(stored.mediaUrl)).toMatchObject({ size: 1, contentType: "image/png" });

    // 같은 임시 키로 두 번 등록할 수 없다(이미 옮겨졌다).
    await expect(caller.moment.create({ key })).rejects.toMatchObject({ code: "BAD_REQUEST" });

    await deleteR2Object(key);
  });

  // 확인(사진 수·용량)과 등록 사이가 비어 있으면 동시에 들어온 등록이 모두 같은 수를 보고
  // 통과한다. 화면은 한 장씩 올리지만 두 사람이 같은 순간 올리면 생기는 일이다.
  async function uploadPending(caller: Awaited<ReturnType<typeof callerFor>>) {
    const bytes = new Uint8Array([1]);
    const { uploadUrl, key } = await caller.moment.createUploadUrl({
      contentType: "image/png",
      size: bytes.length,
    });
    await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": "image/png" },
      body: bytes,
    });
    return key;
  }

  it.skipIf(!hasR2)("한도 직전에 여러 장을 동시에 등록해도 한도를 넘지 않는다", async () => {
    const caller = await callerFor(userAId);
    const keys = await Promise.all([1, 2, 3, 4, 5].map(() => uploadPending(caller)));
    await prisma.moment.createMany({
      data: Array.from({ length: 29 }, (_, i) => ({
        spaceId,
        uploaderId: userAId,
        mediaUrl: `moments/${spaceId}/fake-${i}`,
      })),
    });

    const results = await Promise.allSettled(keys.map((key) => caller.moment.create({ key })));

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await prisma.moment.count({ where: { spaceId } })).toBe(30);
    for (const key of keys) await deleteR2Object(key);
  });

  it.skipIf(!hasR2)("같은 임시 키를 동시에 여러 번 등록해도 사진은 하나만 생긴다", async () => {
    const caller = await callerFor(userAId);
    const key = await uploadPending(caller);

    const results = await Promise.allSettled([1, 2, 3].map(() => caller.moment.create({ key })));

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await prisma.moment.count({ where: { spaceId } })).toBe(1);
    await deleteR2Object(key);
  });

  describe("SHA-256 중복 방지·채팅 0바이트 공유·무제한 우회·참조 카운트 삭제", () => {
    const HASH_A = "a".repeat(64);
    const HASH_B = "b".repeat(64);

    afterEach(async () => {
      vi.unstubAllEnvs();
      await prisma.message.deleteMany({ where: { spaceId } });
      await prisma.moment.deleteMany({ where: { spaceId } });
    });

    it("checkDuplicates는 추억 중복(inMoments)과 채팅 재사용 가능 해시(reusableFromChat)를 구분한다", async () => {
      await prisma.moment.create({
        data: { spaceId, uploaderId: userAId, mediaUrl: `moments/${spaceId}/m1`, fileHash: HASH_A },
      });
      await prisma.message.create({
        data: {
          spaceId,
          senderId: userAId,
          type: "image",
          content: `messages/${spaceId}/c1`,
          mediaSize: 1234,
          fileHash: HASH_B,
        },
      });

      const caller = await callerFor(userAId);
      const res = await caller.moment.checkDuplicates({ hashes: [HASH_A, HASH_B] });
      expect(res.inMoments).toEqual([HASH_A]);
      expect(res.reusableFromChat).toEqual([HASH_B]);

      // 중복 해시로 createUploadUrl을 부르면 레이트 리밋을 쓰지 않고 CONFLICT를 돌려준다.
      await expect(
        caller.moment.createUploadUrl({ contentType: "image/png", size: 100, fileHash: HASH_A }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
    });

    it("createFromSharedHash는 채팅에 이미 올라간 동일 해시 파일을 0바이트 재업로드 없이 추억에 공유 등록한다", async () => {
      await prisma.message.create({
        data: {
          spaceId,
          senderId: userAId,
          type: "image",
          content: `messages/${spaceId}/shared-1`,
          mediaSize: 2048,
          fileHash: HASH_B,
        },
      });

      const caller = await callerFor(userAId);
      const created = await caller.moment.createFromSharedHash({
        fileHash: HASH_B,
        caption: "채팅에서 공유",
      });
      const stored = await prisma.moment.findUniqueOrThrow({ where: { id: created.id } });
      expect(stored.mediaUrl).toBe(`messages/${spaceId}/shared-1`);
      expect(stored.mediaSize).toBe(2048);
      expect(stored.fileHash).toBe(HASH_B);

      // 같은 해시를 다시 추억에 공유 등록하면 CONFLICT로 막고, 삭제 후에는 다시 올릴 수 있다.
      await expect(caller.moment.createFromSharedHash({ fileHash: HASH_B })).rejects.toMatchObject({
        code: "CONFLICT",
      });

      // 채팅 메시지가 여전히 같은 키를 참조 중이면 R2 삭제를 건너뛰고 추억 행만 지운다.
      const r2Deleted: string[] = [];
      const didDeleteShared = await deleteUploadIfUnreferenced(
        stored.mediaUrl,
        spaceId,
        { momentId: stored.id },
        prisma,
        async (k) => {
          r2Deleted.push(k);
        },
      );
      expect(didDeleteShared).toBe(false);
      expect(r2Deleted).toEqual([]);

      await prisma.moment.delete({ where: { id: stored.id } });
      const readded = await caller.moment.createFromSharedHash({ fileHash: HASH_B });
      expect(readded.id).not.toBe(created.id);
    });

    it("QUOTA_BYPASS_EMAILS에 등록된 계정은 30개·1GB 한도를 넘어도 업로드 URL을 발급받는다", async () => {
      const user = await prisma.user.findUniqueOrThrow({ where: { id: userAId } });
      vi.stubEnv("QUOTA_BYPASS_EMAILS", user.email!);
      await prisma.moment.createMany({
        data: Array.from({ length: 30 }, (_, i) => ({
          spaceId,
          uploaderId: userAId,
          mediaUrl: `moments/${spaceId}/bypass-${i}`,
          mediaSize: 50 * 1024 * 1024,
        })),
      });

      const caller = await callerFor(userAId);
      const { key } = await caller.moment.createUploadUrl({ contentType: "image/png", size: 1024 });
      expect(key).toContain(spaceId);
    });
  });

  describe("시간 근접 위치 추천·동기화(locationSuggestions / applyLocationSuggestions)", () => {
    it("파트너·본인의 시간 근접 위치 사진을 추천하고 비파괴적으로 적용하며 타 스페이스를 차단한다", async () => {
      const partner = await prisma.user.create({
        data: { email: `test-moment-sync-b-${randomUUID()}@example.com`, spaceId },
      });
      const otherSpace = await prisma.space.create({
        data: {
          status: "active",
          inviteCode: randomUUID().slice(0, 6).toUpperCase(),
          inviteCodeExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
      });
      const outsider = await prisma.user.create({
        data: {
          email: `test-moment-sync-out-${randomUUID()}@example.com`,
          spaceId: otherSpace.id,
        },
      });

      try {
        const [
          partnerAnchor,
          myMissingNear,
          myMissingFar,
          myAlreadyLocated,
          myDateless,
          outsiderAnchor,
        ] = await Promise.all([
          prisma.moment.create({
            data: {
              spaceId,
              uploaderId: partner.id,
              mediaUrl: `moments/${spaceId}/anchor.jpg`,
              mediaKind: "image",
              takenAt: new Date("2026-12-14T05:00:00.000Z"),
              lat: 37.5446,
              lng: 127.056,
              placeName: "성수동 카페",
            },
          }),
          prisma.moment.create({
            data: {
              spaceId,
              uploaderId: userAId,
              mediaUrl: `moments/${spaceId}/near.jpg`,
              mediaKind: "image",
              takenAt: new Date("2026-12-14T05:12:00.000Z"),
              lat: null,
              lng: null,
            },
          }),
          prisma.moment.create({
            data: {
              spaceId,
              uploaderId: userAId,
              mediaUrl: `moments/${spaceId}/far.jpg`,
              mediaKind: "image",
              takenAt: new Date("2026-12-14T07:00:00.000Z"), // +120분 (60분 창 밖, 180분 창 안)
              lat: null,
              lng: null,
            },
          }),
          prisma.moment.create({
            data: {
              spaceId,
              uploaderId: userAId,
              mediaUrl: `moments/${spaceId}/located.jpg`,
              mediaKind: "image",
              takenAt: new Date("2026-11-01T05:05:00.000Z"),
              lat: 35.1796,
              lng: 129.0756,
              placeName: "기존 위치",
            },
          }),
          prisma.moment.create({
            data: {
              spaceId,
              uploaderId: userAId,
              mediaUrl: `moments/${spaceId}/dateless.jpg`,
              mediaKind: "image",
              takenAt: null,
              lat: null,
              lng: null,
            },
          }),
          prisma.moment.create({
            data: {
              spaceId: otherSpace.id,
              uploaderId: outsider.id,
              mediaUrl: `moments/${otherSpace.id}/other.jpg`,
              mediaKind: "image",
              takenAt: new Date("2026-12-14T05:00:00.000Z"),
              lat: 40.7128,
              lng: -74.006,
              placeName: "뉴욕",
            },
          }),
        ]);

        const caller = await callerFor(userAId);

        // 기본 60분 창: myMissingNear만 매칭(myMissingFar·myAlreadyLocated·myDateless 제외)
        const res60 = await caller.moment.locationSuggestions({ windowMinutes: 60 });
        expect(res60.hasAnyLocatedMoments).toBe(true);
        expect(res60.suggestions).toHaveLength(1);
        expect(res60.suggestions[0]).toMatchObject({
          momentId: myMissingNear.id,
          anchorId: partnerAnchor.id,
          isFromPartner: true,
          diffMinutes: 12,
          lat: 37.5446,
          lng: 127.056,
          placeName: "성수동 카페",
        });

        // 180분 창: myMissingFar까지 포함
        const res180 = await caller.moment.locationSuggestions({ windowMinutes: 180 });
        expect(res180.suggestions.map((s) => s.momentId)).toEqual([
          myMissingFar.id,
          myMissingNear.id,
        ]);

        // 적용: 정상 대상(myMissingNear)은 적용, 이미 위치가 있는 대상(myAlreadyLocated)과 타 스페이스 기준(outsiderAnchor)은 건너뛴다.
        const applied = await caller.moment.applyLocationSuggestions({
          items: [
            { momentId: myMissingNear.id, anchorId: partnerAnchor.id },
            { momentId: myAlreadyLocated.id, anchorId: partnerAnchor.id },
            { momentId: myMissingFar.id, anchorId: outsiderAnchor.id },
          ],
        });
        expect(applied).toEqual({ applied: 1, skipped: 2 });

        const [updatedNear, unchangedLocated, unchangedFar, unchangedDateless] = await Promise.all([
          prisma.moment.findUniqueOrThrow({ where: { id: myMissingNear.id } }),
          prisma.moment.findUniqueOrThrow({ where: { id: myAlreadyLocated.id } }),
          prisma.moment.findUniqueOrThrow({ where: { id: myMissingFar.id } }),
          prisma.moment.findUniqueOrThrow({ where: { id: myDateless.id } }),
        ]);

        expect(updatedNear.lat).toBe(37.5446);
        expect(updatedNear.lng).toBe(127.056);
        expect(updatedNear.placeName).toBe("성수동 카페");
        expect(unchangedLocated.lat).toBe(35.1796);
        expect(unchangedLocated.placeName).toBe("기존 위치");
        expect(unchangedFar.lat).toBeNull();
        expect(unchangedDateless.lat).toBeNull();
      } finally {
        await prisma.moment.deleteMany({ where: { spaceId: { in: [spaceId, otherSpace.id] } } });
        await prisma.user.deleteMany({ where: { id: { in: [partner.id, outsider.id] } } });
        await prisma.space.delete({ where: { id: otherSpace.id } });
      }
    });

    it("데모 사용자는 위치 추천 일괄 적용을 호출할 수 없다", async () => {
      const demoEmail = `demo-${randomUUID()}@demo.hamkke.local`;
      const demoCaller = createCaller({
        session: {
          user: { id: userAId, spaceId, name: "데모", email: demoEmail, image: null },
          expires: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        },
        baseUrl: "http://localhost:3000",
      });
      await expect(
        demoCaller.moment.applyLocationSuggestions({
          items: [{ momentId: "m1", anchorId: "m2" }],
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
  });

  describe("썸네일 업로드·참조 삭제·백필 API", () => {
    it("createUploadUrl에 thumb를 함께 요청하면 동일 RPC에서 썸네일 업로드 URL을 발급한다", async () => {
      const caller = await callerFor(userAId);
      const res = await caller.moment.createUploadUrl({
        contentType: "image/jpeg",
        size: 1024 * 1024,
        thumb: { contentType: "image/webp", size: 24_000 },
      });

      expect(res.key).toMatch(new RegExp(`^pending/moments/${spaceId}/`));
      expect(res.thumbKey).toMatch(new RegExp(`^pending/moments/${spaceId}/t/`));
      expect(res.thumbUploadUrl).toMatch(/^https:\/\/.*\.r2\.cloudflarestorage\.com\//);
    });

    it("createThumbBackfillUrl은 thumbUrl이 비어 있을 때만 발급하고 이미 있으면 CONFLICT를 돌려준다", async () => {
      const caller = await callerFor(userAId);
      const [missingThumb, hasThumb] = await Promise.all([
        prisma.moment.create({
          data: {
            spaceId,
            uploaderId: userAId,
            mediaUrl: `moments/${spaceId}/legacy.jpg`,
            thumbUrl: null,
          },
        }),
        prisma.moment.create({
          data: {
            spaceId,
            uploaderId: userAId,
            mediaUrl: `moments/${spaceId}/with-thumb.jpg`,
            thumbUrl: `moments/${spaceId}/t/existing-thumb`,
            lat: 37.5665,
            lng: 126.978,
          },
        }),
      ]);

      const issued = await caller.moment.createThumbBackfillUrl({
        id: missingThumb.id,
        contentType: "image/webp",
        size: 18_000,
      });
      expect(issued.thumbKey).toMatch(new RegExp(`^pending/moments/${spaceId}/t/`));
      expect(issued.thumbUploadUrl).toMatch(/^https:\/\//);

      await expect(
        caller.moment.createThumbBackfillUrl({
          id: hasThumb.id,
          contentType: "image/webp",
          size: 18_000,
        }),
      ).rejects.toMatchObject({ code: "CONFLICT" });

      const mapPts = await caller.moment.mapPoints();
      expect(mapPts).toHaveLength(1);
      expect(mapPts[0]?.id).toBe(hasThumb.id);
      expect(mapPts[0]?.thumbUrl).toMatch(/^https:\/\/.*\.r2\.cloudflarestorage\.com\//);
    });

    it("markThumbnailFailed는 thumbUrl이 비어 있는 항목에만 thumbAttemptedAt을 기록한다", async () => {
      const caller = await callerFor(userAId);
      const [missing, existing] = await Promise.all([
        prisma.moment.create({
          data: {
            spaceId,
            uploaderId: userAId,
            mediaUrl: `moments/${spaceId}/fail-1.mov`,
            mediaKind: "video",
          },
        }),
        prisma.moment.create({
          data: {
            spaceId,
            uploaderId: userAId,
            mediaUrl: `moments/${spaceId}/ok-1.jpg`,
            thumbUrl: `moments/${spaceId}/t/ok-1`,
          },
        }),
      ]);

      await caller.moment.markThumbnailFailed({ id: missing.id });
      await caller.moment.markThumbnailFailed({ id: existing.id });

      const [r1, r2] = await Promise.all([
        prisma.moment.findUniqueOrThrow({ where: { id: missing.id } }),
        prisma.moment.findUniqueOrThrow({ where: { id: existing.id } }),
      ]);
      expect(r1.thumbAttemptedAt).not.toBeNull();
      expect(r2.thumbAttemptedAt).toBeNull();
    });

    it("deleteThumbIfUnreferenced는 남은 참조가 0일 때만 썸네일 R2 삭제를 호출한다", async () => {
      const sharedThumbKey = `moments/${spaceId}/t/${randomUUID()}`;
      const [m1, m2] = await Promise.all([
        prisma.moment.create({
          data: {
            spaceId,
            uploaderId: userAId,
            mediaUrl: `moments/${spaceId}/a.jpg`,
            thumbUrl: sharedThumbKey,
          },
        }),
        prisma.moment.create({
          data: {
            spaceId,
            uploaderId: userAId,
            mediaUrl: `moments/${spaceId}/b.jpg`,
            thumbUrl: sharedThumbKey,
          },
        }),
      ]);

      const deleteMock = vi.fn(async () => {});
      expect(
        await deleteThumbIfUnreferenced(sharedThumbKey, spaceId, m1.id, prisma, deleteMock),
      ).toBe(false);
      expect(deleteMock).not.toHaveBeenCalled();

      await prisma.moment.delete({ where: { id: m2.id } });
      expect(
        await deleteThumbIfUnreferenced(sharedThumbKey, spaceId, m1.id, prisma, deleteMock),
      ).toBe(true);
      expect(deleteMock).toHaveBeenCalledWith(sharedThumbKey);
    });
  });

  describe("메타데이터 신고·확인·일괄수정·시간보정·통합 추천(flag/verify/bulk/reviewOverview/suggestionsForOne)", () => {
    it("flagMetadata·verifyMetadata·needsReview/suspect 필터·bulkUpdate·bulkShiftTime이 동작한다", async () => {
      const caller = await callerFor(userAId);
      const [m1, m2, m3] = await Promise.all([
        prisma.moment.create({
          data: {
            spaceId,
            uploaderId: userAId,
            mediaUrl: `moments/${spaceId}/rev-1.jpg`,
            takenAt: new Date("2026-08-10T14:00:00.000Z"),
            lat: 37.5665,
            lng: 126.978,
            placeName: "서울",
          },
        }),
        prisma.moment.create({
          data: {
            spaceId,
            uploaderId: userAId,
            mediaUrl: `moments/${spaceId}/rev-2.jpg`,
            takenAt: new Date("2026-08-10T15:00:00.000Z"),
            lat: null,
            lng: null,
          },
        }),
        prisma.moment.create({
          data: {
            spaceId,
            uploaderId: userAId,
            mediaUrl: `moments/${spaceId}/rev-3.jpg`,
            takenAt: new Date("2026-08-11T05:00:00.000Z"),
            lat: 37.55,
            lng: 126.99,
          },
        }),
      ]);

      // m1을 날짜 오기입으로 신고
      const flagged = await caller.moment.flagMetadata({
        id: m1.id,
        fields: ["takenAt"],
        reason: "9시간 밀림",
      });
      expect(flagged.metaStatus).toBe("suspect");
      expect(flagged.metaFlaggedFields).toEqual(["takenAt"]);

      // needsReview = missingMeta(m2) + suspect(m1) = 2건, suspect = 1건
      const needsReview = await caller.moment.list({ filter: "needsReview" });
      expect(needsReview.missingMetaCount).toBe(1);
      expect(needsReview.suspectMetaCount).toBe(1);
      expect(needsReview.needsReviewCount).toBe(2);
      expect(needsReview.moments.map((m) => m.id).sort()).toEqual([m1.id, m2.id].sort());

      const suspectOnly = await caller.moment.list({ filter: "suspect" });
      expect(suspectOnly.moments.map((m) => m.id)).toEqual([m1.id]);

      // bulkShiftTime으로 m1의 촬영 시각을 -9시간(-540분) 보정 -> verified 승격
      const shifted = await caller.moment.bulkShiftTime({
        ids: [m1.id],
        offsetMinutes: -540,
      });
      expect(shifted.updated).toBe(1);
      const m1AfterShift = await prisma.moment.findUniqueOrThrow({ where: { id: m1.id } });
      expect(m1AfterShift.takenAt?.toISOString()).toBe("2026-08-10T05:00:00.000Z");
      expect(m1AfterShift.metaStatus).toBe("verified");
      expect(m1AfterShift.takenAtSource).toBe("manual");
      expect(m1AfterShift.metaFlaggedFields).toEqual([]);

      // bulkUpdate로 m2의 위치 일괄 지정
      const bulked = await caller.moment.bulkUpdate({
        ids: [m2.id],
        lat: 37.5446,
        lng: 127.056,
        placeName: "성수 카페",
      });
      expect(bulked.updated).toBe(1);
      const m2AfterBulk = await prisma.moment.findUniqueOrThrow({ where: { id: m2.id } });
      expect(m2AfterBulk.lat).toBe(37.5446);
      expect(m2AfterBulk.locationSource).toBe("manual");
      expect(m2AfterBulk.metaStatus).toBe("verified");

      // verifyMetadata로 m3 확인 완료 처리
      const verified = await caller.moment.verifyMetadata({ ids: [m3.id] });
      expect(verified.updated).toBe(1);
      const m3AfterVerify = await prisma.moment.findUniqueOrThrow({ where: { id: m3.id } });
      expect(m3AfterVerify.metaStatus).toBe("verified");
      expect(m3AfterVerify.metaVerifiedAt).not.toBeNull();

      // bulkUpdate({ takenAt: null })로 날짜만 지우면 위치는 유지되고 metaStatus가 normal로 돌아간다
      const cleared = await caller.moment.bulkUpdate({ ids: [m2.id, m3.id], takenAt: null });
      expect(cleared.updated).toBe(2);
      const [m2Cleared, m3Cleared] = await Promise.all([
        prisma.moment.findUniqueOrThrow({ where: { id: m2.id } }),
        prisma.moment.findUniqueOrThrow({ where: { id: m3.id } }),
      ]);
      expect(m2Cleared.takenAt).toBeNull();
      expect(m2Cleared.takenAtSource).toBeNull();
      expect(m2Cleared.lat).toBe(37.5446);
      expect(m2Cleared.placeName).toBe("성수 카페");
      expect(m2Cleared.metaStatus).toBe("normal");
      expect(m2Cleared.metaVerifiedAt).toBeNull();
      expect(m3Cleared.takenAt).toBeNull();
      expect(m3Cleared.lat).toBe(37.55);

      const afterClearList = await caller.moment.list({ filter: "missingMeta" });
      expect(afterClearList.missingMetaCount).toBe(2);

      // bulkFlagMetadata로 여러 건을 한 번에 오기입 신고한다
      const bulkFlagged = await caller.moment.bulkFlagMetadata({
        ids: [m1.id, m3.id],
        fields: ["takenAt"],
      });
      expect(bulkFlagged.updated).toBe(2);
      const afterBulkFlag = await caller.moment.list({ filter: "suspect" });
      expect(afterBulkFlag.suspectMetaCount).toBe(2);
    });

    it("suggestionsForOne은 정상 항목이면 null을 돌려주고, suspect 항목에 대해 allowOverwrite=true일 때만 덮어쓴다", async () => {
      const caller = await callerFor(userAId);
      const [validAnchor, suspectTarget] = await Promise.all([
        prisma.moment.create({
          data: {
            spaceId,
            uploaderId: userAId,
            mediaUrl: `moments/${spaceId}/anchor-valid.jpg`,
            takenAt: new Date("2026-09-01T05:00:00.000Z"),
            lat: 37.5446,
            lng: 127.056,
            placeName: "성수동",
          },
        }),
        prisma.moment.create({
          data: {
            spaceId,
            uploaderId: userAId,
            mediaUrl: `moments/${spaceId}/target-suspect.jpg`,
            takenAt: new Date("2026-09-01T05:10:00.000Z"),
            lat: 35.1796, // 잘못된 부산 좌표로 신고됨
            lng: 129.0756,
            placeName: "잘못된 부산",
            metaStatus: "suspect",
            metaFlaggedFields: ["location"],
          },
        }),
      ]);

      // 정상 항목은 즉시 null 반환
      const validOne = await caller.moment.suggestionsForOne({ momentId: validAnchor.id });
      expect(validOne.suggestion).toBeNull();

      // suspect 항목은 성수동 위치 덮어쓰기 추천을 반환
      const suspectOne = await caller.moment.suggestionsForOne({ momentId: suspectTarget.id });
      expect(suspectOne.suggestion).toMatchObject({
        momentId: suspectTarget.id,
        anchorId: validAnchor.id,
        isOverwrite: true,
        suggestedPlaceName: "성수동",
      });

      // reviewOverview에도 동일 추천이 포함된다
      const overview = await caller.moment.reviewOverview({ windowMinutes: 60 });
      expect(overview.suggestions.some((s) => s.momentId === suspectTarget.id)).toBe(true);

      // allowOverwrite=false(기본)이면 기존 좌표가 있는 suspect 항목을 덮어쓰지 않는다.
      const dryApply = await caller.moment.applyMetadataSuggestions({
        items: [
          {
            momentId: suspectTarget.id,
            anchorId: validAnchor.id,
            suggestedLat: validAnchor.lat,
            suggestedLng: validAnchor.lng,
            suggestedPlaceName: validAnchor.placeName,
          },
        ],
      });
      expect(dryApply).toEqual({ applied: 0, skipped: 1 });

      // allowOverwrite=true면 suspect 항목을 덮어쓰고 verified로 승격한다.
      const realApply = await caller.moment.applyMetadataSuggestions({
        items: [
          {
            momentId: suspectTarget.id,
            anchorId: validAnchor.id,
            suggestedLat: validAnchor.lat,
            suggestedLng: validAnchor.lng,
            suggestedPlaceName: validAnchor.placeName,
            allowOverwrite: true,
          },
        ],
      });
      expect(realApply).toEqual({ applied: 1, skipped: 0 });

      const updatedTarget = await prisma.moment.findUniqueOrThrow({
        where: { id: suspectTarget.id },
      });
      expect(updatedTarget.lat).toBe(37.5446);
      expect(updatedTarget.placeName).toBe("성수동");
      expect(updatedTarget.locationSource).toBe("synced");
      expect(updatedTarget.metaStatus).toBe("verified");
      expect(updatedTarget.metaFlaggedFields).toEqual([]);
    });

    it("reviewOverview는 이상치 항목에 편집 가능한 moment 페이로드를 포함하고 list는 anomalyCount/totalAttentionCount를 반환한다", async () => {
      const caller = await callerFor(userAId);
      const anomalyMoment = await prisma.moment.create({
        data: {
          spaceId,
          uploaderId: userAId,
          mediaUrl: `moments/${spaceId}/anom-normal.jpg`,
          caption: "시차 이상치 테스트",
          takenAt: new Date("2099-01-01T00:00:00.000Z"),
          lat: 37.5665,
          lng: 126.978,
          placeName: "서울",
          metaStatus: "normal",
        },
      });

      const listRes = await caller.moment.list({ filter: "all" });
      expect(listRes.missingMetaCount).toBe(0);
      expect(listRes.suspectMetaCount).toBe(0);
      expect(listRes.anomalyCount).toBeGreaterThanOrEqual(1);
      expect(listRes.quickCheckCount).toBeGreaterThanOrEqual(1);
      expect(listRes.totalAttentionCount).toBeGreaterThanOrEqual(1);

      const overview = await caller.moment.reviewOverview({ windowMinutes: 60 });
      const hit = overview.anomalies.find((a) => a.momentId === anomalyMoment.id);
      expect(hit).toBeDefined();
      expect(hit?.moment).toMatchObject({
        id: anomalyMoment.id,
        caption: "시차 이상치 테스트",
        metaStatus: "normal",
        uploaderId: userAId,
        lat: 37.5665,
        lng: 126.978,
        placeName: "서울",
      });
      expect(hit?.moment.mediaUrl).toMatch(/^https:\/\/.*\.r2\.cloudflarestorage\.com\//);
    });

    it("onThisDay는 이전 연도의 같은 월·일 추억만 모아 최신 커버 1장만 서명해 반환한다", async () => {
      const caller = await callerFor(userAId);
      expect(await caller.moment.onThisDay()).toBeNull();

      const now = new Date();
      const kstParts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Seoul",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      })
        .format(now)
        .split("-")
        .map(Number);
      const [y, m, d] = [kstParts[0]!, kstParts[1]!, kstParts[2]!];
      const oneYearAgo = new Date(Date.UTC(y - 1, m - 1, d, 3, 0, 0));
      const twoYearsAgo = new Date(Date.UTC(y - 2, m - 1, d, 3, 0, 0));

      const [m1, m2] = await Promise.all([
        prisma.moment.create({
          data: {
            spaceId,
            uploaderId: userAId,
            mediaUrl: `moments/${spaceId}/otd-2y.jpg`,
            takenAt: twoYearsAgo,
          },
        }),
        prisma.moment.create({
          data: {
            spaceId,
            uploaderId: userAId,
            mediaUrl: `moments/${spaceId}/otd-1y.jpg`,
            thumbUrl: `moments/${spaceId}/t/otd-1y.webp`,
            takenAt: oneYearAgo,
          },
        }),
        // 올해 같은 날은 제외되어야 한다.
        prisma.moment.create({
          data: {
            spaceId,
            uploaderId: userAId,
            mediaUrl: `moments/${spaceId}/otd-today.jpg`,
            takenAt: now,
          },
        }),
      ]);
      expect(m1.id).toBeTruthy();

      const res = await caller.moment.onThisDay();
      expect(res).toMatchObject({
        count: 2,
        yearsAgo: 1,
        latestMomentId: m2.id,
      });
      expect(res?.thumbUrl).toMatch(/^https:\/\/.*\.r2\.cloudflarestorage\.com\//);
    });
  });
});
