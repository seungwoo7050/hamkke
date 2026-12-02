import "server-only";
import { after } from "next/server";

/**
 * Next.js 요청 컨텍스트 안에서는 응답을 먼저 보낸 뒤 백그라운드(after)로
 * 부수작업(푸시 발송, 데모 봇 응답, 만료 데모 정리)을 완료한다.
 * 테스트(Vitest) 등 요청 밖에서는 그대로 await해 결정론적 검증을 유지한다.
 */
export async function runAfterResponse(task: () => Promise<unknown>): Promise<void> {
  try {
    after(async () => {
      await task();
    });
  } catch {
    await task();
  }
}
