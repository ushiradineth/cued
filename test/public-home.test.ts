import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config";
import { openDb } from "../src/db/client";
import { MediaStore } from "../src/media/store";
import { createApp } from "../src/web/app";

const pages = [
  ["index.html", "index.html", "text/html; charset=utf-8"],
  ["terms.html", "terms.html", "text/html; charset=utf-8"],
  ["privacy.html", "privacy.html", "text/html; charset=utf-8"],
  ["site.css", "site.css", "text/css; charset=utf-8"],
] as const;

test("embedded public site copies stay in sync with docs", async () => {
  for (const [file] of pages) {
    expect(await Bun.file(`src/web/site/${file}`).text()).toBe(
      await Bun.file(`docs/${file}`).text(),
    );
  }
});

test("signed-out visitors get public pages while dashboard routes stay protected", async () => {
  const data = await mkdtemp(join(tmpdir(), "cued-public-home-"));
  const db = openDb(":memory:");
  const config = loadConfig({
    CUED_DATA: data,
    CUED_API_TOKEN: "a".repeat(32),
    CUED_WORKER_TOKEN: "w".repeat(32),
    CUED_TOKEN_KEY: "11".repeat(32),
  });
  const { app } = createApp(db, config, new MediaStore(data, 0));
  const request = (path: string, init?: RequestInit) => app.request(path, init);
  try {
    const home = await request("/");
    const homeHtml = await home.text();
    expect(home.status).toBe(200);
    expect(home.headers.get("content-type")).toContain("text/html");
    expect(home.headers.get("content-security-policy")).toContain(
      "default-src 'none'",
    );
    expect(homeHtml).toContain('<a href="/signin">Sign in</a>');
    expect(homeHtml).not.toContain("<!-- cued:sign-in -->");
    expect(homeHtml).toContain("self-hosted tool");

    const head = await request("/", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-type")).toContain("text/html");

    for (const [route, file, type] of [
      ["/terms", "terms.html", "text/html; charset=utf-8"],
      ["/privacy", "privacy.html", "text/html; charset=utf-8"],
      ["/site.css", "site.css", "text/css; charset=utf-8"],
    ] as const) {
      const response = await request(route);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe(type);
      expect(response.headers.get("content-security-policy")).toContain(
        "style-src 'self'",
      );
      expect(await response.text()).toBe(
        await readFile(`docs/${file}`, "utf8"),
      );
      expect((await request(route, { method: "HEAD" })).status).toBe(200);
    }

    const signIn = await request("/signin", {
      method: "POST",
      headers: { Origin: config.appOrigin },
      body: new URLSearchParams({
        username: "admin",
        password: config.apiToken,
      }),
    });
    expect(signIn.status).toBe(303);
    expect(signIn.headers.get("location")).toBe("/");
    const cookie = signIn.headers.get("set-cookie")?.split(";", 1)[0];
    expect(cookie).toBeTruthy();
    const signedIn = await request("/", { headers: { Cookie: cookie! } });
    expect(signedIn.status).toBe(200);
    const signedInHtml = await signedIn.text();
    expect(signedInHtml).toContain("Queue");
    expect(signedInHtml).not.toContain("self-hosted tool");
    const signInPage = await request("/signin");
    const signInHtml = await signInPage.text();
    expect(signInHtml).toContain('href="/terms"');
    expect(signInHtml).toContain('href="/privacy"');
    expect(signInHtml).toContain('class="wordmark" href="/"');
    expect(signInHtml).not.toContain("Private dashboard");

    const bearerHome = await request("/", {
      headers: { Authorization: `Bearer ${config.apiToken}` },
    });
    expect(bearerHome.status).toBe(200);
    expect(await bearerHome.text()).toContain("Queue");

    expect((await request("/calendar")).status).toBe(303);
    expect((await request("/api/clips")).status).toBe(401);
    expect((await request("/worker/claim", { method: "POST" })).status).toBe(
      401,
    );
    expect(
      (await request("/oauth/tiktok/start", { method: "POST" })).status,
    ).toBe(401);
    expect(
      (await request(`/clips/${crypto.randomUUID()}/media/export`)).status,
    ).toBe(401);
  } finally {
    db.$client.close();
    await rm(data, { recursive: true, force: true });
  }
});
