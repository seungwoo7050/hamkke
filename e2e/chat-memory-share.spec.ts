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

test("모아보기(그리드) 라이트박스에서 위치 없는 세로 사진을 공유하고 추억 딥링크로 복귀한다", async ({
  browser,
  baseURL,
}) => {
  const [a, b] = await createPairedCouple(["민수", "지우"], {
    locale: "ko",
    timezones: ["Asia/Seoul", "Asia/Seoul"],
  });
  userIds.push(a.userId, b.userId);
  const space = await spaceOf(a.userId);

  await insertMoment({
    spaceId: space.id,
    uploaderId: b.userId,
    mediaUrl: `moments/${space.id}/namsan-extra.jpg`,
    thumbUrl: `moments/${space.id}/t/namsan-extra.webp`,
    caption: "함께 찍은 사진",
    placeName: "남산",
    lat: 37.5512,
    lng: 126.9882,
    width: 1200,
    height: 900,
    takenAt: new Date("2026-05-01T03:00:00.000Z"),
  });
  const noLocId = await insertMoment({
    spaceId: space.id,
    uploaderId: a.userId,
    mediaUrl: `moments/${space.id}/home-portrait.jpg`,
    thumbUrl: `moments/${space.id}/t/home-portrait.webp`,
    caption: "집에서 찍은 세로 사진",
    lat: null,
    lng: null,
    width: 900,
    height: 1200,
    takenAt: new Date("2026-05-02T03:00:00.000Z"),
  });

  const context = await browser.newContext({
    viewport: { width: 360, height: 740 },
    timezoneId: "Asia/Seoul",
    locale: "ko-KR",
  });
  await context.addCookies([{ ...a.sessionCookie, url: baseURL! }]);
  await context.route("https://*.r2.cloudflarestorage.com/**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "image/svg+xml",
      body: MOCK_SVG,
    });
  });

  const page = await context.newPage();

  // 1) 모아보기(그리드) 탭 -> 위치 없는 세로 사진 라이트박스 오픈
  await page.goto("/home/memories?tab=past");
  await page.getByRole("tab", { name: "모아보기" }).click();
  await page.getByRole("button", { name: "집에서 찍은 세로 사진" }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();

  // 360px 모바일 폭에서 상단 바 버튼들이 1줄에 겹치지 않고 배치되는지 확인
  const headerButtons = dialog.locator("header button, header a");
  const count = await headerButtons.count();
  expect(count).toBeGreaterThanOrEqual(5);
  const boxes = await Promise.all(
    Array.from({ length: count }, (_, idx) => headerButtons.nth(idx).boundingBox()),
  );
  const validBoxes = boxes.filter((box): box is NonNullable<typeof box> => box !== null);
  expect(validBoxes.length).toBe(count);
  const firstY = validBoxes[0]!.y;
  for (let i = 0; i < validBoxes.length; i++) {
    expect(Math.abs(validBoxes[i]!.y - firstY)).toBeLessThan(6);
    if (i > 0) {
      expect(validBoxes[i]!.x).toBeGreaterThanOrEqual(
        validBoxes[i - 1]!.x + validBoxes[i - 1]!.width - 1,
      );
    }
  }

  // 2) 라이트박스에서 채팅 공유 버튼 클릭 -> 라이트박스 닫히고 ChatShareSheet 오픈 -> Enter로 전송
  await dialog.getByRole("button", { name: "채팅에 공유" }).click();
  await expect(page.getByText("추억을 채팅에 공유")).toBeVisible();
  const noteInput = page.getByPlaceholder("한마디 남기기 (선택)");
  await noteInput.fill("위치 없어도 공유돼");
  await noteInput.press("Enter");

  await expect(page.getByText("채팅에 공유했어요")).toBeVisible();
  await page.getByRole("button", { name: "채팅으로 이동" }).click();

  await expect(page).toHaveURL(/\/home\/chat$/);
  await expect(page.getByText("위치 없어도 공유돼")).toBeVisible();
  const memoryCta = page.getByRole("button", { name: "추억에서 보기" });
  await expect(memoryCta).toBeVisible();
  await expect(page.getByRole("button", { name: "지도에서 보기" })).toHaveCount(0);

  // 3) "추억에서 보기" 클릭 -> /home/memories?tab=past&moment=<id> 이동 및 라이트박스 바로 오픈
  await memoryCta.click();
  await expect(page).toHaveURL(new RegExp(`/home/memories\\?tab=past&moment=${noLocId}$`));
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("dialog").getByText("집에서 찍은 세로 사진")).toBeVisible();

  await context.close();
});
