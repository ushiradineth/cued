/** @jsxImportSource hono/jsx */
import { z } from "zod";
import { defaultPostOptions } from "../domain/post-defaults";
import {
  sharedCaptionLimit,
  sharedCaptionText,
  templateDrafts,
  templateName,
  tiktokVisibility,
  youtubeVisibility,
} from "../domain/post-settings";
import type { getPostTemplate } from "../domain/posts";
import { Action, Layout, Notice, platformNames, Toggle } from "./views";

export function templatePageUrl(clip?: string, name?: string, saved = false) {
  const query = new URLSearchParams();
  if (clip) query.set("clip", clip);
  if (name) query.set("name", name);
  if (saved) query.set("saved", "1");
  return query.size ? `/templates?${query}` : "/templates";
}

export function readTemplateForm(form: URLSearchParams) {
  const text = (key: string) => form.get(key) ?? "";
  const caption = (platform: string) =>
    form.has(`${platform}.override`) ? text(`${platform}.caption`) : null;
  return {
    name: templateName.parse(text("name")),
    caption: sharedCaptionText.parse(text("caption")),
    drafts: templateDrafts.parse({
      youtube: form.has("youtube.include")
        ? {
            title: text("youtube.title"),
            caption: caption("youtube"),
            options: {
              privacy: text("youtube.privacy"),
              madeForKids: form.has("youtube.madeForKids"),
            },
          }
        : undefined,
      instagram: form.has("instagram.include")
        ? {
            caption: caption("instagram"),
            options: { shareToFeed: form.has("instagram.shareToFeed") },
          }
        : undefined,
      tiktok: form.has("tiktok.include")
        ? {
            title: text("tiktok.title"),
            caption: caption("tiktok"),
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

const tiktokLabels: Record<(typeof tiktokVisibility.options)[number], string> =
  {
    PUBLIC_TO_EVERYONE: "Public",
    MUTUAL_FOLLOW_FRIENDS: "Mutual followers",
    FOLLOWER_OF_CREATOR: "Followers",
    SELF_ONLY: "Only me",
  };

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
  const text = (key: string, fallback = "") =>
    submitted ? (submitted.get(key) ?? "") : fallback;
  const checked = (key: string, fallback = false) =>
    submitted ? submitted.has(key) : fallback;
  const youtube = value?.drafts?.youtube;
  const tiktok = value?.drafts?.tiktok;
  const instagram = value?.drafts?.instagram;
  const youtubePrivacy = youtubeVisibility
    .catch(defaultPostOptions.youtube.privacy)
    .parse(
      text(
        "youtube.privacy",
        youtube?.options.privacy ?? defaultPostOptions.youtube.privacy,
      ),
    );
  const tiktokPrivacy = z
    .union([z.literal(""), tiktokVisibility])
    .catch("")
    .parse(text("tiktok.privacy", tiktok?.preferences.privacy));
  return (
    <Layout page="Templates">
      <div class="library-page">
        <header class="stack library-heading">
          {clip && <a href={`/clips/${clip.id}#shared-draft`}>Back to clip</a>}
          <h1>Post templates</h1>
          <p class="muted">
            Save titles, captions, and platform settings to reuse on clips.
          </p>
        </header>
        <div class="library-split">
          <nav class="stack library-list" aria-label="Saved post templates">
            <a
              href={templatePageUrl(clip?.id)}
              aria-current={active === undefined ? "page" : undefined}
            >
              New template
            </a>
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
            aria-label={active ? "Edit template" : "Create template"}
          >
            <h2>{active ? `Edit ${active}` : "New template"}</h2>
            {!active && clip && (
              <p class="muted">
                Starting from saved drafts on {clip.originalName}.
              </p>
            )}
            <Notice message={notice} />
            {issue && (
              <p class="form-error" role="alert">
                {issue}
              </p>
            )}
            <form
              class="stack"
              method="post"
              action="/ui/templates"
              data-explicit-save=""
            >
              {clip && <input name="clip" type="hidden" value={clip.id} />}
              {active !== undefined && (
                <input name="original" type="hidden" value={active} />
              )}
              <label class="field">
                Template name{" "}
                <input
                  name="name"
                  type="text"
                  maxlength={64}
                  value={text("name", value?.name)}
                  required
                />
              </label>
              <label class="field">
                Shared caption{" "}
                <textarea
                  name="caption"
                  maxlength={sharedCaptionLimit}
                  rows={3}
                >
                  {text("caption", value?.caption)}
                </textarea>
              </label>
              {value?.youtubeTitle && (
                <p class="muted">
                  Existing YouTube title: {value.youtubeTitle}. It fills empty
                  drafts unless you include new YouTube settings below.
                </p>
              )}
              {(["youtube", "instagram", "tiktok"] as const).map((platform) => {
                const draft = value?.drafts?.[platform];
                return (
                  <details
                    class="template-platform"
                    key={platform}
                    open={checked(`${platform}.include`, !!draft)}
                  >
                    <summary>{platformNames[platform]}</summary>
                    <div class="stack">
                      <Toggle
                        name={`${platform}.include`}
                        label={`Include ${platformNames[platform]} settings`}
                        checked={checked(`${platform}.include`, !!draft)}
                      />
                      {platform !== "instagram" && (
                        <label class="field">
                          {platform === "youtube" ? "Title" : "Fallback title"}
                          <input
                            name={`${platform}.title`}
                            type="text"
                            value={text(
                              `${platform}.title`,
                              platform === "youtube"
                                ? (youtube?.title ?? value?.youtubeTitle ?? "")
                                : tiktok?.title,
                            )}
                            maxlength={platform === "youtube" ? 100 : 500}
                          />
                        </label>
                      )}
                      <Toggle
                        name={`${platform}.override`}
                        label={
                          platform === "youtube"
                            ? "Use a YouTube description override"
                            : "Use a caption override"
                        }
                        checked={checked(
                          `${platform}.override`,
                          draft?.caption != null,
                        )}
                      />
                      <label class="field">
                        {platform === "youtube"
                          ? "Description override"
                          : "Caption override"}
                        <textarea
                          name={`${platform}.caption`}
                          rows={2}
                          maxlength={
                            platform === "youtube" ? 5000 : sharedCaptionLimit
                          }
                        >
                          {text(`${platform}.caption`, draft?.caption ?? "")}
                        </textarea>
                      </label>
                      {platform === "youtube" && (
                        <>
                          <label class="field">
                            Visibility{" "}
                            <select name="youtube.privacy">
                              {youtubeVisibility.options.map((option) => (
                                <option
                                  key={option}
                                  value={option}
                                  selected={option === youtubePrivacy}
                                >
                                  {option}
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
                        </>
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
                            Preferred visibility{" "}
                            <select name="tiktok.privacy">
                              <option value="" selected={!tiktokPrivacy}>
                                No preference
                              </option>
                              {tiktokVisibility.options.map((option) => (
                                <option
                                  key={option}
                                  value={option}
                                  selected={option === tiktokPrivacy}
                                >
                                  {tiktokLabels[option]}
                                </option>
                              ))}
                            </select>
                          </label>
                          <div class="toolbar">
                            <Toggle
                              name="tiktok.comments"
                              label="Allow comments"
                              checked={checked(
                                "tiktok.comments",
                                tiktok?.preferences.comments,
                              )}
                            />
                            <Toggle
                              name="tiktok.duet"
                              label="Allow Duet"
                              checked={checked(
                                "tiktok.duet",
                                tiktok?.preferences.duet,
                              )}
                            />
                            <Toggle
                              name="tiktok.stitch"
                              label="Allow Stitch"
                              checked={checked(
                                "tiktok.stitch",
                                tiktok?.preferences.stitch,
                              )}
                            />
                          </div>
                          <p class="muted">
                            These are reminders. Choose the settings and confirm
                            music usage on the TikTok draft.
                          </p>
                        </>
                      )}
                    </div>
                  </details>
                );
              })}
              <div class="toolbar">
                <Action value="save" primary>
                  Save template
                </Action>
                {active && (
                  <button
                    type="submit"
                    name="action"
                    value="delete"
                    formnovalidate
                    data-confirm-template-delete=""
                  >
                    Delete template
                  </button>
                )}
              </div>
            </form>
          </section>
        </div>
      </div>
    </Layout>
  );
}
