import { describe, expect, it } from "vitest";
import {
  chunkArray,
  runChunkedUploadQueue,
  runUploadQueue,
  type UploadQueuePhase,
} from "./upload-queue";

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("runUploadQueue", () => {
  it("R2 업로드는 최대 concurrency(3) 병렬로 돌리고 DB 등록은 직렬(1)로 실행한다", async () => {
    let activeUploads = 0;
    let maxActiveUploads = 0;
    let activeRegisters = 0;
    let maxActiveRegisters = 0;

    const items = [1, 2, 3, 4, 5, 6, 7];
    const results = await runUploadQueue(items, {
      concurrency: 3,
      upload: async (n) => {
        activeUploads++;
        maxActiveUploads = Math.max(maxActiveUploads, activeUploads);
        await delay(15);
        activeUploads--;
        return `key-${n}`;
      },
      register: async (n, key) => {
        activeRegisters++;
        maxActiveRegisters = Math.max(maxActiveRegisters, activeRegisters);
        await delay(10);
        activeRegisters--;
        return `${n}:${key}`;
      },
    });

    expect(maxActiveUploads).toBeGreaterThan(1);
    expect(maxActiveUploads).toBeLessThanOrEqual(3);
    expect(maxActiveRegisters).toBe(1);
    expect(results).toEqual(items.map((n) => ({ ok: true, value: `${n}:key-${n}` })));
  });

  it("일부 항목이 실패해도 나머지를 끝까지 처리하고 단계 콜백을 순서대로 호출한다", async () => {
    const phases: Record<number, UploadQueuePhase[]> = {};
    const results = await runUploadQueue(["a", "b", "c"], {
      concurrency: 2,
      onStatus: (idx, phase) => {
        phases[idx] = [...(phases[idx] ?? []), phase];
      },
      upload: async (item) => {
        if (item === "b") throw new Error("network");
        return `u-${item}`;
      },
      register: async (_item, uploaded) => uploaded,
    });

    expect(results[0]).toEqual({ ok: true, value: "u-a" });
    expect(results[1]?.ok).toBe(false);
    expect(results[2]).toEqual({ ok: true, value: "u-c" });
    expect(phases[0]).toEqual(["uploading", "registering", "done"]);
    expect(phases[1]).toEqual(["uploading", "error"]);
    expect(phases[2]).toEqual(["uploading", "registering", "done"]);
  });
});

describe("chunkArray / runChunkedUploadQueue", () => {
  it("65개 항목을 30개씩 3묶음(30, 30, 5)으로 순차 분할하고 전역 인덱스를 유지한다", async () => {
    const items = Array.from({ length: 65 }, (_, i) => i);
    expect(chunkArray(items, 30).map((c) => c.length)).toEqual([30, 30, 5]);

    const events: string[] = [];
    const seenGlobalIndices: number[] = [];

    const results = await runChunkedUploadQueue(items, {
      chunkSize: 30,
      concurrency: 3,
      onChunkStart: (c, total) => events.push(`start:${c}/${total}`),
      onChunkComplete: (c, total, res) => events.push(`end:${c}/${total}:${res.length}`),
      onStatus: (globalIdx, phase) => {
        if (phase === "done" || phase === "error") seenGlobalIndices.push(globalIdx);
      },
      upload: async (n) => {
        if (n === 31) throw new Error("fail-31");
        return `k-${n}`;
      },
      register: async (n, key) => `${n}:${key}`,
    });

    expect(events).toEqual([
      "start:0/3",
      "end:0/3:30",
      "start:1/3",
      "end:1/3:30",
      "start:2/3",
      "end:2/3:5",
    ]);
    expect(results).toHaveLength(65);
    expect(results[0]).toEqual({ ok: true, value: "0:k-0" });
    expect(results[31]?.ok).toBe(false);
    expect(results[64]).toEqual({ ok: true, value: "64:k-64" });
    expect(seenGlobalIndices.sort((a, b) => a - b)).toEqual(items);
  });
});
