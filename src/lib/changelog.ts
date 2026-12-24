// 패치노트 정적 매니페스트. 문구는 messages/ko.json·en.json의 changelog 네임스페이스 키로
// 참조해 한국어·영어·의사로케일(e2e/i18n.spec.ts)이 모두 일관되게 렌더링된다.

export type PatchItemIcon = "message" | "calendar" | "image" | "zap" | "user" | "shield" | "map";

export type PatchRelease = {
  version: string;
  /** 이 시각 이후 새로 가입한 사용자는 앱 자체가 처음이므로 팝업을 건너뛴다. */
  publishedAt: string;
  items: readonly {
    key:
      | "filmbookGallery"
      | "memoryAtlas"
      | "lightboxViewer"
      | "questionMailbox"
      | "batchLocationSync";
    icon: PatchItemIcon;
  }[];
};

export const LATEST_PATCH: PatchRelease = {
  version: "2026.12.3",
  publishedAt: "2026-12-24T12:00:00.000Z",
  items: [
    { key: "filmbookGallery", icon: "image" },
    { key: "memoryAtlas", icon: "map" },
    { key: "lightboxViewer", icon: "zap" },
    { key: "questionMailbox", icon: "message" },
    { key: "batchLocationSync", icon: "calendar" },
  ],
};

/**
 * 첫 화면 패치노트 팝업 자동 노출 여부.
 * - 데모 체험 계정은 방해하지 않는다(설정에서 수동 열람은 가능).
 * - 이미 현재 버전을 확인한 계정은 다음 패치까지 다시 띄우지 않는다.
 * - 이 패치가 발행된 이후 가입한 신규 계정은 앱 자체가 처음이므로 건너뛴다.
 */
export function shouldShowPatchNotes({
  userCreatedAt,
  lastSeenPatchVersion,
  latestRelease = LATEST_PATCH,
  isDemo = false,
}: {
  userCreatedAt: Date | string;
  lastSeenPatchVersion: string | null | undefined;
  latestRelease?: PatchRelease;
  isDemo?: boolean;
}): boolean {
  if (isDemo) return false;
  if (lastSeenPatchVersion === latestRelease.version) return false;
  const createdMs = new Date(userCreatedAt).getTime();
  const publishedMs = new Date(latestRelease.publishedAt).getTime();
  if (Number.isNaN(createdMs) || Number.isNaN(publishedMs)) return false;
  return createdMs < publishedMs;
}
