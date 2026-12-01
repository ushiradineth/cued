import {
  formatGeometry,
  units,
  verticalSize,
} from "/static/format-geometry.js";

const clamp = (value, min = 0, max = units) =>
  Math.round(Math.min(max, Math.max(min, value)));
const geometryRect = (element, rect, size) => {
  for (const [property, value, extent] of [
    ["left", rect.x, size.width],
    ["top", rect.y, size.height],
    ["width", rect.width, size.width],
    ["height", rect.height, size.height],
  ])
    element.style[property] = `${(value * 100) / extent}%`;
};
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

export function mountFormatEditor(form, media, changed = () => {}) {
  const tools = form.querySelector("[data-format-tools]");
  const canvas = media.querySelector("[data-format-canvas]");
  const ctx = canvas.getContext("2d");
  const sourceBox = media.querySelector("[data-format-source]");
  const gameplayBox = sourceBox.querySelector('[data-format-box="gameplay"]');
  const feedBox = sourceBox.querySelector('[data-format-box="overlay"]');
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
  const saved = tools.querySelector("[data-format-saved]");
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
  const isSaved = () => select.selectedOptions[0]?.parentElement === saved;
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
    for (const button of libraryButtons) {
      const action = button.dataset.formatAction;
      button.disabled =
        saving ||
        (action !== "delete" && !geometry) ||
        (action !== "save" && !isSaved());
    }
  }

  function apply({ notify = true } = {}) {
    layoutInput.value = JSON.stringify(layout);
    formatId.value = select.value;
    const savedLayout = select.selectedOptions[0]?.dataset.layout;
    announce(
      origin,
      savedLayout && savedLayout !== layoutInput.value
        ? "Adjusted for this clip. The saved format is unchanged."
        : "",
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
    if (active && saveTreatment) saveTreatment.disabled = !geometry;
    buttons();
    preview();
    if (notify) changed();
  }

  function stopDrawing() {
    drawing = null;
    sourceBox.removeAttribute("data-drawing");
    hint.textContent =
      "Drag the gameplay up or down. Drag the kill feed or its bottom-right corner to move or resize it.";
    for (const button of drawButtons)
      button.setAttribute("aria-pressed", "false");
  }
  function redrawTools() {
    canvas.toggleAttribute("data-adjusting", isAdjusting());
    if (!isAdjusting()) stopDrawing();
    paint();
  }
  adjustments?.addEventListener("toggle", redrawTools);
  redrawTools();

  for (const button of drawButtons)
    button.addEventListener("click", () => {
      const layer = button.dataset.drawCrop;
      if (drawing === layer) return stopDrawing();
      stopDrawing();
      showExport = false;
      drawing = layer;
      sourceBox.setAttribute("data-drawing", "");
      button.setAttribute("aria-pressed", "true");
      hint.textContent = `Draw a box on the source for ${layer === "gameplay" ? "gameplay" : "the kill feed"}. Press Esc to cancel.`;
      sourceBox.scrollIntoView({ block: "nearest" });
      preview();
    });
  function start(event, element, info) {
    drag = {
      pointer: event.pointerId,
      before: structuredClone(layout),
      ...info,
    };
    element.setPointerCapture(event.pointerId);
    event.preventDefault();
  }
  const sourcePoint = (event) =>
    point(event, sourceBox, { width: units, height: units });
  sourceBox.addEventListener("pointerdown", (event) => {
    if (drawing && event.isPrimary && event.button === 0)
      start(event, sourceBox, { type: "crop", start: sourcePoint(event) });
  });
  sourceBox.addEventListener("pointermove", (event) => {
    if (drag?.type !== "crop" || drag.pointer !== event.pointerId) return;
    const p = sourcePoint(event);
    const x = clamp(Math.min(drag.start.x, p.x)),
      y = clamp(Math.min(drag.start.y, p.y));
    const width = clamp(Math.max(drag.start.x, p.x)) - x,
      height = clamp(Math.max(drag.start.y, p.y)) - y;
    if (width < 50 || height < 50) return;
    const crop = { x, y, width, height };
    if (drawing === "gameplay") layout.gameplay.crop = crop;
    else
      layout.overlay = {
        ...(layout.overlay ?? { x: 5000, y: 1000, width: 7000 }),
        crop,
      };
    apply();
  });
  canvas.addEventListener("pointerdown", (event) => {
    if (!geometry || !isAdjusting() || !event.isPrimary || event.button !== 0)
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
  canvas.addEventListener("pointermove", (event) => {
    if (!drag || drag.type === "crop" || drag.pointer !== event.pointerId)
      return;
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
    apply();
  });
  for (const element of [sourceBox, canvas]) {
    element.addEventListener("pointerup", (event) => {
      if (drag?.pointer !== event.pointerId) return;
      drag = null;
      stopDrawing();
    });
    element.addEventListener("lostpointercapture", (event) => {
      if (drag?.pointer !== event.pointerId) return;
      layout = drag.before;
      drag = null;
      stopDrawing();
      apply();
    });
  }
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || (!drawing && !drag)) return;
    if (drag) layout = drag.before;
    drag = null;
    stopDrawing();
    apply();
  });

  for (const input of fields)
    input.addEventListener("change", () => {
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
    layout.overlay.x = 5000;
    showExport = false;
    apply();
  });
  tools.querySelector("[data-remove-feed]").addEventListener("click", () => {
    layout.overlay = null;
    showExport = false;
    apply();
  });
  exportButton?.addEventListener("click", () => {
    showExport = !showExport;
    if (showExport) {
      stopDrawing();
      source?.pause();
    }
    preview();
  });

  select.addEventListener("change", () => {
    const option = select.selectedOptions[0];
    if (option.dataset.layout) layout = JSON.parse(option.dataset.layout);
    else if (option.value || name) layout = initial();
    if (name) name.value = isSaved() ? option.textContent : "";
    announce(status);
    stopDrawing();
    showExport = false;
    apply();
  });
  for (const button of libraryButtons)
    button.addEventListener("click", async () => {
      const action = button.dataset.formatAction;
      const deleting = action === "delete";
      if (
        deleting &&
        !window.confirm(
          "Delete this format? Clips and exports that used it won’t change.",
        )
      )
        return;
      if (!deleting && !name.value.trim()) {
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
          body: JSON.stringify({
            action,
            id: selected.value,
            name: name.value,
            layout,
          }),
        });
        const result = await response.json().catch(() => null);
        if (!response.ok || !result)
          throw new Error(result?.error ?? "Unable to save the format.");
        if (deleting) {
          selected.remove();
          select.value = "";
          name.value = "";
          announce(status, "Format deleted. This clip’s layout is unchanged.");
        } else {
          const { format } = result;
          const option =
            action === "save" ? document.createElement("option") : selected;
          option.value = format.id;
          option.textContent = format.name;
          option.dataset.layout = JSON.stringify(format.layout);
          if (action === "save") saved.append(option);
          select.value = format.id;
          name.value = format.name;
          announce(
            status,
            action === "save" ? "Format saved." : "Format updated.",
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
      layout = initial();
      if (name)
        name.value = isSaved() ? select.selectedOptions[0].textContent : "";
      stopDrawing();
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
      active = value;
      tools.hidden = !active;
      stopDrawing();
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
