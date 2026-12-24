import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDownloadUrl } from "./r2";

describe("r2 결정적 다운로드 URL 캐싱", () => {
  beforeEach(() => {
    vi.stubEnv("R2_ACCOUNT_ID", "test-account");
    vi.stubEnv("R2_ACCESS_KEY_ID", "test-access-key");
    vi.stubEnv("R2_SECRET_ACCESS_KEY", "test-secret-key");
    vi.stubEnv("R2_BUCKET_NAME", "test-bucket");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("같은 6시간 UTC 버킷 내 요청은 비트 단위로 동일한 URL과 private immutable 캐시 헤더를 반환한다", async () => {
    const t1 = Date.UTC(2026, 11, 24, 6, 5, 0);
    const t2 = Date.UTC(2026, 11, 24, 11, 59, 59);

    const url1 = await createDownloadUrl("moments/space-1/photo.jpg", t1);
    const url2 = await createDownloadUrl("moments/space-1/photo.jpg", t2);

    expect(url1).toBe(url2);
    const parsed = new URL(url1);
    expect(parsed.searchParams.get("X-Amz-Date")).toBe("20261224T060000Z");
    expect(parsed.searchParams.get("X-Amz-Expires")).toBe("43200");
    expect(parsed.searchParams.get("response-cache-control")).toBe(
      "private, max-age=21600, immutable",
    );
  });

  it("6시간 UTC 버킷 경계를 넘기면 새 서명 시각의 URL을 발급한다", async () => {
    const beforeBoundary = Date.UTC(2026, 11, 24, 11, 59, 59);
    const afterBoundary = Date.UTC(2026, 11, 24, 12, 0, 0);

    const urlBefore = await createDownloadUrl("moments/space-1/photo.jpg", beforeBoundary);
    const urlAfter = await createDownloadUrl("moments/space-1/photo.jpg", afterBoundary);

    expect(urlBefore).not.toBe(urlAfter);
    expect(new URL(urlAfter).searchParams.get("X-Amz-Date")).toBe("20261224T120000Z");
  });
});
