/** @jsxImportSource hono/jsx */
import type { listVideoFormats } from "../domain/formats";
import type { VideoLayout } from "../render/format-geometry";

export type FormatChoices = ReturnType<typeof listVideoFormats>;

export function FormatControls({
  library,
  clipId,
  choices,
  layout,
  source,
}: {
  library?: string;
  clipId?: string;
  choices: FormatChoices;
  layout: VideoLayout | null;
  source: { id: string; name: string } | null;
}) {
  const snapshot = source && !choices.some(({ id }) => id === source.id);
  const tools = (
    <div class="stack format-adjustments">
      <div class="stack format-control-group">
        <h3>Source crops</h3>
        <div class="toolbar">
          <button type="button" data-draw-crop="gameplay" aria-pressed="false">
            Draw gameplay crop
          </button>
          <button type="button" data-draw-crop="overlay" aria-pressed="false">
            Draw kill feed
          </button>
        </div>
        <p class="muted" role="status" data-format-hint="">
          Draw on the source, then drag a box to move it or a corner to resize
          it.
        </p>
        <details>
          <summary>Source crop coordinates (%)</summary>
          {(["gameplay", "overlay"] as const).map((layer) => (
            <fieldset class="format-coordinates" data-crop-coordinates={layer}>
              <legend>{layer === "gameplay" ? "Gameplay" : "Kill feed"}</legend>
              <div class="format-fields">
                {(["x", "y", "width", "height"] as const).map((axis) => (
                  <Position
                    key={axis}
                    field={`${layer}.crop.${axis}`}
                    label={
                      { x: "Left", y: "Top", width: "Width", height: "Height" }[
                        axis
                      ]
                    }
                    min={axis === "width" || axis === "height" ? 0.01 : 0}
                  />
                ))}
              </div>
            </fieldset>
          ))}
        </details>
      </div>
      <div class="stack format-control-group">
        <h3>Vertical layout</h3>
        <div class="format-fields">
          <Position field="gameplay.y" label="Gameplay vertical (%)" />
          <Position field="overlay.x" label="Feed horizontal (%)" />
          <Position field="overlay.y" label="Feed vertical (%)" />
          <Position field="overlay.width" label="Feed width (%)" min={1} />
        </div>
        <div class="toolbar" data-overlay-actions="" hidden>
          <button type="button" data-center-feed="">
            Center feed
          </button>
          <button type="button" data-remove-feed="">
            Remove feed
          </button>
        </div>
      </div>
    </div>
  );
  return (
    <section
      class="stack format-tools"
      data-format-tools={library ?? ""}
      data-format-source-name={source?.name}
      hidden
      aria-label="Video format controls"
    >
      <input
        type="hidden"
        name="layout"
        value={layout ? JSON.stringify(layout) : ""}
      />
      <input type="hidden" name="formatId" value={source?.id ?? ""} />
      {library && (
        <p class="muted" data-format-empty="" hidden={choices.length > 0}>
          No saved formats yet. Adjust the layout below, then name it and save
          it as a new format.
        </p>
      )}
      {!library && !choices.length && !source && (
        <p class="muted">
          No saved formats.{" "}
          <a href={`/formats?clip=${clipId}`}>Create a format</a> or adjust this
          clip below.
        </p>
      )}
      <div class="format-picker" hidden={!choices.length && !source}>
        <label class="field">
          Video format
          <select data-format-choice="">
            <option value="" selected={!source}>
              {library ? "New format" : "Clip’s custom layout"}
            </option>
            {snapshot && (
              <option value={source.id} selected>
                {source.name} (clip snapshot)
              </option>
            )}
            {choices.map((format) => (
              <option
                key={format.id}
                value={format.id}
                selected={source?.id === format.id}
                data-layout={JSON.stringify(format.layout)}
              >
                {format.name}
              </option>
            ))}
          </select>
        </label>
        {clipId && (
          <a href={`/formats?clip=${clipId}`} data-manage-formats="">
            Manage formats
          </a>
        )}
      </div>
      {!library && <p class="muted" data-format-origin="" hidden></p>}
      {library ? (
        tools
      ) : (
        <details class="format-adjust layout-disclosure">
          <summary>Adjust layout</summary>
          {tools}
          <button type="button" data-format-export="" hidden>
            Show saved export
          </button>
        </details>
      )}
      {library && (
        <div class="stack format-library format-control-group">
          <h3>Save layout</h3>
          <label class="field">
            Format name
            <input type="text" maxlength={64} data-format-name="" />
          </label>
          <div class="toolbar format-library-actions">
            <button
              type="button"
              class="primary-action"
              data-format-action="save"
            >
              Save format
            </button>
            <button
              type="button"
              class="primary-action"
              data-format-action="update"
              hidden
            >
              Save changes
            </button>
            <button type="button" data-format-action="duplicate" hidden>
              Duplicate format
            </button>
            <button
              type="button"
              class="danger-action"
              data-format-action="delete"
              hidden
            >
              Delete format
            </button>
          </div>
          <p class="muted" role="status" data-format-status="" hidden></p>
        </div>
      )}
      <p class="form-error" role="alert" data-format-error="" hidden></p>
    </section>
  );
}

function Position({
  field,
  label,
  min = 0,
}: {
  field: string;
  label: string;
  min?: number;
}) {
  return (
    <label class="field" data-format-field={field}>
      {label}
      <input
        type="number"
        min={min}
        max={100}
        step={0.01}
        data-format-position={field}
      />
    </label>
  );
}
