/** @jsxImportSource hono/jsx */
import type { VideoLayout } from "../render/format-geometry";
import { FormatControls, type FormatChoices } from "./format-controls";
import type { ClipSummary } from "./queue-model";
import { ClipPreview, Layout, SourceFrames } from "./views";
import { Icon, PageHeading } from "./shell";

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
      <PageHeading
        title="Video formats"
        meta="Layouts for vertical clips. Edits don’t change existing clips or exports."
      >
        {reference && (
          <a class="button" href={`/clips/${reference.clip.id}`}>
            <Icon name="back" /> Reference clip
          </a>
        )}
      </PageHeading>
      {reference ? (
        <div
          class="format-workspace"
          data-clip-media=""
          data-width={reference.clip.width}
          data-height={reference.clip.height}
        >
          <section
            class="stack format-preview-panel"
            aria-label="Reference preview"
          >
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
              <button type="submit">Use clip</button>
            </form>
            <ClipPreview
              clip={reference.clip}
              frames={reference.frames}
              sourceAvailable
              exportAvailable={false}
              canFormat
            />
            <SourceFrames clip={reference.clip} frames={reference.frames} />
          </section>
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
            <p class="form-error" role="alert" data-format-load-error="" hidden>
              The format editor couldn’t load. Reload to try again.
            </p>
            <noscript>
              <p>Enable JavaScript to edit video formats.</p>
            </noscript>
          </form>
        </div>
      ) : (
        <section class="stack library-empty">
          <h2>
            {formats.length ? "No reference clips" : "No saved formats yet"}
          </h2>
          <p>
            {formats.length
              ? "Upload a clip to preview and manage your saved formats."
              : "Upload a clip to use as a preview for your first format."}
          </p>
          <p>
            <a class="button" href="/">
              <Icon name="upload" /> Upload clips in Queue
            </a>
          </p>
        </section>
      )}
    </Layout>
  );
}
