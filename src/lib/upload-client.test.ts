import { afterEach, describe, expect, it, vi } from "vitest";
import {
  acquireScreenWakeLock,
  computeChunkedSha256,
  computeFileSha256,
  putToPresignedUrl,
  validateMediaFile,
} from "./upload-client";
import {
  FILE_HASH_REGEX,
  MAX_BATCH_UPLOAD_COUNT,
  MAX_MOMENT_BATCH_UPLOAD_COUNT,
  MAX_MOMENT_PREVIEW_THUMBS,
  MAX_UPLOAD_BYTES,
} from "./upload-limits";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("validateMediaFile", () => {
  it("허용된 사진·영상 형식과 크기를 통과시킨다", () => {
    expect(validateMediaFile({ type: "image/jpeg", size: 1024 })).toEqual({
      ok: true,
      kind: "image",
      contentType: "image/jpeg",
    });
    expect(validateMediaFile({ type: "video/mp4", size: 1024 })).toEqual({
      ok: true,
      kind: "video",
      contentType: "video/mp4",
    });
  });

  it("지원하지 않는 형식이나 크기 초과를 구분해 거절한다", () => {
    expect(validateMediaFile({ type: "application/pdf", size: 100 })).toEqual({
      ok: false,
      reason: "type",
    });
    expect(validateMediaFile({ type: "image/png", size: MAX_UPLOAD_BYTES.image + 1 })).toEqual({
      ok: false,
      reason: "size",
      kind: "image",
      maxMb: 10,
    });
  });
});

describe("putToPresignedUrl", () => {
  it("일시적 503 실패 뒤 재시도해 R2 PUT 업로드를 마친다", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls++;
      return new Response(null, { status: calls === 1 ? 503 : 200 });
    });

    await putToPresignedUrl(
      "https://r2.example.com/upload",
      new Blob(["hello"], { type: "image/png" }),
      "image/png",
    );
    expect(calls).toBe(2);
  });

  it("403 서명 거절은 재시도하지 않고 즉시 던진다", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls++;
      return new Response(null, { status: 403 });
    });

    await expect(
      putToPresignedUrl(
        "https://r2.example.com/upload",
        new Blob(["hello"], { type: "image/png" }),
        "image/png",
      ),
    ).rejects.toThrow("R2 업로드 실패: 403");
    expect(calls).toBe(1);
  });
});

describe("computeFileSha256", () => {
  it("같은 바이트에 대해 결정적인 64자 소문자 hex 해시를 반환한다", async () => {
    expect(MAX_BATCH_UPLOAD_COUNT).toBe(30);
    const h1 = await computeFileSha256(new Blob(["hamkke-photo"], { type: "image/jpeg" }));
    const h2 = await computeFileSha256(new Blob(["hamkke-photo"], { type: "image/jpeg" }));
    const h3 = await computeFileSha256(new Blob(["other-photo"], { type: "image/jpeg" }));
    expect(h1).toMatch(FILE_HASH_REGEX);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
  });

  it("crypto.subtle이 없는 비보안 컨텍스트에서는 예외 없이 null로 폴백한다", async () => {
    vi.stubGlobal("crypto", {});
    expect(await computeFileSha256(new Blob(["abc"]))).toBeNull();
  });

  it("청크 스트리밍 SHA-256 해시가 단일 버퍼 Web Crypto 해시와 정확히 일치한다", async () => {
    const payload = new Uint8Array(64 * 1024);
    for (let i = 0; i < payload.length; i++) payload[i] = i % 251;
    const blob = new Blob([payload]);
    const direct = await computeFileSha256(blob);
    const chunked = await computeChunkedSha256(blob, 10_000);
    expect(chunked).toMatch(FILE_HASH_REGEX);
    expect(chunked).toBe(direct);
  });
});

describe("acquireScreenWakeLock / upload constants", () => {
  it("추억 분할 업로드 상수가 90개·미리보기 상한 24개로 설정돼 있다", () => {
    expect(MAX_MOMENT_BATCH_UPLOAD_COUNT).toBe(90);
    expect(MAX_MOMENT_PREVIEW_THUMBS).toBe(24);
  });

  it("wakeLock 미지원 환경에서는 예외 없이 no-op 해제 함수를 돌려준다", async () => {
    vi.stubGlobal("navigator", {});
    const release = await acquireScreenWakeLock();
    await expect(release()).resolves.toBeUndefined();
  });

  it("지원 환경에서는 screen wakeLock을 획득하고 해제 함수를 호출할 때 release한다", async () => {
    const releaseMock = vi.fn(async () => {});
    const requestMock = vi.fn(async () => ({ released: false, release: releaseMock }));
    vi.stubGlobal("navigator", { wakeLock: { request: requestMock } });

    const release = await acquireScreenWakeLock();
    expect(requestMock).toHaveBeenCalledWith("screen");
    await release();
    expect(releaseMock).toHaveBeenCalledTimes(1);
    // 멱등 해제 확인
    await release();
    expect(releaseMock).toHaveBeenCalledTimes(1);
  });
});
