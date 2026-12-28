import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, stat, unlink } from "node:fs/promises";
import { basename } from "node:path";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import { z } from "zod";
import type { Action } from "../web/actions";

const help = `Usage: cued ctl <command>

  add <file...>
  ls [--status STATUS] [--json]
  show <clip-id>
  calendar [--week YYYY-MM-DD]
  system
  oauth --platform PLATFORM
  download <clip-id> [--out PATH]
  treat <clip-id...|--all> --preset crop|blur_fit [--x 0.5]
  render <clip-id...|--all-treated>
  approve|reject <clip-id...>
  caption <clip-id> --platform PLATFORM [--title TEXT] [--caption TEXT|--file PATH]
      [--privacy VALUE] [--made-for-kids] [--comments] [--duet] [--stitch]
      [--share-to-feed] [--consent]
      [--disclose-commercial] [--brand-organic] [--brand-content]; use --no-<flag> to set false.
      With TikTok --consent, include the caption or fallback title being confirmed.
  schedule <clip-id...> --when YYYY-MM-DDTHH:mm [--platform PLATFORM...]
  schedule --auto --from YYYY-MM-DD --cadence daily@HH:mm [--platform PLATFORM...]
  publish-now <clip-id...> --yes [--platform PLATFORM...]
  move <post-id> --when YYYY-MM-DDTHH:mm
  retry|cancel|manual <clip-id> --platform PLATFORM
  resolve <clip-id> --platform PLATFORM --posted URL
  links-on|links-off
  purge [--dry-run]

PLATFORM is youtube, tiktok, or instagram. Schedule and publish default to all three.
--all-treated selects editable clips whose saved treatment changed from the initial version.
Set CUED_API_TOKEN and optionally CUED_URL (default http://127.0.0.1:7432).`;

const platform = z.enum(["youtube", "tiktok", "instagram"]);
const preset = z.enum(["crop", "blur_fit"]);
const summary = z.object({
  id: z.string(),
  originalName: z.string(),
  status: z.string(),
});
const selectable = summary.extend({
  version: z.number(),
  hasOriginal: z.boolean(),
});
const upload = z.object({
  id: z.string().min(1),
  offset: z.int().nonnegative(),
  chunkSize: z.int().positive(),
});
const apiError = z.object({ error: z.string() });
const platformFlag = { type: "string", multiple: true } as const;
const str = { type: "string" } as const;
const bool = { type: "boolean" } as const;

function fail(message: string): never {
  throw new Error(message);
}

function output(value: unknown) {
  if (value !== undefined) console.log(JSON.stringify(value, null, 2));
}

function makeClient() {
  const base = new URL(process.env.CUED_URL || "http://127.0.0.1:7432");
  if (
    !["http:", "https:"].includes(base.protocol) ||
    base.username ||
    base.password
  )
    fail("CUED_URL must be an HTTP(S) URL without credentials.");
  const token = process.env.CUED_API_TOKEN;
  if (!token) fail("Set CUED_API_TOKEN first.");

  async function request(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${token}`);
    const response = await fetch(new URL(path, base), {
      ...init,
      headers,
      redirect: "error",
    });
    if (!response.ok) {
      const body = apiError.safeParse(await response.json().catch(() => null));
      fail(
        body.success
          ? body.data.error
          : `HTTP ${response.status} ${response.statusText}`,
      );
    }
    return response;
  }

  async function json(path: string, init?: RequestInit): Promise<unknown> {
    const response = await request(path, init);
    if (response.status === 204) return;
    return response.json();
  }

  const post = (path: string, data?: object) =>
    json(path, {
      method: "POST",
      ...(data === undefined
        ? {}
        : {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(data),
          }),
    });
  return { request, json, post };
}

function need(value: string | undefined, flag: string) {
  return value || fail(`Expected ${flag}.`);
}

function one(ids: string[], name = "clip ID") {
  if (ids.length !== 1) fail(`Expected exactly one ${name}.`);
  return ids[0];
}

function many(ids: string[], name = "clip ID") {
  if (!ids.length) fail(`Expected at least one ${name}.`);
  return [...new Set(ids)];
}

function none(ids: string[]) {
  if (ids.length) fail(`Unexpected argument: ${ids[0]}`);
}

function check<T>(schema: z.ZodType<T>, value: unknown, message: string) {
  const parsed = schema.safeParse(value);
  if (!parsed.success) fail(message);
  return parsed.data;
}

function asPlatform(value?: string) {
  return check(
    platform,
    value,
    "Expected --platform youtube, tiktok, or instagram.",
  );
}

function asPlatforms(values: string[] = platform.options) {
  return [
    ...new Set(values.flatMap((value) => value.split(",")).map(asPlatform)),
  ];
}

function localWhen(value?: string) {
  if (!value || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value))
    fail("Expected --when YYYY-MM-DDTHH:mm (server-local time).");
  return value;
}

async function add(client: ReturnType<typeof makeClient>, path: string) {
  const info = await stat(path);
  if (!info.isFile() || !info.size) fail(`${path}: expected a nonempty file.`);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  const sha256 = hash.digest("hex");
  const { size } = info;
  const state = check(
    upload,
    await client.post("/uploads", {
      name: basename(path),
      size,
      fingerprint: sha256,
    }),
    "Invalid upload initialization response.",
  );
  if (state.offset > size) fail("Server upload offset exceeds file size.");
  const url = `/uploads/${encodeURIComponent(state.id)}`;
  for (let offset = state.offset; offset < size;) {
    const end = Math.min(offset + state.chunkSize, size);
    // Compiled Bun's fetch can send past the end of a file-backed slice.
    const body = await Bun.file(path).slice(offset, end).arrayBuffer();
    if (body.byteLength !== end - offset)
      fail(`${path}: file size changed during upload.`);
    const response = await client.request(url, {
      method: "PUT",
      headers: {
        "Upload-Offset": String(offset),
        "Content-Type": "application/octet-stream",
      },
      body,
    });
    let next: number | undefined;
    if (response.headers.get("Content-Type")?.startsWith("application/json")) {
      next = check(
        z.object({ offset: z.int() }),
        await response.json(),
        "Invalid upload offset response.",
      ).offset;
    } else {
      const header = response.headers.get("Upload-Offset");
      next = header === null ? undefined : Number(header);
      await response.body?.cancel();
    }
    if (next !== undefined && next !== end)
      fail("Unexpected server upload offset; rerun add to resume.");
    offset = end;
  }
  return client.post(`${url}/finish`, { sha256 });
}

async function download(
  client: ReturnType<typeof makeClient>,
  id: string,
  path: string,
) {
  const file = await open(path, "wx");
  try {
    const response = await client.request(
      `/clips/${encodeURIComponent(id)}/media/export?download=1`,
    );
    const reader =
      response.body?.getReader() ?? fail("Server returned no export data.");
    await pipeline(async function* () {
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) return;
          yield chunk.value;
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    }, file.createWriteStream());
  } catch (error) {
    await file.close().catch(() => {});
    await unlink(path).catch(() => {});
    throw error;
  }
  console.log(path);
}

async function run(args: string[]) {
  const [command, ...argv] = args;
  if (
    !command ||
    command === "help" ||
    command === "--help" ||
    command === "-h" ||
    argv[0] === "--help"
  ) {
    console.log(help);
    return;
  }
  const parse = <
    T extends NonNullable<Parameters<typeof parseArgs>[0]>["options"],
  >(
    options: T,
  ) =>
    parseArgs({
      args: argv,
      options,
      allowPositionals: true,
      allowNegative: true,
    });
  const action = (data: Action) => makeClient().post("/api/action", data);
  const clipList = (status?: string) =>
    makeClient().json(
      `/api/clips${status ? `?status=${encodeURIComponent(status)}` : ""}`,
    );
  const selected = async (
    ids: string[],
    bulk: boolean | undefined,
    treated: boolean,
  ) => {
    if (!bulk) return many(ids);
    none(ids);
    const clips = check(
      z.array(selectable),
      await clipList(),
      "Invalid clip list response.",
    );
    const eligible = clips.filter(
      (clip) =>
        clip.hasOriginal &&
        clip.status !== "rejected" &&
        (!treated || clip.version > 1),
    );
    return many(
      eligible.map((clip) => clip.id),
      "matching clip ID",
    );
  };

  switch (command) {
    case "add": {
      const { positionals } = parse({});
      for (const path of many(positionals, "file path"))
        output(await add(makeClient(), path));
      return;
    }
    case "ls": {
      const { values, positionals } = parse({ status: str, json: bool });
      none(positionals);
      const result = await clipList(values.status);
      if (values.json) return output(result);
      const clips = check(
        z.array(summary),
        result,
        "Invalid clip list response.",
      );
      for (const clip of clips)
        console.log(`${clip.id}\t${clip.status}\t${clip.originalName}`);
      return;
    }
    case "show": {
      const { positionals } = parse({ json: bool });
      return output(
        await makeClient().json(
          `/api/clips/${encodeURIComponent(one(positionals))}`,
        ),
      );
    }
    case "calendar": {
      const { values, positionals } = parse({ week: str, json: bool });
      none(positionals);
      return output(
        await makeClient().json(
          `/api/calendar${values.week ? `?week=${encodeURIComponent(values.week)}` : ""}`,
        ),
      );
    }
    case "system": {
      none(parse({ json: bool }).positionals);
      return output(await makeClient().json("/api/system"));
    }
    case "oauth": {
      const { values, positionals } = parse({ platform: str });
      const name =
        values.platform === undefined
          ? one(positionals, "platform")
          : values.platform;
      if (values.platform !== undefined) none(positionals);
      const result = await makeClient().post(`/api/oauth/${asPlatform(name)}`);
      console.log(
        check(
          z.object({ url: z.string() }),
          result,
          "Server returned no OAuth URL.",
        ).url,
      );
      return;
    }
    case "download": {
      const { values, positionals } = parse({ out: { ...str, short: "o" } });
      const id = one(positionals);
      return download(
        makeClient(),
        id,
        values.out ?? `${encodeURIComponent(id)}.mp4`,
      );
    }
    case "treat": {
      const { values, positionals } = parse({ all: bool, preset: str, x: str });
      const treatment = check(
        preset,
        values.preset,
        "Expected --preset crop or blur_fit.",
      );
      const cropX =
        values.x === undefined
          ? undefined
          : Number(need(values.x.trim(), "--x"));
      if (
        cropX !== undefined &&
        (!Number.isFinite(cropX) || cropX < 0 || cropX > 1)
      )
        fail("--x must be between 0 and 1.");
      return output(
        await action({
          action: "treat",
          ids: await selected(positionals, values.all, false),
          preset: treatment,
          cropX,
        }),
      );
    }
    case "render": {
      const { values, positionals } = parse({ "all-treated": bool });
      return output(
        await action({
          action: "render",
          ids: await selected(positionals, values["all-treated"], true),
        }),
      );
    }
    case "approve":
    case "reject":
      return output(
        await action({ action: command, ids: many(parse({}).positionals) }),
      );
    case "caption": {
      const { values, positionals } = parse({
        platform: str,
        title: str,
        caption: str,
        file: str,
        privacy: str,
        "made-for-kids": bool,
        comments: bool,
        duet: bool,
        stitch: bool,
        "share-to-feed": bool,
        consent: bool,
        "disclose-commercial": bool,
        "brand-organic": bool,
        "brand-content": bool,
      });
      const id = one(positionals);
      const target = asPlatform(values.platform);
      if (values.file !== undefined && values.caption !== undefined)
        fail("Use --file or --caption, not both.");
      const caption =
        values.file === undefined
          ? values.caption
          : await Bun.file(values.file).text();
      const options = {
        privacy: values.privacy,
        madeForKids: values["made-for-kids"],
        comments: values.comments,
        duet: values.duet,
        stitch: values.stitch,
        shareToFeed: values["share-to-feed"],
        consent: values.consent,
        discloseCommercial: values["disclose-commercial"],
        brandOrganic: values["brand-organic"],
        brandContent: values["brand-content"],
      };
      const hasOptions = Object.values(options).some(
        (value) => value !== undefined,
      );
      if (caption === undefined && values.title === undefined && !hasOptions)
        fail("Specify a caption, title, or platform option.");
      return output(
        await action({
          action: "caption",
          id,
          platform: target,
          title: values.title,
          caption,
          options: hasOptions ? options : undefined,
        }),
      );
    }
    case "schedule":
    case "auto": {
      const { values, positionals } = parse({
        auto: bool,
        from: str,
        cadence: str,
        when: str,
        platform: platformFlag,
      });
      const platforms = asPlatforms(values.platform);
      if (values.auto || command === "auto") {
        none(positionals);
        if (values.when !== undefined)
          fail("Use --from and --cadence with --auto, not --when.");
        const date = need(values.from, "--from YYYY-MM-DD");
        if (!/^\d{4}-\d\d-\d\d$/.test(date))
          fail("Expected --from YYYY-MM-DD.");
        const time = /^daily@((?:[01]\d|2[0-3]):[0-5]\d)$/.exec(
          values.cadence ?? "",
        )?.[1];
        if (!time) fail("Expected --cadence daily@HH:mm.");
        return output(await action({ action: "auto", date, time, platforms }));
      }
      if (values.from !== undefined || values.cadence !== undefined)
        fail("--from and --cadence require --auto.");
      return output(
        await action({
          action: "schedule",
          ids: many(positionals),
          when: localWhen(values.when),
          platforms,
        }),
      );
    }
    case "publish":
    case "publish-now": {
      const { values, positionals } = parse({
        yes: bool,
        platform: platformFlag,
      });
      if (!values.yes) fail("Publishing immediately requires --yes.");
      return output(
        await action({
          action: "publish",
          ids: many(positionals),
          platforms: asPlatforms(values.platform),
        }),
      );
    }
    case "move": {
      const { values, positionals } = parse({ when: str });
      return output(
        await action({
          action: "move",
          id: one(positionals, "post ID"),
          when: localWhen(values.when),
        }),
      );
    }
    case "retry":
    case "cancel":
    case "manual": {
      const { values, positionals } = parse({ platform: str });
      return output(
        await action({
          action: command,
          id: one(positionals),
          platform: asPlatform(values.platform),
        }),
      );
    }
    case "resolve": {
      const { values, positionals } = parse({ platform: str, posted: str });
      return output(
        await action({
          action: "resolve",
          id: one(positionals),
          platform: asPlatform(values.platform),
          url: need(values.posted, "--posted URL"),
        }),
      );
    }
    case "links-on":
    case "links-off":
      none(parse({}).positionals);
      return output(
        await action({
          action: command === "links-on" ? "links_on" : "links_off",
        }),
      );
    case "purge": {
      const { values, positionals } = parse({ "dry-run": bool });
      none(positionals);
      return output(
        await action({ action: "purge", dryRun: values["dry-run"] ?? false }),
      );
    }
    default:
      fail(`Unknown command: ${command}. See cued ctl --help.`);
  }
}

export async function main(args = process.argv.slice(2)) {
  try {
    await run(args);
  } catch (error) {
    console.error(
      `cued ctl: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}

if (import.meta.main) await main();
