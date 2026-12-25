import { expect, test } from "@playwright/test";
import { cleanup, createPairedCouple, setUserCreatedAt } from "./db";

const userIds: string[] = [];

test.afterAll(async () => {
  await cleanup(userIds);
});

test("채팅 + 팝오버·멀티라인 입력, 기념일 연도 드롭다운·수정, 이름 변경, 즉시 탭 전환", async ({
  browser,
  baseURL,
}) => {
  const [a, b] = await createPairedCouple(["서준", "지우"], {
    locale: "ko",
    timezones: ["Asia/Seoul", "America/New_York"],
  });
  userIds.push(a.userId, b.userId);

  const context = await browser.newContext({ timezoneId: "Asia/Seoul", locale: "ko-KR" });
  await context.addCookies([{ ...a.sessionCookie, url: baseURL! }]);
  const page = await context.newPage();

  // 신규 가입 계정은 패치노트 팝업이 자동으로 뜨지 않는다.
  await page.goto("/home");
  await expect(page.getByRole("region", { name: "지금 우리" })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "함께가 새로워졌어요" })).toHaveCount(0);

  // 탭 전환 시 전체 화면 로딩 모티프 없이 바로 전환된다.
  await page.getByRole("link", { name: /대화/ }).click();
  await expect(page).toHaveURL(/\/home\/chat$/);
  await expect(page.getByPlaceholder("메시지")).toBeVisible();

  // '+' 플로팅 메뉴에 3개 액션(사진·영상 / 음성 녹음 / 생각하고 있어요)이 세로 1열로 뜬다.
  await page.getByRole("button", { name: "첨부 및 더보기" }).click();
  await expect(page.getByRole("button", { name: /사진·영상 보내기/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "음성 메시지 녹음" })).toBeVisible();
  await expect(page.getByRole("button", { name: "생각하고 있어요 보내기" })).toBeVisible();
  await page.keyboard.press("Escape");

  // 채팅에서 31개 이상 파일을 고르면 즉시 전송하지 않고 확인 다이얼로그를 띄운다(방안 A).
  const thirtyOneFiles = Array.from({ length: 31 }, (_, i) => ({
    name: `pic-${i + 1}.png`,
    mimeType: "image/png",
    buffer: Buffer.from(`png-overflow-${i + 1}`),
  }));
  await page.locator('input[type="file"]').setInputFiles(thirtyOneFiles);
  const overflowDialog = page.getByRole("dialog", { name: "한 번에 최대 30개까지 보낼 수 있어요" });
  await expect(overflowDialog).toBeVisible();
  await expect(overflowDialog.getByText(/31개를 선택했어요/)).toBeVisible();
  await expect(overflowDialog.getByRole("button", { name: "다시 선택하기" })).toBeVisible();
  await expect(overflowDialog.getByRole("button", { name: "앞 30개만 보내기" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(overflowDialog).toBeHidden();

  // 멀티라인 textarea에 Shift+Enter로 여러 줄을 입력하고 전송한다.
  const input = page.getByPlaceholder("메시지");
  await expect(input).toHaveClass(/chat-scrollbar/);
  await input.click();
  await input.type("첫 번째 줄");
  await page.keyboard.press("Shift+Enter");
  await input.type("두 번째 줄");
  await page.getByRole("button", { name: "보내기", exact: true }).click();
  const sentBubble = page.getByText("첫 번째 줄\n두 번째 줄");
  await expect(sentBubble).toBeVisible();

  // 본인 메시지 탭 -> 삭제 버튼 -> 확인 다이얼로그로 메시지를 삭제한다.
  await sentBubble.click();
  await page.getByRole("button", { name: "메시지 삭제" }).click();
  const deleteDialog = page.getByRole("dialog", { name: "이 메시지를 삭제할까요?" });
  await expect(deleteDialog).toBeVisible();
  await deleteDialog.getByRole("button", { name: "삭제", exact: true }).click();
  await expect(deleteDialog).toBeHidden();
  await expect(sentBubble).toHaveCount(0);

  // 기억 탭에서 과거 연도 기념일 생성 -> 시작 연도 표기 확인 -> 탭하여 수정.
  await page.getByRole("link", { name: /기억/ }).click();
  await expect(page).toHaveURL(/\/home\/memories$/);
  await page.getByRole("button", { name: "기념일 추가" }).click();
  await page.getByPlaceholder("예: 생일").fill("처음 만난 날");
  await page.getByRole("button", { name: /\d+월 \d+일/ }).click();
  // 연도 드롭다운으로 2022년으로 한 번에 이동한다.
  await page.getByRole("combobox", { name: "연도 선택" }).selectOption("2022");
  await page.getByRole("gridcell", { name: "15" }).getByRole("button").first().click();
  await page.getByRole("button", { name: "추가", exact: true }).click();

  await expect(page.getByText("처음 만난 날")).toBeVisible();
  await expect(page.getByText(/2022년.*매년/)).toBeVisible();

  // 기념일 행 클릭 -> 수정 시트에서 제목 변경.
  await page.getByRole("button", { name: "처음 만난 날 수정" }).click();
  const editInput = page.getByPlaceholder("예: 생일");
  await editInput.fill("우리 첫 만남");
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await expect(page.getByText("우리 첫 만남")).toBeVisible();

  // 설정 시트에서 내 이름 변경 + 용량 부족 시 오래된 채팅 미디어 자동 정리 토글 확인.
  await page.getByRole("button", { name: "설정 열기" }).click();
  await page.getByRole("button", { name: "이름 수정" }).click();
  await page.getByLabel("내 이름").fill("서준이");
  await page.getByRole("button", { name: "이름 저장" }).click();
  await expect(page.getByRole("heading", { name: "서준이" })).toBeVisible();
  const autoPruneSwitch = page.getByRole("switch", {
    name: "용량 부족 시 오래된 채팅 미디어 자동 정리",
  });
  await expect(autoPruneSwitch).toBeVisible();
  await expect(autoPruneSwitch).toHaveAttribute("aria-checked", "false");
  await autoPruneSwitch.click();
  await expect(autoPruneSwitch).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");

  // 함께한 곳 시트에서 장소 검색 -> 결과 선택 시 이름 자동 채움·좌표 선택·드래그 보호·저장 확인.
  await page.route("**/api/trpc/location.searchPlaces*", async (route) => {
    const isBatch = new URL(route.request().url()).searchParams.get("batch") === "1";
    const payload = {
      result: {
        data: {
          json: [
            {
              id: "osm-1",
              name: "브루클린 브리지",
              displayName: "브루클린 브리지, 뉴욕, 미국",
              lat: 40.706086,
              lng: -73.996864,
            },
          ],
        },
      },
    };
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(isBatch ? [payload] : payload),
    });
  });

  // 메타데이터 미입력 정리 배너·스캔·위치 추천 모킹 (tRPC httpBatchLink 병합 요청 대응).
  let scannedOnce = false;
  let suggestionsApplied = false;
  await page.route("**/api/trpc/*moment.*", async (route) => {
    const url = new URL(route.request().url());
    const procs = url.pathname.split("/").pop()!.split(",");
    const isBatch = url.searchParams.get("batch") === "1";

    const svgDataUrl =
      "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='64' height='64'%3E%3Crect width='64' height='64' fill='%23f2653a'/%3E%3C/svg%3E";

    const mockFor = (proc: string): unknown | undefined => {
      if (proc === "moment.list") {
        return {
          result: {
            data: {
              json: {
                moments: [],
                nextCursor: undefined,
                missingMetaCount: scannedOnce ? 0 : 1,
                suspectMetaCount: 0,
                needsReviewCount: scannedOnce ? 0 : 1,
                unscannedMissingCount: scannedOnce ? 0 : 1,
              },
            },
          },
        };
      }
      if (proc === "moment.scanMissingMetadata") {
        scannedOnce = true;
        return {
          result: {
            data: {
              json: { scanned: 1, updated: 1, failed: 0, remaining: 0 },
            },
          },
        };
      }
      if (proc === "moment.reviewOverview") {
        return {
          result: {
            data: {
              json: {
                windowMinutes: 60,
                hasAnyLocatedMoments: true,
                anomalies: [],
                suggestions: suggestionsApplied
                  ? []
                  : [
                      {
                        momentId: "moment-missing-1",
                        momentThumbUrl: svgDataUrl,
                        momentKind: "image",
                        momentTakenAt: "2026-12-14T05:12:00.000Z",
                        momentTakenAtPrecision: "exact",
                        momentLat: null,
                        momentLng: null,
                        momentPlaceName: null,
                        momentUploaderId: a.userId,
                        anchorId: "moment-anchor-1",
                        anchorThumbUrl: svgDataUrl,
                        anchorKind: "image",
                        anchorTakenAt: "2026-12-14T05:00:00.000Z",
                        anchorUploaderId: b.userId,
                        isFromPartner: true,
                        reasonCode: "partner_colocated_time",
                        confidence: "high",
                        coLocationVerified: true,
                        isOverwrite: false,
                        diffMinutes: 12,
                        distanceKm: null,
                        suggestedTakenAt: null,
                        suggestedTakenAtPrecision: null,
                        suggestedLat: 37.5446,
                        suggestedLng: 127.056,
                        suggestedPlaceName: "성수동 카페",
                      },
                    ],
              },
            },
          },
        };
      }
      if (proc === "moment.applyMetadataSuggestions") {
        suggestionsApplied = true;
        return { result: { data: { json: { applied: 1, skipped: 0 } } } };
      }
      return undefined;
    };

    const hasUnmocked = procs.some((p) => mockFor(p) === undefined);
    if (!isBatch) {
      const single = mockFor(procs[0]!);
      if (single !== undefined) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(single),
        });
      } else {
        await route.fallback();
      }
      return;
    }

    if (!hasUnmocked) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(procs.map((p) => mockFor(p))),
      });
      return;
    }

    const realRes = await route.fetch();
    const realJson = (await realRes.json()) as unknown[];
    procs.forEach((p, idx) => {
      const m = mockFor(p);
      if (m !== undefined) realJson[idx] = m;
    });
    await route.fulfill({
      status: realRes.status(),
      contentType: "application/json",
      body: JSON.stringify(realJson),
    });
  });

  await page.getByRole("tab", { name: "지나온" }).click();
  await page.getByRole("button", { name: "함께한 곳 기록하기" }).click();
  await expect(page.locator("[data-vaul-no-drag] .hamkke-map")).toBeVisible();
  await expect(page.locator("[data-vaul-no-drag] .leaflet-control-zoom")).toBeVisible();
  await page.getByPlaceholder("장소·주소 검색 (예: 성수역, 브루클린 브리지)").fill("브루클린");
  await page.getByRole("button", { name: "장소 검색" }).click();
  await page.getByRole("button", { name: /브루클린 브리지/ }).click();
  await expect(page.getByPlaceholder("예: 첫 데이트 카페")).toHaveValue("브루클린 브리지");
  await page.getByRole("button", { name: "선택한 위치로 기록" }).click();
  await expect(page.getByText("브루클린 브리지")).toBeVisible();

  // 스토리 <-> 모아보기 보기 전환 확인 후, 조용한 정리 배너를 통해 정보 미입력 뷰로 진입한다.
  await expect(page.getByRole("tab", { name: "스토리" })).toBeVisible();
  await page.getByRole("tab", { name: "모아보기" }).click();
  await expect(page.getByRole("tab", { name: "모아보기" })).toHaveAttribute(
    "aria-selected",
    "true",
  );

  await page.getByRole("button", { name: /정리가 필요한 사진·영상\s*1\s*건 보기/ }).click();

  // 같은 시간대 사진 위치 추천 카드(시간 범위 토글 + 일괄 적용) 확인.
  await expect(page.getByText("같은 시간대 사진 위치 추천")).toBeVisible();
  await expect(page.getByText("성수동 카페")).toBeVisible();
  await expect(page.getByText(/지우 사진 · 12분 차이/)).toBeVisible();
  await expect(page.getByRole("button", { name: "30분" })).toBeVisible();
  await expect(page.getByRole("button", { name: "1시간" })).toBeVisible();
  await expect(page.getByRole("button", { name: "3시간" })).toBeVisible();
  await page.getByRole("button", { name: "선택한 1건 위치 적용" }).click();
  await expect(page.getByText("1건의 위치를 적용했어요")).toBeVisible();

  const scanBtn = page.getByRole("button", { name: "원본에서 자동 불러오기 (1)" });
  await expect(scanBtn).toBeVisible();
  await scanBtn.click();
  await expect(page.getByText("1건 중 1건의 촬영일·위치를 채웠어요")).toBeVisible();
  await expect(scanBtn).toHaveCount(0);

  // 사진·영상 지도 탭에서 줌 컨트롤 노출 및 원본 보기 Lightbox가 지도 위에 쌓이는지 검증.
  await page.route("**/api/trpc/moment.mapPoints*", async (route) => {
    const isBatch = new URL(route.request().url()).searchParams.get("batch") === "1";
    const svgDataUrl =
      "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='120'%3E%3Crect width='120' height='120' fill='%23f2653a'/%3E%3C/svg%3E";
    const payload = {
      result: {
        data: {
          json: [
            {
              id: "moment-map-1",
              mediaUrl: svgDataUrl,
              mediaKind: "image",
              caption: "남산 야경",
              takenAt: "2026-05-01T12:00:00.000Z",
              createdAt: "2026-05-01T12:00:00.000Z",
              lat: 37.5512,
              lng: 126.9882,
              placeName: "남산타워",
              uploaderId: a.userId,
            },
          ],
        },
      },
    };
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(isBatch ? [payload] : payload),
    });
  });

  await page.getByRole("button", { name: "갤러리로 돌아가기" }).click();
  await page.getByRole("tab", { name: "지도" }).click();
  const mapEl = page.locator(".hamkke-map").first();
  await expect(mapEl).toBeVisible();
  await expect(mapEl.locator(".leaflet-control-zoom")).toBeVisible();
  await expect(page.getByRole("button", { name: "원본 보기" })).toHaveCount(0);
  const box = await mapEl.boundingBox();
  expect(box).not.toBeNull();

  // 전체화면 아틀라스 확장 -> 닫기 확인
  await page.getByRole("button", { name: "지도 크게 보기" }).click();
  await expect(page.getByRole("button", { name: "지도 닫기" })).toBeVisible();
  await page.getByRole("button", { name: "지도 닫기" }).click();
  await expect(page.getByRole("button", { name: "지도 크게 보기" })).toBeVisible();

  await mapEl.locator(".leaflet-marker-icon").first().click();
  await page.getByRole("button", { name: "원본 보기" }).click();
  await expect(page.getByRole("dialog", { name: "미디어 원본 보기" })).toBeVisible();
  const lightboxOnTop = await page.evaluate(
    ({ x, y }) => {
      const hit = document.elementFromPoint(x, y);
      return Boolean(hit && hit.closest('[role="dialog"]'));
    },
    { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 },
  );
  expect(lightboxOnTop).toBe(true);
  await page.keyboard.press("Escape");

  // 사진·영상 다중 업로드(35개 자동 분할 안내·썸네일 상한 + 중복 제외·일부 실패 후 실패 항목 재시도) UI 검증.
  let uploadSeq = 0;
  let failedOnce = false;
  const checkDupChunkSizes: number[] = [];
  await page.route("**/api/trpc/moment.checkDuplicates*", async (route) => {
    const url = new URL(route.request().url());
    const isBatch = url.searchParams.get("batch") === "1";
    const rawInput = url.searchParams.get("input") ?? "{}";
    const parsed = JSON.parse(rawInput) as Record<string, { json?: { hashes?: string[] } }> & {
      json?: { hashes?: string[] };
    };
    const hashes = (isBatch ? parsed["0"]?.json?.hashes : parsed.json?.hashes) ?? [];
    checkDupChunkSizes.push(hashes.length);
    // 3개 파일 업로드 검증에서만 두 번째 파일 해시를 이미 올라간 중복 파일로 응답한다.
    const dupHash = hashes.length === 3 && hashes[1] ? [hashes[1]] : [];
    const payload = {
      result: { data: { json: { inMoments: dupHash, reusableFromChat: [] } } },
    };
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(isBatch ? [payload] : payload),
    });
  });
  await page.route("**/api/trpc/moment.createUploadUrl*", async (route) => {
    const url = new URL(route.request().url());
    const isBatch = url.searchParams.get("batch") === "1";
    const count = isBatch ? url.pathname.split("/").pop()!.split(",").length : 1;
    const payloads = Array.from({ length: count }, () => {
      uploadSeq++;
      const key = `pending/moments/mock/file-${uploadSeq}`;
      return {
        result: { data: { json: { uploadUrl: `https://r2.mock.local/${key}`, key } } },
      };
    });
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(isBatch ? payloads : payloads[0]),
    });
  });
  await page.route("https://r2.mock.local/**", async (route) => {
    // 두 번째 실제 업로드(file-2)의 첫 시도를 403으로 실패시켜 재시도 UI를 확인한다.
    if (route.request().url().includes("file-2") && !failedOnce) {
      failedOnce = true;
      await route.fulfill({ status: 403 });
      return;
    }
    await route.fulfill({ status: 200 });
  });
  await page.route("**/api/trpc/moment.create*", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.includes("createUploadUrl")) {
      await route.fallback();
      return;
    }
    const isBatch = url.searchParams.get("batch") === "1";
    const count = isBatch ? url.pathname.split("/").pop()!.split(",").length : 1;
    const payloads = Array.from({ length: count }, (_, idx) => ({
      result: {
        data: {
          json: {
            id: `created-${uploadSeq}-${idx}`,
            mediaUrl: "data:image/png;base64,iVBORw0KGgo=",
            mediaKind: "image",
            prunedChatMediaCount: 0,
            dedupedChatMediaCount: 0,
          },
        },
      },
    }));
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(isBatch ? payloads : payloads[0]),
    });
  });

  // 35개 선택 시 최대 90개 한도로 전부 수용하고, checkDuplicates를 30+5 청크로 호출하며
  // 30개씩 자동 분할 고지 배너와 앞 24개 썸네일 메모리 보호 요약을 표시한다.
  await page.getByRole("button", { name: "사진·영상 올리기" }).click();
  let momentDrawer = page.getByRole("dialog", { name: "사진·영상 올리기" });
  await expect(momentDrawer).toBeVisible();
  const thirtyFiveFiles = Array.from({ length: 35 }, (_, i) => ({
    name: `trip-${i + 1}.png`,
    mimeType: "image/png",
    buffer: Buffer.from(`png-trip-photo-${i + 1}`),
  }));
  await momentDrawer.locator('input[type="file"]').setInputFiles(thirtyFiveFiles);
  await expect(momentDrawer.getByText("선택한 파일 35/90")).toBeVisible();
  await expect(momentDrawer.getByText(/30개씩 2묶음으로 나눠 올려요/)).toBeVisible();
  await expect(momentDrawer.getByText(/\+11개 더 선택됨/)).toBeVisible();
  expect(checkDupChunkSizes).toEqual([30, 5]);
  await page.keyboard.press("Escape");
  await expect(momentDrawer).toBeHidden();

  await page.getByRole("button", { name: "사진·영상 올리기" }).click();
  momentDrawer = page.getByRole("dialog", { name: "사진·영상 올리기" });
  await expect(momentDrawer).toBeVisible();
  await momentDrawer.locator('input[type="file"]').setInputFiles([
    { name: "one.png", mimeType: "image/png", buffer: Buffer.from("png-one-111") },
    { name: "dup.png", mimeType: "image/png", buffer: Buffer.from("png-dup-222") },
    { name: "retry.png", mimeType: "image/png", buffer: Buffer.from("png-retry-333") },
  ]);
  await expect(momentDrawer.getByText("선택한 파일 3/90")).toBeVisible();
  await expect(
    momentDrawer.getByText("이미 추억에 올라간 파일 1개는 자동으로 제외해요"),
  ).toBeVisible();
  await momentDrawer.getByRole("button", { name: "2개 올리기" }).click();

  // 1건 성공, 1건 실패 -> 실패 항목만 재시도 버튼이 떠야 한다.
  const retryBtn = momentDrawer.getByRole("button", { name: "실패한 1개 다시 올리기" });
  await expect(retryBtn).toBeVisible();
  await retryBtn.click();
  await expect(momentDrawer).toBeHidden();

  await context.close();
});

test("기존 계정은 새 패치노트 팝업을 계정당 1회만 보고 다음 방문엔 뜨지 않는다", async ({
  browser,
  baseURL,
}) => {
  const [a, b] = await createPairedCouple(["민수", "하늘"], {
    locale: "ko",
    timezones: ["Asia/Seoul", "Asia/Seoul"],
  });
  userIds.push(a.userId, b.userId);
  // 패치 발행(2026-12-13) 이전 가입한 기존 사용자 시뮬레이션.
  await setUserCreatedAt(a.userId, "2026-10-01T00:00:00.000Z");

  const context = await browser.newContext({ timezoneId: "Asia/Seoul", locale: "ko-KR" });
  await context.addCookies([{ ...a.sessionCookie, url: baseURL! }]);
  const page = await context.newPage();

  await page.goto("/home");
  const dialog = page.getByRole("dialog", { name: "함께가 새로워졌어요" });
  await expect(dialog).toBeVisible();
  const seenRes = page.waitForResponse(
    (res) => res.url().includes("profile.markPatchSeen") && res.status() === 200,
  );
  await dialog.getByRole("button", { name: "확인" }).click();
  await expect(dialog).toBeHidden();
  await seenRes;

  // 같은 계정으로 새로고침해도 다시 뜨지 않는다.
  await page.reload();
  await expect(page.getByRole("region", { name: "지금 우리" })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "함께가 새로워졌어요" })).toHaveCount(0);

  await context.close();
});
