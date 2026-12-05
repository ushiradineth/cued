import {
  formatGeometry,
  units,
  verticalSize,
} from "/static/format-geometry.js";

const clamp = (value, min = 0, max = units) =>
  Math.round(Math.min(max, Math.max(min, value)));
const defaultHint =
  "Draw on the source, then drag a box to move it or a corner to resize it.";
const cropName = { gameplay: "Gameplay", overlay: "Kill feed" };
const geometryRect = (element, rect, size) => {
  for (const [property, value, extent] of [
    ["left", rect.x, size.width],
    ["top", rect.y, size.height],
    ["width", rect.width, size.width],
    ["height", rect.height, size.height],
  ])
    element.style[property] = `${(value * 100) / extent}%`;
  element.style.setProperty(
    "--crop-bottom-gap",
    `${100 - ((rect.y + rect.height) * 100) / size.height}cqh`,
  );
};
function addCropHandles(box, layer) {
  const body = document.createElement("i");
  body.className = "format-crop-body";
  const label = document.createElement("i");
  label.className = "format-crop-label";
  label.textContent = cropName[layer];
  box.append(body, label);
  for (const corner of ["nw", "ne", "sw", "se"]) {
    const handle = document.createElement("i");
    handle.dataset.cropHandle = corner;
    box.append(handle);
  }
}
const hit = (point, rect) =>
  point.x >= rect.x &&
  point.x <= rect.x + rect.width &&
  point.y >= rect.y &&
  point.y <= rect.y + rect.height;
function point(event, element, size) {
  const r = element.getBoundingClientRect();
  return {
    x: ((event.clientX - r.left) * size.width) / r.width,
    y: ((event.clientY - r.top) * size.height) / r.height,
  };
}

export function mountFormatEditor(
  form,
  media,
  { confirmAction, changed = () => {} },
) {
  const tools = form.querySelector("[data-format-tools]");
  const canvas = media.querySelector("[data-format-canvas]");
  const ctx = canvas.getContext("2d");
  const sourceBox = media.querySelector("[data-format-source]");
  const gameplayBox = sourceBox.querySelector('[data-format-box="gameplay"]');
  const feedBox = sourceBox.querySelector('[data-format-box="overlay"]');
  addCropHandles(gameplayBox, "gameplay");
  addCropHandles(feedBox, "overlay");
  const source = media.querySelector("[data-source-video]");
  const poster = media.querySelector("[data-preview-image]");
  const framePreview = media.querySelector("[data-vertical-preview]");
  const emptyPreview = media.querySelector("[data-vertical-empty]");
  const exportVideo = media.querySelector("[data-export-video]");
  const exportButton = tools.querySelector("[data-format-export]");
  const label = media.querySelector("[data-vertical-label]");
  const fields = [...tools.querySelectorAll("[data-format-position]")];
  const layoutInput = form.elements.namedItem("layout");
  const formatId = form.elements.namedItem("formatId");
  const select = tools.querySelector("[data-format-choice]");
  const origin = tools.querySelector("[data-format-origin]");
  const empty = tools.querySelector("[data-format-empty]");
  const name = tools.querySelector("[data-format-name]");
  const status = tools.querySelector("[data-format-status]");
  const error = tools.querySelector("[data-format-error]");
  const hint = tools.querySelector("[data-format-hint]");
  const adjustments = tools.querySelector(".format-adjust");
  const drawButtons = [...tools.querySelectorAll("[data-draw-crop]")];
  const libraryButtons = [...tools.querySelectorAll("[data-format-action]")];
  const saveTreatment = form.querySelector('[value="treat"]');
  const size = {
    width: Number(media.dataset.width),
    height: Number(media.dataset.height),
  };
  const whole = {
    x: 0,
    y: 0,
    width: units,
    height: Math.min(
      units,
      Math.floor((units * size.width * 16) / (size.height * 9)),
    ),
  };
  const storedLayout = layoutInput.value;
  const storedFormatId = formatId.value;
  const storedFormatName = tools.dataset.formatSourceName;
  const initial = () =>
    JSON.parse(storedLayout || "null") ?? {
      gameplay: { crop: { ...whole }, y: units / 2 },
      overlay: null,
    };
  let layout = initial();
  let geometry;
  let active = false;
  let showExport = false;
  let sourceEngaged = false;
  let drawing = null;
  let drag = null;
  let saving = false;
  const announce = (element, text = "") => {
    if (!element) return;
    element.textContent = text;
    element.hidden = !text;
  };
  const isSaved = () => Boolean(select.selectedOptions[0]?.dataset.layout);
  const isAdjusting = () => !adjustments || adjustments.open;

  function paint() {
    if (!active || showExport || !ctx) return;
    const still = poster?.complete && poster.naturalWidth > 0;
    const useVideo =
      source?.readyState >= 2 && !source.error && (sourceEngaged || !still);
    const frame = useVideo ? source : still ? poster : null;
    const fw = useVideo ? source.videoWidth : poster?.naturalWidth;
    const fh = useVideo ? source.videoHeight : poster?.naturalHeight;
    ctx.fillStyle = "#17191c";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (!frame || !fw || !fh || !geometry) return;
    const scale = Math.max(canvas.width / fw, canvas.height / fh);
    const bw = fw * scale,
      bh = fh * scale;
    ctx.filter = "blur(20px) brightness(0.75)";
    ctx.drawImage(
      frame,
      (canvas.width - bw) / 2 - 12,
      (canvas.height - bh) / 2 - 12,
      bw + 24,
      bh + 24,
    );
    ctx.filter = "none";
    const draw = ({ crop, output }) => {
      const sx = fw / geometry.source.width,
        sy = fh / geometry.source.height;
      ctx.drawImage(
        frame,
        crop.x * sx,
        crop.y * sy,
        crop.width * sx,
        crop.height * sy,
        output.x / 2,
        output.y / 2,
        output.width / 2,
        output.height / 2,
      );
    };
    draw(geometry.gameplay);
    if (geometry.overlay) {
      draw(geometry.overlay);
      if (!isAdjusting()) return;
      const rect = geometry.overlay.output;
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 2;
      ctx.strokeRect(rect.x / 2, rect.y / 2, rect.width / 2, rect.height / 2);
      ctx.fillStyle = "#fff";
      ctx.fillRect(
        (rect.x + rect.width) / 2 - 12,
        (rect.y + rect.height) / 2 - 12,
        12,
        12,
      );
    }
  }

  function preview() {
    canvas.hidden = !active || showExport;
    sourceBox.hidden = !active;
    if (active) {
      if (framePreview) framePreview.hidden = true;
      if (emptyPreview) emptyPreview.hidden = true;
      if (exportVideo) {
        exportVideo.hidden = !showExport;
        if (!showExport) exportVideo.pause();
      }
      label.textContent = showExport
        ? `saved export v${exportVideo.dataset.version}`
        : "format preview";
    }
    if (exportButton) {
      exportButton.hidden = !exportVideo;
      exportButton.textContent = showExport
        ? "Show format preview"
        : "Show saved export";
    }
    paint();
  }

  function buttons() {
    if (name) select.disabled = name.disabled = saving;
    if (empty) {
      empty.hidden = select.options.length > 1;
      select.closest(".format-picker").hidden = !empty.hidden;
    }
    const saved = isSaved();
    for (const button of libraryButtons) {
      const action = button.dataset.formatAction;
      button.hidden = action === "save" ? saved : !saved;
      button.disabled =
        saving || ((action === "save" || action === "update") && !geometry);
    }
  }

  function apply({ notify = true } = {}) {
    layoutInput.value = JSON.stringify(layout);
    formatId.value = select.value;
    const option = select.selectedOptions[0];
    const savedLayout = option?.dataset.layout;
    const adjusted = savedLayout && savedLayout !== layoutInput.value;
    const renamed =
      storedFormatName &&
      savedLayout &&
      select.value === storedFormatId &&
      option.textContent !== storedFormatName;
    announce(
      origin,
      [
        renamed ? `Saved on this clip as ${storedFormatName}.` : "",
        adjusted ? "Adjusted for this clip." : "",
      ]
        .filter(Boolean)
        .join(" "),
    );
    try {
      geometry = formatGeometry(layout, size);
      announce(error);
    } catch (issue) {
      geometry = null;
      announce(error, issue.message);
    }
    for (const input of fields) {
      const [layer, key, axis] = input.dataset.formatPosition.split(".");
      const value = layout[layer];
      input.closest("[data-format-field]").hidden = !value;
      input.disabled = !active || !value;
      if (value) input.value = (axis ? value.crop[axis] : value[key]) / 100;
    }
    geometryRect(
      gameplayBox,
      geometry?.gameplay.crop ?? layout.gameplay.crop,
      geometry?.source ?? { width: units, height: units },
    );
    feedBox.hidden = !layout.overlay;
    if (layout.overlay)
      geometryRect(
        feedBox,
        geometry?.overlay?.crop ?? layout.overlay.crop,
        geometry?.source ?? { width: units, height: units },
      );
    tools.querySelector("[data-overlay-actions]").hidden = !layout.overlay;
    tools.querySelector('[data-crop-coordinates="overlay"]').hidden =
      !layout.overlay;
    if (active && saveTreatment) saveTreatment.disabled = !geometry;
    buttons();
    preview();
    if (notify) changed();
  }

  function stopDrawing() {
    if (!drawing) return;
    drawing = null;
    sourceBox.removeAttribute("data-drawing");
    hint.textContent = defaultHint;
    for (const button of drawButtons)
      button.setAttribute("aria-pressed", "false");
  }
  function redrawTools() {
    canvas.toggleAttribute("data-adjusting", isAdjusting());
    sourceBox.toggleAttribute("data-adjusting", isAdjusting());
    if (!isAdjusting()) cancelGesture();
    paint();
  }
  adjustments?.addEventListener("toggle", redrawTools);
  redrawTools();

  for (const button of drawButtons)
    button.addEventListener("click", () => {
      const layer = button.dataset.drawCrop;
      const wasDrawing = drawing === layer;
      cancelGesture();
      if (wasDrawing) return;
      showExport = false;
      drawing = layer;
      sourceBox.setAttribute("data-drawing", "");
      button.setAttribute("aria-pressed", "true");
      hint.textContent = `Drag on the source to draw: ${cropName[layer]}. Press Esc or tap the same button to cancel.`;
      sourceBox.scrollIntoView({ block: "nearest" });
      preview();
    });
  function start(event, element, info) {
    drag = {
      pointer: event.pointerId,
      element,
      before: structuredClone(layout),
      ...info,
    };
    element.setPointerCapture(event.pointerId);
    event.preventDefault();
  }
  const sourcePoint = (event) =>
    point(event, sourceBox, { width: units, height: units });
  sourceBox.addEventListener("pointerdown", (event) => {
    if (!isAdjusting() || drag || !event.isPrimary || event.button !== 0)
      return;
    const box = event.target.closest("[data-format-box]");
    const layer = drawing ?? box?.dataset.formatBox;
    if (!layer || (!drawing && !layout[layer])) return;
    showExport = false;
    const corner = event.target.dataset.cropHandle;
    start(event, sourceBox, {
      type: drawing ? "draw" : corner ? "resize-crop" : "move-crop",
      layer,
      corner,
      start: sourcePoint(event),
    });
    sourceBox.dataset.dragging = drag.type;
    preview();
  });
  function updateCrop(event) {
    if (drag?.element !== sourceBox || drag.pointer !== event.pointerId) return;
    const p = sourcePoint(event);
    const { before, layer, start, type, corner } = drag;
    const previous = before[layer]?.crop;
    const dx = p.x - start.x;
    const dy = p.y - start.y;
    let crop;
    if (type === "draw") {
      const x = clamp(Math.min(start.x, p.x));
      const y = clamp(Math.min(start.y, p.y));
      const width = clamp(Math.max(start.x, p.x)) - x;
      const height = clamp(Math.max(start.y, p.y)) - y;
      crop = width >= 50 && height >= 50 ? { x, y, width, height } : previous;
    } else if (type === "move-crop") {
      crop = {
        ...previous,
        x: clamp(previous.x + dx, 0, units - previous.width),
        y: clamp(previous.y + dy, 0, units - previous.height),
      };
    } else {
      const { x, y, width, height } = previous;
      const right = x + width;
      const bottom = y + height;
      const west = corner.endsWith("w");
      const north = corner.startsWith("n");
      const left = west ? clamp(x + dx, 0, right - 1) : x;
      const top = north ? clamp(y + dy, 0, bottom - 1) : y;
      crop = {
        x: left,
        y: top,
        width: (west ? right : clamp(right + dx, x + 1)) - left,
        height: (north ? bottom : clamp(bottom + dy, y + 1)) - top,
      };
    }
    if (layer === "gameplay") layout.gameplay.crop = crop;
    else if (crop)
      layout.overlay = {
        ...(layout.overlay ?? { x: 5000, y: 1000, width: 7000 }),
        crop,
      };
    else layout.overlay = null;
    apply({ notify: false });
  }
  sourceBox.addEventListener("pointermove", updateCrop);
  canvas.addEventListener("pointerdown", (event) => {
    if (
      drag ||
      drawing ||
      !geometry ||
      !isAdjusting() ||
      !event.isPrimary ||
      event.button !== 0
    )
      return;
    const p = point(event, canvas, verticalSize);
    const feed = geometry.overlay?.output;
    if (feed && hit(p, feed)) {
      const handle =
        (16 * verticalSize.width) / canvas.getBoundingClientRect().width;
      start(event, canvas, {
        type:
          feed.x + feed.width - p.x < handle &&
          feed.y + feed.height - p.y < handle
            ? "resize"
            : "overlay",
        start: p,
        output: feed,
      });
    } else if (hit(p, geometry.gameplay.output)) {
      start(event, canvas, {
        type: "gameplay",
        start: p,
        output: geometry.gameplay.output,
      });
    }
  });
  function updateOutput(event) {
    if (drag?.element !== canvas || drag.pointer !== event.pointerId) return;
    const p = point(event, canvas, verticalSize);
    const { output } = drag,
      dx = p.x - drag.start.x,
      dy = p.y - drag.start.y;
    const y =
      ((output.y + dy) * units) /
      Math.max(1, verticalSize.height - output.height);
    if (drag.type === "gameplay") layout.gameplay.y = clamp(y);
    else if (drag.type === "resize")
      layout.overlay.width = clamp(
        ((output.width + dx) * units) / verticalSize.width,
        100,
      );
    else {
      layout.overlay.x = clamp(
        ((output.x + dx) * units) /
          Math.max(1, verticalSize.width - output.width),
      );
      layout.overlay.y = clamp(y);
    }
    apply({ notify: false });
  }
  canvas.addEventListener("pointermove", updateOutput);
  function finishGesture() {
    drag = null;
    sourceBox.removeAttribute("data-dragging");
    stopDrawing();
  }
  function cancelGesture() {
    const previous = drag;
    finishGesture();
    if (previous) {
      if (previous.element.hasPointerCapture(previous.pointer))
        previous.element.releasePointerCapture(previous.pointer);
      layout = previous.before;
      apply({ notify: false });
    }
  }
  for (const element of [sourceBox, canvas]) {
    element.addEventListener("pointerup", (event) => {
      if (drag?.element !== element || drag.pointer !== event.pointerId) return;
      if (element === sourceBox) updateCrop(event);
      const edited = JSON.stringify(drag.before) !== layoutInput.value;
      finishGesture();
      if (edited) changed();
    });
    element.addEventListener("pointercancel", (event) => {
      if (drag?.element === element && drag.pointer === event.pointerId)
        cancelGesture();
    });
    element.addEventListener("lostpointercapture", (event) => {
      if (
        drag?.element === element &&
        drag.pointer === event.pointerId &&
        !element.hasPointerCapture(event.pointerId)
      )
        cancelGesture();
    });
  }
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || (!drawing && !drag)) return;
    cancelGesture();
  });

  for (const input of fields)
    input.addEventListener("change", () => {
      cancelGesture();
      if (!Number.isFinite(input.valueAsNumber)) return apply();
      const [layer, key, axis] = input.dataset.formatPosition.split(".");
      const value = input.valueAsNumber * 100;
      const target = layout[layer];
      if (axis) {
        const { crop } = target;
        const opposite = { x: "width", y: "height", width: "x", height: "y" }[
          axis
        ];
        crop[axis] = clamp(
          value,
          Number(input.min) * 100,
          units - crop[opposite],
        );
      } else target[key] = clamp(value, Number(input.min) * 100);
      showExport = false;
      apply();
    });
  tools.querySelector("[data-center-feed]").addEventListener("click", () => {
    cancelGesture();
    layout.overlay.x = 5000;
    showExport = false;
    apply();
  });
  tools.querySelector("[data-remove-feed]").addEventListener("click", () => {
    cancelGesture();
    layout.overlay = null;
    showExport = false;
    apply();
  });
  exportButton?.addEventListener("click", () => {
    cancelGesture();
    showExport = !showExport;
    if (showExport) {
      source?.pause();
    }
    preview();
  });

  select.addEventListener("change", () => {
    cancelGesture();
    const option = select.selectedOptions[0];
    if (option.dataset.layout) layout = JSON.parse(option.dataset.layout);
    else layout = initial();
    if (name) name.value = isSaved() ? option.textContent : "";
    announce(status);
    showExport = false;
    apply();
  });
  for (const button of libraryButtons)
    button.addEventListener("click", async () => {
      const action = button.dataset.formatAction;
      const deleting = action === "delete";
      const duplicating = action === "duplicate";
      const writesLayout = action === "save" || action === "update";
      if (
        deleting &&
        !(await confirmAction({
          title: "Delete this format?",
          detail: "Clips and exports that used it won’t change.",
          label: "Delete format",
          danger: true,
        }))
      )
        return;
      if (writesLayout && !name.value.trim()) {
        announce(error, "Enter a format name.");
        name.focus();
        return;
      }
      const selected = select.selectedOptions[0];
      saving = true;
      buttons();
      announce(status);
      announce(error);
      try {
        const response = await fetch(tools.dataset.formatTools, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            writesLayout
              ? { action, id: selected.value, name: name.value, layout }
              : { action, id: selected.value },
          ),
        });
        const result = await response.json().catch(() => null);
        if (!response.ok || !result)
          throw new Error(
            result?.error ?? "Couldn’t change the format. Try again.",
          );
        if (deleting) {
          selected.remove();
          select.value = "";
          name.value = "";
          announce(status, "Format deleted. This clip’s layout is unchanged.");
        } else {
          const { format } = result;
          const creating = action === "save" || duplicating;
          const option = creating ? document.createElement("option") : selected;
          option.value = format.id;
          option.textContent = format.name;
          option.dataset.layout = JSON.stringify(format.layout);
          if (creating) select.append(option);
          select.value = format.id;
          name.value = format.name;
          if (duplicating) {
            cancelGesture();
            layout = format.layout;
          }
          announce(
            status,
            duplicating
              ? "Saved format duplicated."
              : action === "save"
                ? "Format saved."
                : "Format updated.",
          );
        }
        apply();
      } catch (issue) {
        announce(error, issue.message);
      } finally {
        saving = false;
        buttons();
      }
    });

  function frameTick() {
    paint();
    if (!source.paused) source.requestVideoFrameCallback(frameTick);
  }
  const playbackEvent = source?.requestVideoFrameCallback
    ? "play"
    : "timeupdate";
  source?.addEventListener(
    playbackEvent,
    playbackEvent === "play" ? frameTick : paint,
  );
  for (const event of ["play", "seeked"])
    source?.addEventListener(event, () => {
      sourceEngaged = true;
      paint();
    });
  for (const event of ["loadeddata", "error"])
    source?.addEventListener(event, paint);
  poster?.addEventListener("load", paint);
  form.addEventListener("reset", () =>
    setTimeout(() => {
      cancelGesture();
      layout = initial();
      if (name)
        name.value = isSaved() ? select.selectedOptions[0].textContent : "";
      showExport = false;
      apply();
    }, 0),
  );
  const formatOption = media.querySelector("[data-custom-format-option]");
  if (formatOption) formatOption.hidden = false;
  if (name && isSaved()) name.value = select.selectedOptions[0].textContent;
  return {
    setActive(value) {
      if (value === active) return;
      cancelGesture();
      active = value;
      tools.hidden = !active;
      if (active) apply({ notify: false });
      else {
        canvas.hidden = true;
        sourceBox.hidden = true;
        if (emptyPreview) emptyPreview.hidden = false;
        if (saveTreatment) saveTreatment.disabled = false;
        for (const input of fields) input.disabled = true;
      }
    },
  };
}
