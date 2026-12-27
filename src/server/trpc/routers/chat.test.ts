// 로컬/원격 실제 DB + Supabase 프로젝트가 필요하다(send가 실제로 브로드캐스트도
// 호출한다). Realtime 수신 자체는 src/lib/supabase/realtime.test.ts에서 이미
// 검증했으므로 여기서는 send가 에러 없이 끝나는지와 DB/조회 로직만 확인한다.
import { randomUUID } from "node:crypto";
import { DeleteObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasR2 } from "@/test/services";
import { prisma } from "@/lib/prisma";
import { REQUEST_LIMITS } from "@/server/request-limits";
import { reclaimStorageIfNeeded, storageUsage } from "@/server/storage-quota";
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

// 실제 R2 왕복(업로드·HeadObject)이 여러 번이라 기본 5초로는 빠듯하다.
describe("chat 라우터 (통합)", { timeout: 30_000 }, () => {
  let userAId: string;
  let userBId: string;
  let spaceId: string;

  beforeEach(async () => {
    const [a, b] = await Promise.all([
      prisma.user.create({ data: { email: `test-chat-a-${randomUUID()}@example.com` } }),
      prisma.user.create({ data: { email: `test-chat-b-${randomUUID()}@example.com` } }),
    ]);
    userAId = a.id;
    userBId = b.id;

    const space = await prisma.space.create({
      data: {
        status: "active",
        inviteCode: randomUUID().slice(0, 6).toUpperCase(),
        inviteCodeExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    });
    spaceId = space.id;
    await prisma.user.updateMany({ where: { id: { in: [userAId, userBId] } }, data: { spaceId } });
  });

  afterEach(async () => {
    await prisma.rateLimitHit.deleteMany({ where: { subject: { in: [userAId, userBId] } } });
    await prisma.moment.deleteMany({ where: { spaceId } });
    await prisma.message.deleteMany({ where: { spaceId } });
    await prisma.user.deleteMany({ where: { id: { in: [userAId, userBId] } } });
    await prisma.space.delete({ where: { id: spaceId } });
  });

  it("스페이스 멤버가 아니면 보낼 수 없다(spaceProcedure)", async () => {
    const outsider = await prisma.user.create({
      data: { email: `test-chat-c-${randomUUID()}@example.com` },
    });
    try {
      const caller = await callerFor(outsider.id);
      await expect(caller.chat.send({ content: "안녕" })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    } finally {
      await prisma.user.delete({ where: { id: outsider.id } });
    }
  });

  it("보낸 메시지를 상대가 조회할 수 있고, 시간순으로 정렬된다", async () => {
    const callerA = await callerFor(userAId);
    const callerB = await callerFor(userBId);

    const first = await callerA.chat.send({ content: "안녕!" });
    const second = await callerB.chat.send({ content: "안녕하세요" });

    expect(first.senderId).toBe(userAId);
    expect(first.type).toBe("text");

    const { messages, nextCursor } = await callerA.chat.list({});
    expect(messages.map((m) => m.id)).toEqual([first.id, second.id]);
    expect(nextCursor).toBeUndefined();
  });

  it("cursor 페이지네이션이 동작한다", async () => {
    const caller = await callerFor(userAId);
    for (let i = 0; i < 5; i++) {
      await caller.chat.send({ content: `메시지 ${i}` });
    }

    const page1 = await caller.chat.list({ limit: 2 });
    expect(page1.messages).toHaveLength(2);
    expect(page1.nextCursor).toBeDefined();

    const page2 = await caller.chat.list({ limit: 2, cursor: page1.nextCursor });
    expect(page2.messages).toHaveLength(2);
    expect(page2.messages[0].id).not.toBe(page1.messages[0].id);
  });

  // cursor로 pop()한(=아직 안 보여준 다음 페이지 첫 항목) id를 그대로 쓰면
  // skip:1이 그 항목 자체를 건너뛰어버려 페이지마다 1개씩 유실된다 -
  // 실제로 이 버그가 있었어서(2026-09-26 수정) 전체 페이지를 순회해
  // 원본 집합과 정확히 일치하는지까지 확인한다.
  it("여러 페이지를 끝까지 순회하면 메시지가 하나도 유실되지 않는다", async () => {
    const caller = await callerFor(userAId);
    const sent = [];
    for (let i = 0; i < 5; i++) {
      sent.push(await caller.chat.send({ content: `메시지 ${i}` }));
    }

    const collected: string[] = [];
    let cursor: string | undefined;
    for (let guard = 0; guard < 10; guard++) {
      const page = await caller.chat.list({ limit: 2, cursor });
      collected.push(...page.messages.map((m) => m.id));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }

    expect(new Set(collected)).toEqual(new Set(sent.map((m) => m.id)));
    expect(collected).toHaveLength(5);
  });

  it("markRead는 상대가 보낸 미읽음 메시지만 읽음 처리한다", async () => {
    const callerA = await callerFor(userAId);
    const callerB = await callerFor(userBId);

    const fromA = await callerA.chat.send({ content: "A가 보냄" });
    const fromB = await callerB.chat.send({ content: "B가 보냄" });

    await callerA.chat.markRead();

    const { messages } = await callerA.chat.list({});
    const updatedFromA = messages.find((m) => m.id === fromA.id)!;
    const updatedFromB = messages.find((m) => m.id === fromB.id)!;

    // A가 markRead를 호출했으므로 "B가 보낸" 메시지만 읽음 처리된다.
    expect(updatedFromA.readAt).toBeNull();
    expect(updatedFromB.readAt).not.toBeNull();
  });

  it("unreadCount는 상대가 보낸 미읽음 메시지만 세고, markRead 후 0이 된다", async () => {
    await prisma.message.createMany({
      data: [
        { spaceId, senderId: userBId, content: "하나" },
        { spaceId, senderId: userBId, content: "둘" },
        { spaceId, senderId: userBId, content: "읽음", readAt: new Date() },
        { spaceId, senderId: userAId, content: "내가 보낸 것" },
      ],
    });

    const callerA = await callerFor(userAId);
    expect(await callerA.chat.unreadCount()).toBe(2);
    expect(await (await callerFor(userBId)).chat.unreadCount()).toBe(1);

    await callerA.chat.markRead();
    expect(await callerA.chat.unreadCount()).toBe(0);
  });

  it.skipIf(!hasR2)(
    "이미지 업로드 URL로 실제 R2에 업로드하고, sendImage/list가 접근 가능한 signed URL을 돌려준다",
    async () => {
      const caller = await callerFor(userAId);

      const fakeImageBytes = new Uint8Array([1, 2, 3, 4]);
      const { uploadUrl, key } = await caller.chat.createImageUploadUrl({
        contentType: "image/png",
        size: fakeImageBytes.length,
      });

      const uploadRes = await fetch(uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": "image/png" },
        body: fakeImageBytes,
      });
      expect(uploadRes.ok).toBe(true);

      const message = await caller.chat.sendImage({ key });
      expect(message.type).toBe("image");
      // content가 R2 키가 아니라 실제로 열리는 signed URL로 바뀌어 있어야 한다.
      expect(message.content).toMatch(/^https:\/\/.*\.r2\.cloudflarestorage\.com\//);

      const downloadRes = await fetch(message.content);
      expect(downloadRes.ok).toBe(true);
      expect(new Uint8Array(await downloadRes.arrayBuffer())).toEqual(fakeImageBytes);

      const { messages } = await caller.chat.list({});
      const listed = messages.find((m) => m.id === message.id)!;
      expect(listed.content).toMatch(/^https:\/\/.*\.r2\.cloudflarestorage\.com\//);

      await deleteR2Object(key);
    },
  );

  it.skipIf(!hasR2)(
    "음성 업로드 URL로 실제 R2에 업로드하고, sendVoice/list가 접근 가능한 signed URL을 돌려준다",
    async () => {
      const caller = await callerFor(userAId);

      const fakeAudioBytes = new Uint8Array([9, 8, 7, 6, 5]);
      const { uploadUrl, key } = await caller.chat.createVoiceUploadUrl({
        contentType: "audio/webm",
        size: fakeAudioBytes.length,
      });

      const uploadRes = await fetch(uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": "audio/webm" },
        body: fakeAudioBytes,
      });
      expect(uploadRes.ok).toBe(true);

      const message = await caller.chat.sendVoice({ key });
      expect(message.type).toBe("voice");
      expect(message.content).toMatch(/^https:\/\/.*\.r2\.cloudflarestorage\.com\//);

      const downloadRes = await fetch(message.content);
      expect(downloadRes.ok).toBe(true);
      expect(new Uint8Array(await downloadRes.arrayBuffer())).toEqual(fakeAudioBytes);

      await deleteR2Object(key);
    },
  );

  it.skipIf(!hasR2)(
    "영상 업로드 URL로 실제 R2에 업로드하고, sendVideo/list가 접근 가능한 signed URL을 돌려준다",
    async () => {
      const caller = await callerFor(userAId);

      const fakeVideoBytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);
      const { uploadUrl, key } = await caller.chat.createVideoUploadUrl({
        contentType: "video/mp4",
        size: fakeVideoBytes.length,
      });
      const uploadRes = await fetch(uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": "video/mp4" },
        body: fakeVideoBytes,
      });
      expect(uploadRes.ok).toBe(true);

      const message = await caller.chat.sendVideo({ key });
      expect(message.type).toBe("video");
      expect(message.content).toMatch(/^https:\/\/.*\.r2\.cloudflarestorage\.com\//);
      const downloadRes = await fetch(message.content);
      expect(new Uint8Array(await downloadRes.arrayBuffer())).toEqual(fakeVideoBytes);

      const { messages } = await caller.chat.list({});
      expect(messages.find((m) => m.id === message.id)?.type).toBe("video");

      await deleteR2Object(key);
    },
  );

  it.skipIf(!hasR2)(
    "영상으로 올린 파일을 사진 메시지로 등록할 수 없다(실제 형식으로 종류를 본다)",
    async () => {
      const caller = await callerFor(userAId);
      const bytes = new Uint8Array([1, 2, 3]);
      const { uploadUrl, key } = await caller.chat.createVideoUploadUrl({
        contentType: "video/mp4",
        size: bytes.length,
      });
      await fetch(uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": "video/mp4" },
        body: bytes,
      });

      await expect(caller.chat.sendImage({ key })).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(await prisma.message.count({ where: { spaceId } })).toBe(0);

      await deleteR2Object(key);
    },
  );

  it("크기 상한을 넘는 업로드 주소는 발급하지 않는다", async () => {
    const caller = await callerFor(userAId);
    await expect(
      caller.chat.createImageUploadUrl({ contentType: "image/png", size: 10 * 1024 * 1024 + 1 }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller.chat.createVoiceUploadUrl({ contentType: "audio/webm", size: 5 * 1024 * 1024 + 1 }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller.chat.createVideoUploadUrl({ contentType: "video/mp4", size: 100 * 1024 * 1024 + 1 }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it.skipIf(!hasR2)("신고한 크기보다 큰 파일을 올리면 R2가 거절한다", async () => {
    const caller = await callerFor(userAId);
    const { uploadUrl, key } = await caller.chat.createImageUploadUrl({
      contentType: "image/png",
      size: 4,
    });

    const res = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": "image/png" },
      body: new Uint8Array(4096),
    });
    expect(res.status).toBe(403);

    await deleteR2Object(key);
  });

  it.skipIf(!hasR2)(
    "다른 스페이스의 파일이나 올리지 않은 파일로는 메시지를 만들 수 없다",
    async () => {
      const caller = await callerFor(userAId);

      // 올리지 않은 키(업로드 주소만 받음)
      const { key: notUploaded } = await caller.chat.createImageUploadUrl({
        contentType: "image/png",
        size: 1,
      });
      await expect(caller.chat.sendImage({ key: notUploaded })).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });

      // 남의 스페이스 경로
      await expect(
        caller.chat.sendImage({ key: `messages/other-space/${randomUUID()}` }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });

      expect(await prisma.message.count({ where: { spaceId } })).toBe(0);
    },
  );

  it.skipIf(!hasR2)("같은 임시 키로 동시에 여러 번 보내도 메시지는 하나만 생긴다", async () => {
    const caller = await callerFor(userAId);
    const bytes = new Uint8Array([1]);
    const { uploadUrl, key } = await caller.chat.createImageUploadUrl({
      contentType: "image/png",
      size: bytes.length,
    });
    await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": "image/png" },
      body: bytes,
    });

    const results = await Promise.allSettled([1, 2, 3].map(() => caller.chat.sendImage({ key })));

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await prisma.message.count({ where: { spaceId } })).toBe(1);
    await deleteR2Object(key);
  });

  it.skipIf(!hasR2)("서명에 묶이지 않은 Content-Type을 바꿔 올린 파일은 거절한다", async () => {
    const caller = await callerFor(userAId);
    const { uploadUrl, key } = await caller.chat.createImageUploadUrl({
      contentType: "image/png",
      size: 4,
    });
    const res = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": "text/html" },
      body: new Uint8Array(4),
    });
    // R2가 받든 거절하든, 받았다면 등록 단계에서 막혀야 한다.
    if (res.ok) {
      await expect(caller.chat.sendImage({ key })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    await deleteR2Object(key);
  });

  describe("스페이스 저장 용량 상한", () => {
    const GB = 1024 * 1024 * 1024;

    // 사진 행으로 용량만 채운다(실제 파일 없이) - 무료 상한 1GB에서 2바이트 모자라게.
    async function fillStorage(bytes: number) {
      await prisma.moment.create({
        data: {
          spaceId,
          uploaderId: userAId,
          mediaUrl: `moments/${spaceId}/fill`,
          mediaSize: bytes,
        },
      });
    }

    // 아래 안내 문구 테스트는 유료 플랜을 파는 상태가 기준이다(닫힌 상태는 따로 본다).
    beforeEach(() => {
      vi.stubEnv("PREMIUM_OPEN", "1");
    });

    afterEach(async () => {
      vi.unstubAllEnvs();
      await prisma.moment.deleteMany({ where: { spaceId } });
      await prisma.subscription.deleteMany({ where: { spaceId } });
    });

    it.skipIf(!hasR2)("등록하면 실제 파일 크기가 기록된다", async () => {
      const caller = await callerFor(userAId);
      const bytes = new Uint8Array(7);
      const { uploadUrl, key } = await caller.chat.createImageUploadUrl({
        contentType: "image/png",
        size: bytes.length,
      });
      await fetch(uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": "image/png" },
        body: bytes,
      });
      const message = await caller.chat.sendImage({ key });
      expect(
        (await prisma.message.findUniqueOrThrow({ where: { id: message.id } })).mediaSize,
      ).toBe(7);
      await deleteR2Object(key);
    });

    it("무료 상한을 넘기는 업로드 주소는 발급하지 않는다", async () => {
      await fillStorage(GB - 2);
      const caller = await callerFor(userAId);
      await expect(
        caller.chat.createImageUploadUrl({ contentType: "image/png", size: 4 }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        caller.moment.createUploadUrl({ contentType: "image/png", size: 4 }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it.skipIf(!hasR2)("주소를 미리 받아 두어도 등록 시점에 상한을 넘기면 거부한다", async () => {
      const caller = await callerFor(userAId);
      const { uploadUrl, key } = await caller.chat.createVoiceUploadUrl({
        contentType: "audio/webm",
        size: 4,
      });
      await fetch(uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": "audio/webm" },
        body: new Uint8Array(4),
      });
      await fillStorage(GB - 2);

      await expect(caller.chat.sendVoice({ key })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await deleteR2Object(key);
    });

    // 안내는 실제로 할 수 있는 일만 말한다. 대화로 주고받은 사진·음성은 지울 수 없으니,
    // 지울 사진이 없는데 "사진을 지우라"고 하면 따를 수 없는 안내가 된다.
    // mediaSize는 32비트 정수라(파일 하나는 10MB 이하) 1GB씩 나눠 채운다.
    async function fillWithChat(bytes: number) {
      const rows: number[] = [];
      for (let left = bytes; left > 0; left -= GB) rows.push(Math.min(GB, left));
      await prisma.message.createMany({
        data: rows.map((mediaSize, i) => ({
          spaceId,
          senderId: userAId,
          type: "image" as const,
          content: `messages/${spaceId}/fill-${i}`,
          mediaSize,
        })),
      });
    }
    async function premium() {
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
    }
    const refusal = async () => {
      const caller = await callerFor(userAId);
      const err = await caller.chat
        .createImageUploadUrl({ contentType: "image/png", size: 4 })
        .catch((e: Error) => e);
      return (err as Error).message;
    };

    it("대화 첨부로만 찬 무료 스페이스에는 사진을 지우라고 하지 않는다", async () => {
      await fillWithChat(GB - 2);
      const message = await refusal();
      expect(message).not.toMatch(/사진을 지/);
      expect(message).toContain("프리미엄");
      await prisma.message.deleteMany({ where: { spaceId } });
    });

    it("사진이 있으면 사진을 지우는 길을 함께 안내한다", async () => {
      await fillWithChat(GB - 10);
      await fillStorage(8);
      expect(await refusal()).toMatch(/사진을 지/);
      await prisma.message.deleteMany({ where: { spaceId } });
    });

    it("유료 플랜이 닫혀 있으면 프리미엄으로 늘리라고 하지 않고, 지울 수 있는 길만 안내한다", async () => {
      vi.stubEnv("PREMIUM_OPEN", "");
      await fillWithChat(GB - 2);
      const chatOnly = await refusal();
      expect(chatOnly).not.toContain("프리미엄으로");
      expect(chatOnly).toContain("곧 열려요");

      await fillStorage(1);
      expect(await refusal()).toMatch(/사진·영상을 지우면/);
      await prisma.message.deleteMany({ where: { spaceId } });
    });

    it("대화 첨부로 찬 프리미엄에는 할 수 없는 일을 시키지 않는다", async () => {
      await premium();
      await fillWithChat(20 * GB);
      const message = await refusal();
      expect(message).not.toMatch(/사진을 지/);
      expect(message).not.toContain("프리미엄으로");
      await prisma.message.deleteMany({ where: { spaceId } });
    });

    it("프리미엄은 무료 상한을 넘어도 올릴 수 있다", async () => {
      await fillStorage(GB - 2);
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
      const { key } = await caller.chat.createImageUploadUrl({ contentType: "image/png", size: 4 });
      expect(key).toContain(spaceId);
    });
  });

  describe("요청 횟수 제한", () => {
    async function seedHits(bucket: string, subject: string, count: number) {
      await prisma.rateLimitHit.createMany({
        data: Array.from({ length: count }, () => ({ bucket, subject })),
      });
    }

    it("1분에 60개를 넘게 보내면 남은 시간을 알려주며 막고, 상대는 막지 않는다", async () => {
      await seedHits("chat.send", userAId, 60);
      const blocked = (await callerFor(userAId)).chat.send({ content: "61번째" });
      await expect(blocked).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
      await expect(blocked).rejects.toThrow(/초 뒤/);
      expect(await prisma.message.count({ where: { spaceId } })).toBe(0);

      await expect((await callerFor(userBId)).chat.send({ content: "안녕" })).resolves.toBeTruthy();
    });

    it("업로드 주소는 대화·사진을 합쳐 10분 상한까지만 발급한다", async () => {
      await seedHits("upload.url", userAId, REQUEST_LIMITS.uploadUrl[0].max);
      const caller = await callerFor(userAId);
      await expect(
        caller.chat.createImageUploadUrl({ contentType: "image/png", size: 1 }),
      ).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
      await expect(
        caller.chat.createVoiceUploadUrl({ contentType: "audio/webm", size: 1 }),
      ).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
      await expect(
        caller.moment.createUploadUrl({ contentType: "image/png", size: 1 }),
      ).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    });

    it("업로드 주소를 발급할 때마다 한 번으로 센다", async () => {
      const caller = await callerFor(userAId);
      await caller.chat.createImageUploadUrl({ contentType: "image/png", size: 1 });
      await caller.moment.createUploadUrl({ contentType: "image/png", size: 1 });
      expect(
        await prisma.rateLimitHit.count({ where: { bucket: "upload.url", subject: userAId } }),
      ).toBe(2);
    });
  });

  describe("메시지 삭제 · 0바이트 공유 전송 · 2단계 자동 정리(추억 보호)", () => {
    const GB = 1024 * 1024 * 1024;
    const HASH_SHARED = "c".repeat(64);
    const HASH_OTHER = "d".repeat(64);

    afterEach(async () => {
      await prisma.space.update({
        where: { id: spaceId },
        data: { autoPruneChatMedia: false },
      });
      await prisma.message.deleteMany({ where: { spaceId } });
      await prisma.moment.deleteMany({ where: { spaceId } });
    });

    it("본인 텍스트 메시지는 삭제할 수 있고, 상대 메시지는 삭제되지 않는다", async () => {
      const callerA = await callerFor(userAId);
      const callerB = await callerFor(userBId);
      const msgA = await callerA.chat.send({ content: "지울 메시지" });

      // 상대(B)는 A의 메시지를 삭제할 수 없다.
      const denied = await callerB.chat.delete({ id: msgA.id });
      expect(denied).toEqual({ ok: true, deleted: false });
      expect(await prisma.message.count({ where: { id: msgA.id } })).toBe(1);

      // 본인(A)은 삭제할 수 있다.
      const ok = await callerA.chat.delete({ id: msgA.id });
      expect(ok).toEqual({ ok: true, deleted: true });
      expect(await prisma.message.count({ where: { id: msgA.id } })).toBe(0);
    });

    it("sendSharedMedia는 추억에 있는 동일 SHA-256 파일을 추가 용량 없이 채팅으로 공유한다", async () => {
      await prisma.moment.create({
        data: {
          spaceId,
          uploaderId: userAId,
          mediaUrl: `moments/${spaceId}/origin-1`,
          mediaKind: "image",
          mediaSize: 5000,
          fileHash: HASH_SHARED,
        },
      });

      const caller = await callerFor(userAId);
      const dup = await caller.chat.checkDuplicates({ hashes: [HASH_SHARED, HASH_OTHER] });
      expect(dup).toEqual({ inChat: [], inMoments: [HASH_SHARED] });

      const sent = await caller.chat.sendSharedMedia({ type: "image", fileHash: HASH_SHARED });
      const stored = await prisma.message.findUniqueOrThrow({ where: { id: sent.id } });
      expect(stored.content).toBe(`moments/${spaceId}/origin-1`);
      expect(stored.fileHash).toBe(HASH_SHARED);
      // 공유 키는 중복 집계하지 않으므로 총 사용량은 5000 그대로다.
      expect(await storageUsage(spaceId)).toEqual({ total: 5000, photos: 5000, chatOnly: 0 });

      // 추억이 참조 중인 상태에서 채팅 메시지를 지워도 추억 행과 R2는 안전하다.
      const del = await caller.chat.delete({ id: sent.id });
      expect(del).toEqual({ ok: true, deleted: true });
      expect(await prisma.moment.count({ where: { spaceId } })).toBe(1);
    });

    it("autoPruneChatMedia가 켜져 있으면 1단계 무손실 추억 대체 -> 2단계 오래된 채팅 미디어 FIFO 순으로 정리하며 추억과 텍스트는 절대 건드리지 않는다", async () => {
      await prisma.space.update({
        where: { id: spaceId },
        data: { autoPruneChatMedia: true },
      });

      // 추억 600MB (HASH_SHARED 포함)
      await prisma.moment.create({
        data: {
          spaceId,
          uploaderId: userAId,
          mediaUrl: `moments/${spaceId}/keep-moment`,
          mediaKind: "image",
          mediaSize: 600 * 1024 * 1024,
          fileHash: HASH_SHARED,
        },
      });
      // 텍스트 메시지(절대 삭제되면 안 됨)
      const textMsg = await prisma.message.create({
        data: {
          spaceId,
          senderId: userAId,
          type: "text",
          content: "소중한 텍스트",
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
        },
      });
      // 채팅 중복 미디어 200MB (HASH_SHARED -> 1단계에서 무손실 대체 대상)
      const dupChatMsg = await prisma.message.create({
        data: {
          spaceId,
          senderId: userAId,
          type: "image",
          content: `messages/${spaceId}/dup-copy`,
          mediaSize: 200 * 1024 * 1024,
          fileHash: HASH_SHARED,
          createdAt: new Date("2026-02-01T00:00:00.000Z"),
        },
      });
      // 오래된 채팅 전용 미디어 150MB (2단계 FIFO 1순위)
      const oldChatMsg = await prisma.message.create({
        data: {
          spaceId,
          senderId: userAId,
          type: "image",
          content: `messages/${spaceId}/old-chat`,
          mediaSize: 150 * 1024 * 1024,
          createdAt: new Date("2026-01-15T00:00:00.000Z"),
        },
      });
      // 최신 채팅 전용 미디어 100MB (유지되어야 함)
      const newChatMsg = await prisma.message.create({
        data: {
          spaceId,
          senderId: userAId,
          type: "image",
          content: `messages/${spaceId}/new-chat`,
          mediaSize: 100 * 1024 * 1024,
          createdAt: new Date("2026-03-01T00:00:00.000Z"),
        },
      });

      // 총 1050MB 상태에서 250MB 신규 업로드를 위해 276MB 회수가 필요:
      // 1단계에서 dup-copy(200MB) 무손실 대체 + 2단계에서 old-chat(150MB) FIFO 삭제 -> 350MB 회수!
      const deletedR2Keys: string[] = [];
      const res = await reclaimStorageIfNeeded(
        spaceId,
        250 * 1024 * 1024,
        "ko",
        prisma,
        async (keys) => {
          deletedR2Keys.push(...keys);
          return keys.length;
        },
      );

      expect(res.dedupedCount).toBe(1);
      expect(res.prunedMessageIds).toEqual([oldChatMsg.id]);
      expect(deletedR2Keys).toEqual([
        `messages/${spaceId}/dup-copy`,
        `messages/${spaceId}/old-chat`,
      ]);

      // dupChatMsg는 삭제되지 않고 추억 키로 무손실 대체됐다!
      const updatedDup = await prisma.message.findUniqueOrThrow({ where: { id: dupChatMsg.id } });
      expect(updatedDup.content).toBe(`moments/${spaceId}/keep-moment`);
      // 텍스트, 최신 채팅 미디어, 추억은 모두 그대로 보존!
      expect(await prisma.message.findUnique({ where: { id: textMsg.id } })).not.toBeNull();
      expect(await prisma.message.findUnique({ where: { id: newChatMsg.id } })).not.toBeNull();
      expect(await prisma.moment.count({ where: { spaceId } })).toBe(1);
      // 총 용량은 600MB(추억+공유채팅) + 100MB(최신채팅) = 700MB로 줄었다.
      expect((await storageUsage(spaceId)).total).toBe(700 * 1024 * 1024);

      // 추억만으로 이미 한도를 초과하는 요청(600MB + 500MB > 1GB)은 채팅을 지우지 않고 즉시 거부!
      const beforeReject = await prisma.message.count({ where: { spaceId } });
      await expect(
        reclaimStorageIfNeeded(spaceId, GB - 500 * 1024 * 1024, "ko", prisma, async () => 0),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await prisma.message.count({ where: { spaceId } })).toBe(beforeReject);
    });
  });

  describe("리액션·답장·추억 승격(toggleReaction / replyToId / promoteToMoment)", () => {
    it("toggleReaction은 추가·교체·제거를 수행하고 타 스페이스 메시지는 NOT_FOUND로 거부한다", async () => {
      const callerA = await callerFor(userAId);
      const callerB = await callerFor(userBId);
      const msg = await callerA.chat.send({ content: "오늘 밤 전화할까?" });

      const r1 = await callerA.chat.toggleReaction({ messageId: msg.id, emoji: "❤️" });
      expect(r1.reactions).toEqual([{ userId: userAId, emoji: "❤️" }]);

      // 같은 사용자가 다른 이모지로 교체하면 1개만 유지된다.
      const r2 = await callerA.chat.toggleReaction({ messageId: msg.id, emoji: "🥹" });
      expect(r2.reactions).toEqual([{ userId: userAId, emoji: "🥹" }]);

      // 파트너도 리액션을 추가한다.
      const r3 = await callerB.chat.toggleReaction({ messageId: msg.id, emoji: "❤️" });
      expect(r3.reactions).toEqual([
        { userId: userAId, emoji: "🥹" },
        { userId: userBId, emoji: "❤️" },
      ]);

      // 같은 이모지를 다시 누르면 제거된다.
      const r4 = await callerA.chat.toggleReaction({ messageId: msg.id, emoji: "🥹" });
      expect(r4.reactions).toEqual([{ userId: userBId, emoji: "❤️" }]);

      // 다른 스페이스에서는 NOT_FOUND
      const otherSpace = await prisma.space.create({
        data: {
          inviteCode: randomUUID().slice(0, 6),
          inviteCodeExpiresAt: new Date(Date.now() + 3_600_000),
          status: "active",
        },
      });
      const outsider = await prisma.user.create({
        data: { email: `out-${randomUUID()}@example.com`, spaceId: otherSpace.id },
      });
      try {
        const outsiderCaller = await callerFor(outsider.id);
        await expect(
          outsiderCaller.chat.toggleReaction({ messageId: msg.id, emoji: "❤️" }),
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
      } finally {
        await prisma.user.delete({ where: { id: outsider.id } });
        await prisma.space.delete({ where: { id: otherSpace.id } });
      }
    });

    it("send는 replyToId를 검증해 답장 미리보기를 반환하고 타 스페이스·미디어 키 노출을 막는다", async () => {
      const callerA = await callerFor(userAId);
      const callerB = await callerFor(userBId);

      const textMsg = await callerA.chat.send({ content: "첫 번째 메시지" });
      const replyText = await callerB.chat.send({
        content: "답장이야!",
        replyToId: textMsg.id,
      });
      expect(replyText.replyTo).toEqual({
        id: textMsg.id,
        senderId: userAId,
        type: "text",
        previewText: "첫 번째 메시지",
        previewThumbUrl: null,
      });

      const voiceMsg = await prisma.message.create({
        data: {
          spaceId,
          senderId: userAId,
          type: "voice",
          content: `messages/${spaceId}/secret-voice.webm`,
          mediaSize: 1234,
        },
      });
      const replyVoice = await callerB.chat.send({
        content: "목소리 좋다",
        replyToId: voiceMsg.id,
      });
      expect(replyVoice.replyTo).toEqual({
        id: voiceMsg.id,
        senderId: userAId,
        type: "voice",
        previewText: null,
        previewThumbUrl: null,
      });

      const listed = await callerA.chat.list({ limit: 10 });
      const foundReply = listed.messages.find((m) => m.id === replyText.id);
      expect(foundReply?.replyTo?.previewText).toBe("첫 번째 메시지");

      // 타 스페이스 메시지 답장은 NOT_FOUND
      const otherSpace = await prisma.space.create({
        data: {
          inviteCode: randomUUID().slice(0, 6),
          inviteCodeExpiresAt: new Date(Date.now() + 3_600_000),
          status: "active",
        },
      });
      const foreignMsg = await prisma.message.create({
        data: {
          spaceId: otherSpace.id,
          senderId: userAId,
          type: "text",
          content: "남의 메시지",
        },
      });
      try {
        await expect(
          callerA.chat.send({ content: "가로채기", replyToId: foreignMsg.id }),
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
      } finally {
        await prisma.message.delete({ where: { id: foreignMsg.id } });
        await prisma.space.delete({ where: { id: otherSpace.id } });
      }
    });

    it("promoteToMoment는 채팅 사진을 0바이트로 추억에 승격하고 중복 시 alreadyExists=true를 반환한다", async () => {
      const caller = await callerFor(userAId);
      const hash = "a".repeat(64);
      const imgMsg = await prisma.message.create({
        data: {
          spaceId,
          senderId: userBId,
          type: "image",
          content: `messages/${spaceId}/shared-photo.jpg`,
          mediaSize: 2048,
          fileHash: hash,
        },
      });
      const textMsg = await caller.chat.send({ content: "텍스트는 승격 불가" });

      const first = await caller.chat.promoteToMoment({
        messageId: imgMsg.id,
        caption: "대화에서 저장",
      });
      expect(first.alreadyExists).toBe(false);

      const createdMoment = await prisma.moment.findUniqueOrThrow({
        where: { id: first.momentId },
      });
      expect(createdMoment.mediaUrl).toBe(`messages/${spaceId}/shared-photo.jpg`);
      expect(createdMoment.fileHash).toBe(hash);
      expect(createdMoment.caption).toBe("대화에서 저장");
      expect(createdMoment.takenAtSource).toBe("inferred");

      const second = await caller.chat.promoteToMoment({ messageId: imgMsg.id });
      expect(second).toEqual({ alreadyExists: true, momentId: first.momentId });

      await expect(caller.chat.promoteToMoment({ messageId: textMsg.id })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
    });
  });

  describe("추억·여행 리와인드 공유 카드(shareMoment / shareTrip)", () => {
    it("shareMoment는 presigned GET URL(thumbUrl 우선)과 경량 스냅샷(hasLocation·width/height)을 반환하고 타 스페이스·레이트 리밋을 검증한다", async () => {
      const callerA = await callerFor(userAId);
      const moment = await prisma.moment.create({
        data: {
          spaceId,
          uploaderId: userAId,
          mediaUrl: `moments/${spaceId}/origin.jpg`,
          thumbUrl: `moments/${spaceId}/t/thumb.webp`,
          mediaKind: "image",
          mediaSize: 4096,
          placeName: "남산타워",
          lat: 37.5512,
          lng: 126.9882,
          width: 1200,
          height: 900,
          caption: "서울 야경이 예쁘던 밤",
          takenAt: new Date("2026-05-01T12:00:00.000Z"),
        },
      });
      const noLocMoment = await prisma.moment.create({
        data: {
          spaceId,
          uploaderId: userAId,
          mediaUrl: `moments/${spaceId}/portrait.jpg`,
          thumbUrl: `moments/${spaceId}/t/portrait.webp`,
          mediaKind: "image",
          mediaSize: 3000,
          width: 900,
          height: 1200,
          caption: "집에서 찍은 세로 사진",
          takenAt: new Date("2026-05-02T12:00:00.000Z"),
        },
      });

      const shared = await callerA.chat.shareMoment({
        momentId: moment.id,
        comment: "이날 기억나?",
      });
      expect(shared.type).toBe("moment_share");
      expect(shared.mediaSize).toBeNull();
      expect(shared.share).toMatchObject({
        kind: "moment",
        momentId: moment.id,
        comment: "이날 기억나?",
        placeName: "남산타워",
        caption: "서울 야경이 예쁘던 밤",
        mediaKind: "image",
        thumbIsVideo: false,
        hasLocation: true,
        width: 1200,
        height: 900,
        isDeleted: false,
      });
      if (shared.share?.kind === "moment") {
        expect(shared.share.thumbUrl).toContain(`/moments/${spaceId}/t/thumb.webp`);
        expect(shared.share.thumbUrl).toContain("X-Amz-Signature=");
      }

      const sharedNoLoc = await callerA.chat.shareMoment({ momentId: noLocMoment.id });
      expect(sharedNoLoc.share).toMatchObject({
        kind: "moment",
        momentId: noLocMoment.id,
        hasLocation: false,
        width: 900,
        height: 1200,
        isDeleted: false,
      });

      // hasLocation이 없는 레거시 스냅샷(원본 삭제)은 placeName 유무로 안전 폴백한다.
      await prisma.message.createMany({
        data: [
          {
            spaceId,
            senderId: userAId,
            type: "moment_share",
            content: "",
            sharePayload: {
              momentId: "deleted-with-place",
              placeName: "성수동",
              takenAt: null,
              takenAtPrecision: "exact",
              caption: null,
              mediaKind: "image",
            },
          },
          {
            spaceId,
            senderId: userAId,
            type: "moment_share",
            content: "",
            sharePayload: {
              momentId: "deleted-no-place",
              placeName: null,
              takenAt: null,
              takenAtPrecision: "exact",
              caption: null,
              mediaKind: "image",
            },
          },
        ],
      });
      const listed = await callerA.chat.list({ limit: 10 });
      const withPlace = listed.messages.find(
        (m) => m.share?.kind === "moment" && m.share.momentId === "deleted-with-place",
      );
      const noPlace = listed.messages.find(
        (m) => m.share?.kind === "moment" && m.share.momentId === "deleted-no-place",
      );
      expect(withPlace?.share).toMatchObject({ isDeleted: true, hasLocation: true });
      expect(noPlace?.share).toMatchObject({ isDeleted: true, hasLocation: false });

      // moment.byId 및 mapPoints width/height 조회 검증
      const fetchedById = await callerA.moment.byId({ id: noLocMoment.id });
      expect(fetchedById).toMatchObject({ id: noLocMoment.id, width: 900, height: 1200 });
      const mapPoints = await callerA.moment.mapPoints();
      expect(mapPoints.find((p) => p.id === moment.id)).toMatchObject({
        id: moment.id,
        width: 1200,
        height: 900,
      });

      // 타 스페이스 순간 공유 거부
      const otherSpace = await prisma.space.create({
        data: {
          inviteCode: randomUUID().slice(0, 6),
          inviteCodeExpiresAt: new Date(Date.now() + 3_600_000),
          status: "active",
        },
      });
      const foreignMoment = await prisma.moment.create({
        data: {
          spaceId: otherSpace.id,
          uploaderId: userAId,
          mediaUrl: `moments/${otherSpace.id}/foreign.jpg`,
          mediaKind: "image",
        },
      });
      try {
        await expect(
          callerA.chat.shareMoment({ momentId: foreignMoment.id }),
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
      } finally {
        await prisma.moment.delete({ where: { id: foreignMoment.id } });
        await prisma.space.delete({ where: { id: otherSpace.id } });
      }

      // 레이트 리밋 검증
      await prisma.rateLimitHit.createMany({
        data: Array.from({ length: 60 }, () => ({ bucket: "chat.send", subject: userAId })),
      });
      await expect(callerA.chat.shareMoment({ momentId: moment.id })).rejects.toMatchObject({
        code: "TOO_MANY_REQUESTS",
      });
    });

    it("shareTrip은 anchorMomentId와 대표 썸네일 1~3개를 저장·발급하고 원본 삭제 시 스냅샷으로 폴백한다", async () => {
      const callerA = await callerFor(userAId);
      const callerB = await callerFor(userBId);

      const m1 = await prisma.moment.create({
        data: {
          spaceId,
          uploaderId: userAId,
          mediaUrl: `moments/${spaceId}/trip-1.jpg`,
          thumbUrl: `moments/${spaceId}/t/trip-1.webp`,
          mediaKind: "image",
          mediaSize: 2048,
          lat: 37.5512,
          lng: 126.9882,
          placeName: "남산타워",
          takenAt: new Date("2026-05-01T03:00:00.000Z"),
        },
      });
      const m2 = await prisma.moment.create({
        data: {
          spaceId,
          uploaderId: userBId,
          mediaUrl: `moments/${spaceId}/trip-2.jpg`,
          mediaKind: "image",
          mediaSize: 3072,
          lat: 37.5446,
          lng: 127.056,
          placeName: "성수동",
          takenAt: new Date("2026-05-01T05:00:00.000Z"),
        },
      });

      const sharedTrip = await callerA.chat.shareTrip({
        anchorMomentId: m1.id,
        comment: "서울 데이트 다시 보자",
        title: "남산타워",
        startAt: "2026-05-01T03:00:00.000Z",
        endAt: "2026-05-01T05:00:00.000Z",
        momentCount: 2,
        stopCount: 2,
        totalDistanceKm: 6.1,
        coverMomentIds: [m1.id, m2.id],
      });

      expect(sharedTrip.type).toBe("trip_share");
      expect(sharedTrip.mediaSize).toBeNull();
      expect(sharedTrip.share).toMatchObject({
        kind: "trip",
        anchorMomentId: m1.id,
        comment: "서울 데이트 다시 보자",
        title: "남산타워",
        momentCount: 2,
        stopCount: 2,
        totalDistanceKm: 6.1,
        isDeleted: false,
      });
      if (sharedTrip.share?.kind === "trip") {
        expect(sharedTrip.share.thumbs).toHaveLength(2);
        expect(sharedTrip.share.thumbs[0]?.url).toContain("X-Amz-Signature=");
      }

      // 답장 미리보기(formatReplyPreview) 검증
      const replyToTrip = await callerB.chat.send({
        content: "또 가고 싶다!",
        replyToId: sharedTrip.id,
      });
      expect(replyToTrip.replyTo).toMatchObject({
        id: sharedTrip.id,
        senderId: userAId,
        type: "trip_share",
        previewText: "서울 데이트 다시 보자",
      });
      expect(replyToTrip.replyTo?.previewThumbUrl).toContain("X-Amz-Signature=");

      // anchorMomentId(m1)만 삭제되고 coverMoment(m2)가 살아있으면 대체 앵커(m2)로 복구된다.
      await prisma.moment.delete({ where: { id: m1.id } });
      const listedPartial = await callerB.chat.list({ limit: 10 });
      const foundPartial = listedPartial.messages.find((m) => m.id === sharedTrip.id);
      expect(foundPartial?.share).toMatchObject({
        kind: "trip",
        anchorMomentId: m2.id,
        comment: "서울 데이트 다시 보자",
        title: "남산타워",
        isDeleted: false,
      });
      if (foundPartial?.share?.kind === "trip") {
        expect(foundPartial.share.thumbs).toHaveLength(1);
        expect(foundPartial.share.thumbs[0]?.momentId).toBe(m2.id);
        expect(foundPartial.share.thumbs[0]?.url).toContain("X-Amz-Signature=");
      }

      // 전부 삭제된 후에도 list는 에러 없이 isDeleted: true + 스냅샷으로 폴백한다.
      await prisma.moment.delete({ where: { id: m2.id } });
      const listed = await callerB.chat.list({ limit: 10 });
      const foundTrip = listed.messages.find((m) => m.id === sharedTrip.id);
      expect(foundTrip?.share).toMatchObject({
        kind: "trip",
        anchorMomentId: m1.id,
        comment: "서울 데이트 다시 보자",
        title: "남산타워",
        thumbs: [],
        isDeleted: true,
      });
      const foundReply = listed.messages.find((m) => m.id === replyToTrip.id);
      expect(foundReply?.replyTo?.previewThumbUrl).toBeNull();
      expect(foundReply?.replyTo?.previewText).toBe("서울 데이트 다시 보자");
    });

    it("공유 카드 삭제 시 원본 R2를 건드리지 않고, promoteToMoment 제외 및 autoPruneChatMedia 제외를 보장한다", async () => {
      await prisma.space.update({
        where: { id: spaceId },
        data: { autoPruneChatMedia: true },
      });

      const moment = await prisma.moment.create({
        data: {
          spaceId,
          uploaderId: userAId,
          mediaUrl: `moments/${spaceId}/keep-origin.jpg`,
          mediaKind: "image",
          mediaSize: 600 * 1024 * 1024,
          placeName: "한강",
        },
      });
      const caller = await callerFor(userAId);
      const shared = await caller.chat.shareMoment({
        momentId: moment.id,
        comment: "지우지 말아줘",
      });

      // promoteToMoment는 공유 카드에 대해 NOT_FOUND를 반환한다.
      await expect(caller.chat.promoteToMoment({ messageId: shared.id })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });

      // 공유 카드는 추가 저장 용량 0B다.
      expect(await storageUsage(spaceId)).toEqual({
        total: 600 * 1024 * 1024,
        photos: 600 * 1024 * 1024,
        chatOnly: 0,
      });

      // 오래된 채팅 전용 미디어 300MB + 신규 200MB 업로드 시 autoPruneChatMedia가 돌아도
      // 공유 카드는 절대 삭제되지 않는다.
      const oldChat = await prisma.message.create({
        data: {
          spaceId,
          senderId: userAId,
          type: "image",
          content: `messages/${spaceId}/old-prune.jpg`,
          mediaSize: 300 * 1024 * 1024,
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
        },
      });
      const res = await reclaimStorageIfNeeded(
        spaceId,
        200 * 1024 * 1024,
        "ko",
        prisma,
        async (keys) => keys.length,
      );
      expect(res.prunedMessageIds).toEqual([oldChat.id]);
      expect(await prisma.message.findUnique({ where: { id: shared.id } })).not.toBeNull();

      // 공유 카드 삭제 시 원본 Moment와 무관하게 DB 행만 안전하게 삭제된다.
      const del = await caller.chat.delete({ id: shared.id });
      expect(del).toEqual({ ok: true, deleted: true });
      expect(await prisma.moment.findUnique({ where: { id: moment.id } })).not.toBeNull();
    });
  });
});
