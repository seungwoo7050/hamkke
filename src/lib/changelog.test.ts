import { describe, expect, it } from "vitest";
import { LATEST_PATCH, shouldShowPatchNotes } from "./changelog";

describe("changelog 노출 판정", () => {
  it("패치 발행 전 가입했고 아직 확인하지 않은 기존 계정은 true를 반환한다", () => {
    expect(
      shouldShowPatchNotes({
        userCreatedAt: "2026-11-01T00:00:00.000Z",
        lastSeenPatchVersion: null,
      }),
    ).toBe(true);
  });

  it("이전 버전을 본 계정에 새 패치가 나오면 true를 반환한다", () => {
    expect(
      shouldShowPatchNotes({
        userCreatedAt: "2026-11-01T00:00:00.000Z",
        lastSeenPatchVersion: "2026.11.0",
      }),
    ).toBe(true);
  });

  it("이미 현재 패치 버전을 확인한 계정은 false를 반환한다", () => {
    expect(
      shouldShowPatchNotes({
        userCreatedAt: "2026-11-01T00:00:00.000Z",
        lastSeenPatchVersion: LATEST_PATCH.version,
      }),
    ).toBe(false);
  });

  it("패치 발행 이후 가입한 신규 계정은 팝업을 건너뛴다", () => {
    expect(
      shouldShowPatchNotes({
        userCreatedAt: "2026-12-13T00:00:00.000Z",
        lastSeenPatchVersion: null,
      }),
    ).toBe(false);
    expect(
      shouldShowPatchNotes({
        userCreatedAt: "2026-12-20T09:00:00.000Z",
        lastSeenPatchVersion: null,
      }),
    ).toBe(false);
  });

  it("데모 체험 계정은 자동 팝업을 띄우지 않는다", () => {
    expect(
      shouldShowPatchNotes({
        userCreatedAt: "2026-01-01T00:00:00.000Z",
        lastSeenPatchVersion: null,
        isDemo: true,
      }),
    ).toBe(false);
  });
});
