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

/** 배열을 size 길이의 연속 청크로 분할한다. */
export function chunkArray<T>(items: readonly T[], size: number): T[][] {
  if (items.length === 0) return [];
  const step = Math.max(1, Math.floor(size));
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += step) {
    out.push(items.slice(i, i + step));
  }
  return out;
}

/**
 * 31~90개 대량 업로드를 chunkSize(기본 30)개씩 순차 묶음으로 분할해 실행한다.
 * 각 묶음 안에서는 runUploadQueue(R2 병렬 3 × DB 등록 직렬 1)를 그대로 재사용하며,
 * 콜백의 index는 원본 items 기준 전역 인덱스로 변환해 전달한다.
 */
export async function runChunkedUploadQueue<T, U, R>(
  items: readonly T[],
  options: {
    chunkSize?: number;
    concurrency?: number;
    upload: (item: T, index: number) => Promise<U>;
    register: (item: T, uploaded: U, index: number) => Promise<R>;
    onStatus?: (index: number, phase: UploadQueuePhase, error?: unknown) => void;
    onChunkStart?: (chunkIndex: number, totalChunks: number) => void;
    onChunkComplete?: (
      chunkIndex: number,
      totalChunks: number,
      results: QueueItemResult<NoInfer<R>>[],
    ) => void;
  },
): Promise<QueueItemResult<R>[]> {
  const {
    chunkSize = 30,
    concurrency = 3,
    upload,
    register,
    onStatus,
    onChunkStart,
    onChunkComplete,
  } = options;
  if (items.length === 0) return [];

  const chunks = chunkArray(items, chunkSize);
  const allResults = new Array<QueueItemResult<R>>(items.length);
  let offset = 0;

  for (let c = 0; c < chunks.length; c++) {
    const chunk = chunks[c]!;
    const baseOffset = offset;
    onChunkStart?.(c, chunks.length);
    const chunkResults = await runUploadQueue(chunk, {
      concurrency,
      upload: (item, localIdx) => upload(item, baseOffset + localIdx),
      register: (item, uploaded, localIdx) => register(item, uploaded, baseOffset + localIdx),
      onStatus: (localIdx, phase, err) => onStatus?.(baseOffset + localIdx, phase, err),
    });
    for (let i = 0; i < chunkResults.length; i++) {
      allResults[baseOffset + i] = chunkResults[i]!;
    }
    onChunkComplete?.(c, chunks.length, chunkResults);
    offset += chunk.length;
  }

  return allResults;
}
