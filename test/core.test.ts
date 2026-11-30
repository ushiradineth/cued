import { describe, expect, test } from "bun:test";
import { openDb } from "../src/db/client";
import { claim, enqueue, renew } from "../src/jobs/leases";
import { localToMillis, weekOf } from "../src/domain/time";
import { signedPath, verifyLink } from "../src/media/links";

describe("render job leases", () => {
  test("a sleeping worker cannot renew or complete its replacement's lease", () => {
    const db = openDb(":memory:");
    enqueue(db, "render", "render-1", 20);
    expect(claim(db, "render", "first", 19, 30)).toBeNull();
    const first = claim(db, "render", "first", 20, 30)!;
    expect(claim(db, "render", "next", 49, 30)).toBeNull();
    const next = claim(db, "render", "next", 50, 30)!;
    expect(next.refId).toBe("render-1");
    expect(next.leaseToken).not.toBe(first.leaseToken);
    expect(() =>
      renew(db, first.id, "render", first.leaseToken!, 51, 30),
    ).toThrow();
    expect(() =>
      renew(db, next.id, "render", next.leaseToken!, 51, 30),
    ).not.toThrow();
    db.$client.close();
  });
});

test("schedule rejects nonexistent and ambiguous DST times", () => {
  const zone = "America/New_York";
  expect(localToMillis("2026-12-02T08:30", zone)).toBe(
    Date.parse("2026-12-02T13:30:00Z"),
  );
  expect(() => localToMillis("2026-03-08T02:30", zone)).toThrow();
  expect(() => localToMillis("2026-11-01T01:30", zone)).toThrow();
  expect(weekOf("2026-12-02", zone)).toBe("2026-11-30");
});

test("public links select one export and survive repeated fetches only before expiry", () => {
  const key = Buffer.alloc(32, 11);
  const id = crypto.randomUUID();
  const now = 160_000;
  const path = signedPath(key, id, now);
  expect(verifyLink(key, path, now)).toBe(id);
  expect(verifyLink(key, path, now + 1)).toBe(id);
  expect(
    verifyLink(key, path.replace(id, crypto.randomUUID()), now),
  ).toBeNull();
  expect(verifyLink(key, path, now + 86_400_000)).toBeNull();
});
