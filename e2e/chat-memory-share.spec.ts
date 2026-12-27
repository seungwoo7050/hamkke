import { expect, test } from "@playwright/test";
import { cleanup, createPairedCouple, insertMoment, spaceOf } from "./db";

const userIds: string[] = [];

const MOCK_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><rect width="120" height="120" fill="#f2653a"/></svg>';

test.afterAll(async () => {
  await cleanup(userIds);
});

test("지도 순간·여행 리와인드를 채팅 공유 카드로 보내고 딥링크로 복귀한다", async ({
  browser,
  baseURL,
}) => {
  const [a, b] = await createPairedCouple(["민수", "지우"], {
    locale: "ko",
    timezones: ["Asia/Seoul", "Asia/Seoul"],
  });
  userIds.push(a.userId, b.userId);
  const space = await spaceOf(a.userId);

  const m1 = await insertMoment({
    spaceId: space.id,
    uploaderId: a.userId,
    mediaUrl: `moments/${space.id}/namsan.jpg`,
    thumbUrl: `moments/${space.id}/t/namsan.webp`,
    caption: "서울 야경",
    placeName: "남산타워",
    lat: 37.5512,
    lng: 126.9882,
    takenAt: new Date("2026-05-01T03:00:00.000Z"),
  });
  await insertMoment({
    spaceId: space.id,
    uploaderId: b.userId,
    mediaUrl: `moments/${space.id}/seongsu.jpg`,
    thumbUrl: `moments/${space.id}/t/seongsu.webp`,
    caption: "따뜻한 라떼",
    placeName: "성수동 카페",
    lat: 37.5446,
    lng: 127.056,
    takenAt: new Date("2026-05-01T05:00:00.000Z"),
  });

  const context = await browser.newContext({ timezoneId: "Asia/Seoul", locale: "ko-KR" });
  await context.addCookies([{ ...a.sessionCookie, url: baseURL! }]);
  await context.route("https://*.r2.cloudflarestorage.com/**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "image/svg+xml",
      body: MOCK_SVG,
    });
  });

  const page = await context.newPage();

  // 1) 지도에서 핀 선택 -> 채팅에 공유
  await page.goto("/home/memories?tab=past");
  await page.getByRole("tab", { name: "지도" }).click();
  const mapEl = page.locator(".hamkke-map").first();
  await expect(mapEl).toBeVisible();
  await expect(mapEl.locator(".leaflet-marker-icon").first()).toBeVisible();

  await mapEl.locator(".leaflet-marker-icon").first().click();
  const shareMomentBtn = page.getByRole("button", { name: "채팅에 공유" });
  if (!(await shareMomentBtn.isVisible())) {
    await mapEl.locator(".leaflet-marker-icon").first().click();
  }
  await expect(shareMomentBtn).toBeVisible();
  await shareMomentBtn.click();

  await page.getByPlaceholder("한마디 남기기 (선택)").fill("여기 야경 진짜 좋았지");
  await page.getByRole("button", { name: "채팅에 보내기" }).click();
  await expect(page.getByText("채팅에 공유했어요")).toBeVisible();
  await page.getByRole("button", { name: "채팅으로 이동" }).click();

  await expect(page).toHaveURL(/\/home\/chat$/);
  await expect(page.getByText("여기 야경 진짜 좋았지")).toBeVisible();
  const momentCta = page.getByRole("button", { name: "지도에서 보기" });
  await expect(momentCta).toBeVisible();

  // 살아있는 공유 카드 본문을 탭하면 페이지 이동 없이 액션바(답장·리액션·삭제)가 열리고, "추억에 담기"는 숨겨진다.
  await page.getByText("여기 야경 진짜 좋았지").click();
  await expect(page).toHaveURL(/\/home\/chat$/);
  await expect(page.getByRole("button", { name: "답장" })).toBeVisible();
  await expect(page.getByRole("button", { name: "추억에 담기" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  // 2) moment_share 하단 CTA 버튼 탭 -> 지도 핀 포커스 + 미리보기 복귀
  await momentCta.click();
  await expect(page).toHaveURL(/\/home\/memories\?moment=.*&view=map/);
  await expect(page.getByRole("tab", { name: "지도" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "채팅에 공유" })).toBeVisible();

  // 3) 여행 리와인드 시작 -> 이 여행 채팅에 공유 -> 채팅 카드 -> 리와인드 딥링크 복귀
  await page.getByRole("button", { name: /여행 리와인드 시작/ }).click();
  await expect(page.getByRole("button", { name: "이 여행 채팅에 공유" })).toBeVisible();
  await page.getByRole("button", { name: "이 여행 채팅에 공유" }).click();

  await page.getByPlaceholder("한마디 남기기 (선택)").fill("서울 데이트 코스 다시 보자");
  await page.getByRole("button", { name: "채팅에 보내기" }).click();
  await expect(page.getByText("채팅에 공유했어요")).toBeVisible();
  await page.getByRole("button", { name: "채팅으로 이동" }).click();

  await expect(page).toHaveURL(/\/home\/chat$/);
  await expect(page.getByText("서울 데이트 코스 다시 보자")).toBeVisible();
  const tripCta = page.getByRole("button", { name: "리와인드 재생" });
  await expect(tripCta).toBeVisible();

  await tripCta.click();
  await expect(page).toHaveURL(new RegExp(`/home/memories\\?rewind=${m1}$`));
  await expect(page.getByRole("button", { name: "이 여행 채팅에 공유" })).toBeVisible();

  await context.close();
});
