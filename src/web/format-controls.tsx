/** @jsxImportSource hono/jsx */
import type { listVideoFormats } from "../domain/formats";
import type { VideoLayout } from "../render/format-geometry";

export type FormatChoices = ReturnType<typeof listVideoFormats>;

export function FormatControls({
  path,
  choices,
  layout,
}: {
  path: string;
  choices: FormatChoices;
  layout: VideoLayout | null;
}) {
  return (
    <section
      class="stack format-tools"
      data-format-tools={path}
      hidden
      aria-labelledby="format-heading"
    >
      <h3 id="format-heading">Video format</h3>
      <input
        type="hidden"
        name="layout"
        value={layout ? JSON.stringify(layout) : ""}
      />
      <label class="field">
        Load format
        <select data-format-choice="">
          <option value="">Custom layout</option>
          <optgroup label="Starting points">
            {choices
              .filter((format) => !format.editable)
              .map((format) => (
                <option
                  key={format.id}
                  value={format.id}
                  data-layout={JSON.stringify(format.layout)}
                >
                  {format.name}
                </option>
              ))}
          </optgroup>
          <optgroup label="Saved formats" data-format-saved="">
            {choices
              .filter((format) => format.editable)
              .map((format) => (
                <option
                  key={format.id}
                  value={format.id}
                  data-layout={JSON.stringify(format.layout)}
                >
                  {format.name}
                </option>
              ))}
          </optgroup>
        </select>
      </label>
      <div class="toolbar">
        <button type="button" data-draw-crop="gameplay" aria-pressed="false">
          Draw gameplay crop
        </button>
        <button type="button" data-draw-crop="overlay" aria-pressed="false">
          Draw kill feed
        </button>
        <button type="button" data-format-export="" hidden>
          Show saved export
        </button>
      </div>
      <p class="muted" data-format-hint="">
        Drag the gameplay up or down. Drag the kill feed or its bottom-right
        corner to move or resize it.
      </p>
      <div class="format-fields">
        <Position field="gameplay.y" label="Gameplay vertical (%)" />
        <Position field="overlay.x" label="Feed horizontal (%)" />
        <Position field="overlay.y" label="Feed vertical (%)" />
        <Position field="overlay.width" label="Feed width (%)" min={1} />
      </div>
      <div class="toolbar" data-overlay-actions="" hidden>
        <button type="button" data-center-feed="">
          Center feed horizontally
        </button>
        <button type="button" data-remove-feed="">
          Remove feed
        </button>
      </div>
      <details>
        <summary>Source crop coordinates (%)</summary>
        <div class="format-fields">
          {(["gameplay", "overlay"] as const).flatMap((layer) =>
            (["x", "y", "width", "height"] as const).map((axis) => (
              <Position
                key={`${layer}.${axis}`}
                field={`${layer}.crop.${axis}`}
                label={`${layer === "gameplay" ? "Gameplay" : "Feed"} crop ${axis}`}
                min={axis === "width" || axis === "height" ? 0.01 : 0}
              />
            )),
          )}
        </div>
      </details>
      <div class="stack format-library">
        <label class="field">
          Format name
          <input type="text" maxlength={64} data-format-name="" />
        </label>
        <div class="toolbar">
          <button type="button" data-format-action="save">
            Save as format
          </button>
          <button type="button" data-format-action="update" disabled>
            Update saved format
          </button>
          <button type="button" data-format-action="delete" disabled>
            Delete format
          </button>
        </div>
        <p class="form-error" role="alert" data-format-error="" hidden></p>
        <p class="muted" role="status" data-format-status="" hidden></p>
      </div>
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
