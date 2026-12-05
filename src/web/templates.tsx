/** @jsxImportSource hono/jsx */
import { z } from "zod";
import { defaultPostOptions } from "../domain/post-defaults";
import {
  hashtagsText,
  sharedCaptionLimit,
  sharedCaptionText,
  sharedTitleLimit,
  sharedTitleText,
  templateDrafts,
  templateName,
  tiktokVisibility,
  youtubeVisibility,
} from "../domain/post-settings";
import type { getPostTemplate } from "../domain/posts";
import { Icon, PageHeading } from "./shell";
import {
  Action,
  CopyFields,
  Layout,
  Notice,
  platformNames,
  textareaContent,
  Toggle,
} from "./views";

const textModes = {
  shared: "Use shared text",
  custom: "Use custom caption",
  keep: "Keep draft settings",
} as const;
const modeSchema = z.enum(["shared", "custom", "keep"]);
const titleSource = z.enum(["shared", "override"]);
const visibilityLabels: Record<
  (typeof tiktokVisibility.options)[number],
  string
> = {
  PUBLIC_TO_EVERYONE: "Public",
  MUTUAL_FOLLOW_FRIENDS: "Mutual followers",
  FOLLOWER_OF_CREATOR: "Followers",
  SELF_ONLY: "Only me",
};
const platforms = ["youtube", "tiktok", "instagram"] as const;

export function templatePageUrl(
  clip?: string,
  name?: string,
  result?: "saved" | "copied",
) {
  const query = new URLSearchParams();
  if (clip) query.set("clip", clip);
  if (name) query.set("name", name);
  if (result) query.set(result, "1");
  return query.size ? `/templates?${query}` : "/templates";
}

export function readTemplateForm(
  form: URLSearchParams,
  previousTitle: string | null = "",
) {
  const text = (key: string) => form.get(key) ?? "";
  const mode = (platform: string) =>
    modeSchema.parse(form.get(`${platform}.text`) ?? "keep");
  const caption = (platform: string) =>
    mode(platform) === "custom" ? text(`${platform}.caption`) : null;
  const title = (platform: string) =>
    titleSource.parse(form.get(`${platform}.titleSource`) ?? "shared") ===
    "override"
      ? text(`${platform}.title`)
      : null;
  const sharedTitle = sharedTitleText.parse(text("title"));
  const hashtags = hashtagsText
    .optional()
    .parse(form.get("hashtags") ?? undefined);
  return {
    name: templateName.parse(text("name")),
    caption: sharedCaptionText.parse(text("caption")),
    title:
      hashtags !== undefined || (sharedTitle === "" && previousTitle === null)
        ? null
        : sharedTitle,
    hashtags: hashtags ?? null,
    drafts: templateDrafts.parse({
      youtube:
        mode("youtube") !== "keep"
          ? {
              title: title("youtube"),
              caption: caption("youtube"),
              options: {
                privacy: text("youtube.privacy"),
                madeForKids: form.has("youtube.madeForKids"),
              },
            }
          : undefined,
      instagram:
        mode("instagram") !== "keep"
          ? {
              caption: caption("instagram"),
              options: { shareToFeed: form.has("instagram.shareToFeed") },
            }
          : undefined,
      tiktok:
        mode("tiktok") !== "keep"
          ? {
              ...(hashtags === undefined ? { title: title("tiktok") } : {}),
              caption: caption("tiktok"),
              consent: form.has("tiktok.consent"),
              preferences: {
                privacy: text("tiktok.privacy"),
                comments: form.has("tiktok.comments"),
                duet: form.has("tiktok.duet"),
                stitch: form.has("tiktok.stitch"),
              },
            }
          : undefined,
    }),
  };
}

export function TemplatesPage({
  templates,
  clip,
  active,
  value,
  submitted,
  issue,
  notice,
}: {
  templates: { name: string }[];
  clip?: { id: string; originalName: string } | undefined;
  active?: string | undefined;
  value?: ReturnType<typeof getPostTemplate> | undefined;
  submitted?: URLSearchParams | undefined;
  issue?: string | undefined;
  notice?: string | undefined;
}) {
  const text = (key: string, fallback?: string | null) =>
    submitted?.get(key) ?? fallback ?? "";
  const checked = (key: string, fallback = false) =>
    submitted ? submitted.has(key) : fallback;
  const youtube = value?.drafts?.youtube;
  const tiktok = value?.drafts?.tiktok;
  const instagram = value?.drafts?.instagram;
  const legacy = value?.hashtags === null;
  const youtubePrivacy = youtubeVisibility
    .catch(defaultPostOptions.youtube.privacy)
    .parse(text("youtube.privacy", youtube?.options.privacy));
  const tiktokPrivacy = z
    .union([z.literal(""), tiktokVisibility])
    .catch("")
    .parse(text("tiktok.privacy", tiktok?.preferences.privacy));
  return (
    <Layout page="Templates">
      <PageHeading
        title="Post templates"
        meta="Reuse shared text and platform settings."
      >
        {clip && (
          <a class="button" href={`/clips/${clip.id}#shared-draft`}>
            <Icon name="back" /> Back to clip
          </a>
        )}
        {active && (
          <a class="button primary-action" href={templatePageUrl(clip?.id)}>
            New template
          </a>
        )}
      </PageHeading>
      <div class="library-split">
        <nav class="stack library-list" aria-label="Saved post templates">
          <h2>Saved templates</h2>
          {templates.length ? (
            <ul>
              {templates.map(({ name }) => (
                <li key={name}>
                  <a
                    href={templatePageUrl(clip?.id, name)}
                    aria-current={name === active ? "page" : undefined}
                  >
                    {name}
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <p class="muted">No saved templates yet.</p>
          )}
        </nav>
        <section
          class="stack library-editor"
          aria-labelledby="template-editor-title"
        >
          <h2 id="template-editor-title">{active ?? "New template"}</h2>
          {!active && clip && (
            <p class="muted">From saved drafts on {clip.originalName}</p>
          )}
          <Notice message={notice} />
          {issue && (
            <p class="form-error" role="alert">
              {issue}
            </p>
          )}
          <form
            class="stack template-form"
            method="post"
            action="/ui/templates"
            data-explicit-save=""
          >
            {clip && <input name="clip" type="hidden" value={clip.id} />}
            {active !== undefined && (
              <input name="original" type="hidden" value={active} />
            )}
            <label class="field">
              Name{" "}
              <input
                name="name"
                type="text"
                maxlength={64}
                value={text("name", value?.name)}
                required
              />
            </label>
            <CopyFields
              caption={text("caption", value?.caption)}
              hashtags={text("hashtags", value?.hashtags)}
              captionName="caption"
              hashtagsName="hashtags"
              legacy={legacy}
            />
            <div class="template-platforms">
              {platforms.map((platform) => {
                const draft = value?.drafts?.[platform];
                const legacyFallback =
                  platform === "tiktok" &&
                  legacy &&
                  !(tiktok?.caption ?? value?.caption)
                    ? (tiktok?.title ?? value?.title)
                    : null;
                const customCaption = legacyFallback || draft?.caption;
                const storedTitle =
                  draft && "title" in draft ? draft.title : null;
                const source =
                  titleSource.safeParse(
                    submitted?.get(`${platform}.titleSource`),
                  ).data ?? (storedTitle === null ? "shared" : "override");
                const titleId = `template-${platform}-title`;
                const mode =
                  modeSchema.safeParse(submitted?.get(`${platform}.text`))
                    .data ??
                  (customCaption != null
                    ? "custom"
                    : draft
                      ? "shared"
                      : "keep");
                return (
                  <details
                    class="template-platform"
                    data-template-platform=""
                    key={platform}
                    open={!!issue}
                  >
                    <summary>
                      <span>{platformNames[platform]}</span>{" "}
                      <span class="muted" data-template-mode="">
                        {textModes[mode]}
                      </span>
                    </summary>
                    <div class="stack">
                      <label class="field">
                        Template behavior{" "}
                        <select name={`${platform}.text`} data-template-text="">
                          {modeSchema.options.map((option) => (
                            <option
                              key={option}
                              value={option}
                              selected={option === mode}
                            >
                              {textModes[option]}
                            </option>
                          ))}
                        </select>
                      </label>
                      <p class="muted" data-template-keep="">
                        Updates shared text only. Keeps any existing override
                        and platform settings.
                      </p>
                      <div class="stack" data-template-body="">
                        {platform === "youtube" && (
                          <>
                            <label class="field">
                              Title
                              <select
                                name={`${platform}.titleSource`}
                                data-text-source={titleId}
                              >
                                <option
                                  value="shared"
                                  selected={source === "shared"}
                                >
                                  Use caption
                                </option>
                                <option
                                  value="override"
                                  selected={source === "override"}
                                >
                                  Custom title
                                </option>
                              </select>
                            </label>
                            <label class="field text-override">
                              Custom title
                              <input
                                id={titleId}
                                name={`${platform}.title`}
                                type="text"
                                value={text(
                                  `${platform}.title`,
                                  storedTitle ??
                                    (platform === "youtube" && !draft
                                      ? value?.youtubeTitle
                                      : null),
                                )}
                                maxlength={sharedTitleLimit}
                              />
                            </label>
                          </>
                        )}
                        <label class="field" data-template-custom="">
                          {platform === "youtube" ? "Description" : "Caption"}{" "}
                          <textarea
                            name={`${platform}.caption`}
                            rows={3}
                            maxlength={
                              platform === "youtube" ? 5000 : sharedCaptionLimit
                            }
                          >
                            {textareaContent(
                              text(`${platform}.caption`, customCaption),
                            )}
                          </textarea>
                        </label>
                        {platform === "youtube" && (
                          <div class="toolbar template-platform-options">
                            <label class="field">
                              Visibility{" "}
                              <select name="youtube.privacy">
                                {youtubeVisibility.options.map((option) => (
                                  <option
                                    key={option}
                                    value={option}
                                    selected={option === youtubePrivacy}
                                  >
                                    {option[0]?.toUpperCase()}
                                    {option.slice(1)}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <Toggle
                              name="youtube.madeForKids"
                              label="Made for kids"
                              checked={checked(
                                "youtube.madeForKids",
                                youtube?.options.madeForKids ??
                                  defaultPostOptions.youtube.madeForKids,
                              )}
                            />
                          </div>
                        )}
                        {platform === "instagram" && (
                          <Toggle
                            name="instagram.shareToFeed"
                            label="Share to feed"
                            checked={checked(
                              "instagram.shareToFeed",
                              instagram?.options.shareToFeed ??
                                defaultPostOptions.instagram.shareToFeed,
                            )}
                          />
                        )}
                        {platform === "tiktok" && (
                          <>
                            <label class="field">
                              Visibility{" "}
                              <select name="tiktok.privacy">
                                <option value="" selected={!tiktokPrivacy}>
                                  Choose on clip
                                </option>
                                {tiktokVisibility.options.map((option) => (
                                  <option
                                    key={option}
                                    value={option}
                                    selected={option === tiktokPrivacy}
                                  >
                                    {visibilityLabels[option]}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <fieldset class="toolbar template-interactions">
                              <legend>Allow</legend>
                              <Toggle
                                name="tiktok.comments"
                                label="Comments"
                                checked={checked(
                                  "tiktok.comments",
                                  tiktok?.preferences.comments,
                                )}
                              />
                              <Toggle
                                name="tiktok.duet"
                                label="Duet"
                                checked={checked(
                                  "tiktok.duet",
                                  tiktok?.preferences.duet,
                                )}
                              />
                              <Toggle
                                name="tiktok.stitch"
                                label="Stitch"
                                checked={checked(
                                  "tiktok.stitch",
                                  tiktok?.preferences.stitch,
                                )}
                              />
                            </fieldset>
                            <div class="music-confirmation">
                              <Toggle
                                name="tiktok.consent"
                                label="I confirm music usage for this clip."
                                checked={checked(
                                  "tiktok.consent",
                                  tiktok?.consent,
                                )}
                              />
                              <p class="muted">
                                Only reuse this on clips whose music is covered.
                              </p>
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                  </details>
                );
              })}
            </div>
            {value?.youtubeTitle && !youtube && (
              <p class="muted">Saved YouTube title: {value.youtubeTitle}</p>
            )}
            <div class="toolbar template-actions">
              <Action value="save" variant="primary">
                {legacy ? "Save and use separate hashtags" : "Save template"}
              </Action>
              {active && (
                <div class="toolbar template-library-actions">
                  <button
                    type="submit"
                    name="action"
                    value="duplicate"
                    formnovalidate
                  >
                    Duplicate template
                  </button>
                  <button
                    class="danger-action"
                    type="submit"
                    name="action"
                    value="delete"
                    formnovalidate
                    data-confirm-template-delete=""
                  >
                    Delete template
                  </button>
                </div>
              )}
            </div>
          </form>
        </section>
      </div>
    </Layout>
  );
}
