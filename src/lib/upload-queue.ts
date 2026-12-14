export type QueueItemResult<R> = { ok: true; value: R } | { ok: false; error: unknown };

export type UploadQueuePhase = "uploading" | "registering" | "done" | "error";

/**
 * 대량 업로드(최대 30개) 클라이언트 파이프라인.
 * - R2 presigned PUT(upload)은 최대 concurrency(기본 3)개로 병렬 실행해 전송 속도를 확보하고,
 * - DB 등록(register)은 직렬(1개) 체인으로 흘려 서버 advisory lock(20초 타임아웃) 경합을 원천 차단한다.
 * - 항목별 오류를 격리해 나머지 항목은 계속 완료되며, 호출 측에서 실패 항목만 재실행할 수 있다.
 */
export async function runUploadQueue<T, U, R>(
  items: readonly T[],
  options: {
    concurrency?: number;
    upload: (item: T, index: number) => Promise<U>;
    register: (item: T, uploaded: U, index: number) => Promise<R>;
    onStatus?: (index: number, phase: UploadQueuePhase, error?: unknown) => void;
  },
): Promise<QueueItemResult<R>[]> {
  const { concurrency = 3, upload, register, onStatus } = options;
  const results = new Array<QueueItemResult<R>>(items.length);
  if (items.length === 0) return results;

  let nextIndex = 0;
  let registerTail: Promise<void> = Promise.resolve();

  function enqueueRegister(item: T, uploaded: U, index: number): Promise<R> {
    const run = registerTail.then(async () => {
      onStatus?.(index, "registering");
      return register(item, uploaded, index);
    });
    // 체인 자체는 앞 항목 실패로 끊어지지 않게 삼킨다.
    registerTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function worker() {
    while (true) {
      const idx = nextIndex;
      if (idx >= items.length) return;
      nextIndex = idx + 1;
      const item = items[idx]!;
      try {
        onStatus?.(idx, "uploading");
        const uploaded = await upload(item, idx);
        const value = await enqueueRegister(item, uploaded, idx);
        results[idx] = { ok: true, value };
        onStatus?.(idx, "done");
      } catch (err) {
        results[idx] = { ok: false, error: err };
        onStatus?.(idx, "error", err);
      }
    }
  }

  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}
