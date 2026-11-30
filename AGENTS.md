# Development

- `bun install --frozen-lockfile`, `just fmt`, `just check`. The workflow test requires `ffmpeg` and `ffprobe`.
- The server owns SQLite, media, and scheduling. The worker owns only FFmpeg rendering and receives work through a token-scoped lease. The private Hono listener and public signed-media listener are separate.
- Keep provider references and credentials inside the publishing and account layers. Test providers with fetch fixtures; do not run live posting or deploy from a code or validation task.
- `bun run migrations` after schema changes. Do not edit already-applied migrations.
