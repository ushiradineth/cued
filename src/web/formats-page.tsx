/** @jsxImportSource hono/jsx */
import type { VideoLayout } from "../render/format-geometry";
import { FormatControls, type FormatChoices } from "./format-controls";
import type { ClipSummary } from "./queue-model";
import { ClipPreview, Layout, SourceFrames } from "./views";

export function FormatsPage({
  clips,
  reference,
  formats,
}: {
  clips: Pick<ClipSummary, "id" | "originalName">[];
  reference?:
    | { clip: ClipSummary; layout: VideoLayout | null; frames: number[] }
    | undefined;
  formats: FormatChoices;
}) {
  return (
    <Layout page="Formats">
      <div class="library-page formats-page">
        <header class="stack library-heading">
          <h1>Video formats</h1>
          <p class="muted">
            Save reusable layouts for vertical clips. Editing a format doesn’t
            change existing clips.
          </p>
          {reference && (
            <a href={`/clips/${reference.clip.id}`}>Back to reference clip</a>
          )}
        </header>
        {reference ? (
          <>
            <form
              class="toolbar library-reference"
              method="get"
              action="/formats"
            >
              <label class="field">
                Reference clip
                <select name="clip">
                  {clips.map((clip) => (
                    <option
                      key={clip.id}
                      value={clip.id}
                      selected={clip.id === reference.clip.id}
                    >
                      {clip.originalName}
                    </option>
                  ))}
                </select>
              </label>
              <button type="submit">Change reference</button>
            </form>
            <div
              class="format-workspace"
              data-clip-media=""
              data-width={reference.clip.width}
              data-height={reference.clip.height}
            >
              <div class="stack format-preview-panel">
                <h2>Preview</h2>
                <ClipPreview
                  clip={reference.clip}
                  frames={reference.frames}
                  sourceAvailable
                  exportAvailable={false}
                  canFormat
                />
                <SourceFrames clip={reference.clip} frames={reference.frames} />
              </div>
              <form
                class="stack library-editor"
                data-format-library=""
                data-explicit-save=""
              >
                <h2>Format editor</h2>
                <FormatControls
                  library={`/ui/formats/${reference.clip.id}`}
                  choices={formats}
                  layout={reference.layout}
                  source={null}
                />
                <p
                  class="form-error"
                  role="alert"
                  data-format-load-error=""
                  hidden
                >
                  The format editor couldn’t load. Reload to try again.
                </p>
                <noscript>
                  <p>Enable JavaScript to edit video formats.</p>
                </noscript>
              </form>
            </div>
          </>
        ) : (
          <div class="stack library-empty">
            <p>
              Upload a clip to use as a preview when creating or editing a video
              format.
            </p>
            <p>
              <a href="/">Back to Queue</a>
            </p>
          </div>
        )}
      </div>
    </Layout>
  );
}
