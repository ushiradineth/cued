# shuclips

Upload already-cut gameplay MP4s, review a vertical export, and publish to YouTube Shorts, TikTok, and Instagram Reels. A macOS worker does the video conversion; the server stores files, runs the calendar, and publishes even while the Mac sleeps.

## Run locally

You need [Bun](https://bun.com/) 1.3.13 or later, plus `ffmpeg` and `ffprobe` on `PATH`.

1. Run `bun install --frozen-lockfile`. Copy `.env.example` to `.env`, restrict it to your user (`chmod 600 .env`), and fill the three required secrets. Generate each separately with `openssl rand -hex 32`.
2. Run `bun run start`. Open `http://127.0.0.1:7432` and sign in as `admin` with `SHUCLIPS_API_TOKEN` as the password.
3. In a second terminal, run `bun run worker`. Drop an MP4 on Queue. The worker starts with **Blur fit**, which preserves the whole frame and HUD. Switch to **Crop** to fill 9:16 with a chosen horizontal position. Neither mode trims the clip. The output preserves audio and the source frame rate up to 60 fps.
4. Review and approve the export. Save captions and platform options in Clip. Choose **Publish now** or schedule a date and time. Use Calendar to move a slot or fill daily slots for approved clips.

The server starts uploading at the slot in `SHUCLIPS_TIME_ZONE`; platform processing determines when the post becomes visible. By default, an unstarted slot missed by more than 15 minutes waits for a retry. Changing a treatment does not replace an export already scheduled. For unknown publish outcomes, verify the platform first and record the post URL in Clip. Automatic retries do not send a second final publish request when the first may have landed.

## Connect publishing accounts

Register each exact callback URI with its developer app: `<private-origin>/oauth/youtube/callback`, `/oauth/tiktok/callback`, or `/oauth/instagram/callback`. Set each client ID and secret in the server environment, then use **System → Connect** in a browser that can reach the private origin. A loopback setup is suitable for rendering and local testing; providers may require HTTPS callbacks and verified domains.

| Platform | What to set up |
|---|---|
| YouTube | Enable YouTube Data API v3 and use OAuth scopes `youtube.upload` and `youtube.readonly`. Some unverified API projects can upload only privately. Check the resulting visibility before relying on it for public posts. |
| TikTok | Use a developer app approved for your Direct Post use case, with Login Kit and `video.publish`. Verify the media domain or URL prefix for `PULL_FROM_URL`. Check the account, choose visibility, and consent before scheduling. [Unaudited posts are private](https://developers.tiktok.com/doc/content-sharing-guidelines), and private utilities for accounts you manage are ineligible under those guidelines. |
| Instagram | Switch to a Creator or Business account. Configure Instagram Login and `instagram_business_basic` / `instagram_business_content_publish`. Instagram Login does not require a Facebook Page. Meta fetches the Reel via a signed URL. |

If an account cannot auto-publish, **Mark for manual posting** pins the export for download. After posting it yourself, record its URL. Inbox delivery and privacy mismatches do not count as verified public posts.

## Use the CLI

`bun run ctl --help` lists commands. The CLI uses `SHUCLIPS_API_TOKEN` and `SHUCLIPS_URL` (defaults to `http://127.0.0.1:7432`). The compiled binaries expose the same commands under `shuclips ctl`.

```sh
bun run ctl add ./highlights/*.mp4
bun run ctl ls --status rendered --json
bun run ctl treat CLIP_ID --preset crop --x 0.5
bun run ctl approve CLIP_ID
bun run ctl schedule --auto --from 2026-12-02 --cadence daily@18:00
bun run ctl purge --dry-run
```

## Deploy on two machines

1. Run `just release` to produce Linux ARM64 and macOS ARM64 bundles under `dist/`. Start a server with `shuclips server`, a Mac worker with `shuclips worker`, and a CLI with `shuclips ctl`. For a standalone server bundle, set `SHUCLIPS_MIGRATIONS` to the absolute path of the included `src/db/migrations` directory.
2. On the storage host, build `docker build --platform linux/arm64 -t shuclips:local .`. Mount a data directory writable by UID/GID `10001` at `/app/data`, pass the protected server env file, and map ports to loopback (`127.0.0.1:7432:7432` and optionally `127.0.0.1:7433:7433`). Run with `--cap-drop=ALL --security-opt=no-new-privileges`. Have the private HTTPS proxy preserve the request path and set `SHUCLIPS_ORIGIN` to that origin. Restrict port **7432** to the private network; never tunnel it to the public Internet.
3. To enable provider media fetches, point a **separate** HTTPS hostname at port **7433** and route only `/m/`. This listener serves only `GET` and `HEAD` of exact signed exports, with byte ranges and two-hour expiry. It cannot handle the UI, OAuth, original media or API. Set `SHUCLIPS_PUBLIC_ORIGIN` and `SHUCLIPS_LINK_KEY`, then enable links in System. Disable proxy caching and redact signed paths in public access logs.
4. On the Mac, run the binary under a user LaunchAgent with `KeepAlive`, `ProcessType=Background`, and `ffmpeg` on `PATH`. Set `SHUCLIPS_URL` to the private HTTPS origin and supply only `SHUCLIPS_WORKER_TOKEN` through your secret store. A fresh lease is issued if the worker sleeps or disconnects; an old lease cannot replace somebody else's export.
5. Back up the SQLite database with `sqlite3 /path/to/db/shuclips.db '.backup /path/to/backup/shuclips.db'` and keep `SHUCLIPS_TOKEN_KEY` in the secret backup. Restore them together and pause publishing before examining old queued jobs. Originals stay for seven days after publishing is resolved or the clip is rejected; final exports stay for 30. Keep original recordings elsewhere if you need to reconstruct exports after disk loss.

Before switching from another publisher, check one scheduled post per platform with an eligible app and the intended account, visibility, and clip. Keep the previous publisher until this is confirmed. `just check` uses synthetic video and offline HTTP fixtures and does not touch provider accounts.

## Development

- `just fmt` formats TypeScript, JavaScript, and CSS. `just check` type-checks and runs the Bun tests, including the CLI-to-worker path with FFmpeg.
- To exercise the native build after `just release`, run `SHUCLIPS_TEST_BINARY="$PWD/dist/shuclips-darwin-arm64/shuclips" bun test test/workflow.test.ts` on macOS ARM64. On Linux ARM64, use the `shuclips-linux-arm64` directory instead.
- `bun run migrations` generates a new Drizzle migration after changing the schema. The server applies pending migrations at startup.
- `src/domain` owns clip approval and scheduling rules, `src/jobs` owns leases and publication state, and `src/platforms` owns provider-specific protocol behavior.
