/** @jsxImportSource hono/jsx */
import type { Child } from "hono/jsx";
import {
  isEditablePost,
  tiktokConsentProof,
  type postViews,
} from "../domain/posts";
import {
  tiktokCreatorIssue,
  sharedCaptionLimit,
  sharedTitleLimit,
  youtubeVisibility,
} from "../domain/post-settings";
import { sourceFormats } from "../media/source-format";
import type { creatorInfo } from "../platforms/tiktok";
import type { Options, Platform } from "../platforms/types";
import type { VideoLayout } from "../render/format-geometry";
import { FormatControls, type FormatChoices } from "./format-controls";
import { WorkerIndicator } from "./worker-status";
import type { WorkerStatus } from "./system-model";
import { AppShell, Icon, PageHeading, type AppPage } from "./shell";
import { SafeAreaPicker } from "./safe-area";
import {
  canQueueRender,
  nextPostAt,
  queueUrl,
  type ClipSummary,
  type QueueState,
  type queueModel,
} from "./queue-model";

type PostView = ReturnType<typeof postViews>[number];

export type CreatorInfo = Awaited<ReturnType<typeof creatorInfo>>;

export type ClipProps = {
  clip: ClipSummary;
  posts: PostView[];
  sharedCaption: string;
  sharedHashtags: string | null;
  layout: VideoLayout | null;
  formats: FormatChoices;
  formatSource: { id: string; name: string } | null;
  templates: { name: string }[];
  submittedSharedCaption?: string | undefined;
  submittedSharedHashtags?: string | undefined;
  draftError?: string | undefined;
  draftNotice?: string | undefined;
  postNotice?: string | undefined;
  timeZone: string;
  creator?: CreatorInfo | undefined;
  creatorIssue?: string | undefined;
  error?: string | undefined;
  platform?: Platform | undefined;
  confirmation?:
    | {
        post: PostView;
        accountName?: string | undefined;
        creator?: CreatorInfo | undefined;
        when?: string | undefined;
      }
    | undefined;
  health: Parameters<typeof OperatorStatus>[0];
  fps: number;
  frames: number[];
  sourceAvailable: boolean;
  exportAvailable: boolean;
  previous?: string | undefined;
  next?: string | undefined;
  render?: { encoder: string | null; size: number | null } | undefined;
};

export const platformNames = {
  youtube: "YouTube",
  tiktok: "TikTok",
  instagram: "Instagram",
} satisfies Record<Platform, string>;
export const platforms: Platform[] = ["youtube", "tiktok", "instagram"];
export function Layout({
  page,
  status,
  children,
}: {
  page?: AppPage;
  status?: Child;
  children: Child;
}) {
  return (
    <AppShell page={page} status={status}>
      <main
        class="app-main app-rail"
        id="main"
        tabindex={-1}
        hx-history="false"
      >
        {children}
      </main>
      <ShortcutDialog />
      <dialog
        id="action-confirmation"
        aria-labelledby="action-confirmation-title"
        aria-describedby="action-confirmation-detail"
      >
        <header class="dialog-header">
          <h2 id="action-confirmation-title"></h2>
        </header>
        <div class="dialog-content stack">
          <p id="action-confirmation-detail"></p>
          <form class="toolbar dialog-actions" method="dialog">
            <button type="submit" value="cancel" autofocus>
              Cancel
            </button>
            <button type="submit" value="confirm" class="primary-action">
              Confirm
            </button>
          </form>
        </div>
      </dialog>
    </AppShell>
  );
}

export function Notice({ message }: { message?: string | undefined }) {
  return message ? (
    <p class="notice" role="status">
      {message}
    </p>
  ) : null;
}

// HTML discards the first newline after a textarea's opening tag.
export function textareaContent(value: string) {
  return `\n${value}`;
}

export function Action({
  value,
  children,
  skipValidation,
  confirm,
  disabled,
  label,
  variant,
  form,
}: {
  value: string;
  children: Child;
  skipValidation?: boolean;
  confirm?: boolean;
  disabled?: boolean | undefined;
  label?: string;
  variant?: "primary" | "danger";
  form?: string;
}) {
  return (
    <button
      type="submit"
      name="action"
      value={value}
      formnovalidate={skipValidation}
      data-confirm-publish={confirm ? "" : undefined}
      disabled={disabled}
      aria-label={label}
      class={variant && `${variant}-action`}
      form={form}
    >
      {children}
    </button>
  );
}

export const clipPath = (id: string) => `/clips/${encodeURIComponent(id)}`;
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
export const gib = (bytes: number) => numeric.format(bytes / 2 ** 30);

export function OperatorStatus({
  workerStatus,
  rendering,
  publishing,
}: {
  workerStatus: WorkerStatus;
  rendering: number;
  publishing: number;
}) {
  return (
    <div class="queue-system">
      <WorkerIndicator status={workerStatus} />
      {rendering > 0 && <span>{rendering} rendering</span>}
      {publishing > 0 && <span>{publishing} publishing</span>}
    </div>
  );
}

const queueShortcuts = [
  ["j/k", "move"],
  ["enter", "open"],
  ["x", "select"],
  ["a", "approve"],
  ["r", "render"],
  ["s", "schedule"],
  ["/", "filter"],
] as const;
const globalShortcuts = [
  ["g q", "queue"],
  ["g c", "calendar"],
  ["g t", "templates"],
  ["g f", "formats"],
  ["g s", "system"],
  ["?", "shortcuts"],
] as const;

export function ShortcutFooter() {
  return (
    <footer
      class="queue-shortcuts queue-mono muted"
      data-shortcut-footer=""
      hidden
    >
      {[...queueShortcuts, ...globalShortcuts].map(([key, label]) => (
        <span key={key}>
          <kbd>{key}</kbd> {label}
        </span>
      ))}
    </footer>
  );
}

const clipShortcuts = [
  ["[ / ]", "Previous / next clip"],
  [", / .", "Step video frame"],
] as const;

function ShortcutDialog() {
  return (
    <dialog id="keyboard-shortcuts" aria-labelledby="shortcut-title">
      <header class="dialog-header">
        <h2 id="shortcut-title">Keyboard shortcuts</h2>
        <form method="dialog">
          <button type="submit" aria-label="Close shortcuts">
            Close
          </button>
        </form>
      </header>
      <dl class="dialog-content">
        {[
          ...queueShortcuts,
          ...globalShortcuts.filter(([key]) => key !== "?"),
          ...clipShortcuts,
          ["?", "Shortcut sheet"] as const,
        ].map(([key, label]) => (
          <div key={key}>
            <dt>
              <kbd>{key}</kbd>
            </dt>
            <dd>{label}</dd>
          </div>
        ))}
      </dl>
    </dialog>
  );
}

function Status({ value, children }: { value: string; children?: Child }) {
  return (
    <span class="status" data-state={value}>
      {children ?? words(value)}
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

function QueueFields({
  state,
  search = false,
}: {
  state: QueueState;
  search?: boolean;
}) {
  return (
    <>
      {!search && <input type="hidden" name="filter" value={state.filter} />}
      <input type="hidden" name="stage" value={state.stage} />
      <input type="hidden" name="sort" value={state.sort} />
    </>
  );
}

const platformMarks = {
  youtube: "YT",
  tiktok: "TT",
  instagram: "IG",
} satisfies Record<Platform, string>;

function QueueRow({
  clip,
  preview,
  state,
  timeZone,
  timeFormat,
}: {
  clip: ClipSummary;
  preview: boolean;
  state: QueueState;
  timeZone: string;
  timeFormat: Intl.DateTimeFormat;
}) {
  const href = clipPath(clip.id);
  const next = nextPostAt(clip);
  return (
    <tr data-queue-row="">
      <td>
        <input
          type="checkbox"
          form="queue-actions"
          name="id"
          value={clip.id}
          aria-label={`Select ${clip.originalName}`}
        />
      </td>
      <td>
        <span class="frame queue-preview">
          {preview && (
            <img
              src={`${href}/thumb/2`}
              alt=""
              loading="lazy"
              width={27}
              height={48}
            />
          )}
        </span>
      </td>
      <td class="queue-mono">
        <span title={clip.id}>{clip.id.slice(0, 8)}</span>
      </td>
      <th scope="row" class="clip-cell">
        <a href={href} data-clip-link="" title={clip.originalName}>
          {clip.originalName}
        </a>
        {clip.approved && <span class="sr-only"> (approved)</span>}
        {clip.status === "rejected" && <span class="sr-only"> (rejected)</span>}
      </th>
      <td class="queue-mono">{clock(clip.duration)}</td>
      <td class="queue-mono">
        {clip.preset === "crop"
          ? `crop @ ${clip.cropX.toFixed(2)}`
          : clip.preset}
      </td>
      <td class="queue-mono">
        {clip.renderStatus === "new" ? (
          <span class="muted">—</span>
        ) : (
          <Status value={clip.renderStatus}>
            {clip.renderStatus === "ready"
              ? `done v${clip.version}`
              : words(clip.renderStatus)}
          </Status>
        )}
        {clip.renderStatus === "rendering" && (
          <progress
            class="queue-render-progress"
            aria-label={`Rendering ${clip.originalName}`}
          />
        )}
      </td>
      <td>
        <div class="queue-platforms">
          {platforms.map((platform) => {
            const value =
              clip.posts.find((post) => post.platform === platform)?.status ??
              "draft";
            const description = `${platformNames[platform]}: ${words(value)}`;
            return (
              <span
                key={platform}
                class="status"
                data-state={value}
                title={description}
              >
                <span aria-hidden="true">{platformMarks[platform]}</span>
                <span class="sr-only">{description}</span>
              </span>
            );
          })}
        </div>
      </td>
      <td class="queue-mono">
        {next === undefined ? (
          <span class="muted">—</span>
        ) : (
          <time
            datetime={new Date(next).toISOString()}
            title={`${local(next, timeZone).replace("T", " ")} ${timeZone}`}
          >
            {timeFormat.format(next).replace(/,? at |, /, " ")}
          </time>
        )}
      </td>
      <td>
        <form class="queue-row-actions" action="/ui/queue" method="post">
          <QueueFields state={state} />
          <input type="hidden" name="id" value={clip.id} />
          <a href={href} aria-label={`Open ${clip.originalName}`}>
            open
          </a>
          <Action
            value="render"
            label={`Render ${clip.originalName}`}
            disabled={!canQueueRender(clip)}
          >
            render
          </Action>
          <Action
            value="approve"
            label={`Approve ${clip.originalName}`}
            disabled={!clip.hasExport || clip.approved}
          >
            approve
          </Action>
        </form>
      </td>
    </tr>
  );
}

function QueueUpload() {
  const formats = sourceFormats.map(({ extension }) => extension);
  return (
    <section
      aria-labelledby="upload-heading"
      id="queue-upload-panel"
      class="upload-section"
      hx-preserve="true"
      hidden
    >
      <div class="upload-entry">
        <h2 id="upload-heading">Drop videos here</h2>
        <p class="muted" id="upload-formats">
          {formats
            .map((extension) => extension.slice(1).toUpperCase())
            .join(", ")}
        </p>
        <button
          type="button"
          class="upload-picker"
          data-pick-videos=""
          aria-describedby="upload-formats"
        >
          <Icon name="upload" /> Choose files
        </button>
        <input
          type="file"
          id="upload-files"
          accept={formats.join(",")}
          multiple
          hidden
        />
      </div>
      <div class="upload-feedback" id="upload-feedback" hidden>
        <progress
          id="upload-progress"
          aria-label="Upload progress"
          max={100}
          value={0}
        ></progress>
        <p id="upload-status" role="status"></p>
        <a id="upload-result" hidden>
          Open clip
        </a>
        <ul id="upload-errors" class="form-error" hidden></ul>
      </div>
    </section>
  );
}

export function Queue({
  model,
  timeZone,
  previews,
  workerStatus,
}: {
  model: ReturnType<typeof queueModel>;
  timeZone: string;
  previews: Set<string>;
  workerStatus: WorkerStatus;
}) {
  const { clips, state, counts } = model;
  const sortUrl = queueUrl({
    ...state,
    sort: state.sort === "asc" ? "desc" : "asc",
  });
  const timeFormat = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return (
    <Layout
      page="Queue"
      status={
        <OperatorStatus
          workerStatus={workerStatus}
          rendering={model.rendering}
          publishing={model.publishing}
        />
      }
    >
      <section
        id="queue-results"
        data-upload-empty={
          !clips.length && !state.filter && state.stage === "all"
            ? ""
            : undefined
        }
        aria-label="Queue results"
        hx-target="#queue-results"
        hx-select="#queue-results"
        hx-swap="outerHTML"
        hx-push-url="true"
      >
        <PageHeading title="Queue">
          <form action="/ui/queue" method="post">
            <QueueFields state={state} />
            <Action value="render_treated" disabled={!model.canRenderAll}>
              Render all treated
            </Action>
          </form>
          <button
            type="button"
            class="primary-action"
            data-queue-upload=""
            data-pick-videos=""
            hidden
          >
            <Icon name="upload" /> Upload clips
          </button>
        </PageHeading>
        <div class="queue-toolbar">
          <form
            id="queue-filter"
            method="get"
            action="/"
            hx-get="/"
            class="queue-search"
          >
            <QueueFields state={state} search />
            <Icon name="search" />
            <input
              type="search"
              id="queue-filter-select"
              class="queue-mono"
              name="filter"
              value={state.filter}
              placeholder="Filter clips…"
              aria-label="Filter clips by name, ID, or status"
              aria-keyshortcuts="/"
            />
            <kbd aria-hidden="true">/</kbd>
            <button type="submit" class="sr-only focus-control">
              Apply filter
            </button>
          </form>
          <nav class="queue-filters" aria-label="Clip status filters">
            {counts.map(({ stage, label, count }) => {
              const href = queueUrl({ ...state, stage });
              return (
                <a
                  key={stage}
                  href={href}
                  hx-get={href}
                  aria-current={stage === state.stage ? "page" : undefined}
                >
                  {label} <span class="queue-mono">{count}</span>
                </a>
              );
            })}
          </nav>
        </div>
        <QueueUpload />
        <noscript>
          <p class="queue-empty muted">
            Uploading and resuming require JavaScript.
          </p>
        </noscript>
        {clips.length ? (
          <>
            <form
              class="queue-tools"
              action="/ui/queue"
              method="post"
              id="queue-actions"
            >
              <QueueFields state={state} />
              <div class="toolbar">
                <strong id="queue-selection" role="status">
                  Selected clips
                </strong>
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
                <label class="queue-schedule-field">
                  Schedule ({timeZone}){" "}
                  <input type="datetime-local" name="when" required />
                </label>
                <Action value="schedule">Schedule on all platforms</Action>
              </div>
            </form>
            <p
              id="queue-feedback"
              class="form-error queue-empty"
              role="status"
              hidden
            ></p>
            <div
              class="table-wrap"
              role="region"
              aria-label="Clip queue"
              tabindex={0}
            >
              <table class="queue-table">
                <colgroup>
                  <col class="queue-col-select" />
                  <col class="queue-col-preview" />
                  <col class="queue-col-id" />
                  <col />
                  <col class="queue-col-duration" />
                  <col class="queue-col-preset" />
                  <col class="queue-col-render" />
                  <col class="queue-col-platforms" />
                  <col class="queue-col-next" />
                  <col class="queue-col-actions" />
                </colgroup>
                <thead>
                  <tr>
                    <th scope="col">
                      <input
                        type="checkbox"
                        id="queue-select-all"
                        form="queue-actions"
                        aria-label="Select all visible clips"
                        hidden
                      />
                    </th>
                    <th scope="col">Preview</th>
                    <th
                      scope="col"
                      aria-sort={
                        state.sort === "asc" ? "ascending" : "descending"
                      }
                    >
                      <a href={sortUrl} hx-get={sortUrl}>
                        ID{" "}
                        <span aria-hidden="true">
                          {state.sort === "asc" ? "▲" : "▼"}
                        </span>
                      </a>
                    </th>
                    <th scope="col">Name</th>
                    <th scope="col">Duration</th>
                    <th scope="col">Framing</th>
                    <th scope="col">Render</th>
                    <th scope="col">Platforms</th>
                    <th scope="col" title={timeZone}>
                      Next post
                    </th>
                    <th scope="col">
                      <span class="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {clips.map((clip) => (
                    <QueueRow
                      key={clip.id}
                      clip={clip}
                      preview={previews.has(clip.id)}
                      state={state}
                      timeZone={timeZone}
                      timeFormat={timeFormat}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          (state.filter || state.stage !== "all") && (
            <div class="queue-empty">
              <p>No clips match this filter.</p>
              <a href="/">Clear filters</a>
            </div>
          )
        )}
      </section>
      <ShortcutFooter />
    </Layout>
  );
}

export function Toggle({
  name,
  label,
  checked,
  disabled,
}: {
  name: string;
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
const captionLimit = {
  youtube: 5000,
  tiktok: sharedCaptionLimit,
  instagram: sharedCaptionLimit,
} satisfies Record<Platform, number>;

function FieldLength({
  id,
  value,
  limit,
  utf16 = false,
}: {
  id: string;
  value: string;
  limit: number;
  utf16?: boolean;
}) {
  return (
    <span
      class="field-length queue-mono"
      data-count-for={id}
      data-limit={limit}
      data-utf16={utf16 ? "" : undefined}
    >
      {utf16 ? value.length : [...value].length}/{limit}
    </span>
  );
}

export function CopyFields({
  caption,
  hashtags,
  captionName,
  hashtagsName,
}: {
  caption: string;
  hashtags: string;
  captionName: string;
  hashtagsName: string;
}) {
  return (
    <div class="stack copy-fields">
      <label class="field">
        <span class="field-heading">
          Caption
          <FieldLength
            id="shared-caption"
            value={caption}
            limit={sharedCaptionLimit}
            utf16
          />
        </span>
        <textarea
          id="shared-caption"
          name={captionName}
          rows={3}
          maxlength={sharedCaptionLimit}
        >
          {textareaContent(caption)}
        </textarea>
      </label>
      <label class="field">
        <span>
          Hashtags <span class="muted field-optional">optional</span>
        </span>
        <textarea
          name={hashtagsName}
          rows={1}
          maxlength={sharedCaptionLimit}
          autocapitalize="none"
          spellcheck={false}
          autocomplete="off"
        >
          {textareaContent(hashtags)}
        </textarea>
      </label>
    </div>
  );
}

function SharedDraft({
  clip,
  sharedCaption,
  sharedHashtags,
  submittedSharedHashtags,
  templates,
  draftError,
  draftNotice,
  platform,
}: Pick<
  ClipProps,
  | "clip"
  | "sharedCaption"
  | "sharedHashtags"
  | "submittedSharedHashtags"
  | "templates"
  | "draftError"
  | "draftNotice"
  | "platform"
>) {
  return (
    <section
      class="shared-draft"
      id="shared-draft"
      tabindex={-1}
      aria-labelledby="shared-draft-heading"
    >
      <div class="section-bar">
        <h2 id="shared-draft-heading">Post text</h2>
        <a href={`/templates?clip=${clip.id}`}>
          {templates.length ? "Manage templates" : "Create a post template"}
        </a>
      </div>
      {templates.length > 0 && (
        <form
          class="toolbar template-apply"
          method="post"
          action={`${uiClipPath(clip.id)}/draft`}
          data-template-apply=""
        >
          <input type="hidden" name="platform" value={platform} />
          <label class="field">
            Post template
            <select name="template" required>
              <option value="">Select a template</option>
              {templates.map(({ name }) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <Action value="apply_template">Apply template</Action>
        </form>
      )}
      <Notice message={draftNotice} />
      <form class="stack" method="post" action={`${uiClipPath(clip.id)}/draft`}>
        <input type="hidden" name="platform" value={platform} />
        {draftError && (
          <p class="form-error" role="alert">
            {draftError}
          </p>
        )}
        <CopyFields
          caption={sharedCaption}
          hashtags={submittedSharedHashtags ?? sharedHashtags ?? ""}
          captionName="sharedCaption"
          hashtagsName="sharedHashtags"
        />
        <div class="toolbar">
          <Action value="save_shared" variant="primary">
            {sharedHashtags === null
              ? "Save and use separate hashtags"
              : "Save text"}
          </Action>
        </div>
      </form>
    </section>
  );
}

function PostDraft({
  post,
  action,
  creator,
  clip,
  legacy,
}: {
  post: PostView;
  action: string;
  creator: CreatorInfo | undefined;
  clip: ClipSummary;
  legacy: boolean;
}) {
  const { platform, options } = post;
  const privacy =
    platform === "youtube"
      ? youtubeVisibility.options
      : (creator?.privacy ?? []);
  const picked = options.privacy ?? "";
  const titleId = `${platform}-title`;
  const captionId = `${platform}-caption`;
  const captionLabel = platform === "youtube" ? "Description" : "Caption";
  const currentCaption =
    platform === "tiktok" ? post.caption || post.title : post.caption;
  return (
    <form
      class="stack draft-form"
      method="post"
      action={action}
      data-post-draft={platform}
    >
      <input type="hidden" name="draftVersion" value={post.updatedAt} />
      {platform === "youtube" && [...post.title].length > sharedTitleLimit && (
        <p class="form-error">
          YouTube titles are limited to 100 characters. Shorten the caption or
          set a custom title below.
        </p>
      )}
      <details
        class="post-disclosure post-text-settings"
        open={
          post.captionOverride || (platform === "youtube" && post.titleOverride)
        }
      >
        <summary>Custom text</summary>
        <div class="post-text">
          {platform === "youtube" && (
            <label class="field">
              Title
              <select name="titleSource" data-text-source={titleId}>
                <option value="shared" selected={!post.titleOverride}>
                  {legacy ? "Saved shared title" : "Use caption"}
                </option>
                <option value="override" selected={post.titleOverride}>
                  Custom title
                </option>
              </select>
            </label>
          )}
          <label class="field">
            {captionLabel}
            <select name="captionSource" data-text-source={captionId}>
              <option value="shared" selected={!post.captionOverride}>
                {platform === "youtube"
                  ? legacy
                    ? "Saved shared caption"
                    : "Use hashtags"
                  : "Use shared text"}
              </option>
              <option value="override" selected={post.captionOverride}>
                Custom {captionLabel.toLowerCase()}
              </option>
            </select>
          </label>
          {platform === "youtube" && (
            <label class="field text-override">
              <span class="field-heading">
                Custom title{" "}
                <FieldLength
                  id={titleId}
                  value={post.title}
                  limit={sharedTitleLimit}
                />
              </span>
              <input
                id={titleId}
                type="text"
                name="title"
                value={post.title}
                maxlength={sharedTitleLimit}
              />
            </label>
          )}
          <label class="field text-override">
            <span class="field-heading">
              Custom {captionLabel.toLowerCase()}
              <FieldLength
                id={captionId}
                value={currentCaption}
                limit={captionLimit[platform]}
                utf16={platform === "tiktok"}
              />
            </span>
            <textarea id={captionId} name="caption" rows={3}>
              {textareaContent(currentCaption)}
            </textarea>
          </label>
        </div>
      </details>
      {platform === "youtube" && (
        <>
          <label class="field">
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
        </>
      )}
      {platform === "tiktok" && (
        <>
          <div class="stack">
            {creator?.maxDuration != null &&
              clip.duration > creator.maxDuration && (
                <p class="form-error">
                  This clip exceeds the creator’s {clock(creator.maxDuration)}{" "}
                  duration limit.
                </p>
              )}
            <label class="field">
              Visibility{" "}
              <select name="privacy">
                <option value="" selected={!picked}>
                  Choose visibility
                </option>
                {picked && !privacy.includes(picked) && (
                  <option value={picked} selected disabled>
                    {privacyNames[picked] ?? words(picked)} ·{" "}
                    {creator ? "Unavailable" : "Not verified"}
                  </option>
                )}
                {privacy.map((value) => (
                  <option
                    key={value}
                    value={value}
                    selected={picked === value}
                    disabled={value === "SELF_ONLY" && options.brandContent}
                    data-creator-privacy=""
                    title={
                      value === "SELF_ONLY" && options.brandContent
                        ? "Branded content visibility cannot be set to private."
                        : undefined
                    }
                  >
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
          <div class="stack" data-commercial-content="">
            <Toggle
              name="discloseCommercial"
              label="Disclose commercial content"
              checked={options.discloseCommercial}
            />
            <div class="stack" data-commercial-choices="">
              <Toggle
                name="brandOrganic"
                label="Your brand"
                checked={options.brandOrganic}
              />
              <Toggle
                name="brandContent"
                label="Branded content"
                checked={options.brandContent}
                disabled={picked === "SELF_ONLY"}
              />
              <p
                class="muted"
                data-private-brand-reason=""
                hidden={picked !== "SELF_ONLY" && !options.brandContent}
              >
                Branded content visibility cannot be set to private.
              </p>
              <p data-disclosure-label="">
                {options.discloseCommercial &&
                  (options.brandContent
                    ? "Your video will be labeled as 'Paid partnership'"
                    : options.brandOrganic
                      ? "Your video will be labeled as 'Promotional content'"
                      : "You need to indicate if your content promotes yourself, a third party, or both.")}
              </p>
            </div>
          </div>
          <div class="music-confirmation">
            <Toggle
              name="consent"
              label="I confirm music usage for this clip."
              checked={options.consent}
            />
            <p class="muted">For Calendar auto-fill.</p>
            <TikTokDeclaration branded={options.brandContent} />
          </div>
          <input
            type="hidden"
            name="consentProof"
            value={tiktokConsentProof(post.caption || post.title, options)}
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
  legacy,
  timeZone,
  creator,
  creatorIssue,
  notice,
  issue,
}: {
  post: PostView;
  clip: ClipSummary;
  legacy: boolean;
  timeZone: string;
  creator: CreatorInfo | undefined;
  creatorIssue?: string | undefined;
  notice?: string | undefined;
  issue?: string | undefined;
}) {
  const action = `${uiClipPath(clip.id)}/posts/${post.platform}`;
  const scheduleId = `${post.platform}-schedule`;
  const when =
    post.scheduledAt == null ? undefined : local(post.scheduledAt, timeZone);
  const editable = isEditablePost(post);
  const manual = ["manual", "needs_check"].includes(post.status);
  const hasApprovedExport = clip.approved && clip.hasExport;
  const tiktok = post.platform === "tiktok";
  const tiktokIssue = tiktok
    ? tiktokCreatorIssue(creator, post.options, clip.duration, creatorIssue)
    : undefined;
  const canDispatch = hasApprovedExport && !tiktokIssue;
  return (
    <section
      id={post.platform}
      class="post-section"
      data-platform-panel=""
      aria-labelledby={`${post.platform}-heading`}
    >
      <h3 id={`${post.platform}-heading`} class="sr-only">
        {platformNames[post.platform]}
      </h3>
      <p
        class="muted post-state"
        aria-label={`${platformNames[post.platform]} status`}
      >
        <Status value={post.status} />
        {post.publishedAt != null ? (
          <>
            {" "}
            ·{" "}
            <time datetime={new Date(post.publishedAt).toISOString()}>
              {local(post.publishedAt, timeZone).replace("T", " ")}
            </time>
          </>
        ) : when && !editable ? (
          <>
            {" "}
            ·{" "}
            <time datetime={new Date(post.scheduledAt ?? 0).toISOString()}>
              {when.replace("T", " ")} {timeZone}
            </time>
          </>
        ) : editable ? (
          " · not queued"
        ) : (
          ""
        )}
        {post.url && (
          <>
            {" "}
            · <ExternalLink url={post.url} />
          </>
        )}
      </p>
      {tiktok && creator && <p>{creatorPostingTo(creator)}</p>}
      {tiktok &&
        ["queued", "uploading", "processing"].includes(post.status) && (
          <p>{tiktokProcessingNotice}</p>
        )}
      {issue && (
        <p class="clip-issue form-error" role="alert">
          {issue}
        </p>
      )}
      <Notice message={notice} />
      {post.error && <p class="form-error">{post.error}</p>}
      {post.note && <p>{post.note}</p>}
      <div class="post-content">
        {editable ? (
          <PostDraft
            post={post}
            action={action}
            creator={creator}
            clip={clip}
            legacy={legacy}
          />
        ) : (
          <div class="stack">
            {post.platform === "youtube" && post.title && (
              <label class="field">
                Saved title <input value={post.title} readonly />
              </label>
            )}
            <label class="field">
              {post.platform === "youtube"
                ? "Saved description"
                : "Saved caption"}{" "}
              <textarea rows={2} readonly>
                {textareaContent(
                  post.platform === "tiktok"
                    ? post.caption || post.title
                    : post.caption,
                )}
              </textarea>
            </label>
            {post.options.privacy && (
              <p class="muted">
                Visibility ·{" "}
                {privacyNames[post.options.privacy] ?? post.options.privacy}
              </p>
            )}
          </div>
        )}
        <div class="stack post-actions">
          {editable && (
            <>
              {tiktok && (
                <p class="muted" role="status" data-tiktok-unsaved="" hidden>
                  Save the draft before scheduling or publishing.
                </p>
              )}
              {!hasApprovedExport || (tiktokIssue && tiktokIssue !== issue) ? (
                <p class="muted">
                  {!hasApprovedExport
                    ? "Approve the export to schedule or publish."
                    : tiktokIssue}
                </p>
              ) : null}
              <form id={scheduleId} method="post" action={action}>
                <label class="field">
                  Scheduled time · {timeZone}
                  <input
                    type="datetime-local"
                    name="when"
                    value={when}
                    required
                    disabled={!canDispatch}
                  />
                </label>
              </form>
              <form class="toolbar" method="post" action={action}>
                <Action
                  form={scheduleId}
                  value={tiktok ? "schedule_preview" : "schedule"}
                  variant="primary"
                  disabled={!canDispatch}
                >
                  Schedule
                </Action>
                <Action value="publish_preview" disabled={!canDispatch}>
                  Publish now
                </Action>
                <Action value="manual" disabled={!hasApprovedExport}>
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
        </div>
      </div>
      {!!post.logs.length && (
        <section
          class="clip-section post-attempts"
          aria-label={`${platformNames[post.platform]} attempt log`}
        >
          <h3>Attempt log</h3>
          <ul class="queue-mono logs">
            {post.logs.map(({ at, message }, i) => (
              <li key={`${at}-${i}`}>
                <time datetime={new Date(at).toISOString()}>
                  {local(at, timeZone).replace("T", " ")}
                </time>
                <span>{message}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}

export function ClipPreview({
  clip,
  frames,
  sourceAvailable,
  exportAvailable,
  canFormat,
}: Pick<
  ClipProps,
  "clip" | "frames" | "sourceAvailable" | "exportAvailable"
> & { canFormat: boolean }) {
  const path = clipPath(clip.id);
  const posterFrame = frames.includes(2) ? 2 : frames[0];
  const poster =
    posterFrame === undefined ? undefined : `${path}/thumb/${posterFrame}`;
  const canGuide = exportAvailable || poster !== undefined || canFormat;
  return (
    <section class="clip-players" aria-label="Video preview">
      <div class="clip-source">
        <p class="muted">
          Source · {clip.width}×{clip.height}
        </p>
        <div
          class="clip-source-picture"
          style={`--source-ratio:${clip.width / clip.height}`}
        >
          {sourceAvailable ? (
            <>
              <video
                controls
                playsinline
                preload="metadata"
                src={`${path}/media/original`}
                poster={poster}
                aria-label="Original video"
                data-source-video=""
              ></video>
              {poster && (
                <img
                  src={poster}
                  alt="Source frame"
                  data-source-still=""
                  hidden
                />
              )}
              <span class="crop-window" aria-hidden="true" hidden></span>
            </>
          ) : (
            <span class="clip-media-empty queue-mono">
              Original unavailable
            </span>
          )}
          {canFormat && (
            <div
              class="format-source"
              data-format-source=""
              hidden
              aria-hidden="true"
            >
              <span data-format-box="gameplay"></span>
              <span data-format-box="overlay" hidden></span>
            </div>
          )}
        </div>
        {sourceAvailable && (
          <div class="clip-source-note" data-source-note="" hidden>
            <p class="muted">
              This browser can’t play the original. Use the preview frames or
              the MP4 export.
            </p>
            <a href={`${path}/media/original`} download={clip.originalName}>
              Download original
            </a>
          </div>
        )}
      </div>
      <div class="clip-vertical">
        <p class="muted">
          Vertical ·{" "}
          <span data-vertical-label="">
            {exportAvailable
              ? `rendered v${clip.version}`
              : poster
                ? "frame preview"
                : "export"}
          </span>
        </p>
        <div class="clip-vertical-picture">
          {canFormat && (
            <canvas
              width={540}
              height={960}
              data-format-canvas=""
              aria-label="Video format preview"
              hidden
            ></canvas>
          )}
          {exportAvailable && (
            <video
              controls
              playsinline
              preload="metadata"
              src={`${path}/media/export`}
              aria-label="Vertical export"
              data-export-video=""
              data-version={clip.version}
            ></video>
          )}
          {poster && (
            <div
              class="vertical-preview"
              data-vertical-preview=""
              data-preset={clip.preset}
              style={`--crop-position:${clip.cropX * 100}%`}
              hidden={exportAvailable}
            >
              <img src={poster} alt="" data-preview-background="" />
              <img
                src={poster}
                alt="Vertical framing preview from the source"
                data-preview-image=""
              />
            </div>
          )}
          {!exportAvailable && !poster && (
            <span class="clip-media-empty queue-mono" data-vertical-empty="">
              {clip.hasExport ? "Export unavailable" : "No export yet"}
            </span>
          )}
          {canGuide && (
            <span
              class="safe-area-outline"
              data-safe-area-outline=""
              aria-hidden="true"
              hidden
            ></span>
          )}
        </div>
        {exportAvailable && (
          <a
            class="clip-download"
            href={`${path}/media/export?download=1`}
            download
          >
            Download export
          </a>
        )}
      </div>
      {canGuide && <SafeAreaPicker />}
    </section>
  );
}

export function SourceFrames({
  clip,
  frames,
}: Pick<ClipProps, "clip" | "frames">) {
  const path = clipPath(clip.id);
  return frames.length ? (
    <div class="filmstrip" aria-label="Source frames">
      {frames.map((frame) => {
        const second = (clip.duration * (frame + 1)) / 6;
        return (
          <button
            type="button"
            class="frame"
            key={frame}
            data-frame={second}
            data-poster={`${path}/thumb/${frame}`}
            aria-label={`Preview source at ${clock(second)}`}
          >
            <img src={`${path}/thumb/${frame}`} alt="" />
            <span class="crop-window" aria-hidden="true" hidden></span>
            <span class="frame-time queue-mono" aria-hidden="true">
              {clock(second)}
            </span>
          </button>
        );
      })}
    </div>
  ) : null;
}

function ClipMedia({
  clip,
  frames,
  sourceAvailable,
  exportAvailable,
  render,
  layout,
  formats,
  formatSource,
}: Pick<
  ClipProps,
  | "clip"
  | "frames"
  | "sourceAvailable"
  | "exportAvailable"
  | "render"
  | "layout"
  | "formats"
  | "formatSource"
>) {
  const canTreat = clip.hasOriginal && clip.status !== "rejected";
  const canFormat = canTreat && sourceAvailable;
  const canReject =
    clip.status !== "rejected" &&
    clip.posts.every((post) =>
      ["draft", "cancelled", "published"].includes(post.status),
    );
  return (
    <div
      class="clip-media"
      data-clip-media=""
      data-width={clip.width}
      data-height={clip.height}
    >
      <ClipPreview
        clip={clip}
        frames={frames}
        sourceAvailable={sourceAvailable}
        exportAvailable={exportAvailable}
        canFormat={canFormat}
      />
      <SourceFrames clip={clip} frames={frames} />
      <section class="clip-section" aria-labelledby="treatment-heading">
        <h2 id="treatment-heading">Framing</h2>
        <form
          class="stack treatment-tools"
          method="post"
          action={uiClipPath(clip.id)}
          data-treatment=""
          data-preset={clip.preset}
          data-crop={clip.cropX}
          data-normalize-audio={String(clip.normalizeAudio)}
        >
          <fieldset class="clip-presets toolbar" disabled={!canTreat}>
            <legend class="sr-only">Preset</legend>
            <label class="button">
              <input
                name="preset"
                type="radio"
                value="crop"
                checked={clip.preset === "crop"}
              />{" "}
              Crop
            </label>
            <label class="button">
              <input
                name="preset"
                type="radio"
                value="blur_fit"
                checked={clip.preset === "blur_fit"}
              />{" "}
              Blur fit
            </label>
            {canFormat && (
              <label class="button" data-custom-format-option="" hidden>
                <input
                  name="preset"
                  type="radio"
                  value="format"
                  checked={clip.preset === "format"}
                />{" "}
                Custom format
              </label>
            )}
          </fieldset>
          <details
            class="layout-disclosure"
            data-crop-controls=""
            hidden={clip.preset !== "crop"}
          >
            <summary>Adjust layout</summary>
            <label class="field">
              Crop position
              <span class="clip-crop-range queue-mono">
                <input
                  type="range"
                  name="cropX"
                  min={0}
                  max={1}
                  step={0.01}
                  value={clip.cropX}
                  disabled={!canTreat}
                />
                <output data-crop-value="">{clip.cropX.toFixed(2)}</output>
              </span>
            </label>
          </details>
          {canFormat ? (
            <FormatControls
              clipId={clip.id}
              choices={formats}
              layout={layout}
              source={formatSource}
            />
          ) : (
            layout && (
              <input
                name="layout"
                type="hidden"
                value={JSON.stringify(layout)}
              />
            )
          )}
          <div class="stack treatment-audio">
            <input
              type="hidden"
              name="audioSetting"
              value="1"
              disabled={!canTreat}
            />
            <Toggle
              name="normalizeAudio"
              label="Normalize volume"
              checked={clip.normalizeAudio}
              disabled={!canTreat}
            />
            <p class="muted">Applied on the next render.</p>
          </div>
          <p class="muted">
            v{clip.version} · <Status value={clip.renderStatus} /> ·{" "}
            {clip.approved ? "Approved" : "Not approved"}
            <span data-unsaved-treatment="" hidden>
              {" "}
              · unsaved changes
            </span>
          </p>
          <div class="toolbar">
            <Action value="treat" variant="primary" disabled={!canTreat}>
              <span data-treatment-save-label="">Save framing</span>
            </Action>
            <button type="reset" disabled={!canTreat}>
              Revert
            </button>
            {canQueueRender(clip) && (
              <Action value="render">Render saved treatment</Action>
            )}
            <Action value="approve" disabled={!clip.hasExport || clip.approved}>
              Approve
            </Action>
            <Action value="reject" variant="danger" disabled={!canReject}>
              Reject
            </Action>
          </div>
        </form>
      </section>
      <section class="clip-section" aria-labelledby="render-heading">
        <h2 id="render-heading">Render info</h2>
        <p class="queue-mono">
          <Status value={clip.renderStatus} />
          {render?.encoder && ` · ${render.encoder}`}
          {render?.size != null &&
            ` · ${numeric.format(render.size / 2 ** 20)} MiB`}
        </p>
        {clip.renderStatus === "rendering" && (
          <progress
            class="queue-render-progress"
            aria-label="Rendering; percent not reported"
          />
        )}
        {clip.renderError && (
          <details class="clip-render-log" open>
            <summary>Render error</summary>
            <p class="form-error queue-mono">{clip.renderError}</p>
          </details>
        )}
      </section>
    </div>
  );
}

const tiktokProcessingNotice =
  "After publishing, it may take a few minutes for the video to be processed and appear on the profile.";
function creatorPostingTo(creator: CreatorInfo) {
  return `Posting to ${creator.nickname}${creator.username ? ` (@${creator.username})` : ""}`;
}
function TikTokDeclaration({ branded }: { branded?: boolean }) {
  return (
    <p>
      By posting, you agree to TikTok's{" "}
      {branded && (
        <>
          <a
            href="https://www.tiktok.com/legal/page/global/bc-policy/en"
            target="_blank"
            rel="noopener noreferrer"
          >
            Branded Content Policy
          </a>{" "}
          and{" "}
        </>
      )}
      <a
        href="https://www.tiktok.com/legal/page/global/music-usage-confirmation/en"
        target="_blank"
        rel="noopener noreferrer"
      >
        Music Usage Confirmation
      </a>
      .
    </p>
  );
}
function PublishConfirmation({
  clip,
  post,
  accountName,
  creator,
  when,
}: NonNullable<ClipProps["confirmation"]> & { clip: ClipSummary }) {
  const platform = platformNames[post.platform];
  const caption =
    post.caption || (post.platform === "tiktok" ? post.title : "");
  const privacy = post.options.privacy;
  return (
    <dialog
      id="publish-confirmation"
      aria-labelledby="publish-title"
      open
      data-publish-confirmation=""
    >
      <header class="dialog-header">
        <h2 id="publish-title">
          {when ? `Schedule for ${platform}?` : `Publish to ${platform}?`}
        </h2>
      </header>
      <div class="dialog-content stack">
        {post.platform === "youtube" && post.title && <p>{post.title}</p>}
        {post.platform === "tiktok" && (
          <>
            <video
              controls
              preload="metadata"
              src={`${clipPath(clip.id)}/media/export?version=${clip.version}`}
            />
            <p>{creator && creatorPostingTo(creator)}</p>
            <p>
              Allowed interactions:{" "}
              {[
                !creator?.commentsDisabled &&
                  post.options.comments &&
                  "Comments",
                !creator?.duetDisabled && post.options.duet && "Duet",
                !creator?.stitchDisabled && post.options.stitch && "Stitch",
              ]
                .filter(Boolean)
                .join(", ") || "None"}
            </p>
            {post.options.discloseCommercial && (
              <p>
                {post.options.brandContent
                  ? "Paid partnership"
                  : "Promotional content"}
              </p>
            )}
            <p>{tiktokProcessingNotice}</p>
          </>
        )}
        <p class="confirmation-caption">{caption || "No caption"}</p>
        <p class="queue-mono muted">
          {platform}
          {accountName && ` · ${accountName}`}
          {privacy && ` · ${privacyNames[privacy] ?? privacy}`}
        </p>
        {when && <p>{when.replace("T", " ")}</p>}
        <form
          class={
            post.platform === "tiktok"
              ? "stack dialog-actions"
              : "toolbar dialog-actions"
          }
          method="post"
          action={`${uiClipPath(clip.id)}/posts/${post.platform}`}
        >
          {when && <input type="hidden" name="when" value={when} />}
          {post.platform === "tiktok" && (
            <>
              <input type="hidden" name="reviewDraft" value={post.updatedAt} />
              <input type="hidden" name="reviewRender" value={clip.version} />
            </>
          )}
          <a
            class="button"
            data-publish-cancel=""
            href={`${clipPath(clip.id)}#${post.platform}`}
            autofocus
          >
            Cancel
          </a>
          {post.platform === "tiktok" && (
            <TikTokDeclaration branded={post.options.brandContent} />
          )}
          <Action value={when ? "schedule" : "publish"} variant="primary">
            {when ? "Confirm schedule" : "Publish"}
          </Action>
        </form>
      </div>
    </dialog>
  );
}

export function ClipPage({
  clip,
  posts,
  sharedCaption,
  sharedHashtags,
  layout,
  formats,
  formatSource,
  templates,
  submittedSharedCaption,
  submittedSharedHashtags,
  draftError,
  draftNotice,
  postNotice,
  timeZone,
  creator,
  creatorIssue,
  error,
  platform,
  confirmation,
  health,
  fps,
  frames,
  sourceAvailable,
  exportAvailable,
  previous,
  next,
  render,
}: ClipProps) {
  const orderedPosts = platforms.flatMap((platform) =>
    posts.filter((post) => post.platform === platform),
  );
  const selected = platform ?? orderedPosts[0]?.platform;
  return (
    <Layout page="Clip" status={<OperatorStatus {...health} />}>
      <PageHeading
        title={clip.originalName}
        meta={
          <span class="queue-mono" title={clip.id}>
            {clip.id.slice(0, 8)} · {clock(clip.duration)} · {clip.width}×
            {clip.height} · {numeric.format(fps)} fps
          </span>
        }
      >
        <a class="button" href="/" aria-label="Back to Queue">
          <Icon name="back" /> Queue
        </a>
        <a class="button clip-text-link" href="#shared-draft">
          Edit text
        </a>
        <nav class="clip-pager toolbar" aria-label="Adjacent clips">
          {previous ? (
            <a
              class="button icon-button"
              href={clipPath(previous)}
              data-clip-previous=""
              aria-label="Previous clip"
            >
              <Icon name="previous" />
            </a>
          ) : (
            <button
              class="icon-button"
              type="button"
              aria-label="Previous clip"
              disabled
            >
              <Icon name="previous" />
            </button>
          )}
          {next ? (
            <a
              class="button icon-button"
              href={clipPath(next)}
              data-clip-next=""
              aria-label="Next clip"
            >
              <Icon name="next" />
            </a>
          ) : (
            <button
              class="icon-button"
              type="button"
              aria-label="Next clip"
              disabled
            >
              <Icon name="next" />
            </button>
          )}
        </nav>
      </PageHeading>
      {!platform && error && (
        <p class="clip-issue clip-page-issue form-error" role="alert">
          {error}
        </p>
      )}
      <div class="clip-workspace" data-clip-workspace="" data-fps={fps}>
        <ClipMedia
          clip={clip}
          frames={frames}
          sourceAvailable={sourceAvailable}
          exportAvailable={exportAvailable}
          render={render}
          layout={layout}
          formats={formats}
          formatSource={formatSource}
        />
        <section
          class="clip-posts"
          aria-label="Publishing"
          data-clip-posts=""
          data-platform={selected}
        >
          <SharedDraft
            clip={clip}
            sharedCaption={submittedSharedCaption ?? sharedCaption}
            sharedHashtags={sharedHashtags}
            submittedSharedHashtags={submittedSharedHashtags}
            templates={templates}
            draftError={draftError}
            draftNotice={draftNotice}
            platform={selected}
          />
          {orderedPosts.length ? (
            <nav class="clip-tabs" aria-label="Publishing platforms">
              {orderedPosts.map((post) => (
                <a
                  key={post.platform}
                  href={`#${post.platform}`}
                  data-platform-target={post.platform}
                  aria-current={selected === post.platform ? "true" : undefined}
                >
                  {platformNames[post.platform]}
                  {(["failed", "needs_check", "published"] as const).some(
                    (state) => post.status === state,
                  ) && (
                    <span class="status" data-state={post.status}>
                      <span class="post-tab-mark" aria-hidden="true"></span>
                      <span class="sr-only"> ({words(post.status)})</span>
                    </span>
                  )}
                </a>
              ))}
            </nav>
          ) : (
            <p class="muted">No posts for this clip.</p>
          )}
          {orderedPosts.map((post) => (
            <PostPanel
              key={post.id}
              post={post}
              clip={clip}
              legacy={sharedHashtags === null}
              timeZone={timeZone}
              creator={creator}
              creatorIssue={creatorIssue}
              notice={post.platform === "tiktok" ? postNotice : undefined}
              issue={
                (platform === post.platform ? error : undefined) ??
                (post.platform === "tiktok" ? creatorIssue : undefined)
              }
            />
          ))}
        </section>
      </div>
      {confirmation && <PublishConfirmation clip={clip} {...confirmation} />}
    </Layout>
  );
}

export function ErrorPage({
  message,
  status,
  system,
}: {
  message: string;
  status?: number;
  system?: boolean;
}) {
  return (
    <Layout>
      <section class="error-content" aria-labelledby="error-heading">
        <h1 id="error-heading">
          {status === 404 ? "Not found" : "Request failed"}
        </h1>
        <p class="form-error" role="alert">
          {message}
        </p>
        <p>
          <a href={system ? "/system#accounts" : "/"}>
            {system ? "Back to System" : "Back to Queue"}
          </a>
        </p>
      </section>
    </Layout>
  );
}
