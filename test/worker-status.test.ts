import { expect, test } from "bun:test";
import { openDb } from "../src/db/client";
import { clips, renders } from "../src/db/schema";
import { lastRenderFailure, workerStatus } from "../src/web/system-model";
import { WorkerIndicator } from "../src/web/worker-status";

const now = 1_800_000_000_000;

test("worker status distinguishes missing, current, stale and offline heartbeats", () => {
  expect(workerStatus(null, null, now).state).toBe("unknown");
  expect(workerStatus({ seenAt: now - 59_999 }, null, now).state).toBe(
    "online",
  );
  expect(workerStatus({ seenAt: now - 60_000 }, null, now).state).toBe("stale");
  expect(workerStatus({ seenAt: now - 180_000 }, null, now).state).toBe(
    "offline",
  );
});

test("worker status exposes a recent render error without marking an offline worker online", () => {
  const failure = { clipId: "clip", at: now - 10_000 };
  expect(workerStatus({ seenAt: now }, failure, now)).toEqual({
    state: "error",
    failure,
  });
  expect(workerStatus({ seenAt: now - 180_000 }, failure, now).state).toBe(
    "offline",
  );
  expect(
    workerStatus({ seenAt: now }, { ...failure, at: now - 300_001 }, now).state,
  ).toBe("online");
});

test("only a recent real render failure raises the error, and a later success clears it", () => {
  const db = openDb(":memory:");
  try {
    db.insert(clips)
      .values({
        id: "clip",
        sha256: "hash",
        originalName: "sample.mp4",
        duration: 1,
        width: 1080,
        height: 1920,
        fps: 30,
        createdAt: now - 500_000,
      })
      .run();
    function render(
      version: number,
      at: number,
      status: "failed" | "ready",
      failure?: string,
    ) {
      db.insert(renders)
        .values({
          id: `render-${version}`,
          clipId: "clip",
          version,
          preset: "blur_fit",
          cropX: 0.5,
          status,
          failure,
          createdAt: at,
          updatedAt: at,
        })
        .run();
    }
    render(1, now - 300_001, "failed", "FFmpeg exited.");
    render(2, now - 1, "failed", "Clip rejected.");
    render(3, now - 2, "failed", "Superseded by a new treatment.");
    expect(lastRenderFailure(db, now)).toBeNull();

    render(4, now - 10, "failed", "FFmpeg exited.");
    expect(lastRenderFailure(db, now)).toEqual({
      clipId: "clip",
      at: now - 10,
    });

    render(5, now - 5, "ready");
    expect(lastRenderFailure(db, now)).toBeNull();
  } finally {
    db.$client.close();
  }
});

test("the indicator has readable text and a title, independent of color", () => {
  const html = String(WorkerIndicator({ status: { state: "unknown" } }));
  expect(html).toContain("Worker unknown");
  expect(html).toContain('title="No worker heartbeat received yet"');
  expect(html).toContain('aria-hidden="true"');
  expect(html).not.toContain("ago");
});
