/** @jsxImportSource hono/jsx */
import { raw } from "hono/html";
import type { Child } from "hono/jsx";
import type { creatorInfo } from "../platforms/tiktok";
import type { Options, Platform } from "../platforms/types";

export type PostSummary = {
  id: string;
  platform: Platform;
  status: string;
  scheduledAt: number | null;
  url: string | null;
  error: string | null;
};

export type ClipSummary = {
  id: string;
  originalName: string;
  duration: number;
  width: number;
  height: number;
  status: string;
  preset: "crop" | "blur_fit";
  cropX: number;
  version: number;
  renderStatus: string;
  approved: boolean;
  hasOriginal: boolean;
  hasExport: boolean;
  posts: PostSummary[];
};

export type PostView = PostSummary & {
  title: string;
  caption: string;
  options: Options;
  attempts: number;
  note?: string | null;
  logs?: { at: number; message: string }[];
};

export type CreatorInfo = Awaited<ReturnType<typeof creatorInfo>>;

export type QueueProps = {
  clips: ClipSummary[];
  filter: string;
  message?: string | undefined;
};
export type ClipProps = {
  clip: ClipSummary;
  posts: PostView[];
  timeZone: string;
  creator?: CreatorInfo | undefined;
  message?: string | undefined;
};
export type CalendarProps = {
  week: string;
  previous: string;
  next: string;
  timeZone: string;
  days: {
    date: string;
    items: {
      id: string;
      clipId: string;
      name: string;
      platform: Platform;
      status: string;
      localTime: string;
    }[];
  }[];
  message?: string | undefined;
};
export type SystemProps = {
  accounts: {
    platform: Platform;
    configured: boolean;
    connected: boolean;
    expired: boolean;
    name?: string;
    expiresAt?: number | null;
    today: number;
  }[];
  worker: { name: string; seenAt: number } | null;
  free: number;
  paused: boolean;
  publicLinks: boolean;
  publicConfigured: boolean;
  timeZone: string;
  message?: string | undefined;
};

const platformNames = {
  youtube: "YouTube",
  tiktok: "TikTok",
  instagram: "Instagram",
} satisfies Record<Platform, string>;
const platforms: Platform[] = ["youtube", "tiktok", "instagram"];
const pages = [
  { name: "Queue", href: "/" },
  { name: "Calendar", href: "/calendar" },
  { name: "System", href: "/system" },
] as const;

function Layout({
  page,
  children,
}: {
  page?: (typeof pages)[number]["name"];
  children: Child;
}) {
  return (
    <>
      {raw("<!doctype html>")}
      <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <meta
            name="htmx-config"
            content={
              '{"allowEval":false,"allowScriptTags":false,"includeIndicatorStyles":false}'
            }
          />
          <title>shuclips</title>
          <link rel="stylesheet" href="/static/app.css" />
          <script src="/static/htmx.js" defer></script>
          <script src="/static/sha256.js" defer></script>
          <script src="/static/app.js" defer></script>
        </head>
        <body>
          <a class="skip-link" href="#main">
            Skip to content
          </a>
          <header class="site-header">
            <nav aria-label="Main">
              {pages.map(({ name, href }) => (
                <a
                  key={href}
                  href={href}
                  aria-current={page === name ? "page" : undefined}
                >
                  {name}
                </a>
              ))}
            </nav>
          </header>
          <main id="main" tabindex={-1} hx-history="false">
            {children}
          </main>
        </body>
      </html>
    </>
  );
}

function Notice({ message }: { message?: string | undefined }) {
  return message ? (
    <p class="notice" role="status">
      {message}
    </p>
  ) : null;
}

function Action({
  value,
  children,
  skipValidation,
  confirm,
  disabled,
}: {
  value: string;
  children: Child;
  skipValidation?: boolean;
  confirm?: boolean;
  disabled?: boolean | undefined;
}) {
  return (
    <button
      type="submit"
      name="action"
      value={value}
      formnovalidate={skipValidation}
      data-confirm-publish={confirm ? "" : undefined}
      disabled={disabled}
    >
      {children}
    </button>
  );
}

const clipPath = (id: string) => `/clips/${encodeURIComponent(id)}`;
const uiClipPath = (id: string) => `/ui${clipPath(id)}`;
const words = (value: string) => value.replaceAll("_", " ");
const clock = (seconds: number) => {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};
const local = (at: number, timeZone: string) => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
};
const numeric = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });

function Status({ value }: { value: string }) {
  return (
    <span class="status" data-state={value}>
      {words(value)}
    </span>
  );
}

function ExternalLink({ url }: { url: string }) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:" || parsed.protocol === "http:")
      return (
        <a href={parsed.href} rel="noreferrer">
          View post
        </a>
      );
  } catch {
    // An invalid publisher URL is still useful as plain text.
  }
  return <span>{url}</span>;
}

export function Queue({ clips, filter, message }: QueueProps) {
  const filters = [
    "new",
    "rendered",
    "approved",
    "scheduled",
    "done",
    "failed",
    "rejected",
  ];
  return (
    <Layout page="Queue">
      <h1>Queue</h1>
      <section aria-labelledby="upload-heading" class="upload-section">
        <h2 id="upload-heading">Upload</h2>
        <form id="upload-form" class="toolbar" hidden>
          <label class="field">
            MP4 files{" "}
            <input
              type="file"
              name="file"
              accept="video/mp4,.mp4"
              multiple
              required
            />
          </label>
          <button type="submit">Upload / resume</button>
        </form>
        <p class="muted" id="upload-drop-hint">
          Drop MP4 files anywhere in Queue.
        </p>
        <noscript>
          <p>Uploading and resuming require JavaScript.</p>
        </noscript>
        <div class="upload-feedback" id="upload-feedback" hidden>
          <progress
            id="upload-progress"
            aria-label="Upload progress"
            max={100}
            value={0}
          ></progress>
          <p id="upload-status" role="status"></p>
          <a id="upload-result" hidden>
            Open uploaded clip
          </a>
        </div>
      </section>
      <section id="queue-results" aria-label="Queue results">
        <Notice message={message} />
        <div class="section-bar">
          <form
            id="queue-filter"
            method="get"
            action="/"
            hx-get="/"
            hx-target="#queue-results"
            hx-select="#queue-results"
            hx-swap="outerHTML"
            hx-push-url="true"
            class="toolbar"
          >
            <label>
              Filter{" "}
              <input
                type="search"
                id="queue-filter-select"
                name="filter"
                value={filter}
                list="queue-filters"
                placeholder="Name or status"
                aria-keyshortcuts="/"
              />
            </label>
            <datalist id="queue-filters">
              {filters.map((value) => (
                <option key={value} value={value} />
              ))}
            </datalist>
            <button type="submit">Apply</button>
          </form>
          <p class="muted" role="status">
            {clips.length} {clips.length === 1 ? "clip" : "clips"}
          </p>
        </div>
        {clips.length ? (
          <form action="/ui/queue" method="post" id="queue-actions">
            <div
              class="table-wrap"
              role="region"
              aria-label="Clip queue"
              tabindex={0}
            >
              <table class="queue-table">
                <thead>
                  <tr>
                    <th scope="col">
                      <input
                        type="checkbox"
                        id="queue-select-all"
                        aria-label="Select all visible clips"
                        hidden
                      />
                    </th>
                    <th scope="col">Clip</th>
                    <th scope="col">Duration</th>
                    <th scope="col">Size</th>
                    <th scope="col">Treatment</th>
                    <th scope="col">Render</th>
                    <th scope="col">Review</th>
                    {platforms.map((platform) => (
                      <th key={platform} scope="col">
                        {platformNames[platform]}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {clips.map((clip) => (
                    <tr key={clip.id} data-queue-row="">
                      <td>
                        <input
                          type="checkbox"
                          name="id"
                          value={clip.id}
                          aria-label={`Select ${clip.originalName}`}
                        />
                      </td>
                      <th scope="row" class="clip-cell">
                        <a href={clipPath(clip.id)} data-clip-link="">
                          {clip.originalName}
                        </a>
                        <span class="muted clip-meta">
                          <Status value={clip.status} />
                          {!clip.hasOriginal && " · no original"}
                          {!clip.hasExport && " · no export"}
                        </span>
                      </th>
                      <td class="num">{clock(clip.duration)}</td>
                      <td class="num nowrap">
                        {clip.width} × {clip.height}
                      </td>
                      <td>{words(clip.preset)}</td>
                      <td>
                        <Status value={clip.renderStatus} />
                      </td>
                      <td>{clip.approved ? "Approved" : "Not approved"}</td>
                      {platforms.map((platform) => {
                        const post = clip.posts.find(
                          (item) => item.platform === platform,
                        );
                        return (
                          <td key={platform}>
                            {post ? <Status value={post.status} /> : "—"}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div class="stack queue-tools">
              <div class="toolbar">
                <strong>Selected clips</strong>
                <Action value="render" skipValidation>
                  Render
                </Action>
                <Action value="approve" skipValidation>
                  Approve
                </Action>
                <Action value="crop" skipValidation>
                  Crop
                </Action>
                <Action value="blur_fit" skipValidation>
                  Blur fit
                </Action>
              </div>
              <div class="toolbar">
                <label>
                  Schedule for{" "}
                  <input type="datetime-local" name="when" required />
                </label>
                <Action value="schedule">Schedule on all platforms</Action>
              </div>
              <p
                id="queue-feedback"
                class="form-error"
                role="status"
                hidden
              ></p>
              <p class="muted" data-queue-shortcuts="" hidden>
                <kbd>J</kbd>/<kbd>K</kbd> focus a row · <kbd>Enter</kbd> open ·{" "}
                <kbd>A</kbd> approve selected · <kbd>R</kbd> render selected ·{" "}
                <kbd>/</kbd> filter
              </p>
            </div>
          </form>
        ) : (
          <p class="muted empty">No clips match this filter.</p>
        )}
      </section>
    </Layout>
  );
}

function Toggle({
  name,
  label,
  checked,
  disabled,
}: {
  name: keyof Options;
  label: string;
  checked?: boolean | undefined;
  disabled?: boolean | undefined;
}) {
  return (
    <label class="check">
      <input
        type="checkbox"
        name={name}
        value="on"
        checked={checked}
        disabled={disabled}
      />{" "}
      {label}
    </label>
  );
}

const privacyNames: Record<string, string> = {
  PUBLIC_TO_EVERYONE: "Public",
  MUTUAL_FOLLOW_FRIENDS: "Mutual followers",
  FOLLOWER_OF_CREATOR: "Followers",
  SELF_ONLY: "Only me",
};

function PostDraft({
  post,
  action,
  creator,
  clip,
  canCopy,
}: {
  post: PostView;
  action: string;
  creator: CreatorInfo | undefined;
  clip: ClipSummary;
  canCopy: boolean;
}) {
  const { platform, options } = post;
  const privacy =
    platform === "youtube"
      ? ["private", "unlisted", "public"]
      : (creator?.privacy ?? ["SELF_ONLY"]);
  const picked = options.privacy ?? (platform === "youtube" ? "private" : "");
  return (
    <form
      class="stack draft-form"
      method="post"
      action={action}
      data-post-draft={platform}
    >
      <label class="field">
        Title{" "}
        <input
          type="text"
          name="title"
          value={post.title}
          maxlength={platform === "youtube" ? 100 : undefined}
        />
      </label>
      <label class="field">
        Caption{" "}
        <textarea name="caption" rows={3}>
          {post.caption}
        </textarea>
      </label>
      {platform === "youtube" ? (
        <span hidden id="saved-youtube-caption">
          {post.caption}
        </span>
      ) : (
        canCopy && (
          <div>
            <button type="button" data-copy-caption="" hidden>
              Copy saved YouTube caption
            </button>
          </div>
        )
      )}
      {platform === "youtube" && (
        <div class="toolbar">
          <label>
            Visibility{" "}
            <select name="privacy">
              {privacy.map((value) => (
                <option key={value} value={value} selected={picked === value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
          <Toggle
            name="madeForKids"
            label="Made for kids"
            checked={options.madeForKids}
          />
        </div>
      )}
      {platform === "tiktok" && (
        <>
          <div class="stack">
            {creator?.nickname && (
              <p class="muted">Creator: {creator.nickname}</p>
            )}
            {!creator && (
              <p class="muted">
                Creator settings unavailable. Only private visibility is shown.
              </p>
            )}
            {creator?.maxDuration != null &&
              clip.duration > creator.maxDuration && (
                <p class="form-error">
                  This clip exceeds the creator’s {clock(creator.maxDuration)}{" "}
                  duration limit.
                </p>
              )}
            <label>
              Visibility{" "}
              <select name="privacy">
                <option value="" selected={!privacy.includes(picked)}>
                  Choose visibility
                </option>
                {privacy.map((value) => (
                  <option key={value} value={value} selected={picked === value}>
                    {privacyNames[value] ?? words(value)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div class="toolbar">
            <Toggle
              name="comments"
              label="Allow comments"
              checked={!creator?.commentsDisabled && options.comments}
              disabled={creator?.commentsDisabled}
            />
            <Toggle
              name="duet"
              label="Allow Duet"
              checked={!creator?.duetDisabled && options.duet}
              disabled={creator?.duetDisabled}
            />
            <Toggle
              name="stitch"
              label="Allow Stitch"
              checked={!creator?.stitchDisabled && options.stitch}
              disabled={creator?.stitchDisabled}
            />
          </div>
          <Toggle
            name="consent"
            label="I agree to TikTok’s Music Usage Confirmation."
            checked={options.consent}
          />
        </>
      )}
      {platform === "instagram" && (
        <Toggle
          name="shareToFeed"
          label="Also share to feed"
          checked={options.shareToFeed}
        />
      )}
      <div>
        <Action value="caption">Save draft</Action>
      </div>
    </form>
  );
}

function PostPanel({
  post,
  clip,
  timeZone,
  creator,
  canCopy,
}: {
  post: PostView;
  clip: ClipSummary;
  timeZone: string;
  creator: CreatorInfo | undefined;
  canCopy: boolean;
}) {
  const action = `${uiClipPath(clip.id)}/posts/${post.platform}`;
  const when =
    post.scheduledAt == null ? undefined : local(post.scheduledAt, timeZone);
  const editable = ["draft", "cancelled"].includes(post.status);
  const manual = ["manual", "needs_check"].includes(post.status);
  const canDispatch = clip.approved && clip.hasExport && editable;
  return (
    <section
      id={post.platform}
      class="post-section"
      aria-labelledby={`${post.platform}-heading`}
    >
      <div class="section-bar post-heading">
        <h3 id={`${post.platform}-heading`}>{platformNames[post.platform]}</h3>
        <p>
          <Status value={post.status} /> · {post.attempts}{" "}
          {post.attempts === 1 ? "attempt" : "attempts"}
          {when && (
            <>
              {" "}
              ·{" "}
              <time datetime={new Date(post.scheduledAt ?? 0).toISOString()}>
                {when.replace("T", " ")} {timeZone}
              </time>
            </>
          )}
        </p>
      </div>
      {post.error && <p class="form-error">{post.error}</p>}
      {post.note && <p>{post.note}</p>}
      {post.url && (
        <p>
          <ExternalLink url={post.url} />
        </p>
      )}
      <div class="post-columns">
        {editable ? (
          <PostDraft
            post={post}
            action={action}
            creator={creator}
            clip={clip}
            canCopy={canCopy}
          />
        ) : (
          <div class="stack">
            {post.title && <strong>{post.title}</strong>}
            <label class="field">
              Saved caption{" "}
              <textarea rows={3} readonly>
                {post.caption}
              </textarea>
            </label>
            {post.platform === "youtube" && (
              <span hidden id="saved-youtube-caption">
                {post.caption}
              </span>
            )}
          </div>
        )}
        <div class="stack post-actions">
          {editable && (
            <>
              <p class="muted">
                {canDispatch
                  ? "Schedule and publish use the saved draft."
                  : "An approved export is needed to schedule or publish."}
              </p>
              <form class="toolbar" method="post" action={action}>
                <label class="field">
                  Schedule ({timeZone}){" "}
                  <input
                    type="datetime-local"
                    name="when"
                    value={when}
                    required
                    disabled={!canDispatch}
                  />
                </label>
                <Action value="schedule" disabled={!canDispatch}>
                  Schedule
                </Action>
              </form>
              <form method="post" action={action} data-publish-form="">
                <Action value="publish" confirm disabled={!canDispatch}>
                  Publish now
                </Action>
              </form>
              <form method="post" action={action}>
                <Action value="manual" disabled={!canDispatch}>
                  Mark for manual posting
                </Action>
              </form>
            </>
          )}
          {["failed", "queued", "manual"].includes(post.status) && (
            <form class="toolbar" method="post" action={action}>
              {post.status === "failed" && (
                <Action value="retry" confirm>
                  Retry
                </Action>
              )}
              <Action value="cancel">Cancel post</Action>
            </form>
          )}
          {manual && (
            <>
              {post.status === "manual" && (
                <a
                  href={`${clipPath(clip.id)}/media/export?download=1&platform=${post.platform}`}
                >
                  Download this export
                </a>
              )}
              <form class="toolbar" method="post" action={action}>
                <label class="field">
                  Published URL <input name="url" type="url" required />
                </label>
                <Action value="resolve">Confirm published</Action>
              </form>
            </>
          )}
          {Boolean(post.logs?.length) && (
            <details>
              <summary>Attempt log</summary>
              <ul class="logs">
                {post.logs?.map(({ at, message }, i) => (
                  <li key={`${at}-${i}`}>
                    <time datetime={new Date(at).toISOString()}>
                      {local(at, timeZone).replace("T", " ")}
                    </time>{" "}
                    {message}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      </div>
    </section>
  );
}

export function ClipPage({
  clip,
  posts,
  timeZone,
  creator,
  message,
}: ClipProps) {
  const path = clipPath(clip.id);
  const canCopy = posts.some(
    (post) => post.platform === "youtube" && post.caption.length > 0,
  );
  return (
    <Layout page="Queue">
      <p class="back">
        <a href="/">Back to queue</a>
      </p>
      <h1 class="clip-title">{clip.originalName}</h1>
      <p class="muted metadata">
        <span class="num">
          {clock(clip.duration)} · {clip.width} × {clip.height}
        </span>{" "}
        · Version {clip.version} · <Status value={clip.status} /> · Render:{" "}
        <Status value={clip.renderStatus} /> ·{" "}
        {clip.approved ? "Approved" : "Not approved"}
      </p>
      <Notice message={message} />
      <section aria-labelledby="media-heading">
        <h2 id="media-heading">Media and treatment</h2>
        <div class="media-grid">
          <div class="stack">
            <h3>Original</h3>
            {clip.hasOriginal ? (
              <>
                <video
                  controls
                  playsinline
                  preload="metadata"
                  src={`${path}/media/original`}
                  aria-label="Original video"
                ></video>
                <div
                  class="filmstrip"
                  aria-label="Original preview frames"
                  data-crop-strip=""
                  data-width={clip.width}
                  data-height={clip.height}
                >
                  {[0, 1, 2, 3, 4].map((frame) => (
                    <span class="frame" key={frame}>
                      <img
                        src={`${path}/thumb/${frame}`}
                        alt={`Frame ${frame + 1}`}
                        loading="lazy"
                      />
                      <span
                        class="crop-window"
                        aria-hidden="true"
                        hidden
                      ></span>
                    </span>
                  ))}
                </div>
              </>
            ) : (
              <p class="muted">Original unavailable.</p>
            )}
          </div>
          <div class="stack">
            <h3>Export</h3>
            {clip.hasExport ? (
              <>
                <video
                  class="export-video"
                  controls
                  playsinline
                  preload="metadata"
                  src={`${path}/media/export`}
                  aria-label="Exported video"
                ></video>
                <p>
                  <a href={`${path}/media/export`} download>
                    Download export
                  </a>
                </p>
              </>
            ) : (
              <p class="muted">No export yet.</p>
            )}
          </div>
        </div>
        <form
          class="toolbar treatment-tools"
          method="post"
          action={uiClipPath(clip.id)}
          data-treatment=""
        >
          <label class="field">
            Preset{" "}
            <select name="preset">
              <option value="crop" selected={clip.preset === "crop"}>
                Crop
              </option>
              <option value="blur_fit" selected={clip.preset === "blur_fit"}>
                Blur fit
              </option>
            </select>
          </label>
          <label class="field">
            Crop position{" "}
            <input
              type="range"
              name="cropX"
              min={0}
              max={1}
              step={0.01}
              value={clip.cropX}
            />
          </label>
          <Action value="treat">Save treatment</Action>
          <Action value="render">Render saved treatment</Action>
          <Action value="approve">Approve</Action>
          <Action value="reject">Reject</Action>
        </form>
      </section>
      <section aria-labelledby="posts-heading">
        <h2 id="posts-heading">Posts</h2>
        {!posts.length && <p class="muted">No post drafts for this clip.</p>}
        {posts.map((post) => (
          <PostPanel
            key={post.id}
            post={post}
            clip={clip}
            timeZone={timeZone}
            creator={creator}
            canCopy={canCopy}
          />
        ))}
      </section>
    </Layout>
  );
}

function calendarPath(week: string) {
  return `/calendar?week=${encodeURIComponent(week)}`;
}

export function Calendar({
  week,
  previous,
  next,
  timeZone,
  days,
  message,
}: CalendarProps) {
  return (
    <Layout page="Calendar">
      <h1>Calendar</h1>
      <Notice message={message} />
      <div class="section-bar">
        <nav class="toolbar" aria-label="Calendar weeks">
          <a href={calendarPath(previous)}>Previous week</a>
          <a href={calendarPath(next)}>Next week</a>
        </nav>
        <p class="muted">
          Week of <time datetime={week}>{week}</time> · {timeZone}
        </p>
      </div>
      <section aria-labelledby="autofill-heading" class="calendar-autofill">
        <h2 id="autofill-heading">Autofill</h2>
        <form method="post" action="/ui/calendar" class="toolbar">
          <label class="field">
            Date <input type="date" name="date" value={week} required />
          </label>
          <label class="field">
            Time ({timeZone}) <input type="time" name="time" required />
          </label>
          <fieldset class="toolbar inline-fieldset">
            <legend>Platforms</legend>
            {platforms.map((platform) => (
              <label key={platform} class="check">
                <input
                  type="checkbox"
                  name="platform"
                  value={platform}
                  checked
                />{" "}
                {platformNames[platform]}
              </label>
            ))}
          </fieldset>
          <Action value="auto">Fill daily slots</Action>
        </form>
      </section>
      <div
        class="table-wrap"
        role="region"
        aria-label="Week schedule"
        tabindex={0}
      >
        <table>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Time</th>
              <th scope="col">Clip</th>
              <th scope="col">Platform</th>
              <th scope="col">Status</th>
              <th scope="col">Reschedule</th>
            </tr>
          </thead>
          {days.map((day) => (
            <tbody key={day.date} data-drop-date={day.date}>
              {day.items.length ? (
                day.items.map((item, i) => {
                  const when = item.localTime.includes("T")
                    ? item.localTime
                    : item.localTime.includes(" ")
                      ? item.localTime.replace(" ", "T")
                      : `${day.date}T${item.localTime}`;
                  return (
                    <tr
                      key={item.id}
                      draggable={item.status === "queued"}
                      data-calendar-id={
                        item.status === "queued" ? item.id : undefined
                      }
                      data-calendar-time={when.slice(11, 16)}
                    >
                      {i === 0 && (
                        <th
                          rowspan={day.items.length}
                          scope="rowgroup"
                          class="nowrap"
                        >
                          <time datetime={day.date}>{day.date}</time>
                        </th>
                      )}
                      <td class="num nowrap">
                        <time datetime={when}>{when.slice(11, 16)}</time>
                      </td>
                      <td>
                        <a href={clipPath(item.clipId)}>{item.name}</a>
                      </td>
                      <td>{platformNames[item.platform]}</td>
                      <td>
                        <Status value={item.status} />
                      </td>
                      <td>
                        {["queued", "scheduled"].includes(item.status) ? (
                          <form
                            class="toolbar nowrap"
                            method="post"
                            action="/ui/calendar"
                          >
                            <input type="hidden" name="id" value={item.id} />
                            <input
                              type="datetime-local"
                              name="when"
                              value={when.slice(0, 16)}
                              aria-label={`New time for ${item.name} on ${platformNames[item.platform]} (${timeZone})`}
                              required
                            />
                            <Action value="move">Move</Action>
                          </form>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <th scope="row" class="nowrap">
                    <time datetime={day.date}>{day.date}</time>
                  </th>
                  <td colspan={5} class="muted">
                    No posts
                  </td>
                </tr>
              )}
            </tbody>
          ))}
          {!days.length && (
            <tbody>
              <tr>
                <td colspan={6} class="muted">
                  No schedule for this week.
                </td>
              </tr>
            </tbody>
          )}
        </table>
      </div>
    </Layout>
  );
}

export function SystemPage({
  accounts,
  worker,
  free,
  paused,
  publicLinks,
  publicConfigured,
  timeZone,
  message,
}: SystemProps) {
  return (
    <Layout page="System">
      <h1>System</h1>
      <Notice message={message} />
      <section aria-labelledby="accounts-heading">
        <h2 id="accounts-heading">Accounts</h2>
        <div
          class="table-wrap"
          role="region"
          aria-label="Platform accounts"
          tabindex={0}
        >
          <table>
            <thead>
              <tr>
                <th scope="col">Platform</th>
                <th scope="col">Status</th>
                <th scope="col">Account</th>
                <th scope="col">Token expiry ({timeZone})</th>
                <th scope="col">Today</th>
                <th scope="col">OAuth</th>
              </tr>
            </thead>
            <tbody>
              {accounts.map((account) => (
                <tr key={account.platform}>
                  <th scope="row">{platformNames[account.platform]}</th>
                  <td>
                    {account.expired
                      ? "Expired"
                      : account.connected
                        ? "Connected"
                        : account.configured
                          ? "Not connected"
                          : "Not configured"}
                  </td>
                  <td>{account.name || "—"}</td>
                  <td class="num nowrap">
                    {account.expiresAt != null ? (
                      <time
                        datetime={new Date(account.expiresAt).toISOString()}
                      >
                        {local(account.expiresAt, timeZone).replace("T", " ")}
                      </time>
                    ) : account.expiresAt === null ? (
                      "Not reported"
                    ) : (
                      "—"
                    )}
                  </td>
                  <td class="num">{account.today}</td>
                  <td>
                    {account.configured ? (
                      <form
                        method="post"
                        action={`/oauth/${account.platform}/start`}
                      >
                        <button type="submit">
                          {account.connected || account.expired
                            ? "Reconnect"
                            : "Connect"}{" "}
                          {platformNames[account.platform]}
                        </button>
                      </form>
                    ) : account.platform === "instagram" ? (
                      <span class="muted">
                        Add Meta app credentials and a Unified Login
                        configuration ID
                      </span>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              ))}
              {!accounts.length && (
                <tr>
                  <td colspan={6} class="muted">
                    No accounts configured.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
      <section aria-labelledby="operation-heading">
        <h2 id="operation-heading">Operations</h2>
        <div
          class="table-wrap"
          role="region"
          aria-label="System operations"
          tabindex={0}
        >
          <table class="operation-table">
            <tbody>
              <tr>
                <th scope="row">Worker</th>
                <td>
                  {worker ? (
                    <>
                      {worker.name} · last seen{" "}
                      <time datetime={new Date(worker.seenAt).toISOString()}>
                        {local(worker.seenAt, timeZone).replace("T", " ")}{" "}
                        {timeZone}
                      </time>
                    </>
                  ) : (
                    "No worker heartbeat"
                  )}
                </td>
                <td></td>
              </tr>
              <tr>
                <th scope="row">Free storage</th>
                <td class="num">{numeric.format(free / 1024 ** 3)} GiB</td>
                <td></td>
              </tr>
              <tr>
                <th scope="row">Publishing</th>
                <td>{paused ? "Paused" : "Running"}</td>
                <td>
                  <form method="post" action="/ui/system">
                    <Action value={paused ? "resume" : "pause"}>
                      {paused ? "Resume" : "Pause"}
                    </Action>
                  </form>
                </td>
              </tr>
              <tr>
                <th scope="row">Public media links</th>
                <td>
                  {publicLinks
                    ? "Enabled"
                    : publicConfigured
                      ? "Disabled"
                      : "Not configured"}
                </td>
                <td>
                  <form method="post" action="/ui/system">
                    <Action
                      value={publicLinks ? "links_off" : "links_on"}
                      disabled={!publicLinks && !publicConfigured}
                    >
                      {publicLinks ? "Disable links" : "Enable links"}
                    </Action>
                  </form>
                </td>
              </tr>
              <tr>
                <th scope="row">Storage cleanup</th>
                <td>Preview eligible files before purging.</td>
                <td>
                  <form class="toolbar" method="post" action="/ui/system">
                    <Action value="purge_preview">Preview purge</Action>
                    <Action value="purge">Purge eligible files</Action>
                  </form>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </Layout>
  );
}

export function ErrorPage({ message }: { message: string }) {
  return (
    <Layout>
      <h1>Request failed</h1>
      <p class="form-error" role="alert">
        {message}
      </p>
      <p>
        <a href="/">Back to queue</a>
      </p>
    </Layout>
  );
}
