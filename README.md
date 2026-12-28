# cued

cued turns gameplay clips you've already cut into vertical MP4s. Keep the whole frame, crop to fill 9:16, or reuse a saved layout. Review and approve the export before scheduling it for YouTube Shorts, TikTok, or Instagram Reels. Your server stores the clips and runs the posting calendar; an FFmpeg worker renders the video.

You don't need a social account to render and review. [Direct publishing](#connect-publishing-accounts) requires an eligible developer app and account. If it isn't available, download the MP4 and post it yourself.

[Project site](https://cued.ushira.com/)

## Run locally

You need [Bun](https://bun.com/) 1.3.13 or later, plus `ffmpeg` and `ffprobe` on `PATH`. Run both the server and worker on the same machine for this setup.

1. Run `bun install --frozen-lockfile`. Copy `.env.example` to `.env`, restrict it to your user (`chmod 600 .env`), and set `CUED_API_TOKEN`, `CUED_WORKER_TOKEN`, and `CUED_TOKEN_KEY`. Generate each value separately with `openssl rand -hex 32`.
2. Run `bun run start`. Open `http://127.0.0.1:7432` and sign in as `admin` with `CUED_API_TOKEN` as the password.
3. In a second terminal, run `bun run worker`. Upload an MP4, MOV, or MKV in **Queue**. When the render finishes, open the clip to watch the vertical MP4.

**Blur fit** keeps the whole frame and HUD; **Crop** fills 9:16. **Normalize volume** is on for new clips. Saving a changed treatment creates a new export without touching the source. Exports keep the first audio track, if present, and the source frame rate up to 60 fps. Existing export versions retain their original audio treatment.

### Reuse a video layout

1. In **Formats**, choose a reference clip and use **Draw gameplay crop** to frame the action. Gameplay fills the width of the vertical export, with blur above and below.
2. Draw, move, or resize the source selections for gameplay and the optional kill feed. The vertical preview controls where they appear in the export; use **Center feed horizontally** to align the feed to the frame.
3. Use **Save format** to keep a reusable layout or **Duplicate format** to copy a saved layout. In Clip → Framing, choose **Custom format**, pick the saved format and select **Save & render**. **Adjust layout** changes the framing for that clip only. Updating or deleting a saved format does not change an earlier render or a scheduled post.

Upgrade the worker along with the server. Older workers can still handle ordinary renders they support, but skip jobs that require normalization or custom formats they do not support.

## Connect publishing accounts

1. Register the exact callback URI in each developer console. Append `/oauth/youtube/callback`, `/oauth/tiktok/callback`, or `/oauth/instagram/callback` to your `CUED_ORIGIN`. Do not use a redirect alias or the public media hostname. A loopback setup is suitable for local rendering and testing; providers may require HTTPS callbacks and domain verification.
2. Set `CUED_<PLATFORM>_CLIENT_ID` and `CUED_<PLATFORM>_CLIENT_SECRET` in the protected server environment, where `<PLATFORM>` is `YOUTUBE`, `TIKTOK`, or `INSTAGRAM`. TikTok calls its client ID the client key. Restart the server or redeploy the container so it reads these values. Never share these secrets in chat or commit them.
3. On a device that can reach the private origin, open **System** and click **Connect** for the account. Authorize with the account you want to publish from, then check that System shows it as connected. Resume publishing for your test posts before relying on the scheduler unattended. Instagram and TikTok also need a separate publicly reachable signed-media origin for automatic posting.

| Platform | What to set up |
|---|---|
| YouTube | Enable YouTube Data API v3 and use OAuth scopes `youtube.upload` and `youtube.readonly`. Some unverified API projects can upload only privately. Check the resulting visibility before relying on it for public posts. |
| TikTok | Use a developer app approved for your Direct Post use case, with Login Kit and `video.publish`. Verify the media domain or URL prefix for `PULL_FROM_URL`. Check the account, choose visibility, and consent before scheduling. [Unaudited posts are private](https://developers.tiktok.com/doc/content-sharing-guidelines), and private utilities for accounts you manage are ineligible under those guidelines. |
| Instagram | Use a Creator or Business account and [Meta Unified Login](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/get-started) with `instagram_basic` and `instagram_content_publish`. Meta fetches the Reel via a signed URL. |

If an account cannot auto-publish, **Mark for manual posting** pins the export for download. After posting it yourself, record its URL. Inbox delivery and privacy mismatches do not count as verified public posts.

### Instagram Unified Login

1. In the Meta App Dashboard, use an app owned by a business portfolio. Open **Manage messaging & content on Instagram → Customize → API setup with Unified login**. Create a configuration (or select one labeled **Instagram Login Compatible**) that issues a **Business Integration System User Access Token**. Keep `instagram_basic` and `instagram_content_publish` enabled.
2. Set **Redirect URL** to your exact HTTPS `CUED_ORIGIN` followed by `/oauth/instagram/callback`. In the protected server environment, set `CUED_INSTAGRAM_CLIENT_ID` to the **Meta App ID**, `CUED_INSTAGRAM_CLIENT_SECRET` to the **Meta App Secret**, and `CUED_INSTAGRAM_CONFIG_ID` to the configuration's `config_id`. Use the Meta credentials, not the old Instagram App ID and secret. Restart or redeploy with those settings.
3. Click **System → Connect Instagram** and share exactly one Instagram professional account. No Facebook Page is required. Legacy Instagram Login tokens don't carry over. Reconnect in System if a Unified Login grant expires or is revoked. A public media origin is needed to post Reels, not to connect the account.

In Development mode, test with a Meta app role. To connect accounts outside the app's roles, Meta requires Live mode and Advanced Access through App Review.

## Prepare and schedule a post

1. Review and approve the export. Enter a **Caption** and optional **Hashtags** on the clip or reuse them from **Templates**. YouTube uses the caption as the title and hashtags as the description. TikTok and Instagram put the hashtags below the caption. Keep platform-specific text and settings under each platform. Use **Duplicate template** to copy a saved template without changing it.
2. Choose when to post. TikTok templates copy text only. Choose visibility, interactions and commercial disclosure on each clip. Save music confirmation on the clip for Calendar auto-fill. Scheduling or publishing a single TikTok post asks for confirmation with an export preview and the current creator account. TikTok may take a few minutes to process the video and show it on the profile. Queued and published posts keep their saved text, settings, and export.

The server starts uploading at the slot in `CUED_TIME_ZONE`; platform processing determines when the post becomes visible. By default, an unstarted slot missed by more than 15 minutes waits for a retry. Changing a treatment does not replace an export already scheduled. For unknown publish outcomes, verify the platform first and record the post URL in Clip. Automatic retries do not send a second final publish request when the first may have landed.

## Use the CLI

`bun run ctl --help` lists commands. The CLI uses `CUED_API_TOKEN` and `CUED_URL` (defaults to `http://127.0.0.1:7432`). The compiled binaries expose the same commands under `cued ctl`.

```sh
bun run ctl add ./highlights/*.mp4
bun run ctl ls --status rendered --json
bun run ctl treat CLIP_ID --preset crop --x 0.5
bun run ctl approve CLIP_ID
bun run ctl schedule --auto --from 2026-12-02 --cadence daily@18:00
bun run ctl purge --dry-run
```

## Deploy on two machines

**Upgrading to cued:** Rename `SHUCLIPS_*` environment variables to `CUED_*` without changing their values. Stop the server and back up the database. In the data directory, run `sqlite3 db/shuclips.db 'PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;'` and verify it reports `0|0|0`, then `delete`. Confirm the WAL file is gone before removing any leftover `db/shuclips.db-shm`. Move `db/shuclips.db` to `db/cued.db` without overwriting an existing database. Cued re-enables WAL on startup. Existing sign-ins migrate on the next authenticated page load without extending their expiry.

On shupi, Nix pins the app revision and builds the Docker image on the host. From the current Nix configuration, `just deploy-dry shupi` checks the change and `just deploy shupi` applies it. No local image tarball or Downloads files are required. If the pin is the only host change, only the app restarts.

1. Run `just release` to produce Linux ARM64 and macOS ARM64 bundles under `dist/`. Start a server with `cued server`, a Mac worker with `cued worker`, and a CLI with `cued ctl`. For a standalone server bundle, set `CUED_MIGRATIONS` to the absolute path of the included `src/db/migrations` directory.
2. On the storage host, build `docker build --platform linux/arm64 -t cued:local .`. Mount a data directory writable by UID/GID `10001` at `/app/data`, pass the protected server env file, and map ports to loopback (`127.0.0.1:7432:7432` and optionally `127.0.0.1:7433:7433`). Run with `--cap-drop=ALL --security-opt=no-new-privileges`. Have the private HTTPS proxy preserve the request path and set `CUED_ORIGIN` to that origin. Restrict port **7432** to the private network; never tunnel it to the public Internet.
3. To enable provider media fetches, point a **separate** HTTPS hostname at port **7433** and route only `/m/`. This listener serves only `GET` and `HEAD` of exact signed exports, with byte ranges and two-hour expiry. It cannot handle the UI, OAuth, original media or API. Set `CUED_PUBLIC_ORIGIN` and `CUED_LINK_KEY`, then enable links in System. Disable proxy caching and redact signed paths in public access logs.
4. On the Mac, run the binary under a user LaunchAgent with `KeepAlive`, `ProcessType=Background`, and `ffmpeg` on `PATH`. Set `CUED_URL` to the private HTTPS origin and supply only `CUED_WORKER_TOKEN` through your secret store. A fresh lease is issued if the worker sleeps or disconnects; an old lease cannot replace somebody else's export.
5. Back up the SQLite database with `sqlite3 /path/to/db/cued.db '.backup /path/to/backup/cued.db'` and keep `CUED_TOKEN_KEY` in the secret backup. Restore them together. Inspect queued jobs before starting the server with network access: due jobs can publish automatically. Originals stay for seven days after publishing is resolved or the clip is rejected; final exports stay for 30. Keep original recordings elsewhere if you need to reconstruct exports after disk loss.

Before switching from another publisher, check one scheduled post per platform with an eligible app and the intended account, visibility, and clip. Keep the previous publisher until this is confirmed. `just check` uses synthetic video and offline HTTP fixtures and does not touch provider accounts.

## Development

- Run `just sync-site` after changing `docs/` pages or stylesheet so the server's embedded copies stay current.
- `just fmt` formats TypeScript, JavaScript, and CSS. `just check` type-checks and runs the Bun tests, including the CLI-to-worker path with FFmpeg.
- To exercise the native build after `just release`, run `CUED_TEST_BINARY="$PWD/dist/cued-darwin-arm64/cued" bun test test/workflow.test.ts` on macOS ARM64. On Linux ARM64, use the `cued-linux-arm64` directory instead.
- `bun run migrations` generates a new Drizzle migration after changing the schema. The server applies pending migrations at startup.
- `src/domain` owns clip approval and scheduling rules, `src/jobs` owns leases and publication state, and `src/platforms` owns provider-specific protocol behavior.
