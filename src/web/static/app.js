"use strict";

function queueBoxes(form) {
  return [...form.elements].filter(
    (input) => input instanceof HTMLInputElement && input.name === "id",
  );
}

function initQueue() {
  const queue = document.querySelector("#queue-results");
  if (!queue) return;
  const panel = queue.querySelector("#queue-upload-panel");
  const upload = queue.querySelector("[data-queue-upload]");
  const empty = queue.hasAttribute("data-upload-empty");
  upload.hidden = empty;
  upload.disabled = panel.hasAttribute("data-uploading");
  panel.hidden =
    !empty &&
    !panel.hasAttribute("data-dragging") &&
    panel.querySelector("#upload-feedback").hidden;
  const form = queue.querySelector("#queue-actions");
  if (!form) return;
  const master = queue.querySelector("#queue-select-all");
  const boxes = queueBoxes(form);
  const selected = boxes.filter((box) => box.checked).length;
  master.hidden = false;
  master.checked = selected === boxes.length;
  master.indeterminate = selected > 0 && selected < boxes.length;
  form.hidden = selected === 0;
  form.querySelector("#queue-selection").textContent = `${selected} selected`;
}

document.addEventListener("change", (event) => {
  const input = event.target;
  if (
    !(input instanceof HTMLInputElement) ||
    !input.form?.matches("#queue-actions")
  )
    return;
  if (input.id === "queue-select-all") {
    for (const box of queueBoxes(input.form)) box.checked = input.checked;
  }
  if (queueBoxes(input.form).some((box) => box.checked))
    document.querySelector("#queue-feedback").hidden = true;
  initQueue();
});

function queueSelection(form) {
  if (queueBoxes(form).some((box) => box.checked)) return true;
  const feedback = document.querySelector("#queue-feedback");
  feedback.hidden = false;
  feedback.textContent = "Select at least one clip.";
  return false;
}

function confirmAction({ title, detail, label, danger = false }) {
  const dialog = document.querySelector("#action-confirmation");
  if (dialog.open) return Promise.resolve(false);
  dialog.querySelector("h2").textContent = title;
  dialog.querySelector("p").textContent = detail;
  const confirm = dialog.querySelector('[value="confirm"]');
  confirm.textContent = label;
  confirm.className = danger ? "danger-action" : "primary-action";
  dialog.returnValue = "";
  return new Promise((resolve) => {
    dialog.addEventListener(
      "close",
      () => resolve(dialog.returnValue === "confirm"),
      { once: true },
    );
    dialog.showModal();
  });
}
const confirmedForms = new WeakSet();
document.addEventListener("submit", async (event) => {
  const form = event.target;
  if (form.matches("#queue-actions") && !queueSelection(form)) {
    event.preventDefault();
    return;
  }
  if (event.defaultPrevented || confirmedForms.has(form)) return;
  const submitter = event.submitter;
  let confirmation;
  if (submitter?.matches("[data-confirm-publish]")) {
    confirmation = {
      title: "Retry this post?",
      detail: "This sends the saved export.",
      label: "Retry",
    };
  } else if (submitter?.matches("[data-confirm-purge]")) {
    confirmation = {
      title: "Delete eligible files?",
      detail: "This permanently deletes the files eligible for cleanup.",
      label: "Delete files",
      danger: true,
    };
  } else if (submitter?.matches("[data-confirm-template-delete]")) {
    confirmation = {
      title: "Delete this template?",
      detail: "Existing drafts and posts won’t change.",
      label: "Delete template",
      danger: true,
    };
  } else if (form.matches("[data-template-apply]")) {
    confirmation = {
      title: "Apply this template?",
      detail: "This updates the editable drafts on this clip.",
      label: "Apply template",
    };
  }
  if (!confirmation) return;
  event.preventDefault();
  if (!(await confirmAction(confirmation)) || !form.isConnected) return;
  confirmedForms.add(form);
  try {
    form.requestSubmit(submitter ?? undefined);
  } finally {
    confirmedForms.delete(form);
  }
});

let goUntil = 0;
document.addEventListener("keydown", (event) => {
  const input = event.target;
  if (
    event.key === "Enter" &&
    !event.defaultPrevented &&
    !event.isComposing &&
    event.keyCode !== 229 &&
    input instanceof HTMLInputElement &&
    input.form?.closest("[data-clip-workspace], [data-explicit-save]") &&
    [
      "text",
      "number",
      "url",
      "search",
      "email",
      "tel",
      "date",
      "time",
      "datetime-local",
    ].includes(input.type)
  ) {
    event.preventDefault();
    if (input.matches("[data-format-position]"))
      input.dispatchEvent(new Event("change", { bubbles: true }));
    return;
  }
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    (event.shiftKey && event.key !== "?")
  )
    return;
  const target = event.target;
  if (
    !(target instanceof Element) ||
    target.closest(
      "input, select, textarea, button, [contenteditable], summary, dialog",
    )
  )
    return;
  if (document.querySelector("dialog[open]")) return;
  const key = event.key;
  const help = document.querySelector("#keyboard-shortcuts");
  if (help && !event.repeat) {
    if (key === "?") {
      event.preventDefault();
      goUntil = 0;
      help.showModal();
      return;
    }
    if (key === "g") {
      event.preventDefault();
      goUntil = performance.now() + 1000;
      return;
    }
    const next =
      goUntil > performance.now()
        ? {
            q: "/",
            c: "/calendar",
            t: "/templates",
            f: "/formats",
            s: "/system",
          }[key]
        : undefined;
    goUntil = 0;
    if (next) {
      event.preventDefault();
      window.location.assign(next);
      return;
    }
  }
  const clip = document.querySelector("[data-clip-workspace]");
  if (clip && (key === "[" || key === "]")) {
    const adjacent = document.querySelector(
      key === "[" ? "[data-clip-previous]" : "[data-clip-next]",
    );
    if (adjacent) {
      event.preventDefault();
      adjacent.click();
    }
    return;
  }
  if (clip && (key === "," || key === ".")) {
    const source = clip.querySelector("[data-source-video]");
    const fps = Number(clip.dataset.fps);
    if (source?.readyState && fps > 0) {
      event.preventDefault();
      source.pause();
      source.currentTime = Math.max(
        0,
        Math.min(
          source.duration,
          source.currentTime + (key === "." ? 1 : -1) / fps,
        ),
      );
    }
    return;
  }
  const queue = document.querySelector("#queue-results");
  if (
    !queue ||
    (!queue.contains(target) &&
      target !== document.body &&
      target.id !== "main")
  )
    return;
  if (key === "/") {
    event.preventDefault();
    document.querySelector("#queue-filter-select")?.focus();
    return;
  }
  const form = queue.querySelector("#queue-actions");
  if (!form) return;
  const rows = [...queue.querySelectorAll("[data-queue-row]")];
  const active =
    target.closest("[data-queue-row]") ?? queue.querySelector("[data-active]");
  if (key === "j" || key === "k") {
    event.preventDefault();
    const previous = rows.indexOf(active);
    const index =
      previous < 0
        ? key === "j"
          ? 0
          : rows.length - 1
        : Math.max(
            0,
            Math.min(rows.length - 1, previous + (key === "j" ? 1 : -1)),
          );
    queue.querySelector("[data-active]")?.removeAttribute("data-active");
    const row = rows[index];
    if (row) {
      row.setAttribute("data-active", "");
      row.tabIndex = -1;
      row.focus();
    }
  } else if (key === "Enter" && active && !target.closest("a")) {
    event.preventDefault();
    active.querySelector("[data-clip-link]")?.click();
  } else if (key === "x" && active && !event.repeat) {
    event.preventDefault();
    active.querySelector('input[name="id"]').click();
  } else if (key === "s" && !event.repeat) {
    event.preventDefault();
    if (queueSelection(form)) form.elements.namedItem("when").focus();
  } else if ((key === "a" || key === "r") && !event.repeat) {
    event.preventDefault();
    if (!queueSelection(form)) return;
    const action = key === "a" ? "approve" : "render";
    const button = form.querySelector(`button[value="${action}"]`);
    if (button) form.requestSubmit(button);
  }
});

document
  .querySelector("#keyboard-shortcuts")
  ?.addEventListener("keydown", (event) => {
    if (event.key === "?") {
      event.preventDefault();
      event.currentTarget.close();
    }
  });

document.addEventListener("htmx:afterSettle", (event) => {
  const element = event.detail?.elt;
  if (element?.id === "queue-results") {
    initQueue();
    element.querySelector("#queue-filter-select")?.focus();
  }
});
const entryDialog = document.querySelector("#calendar-entry");
if (entryDialog) {
  const form = entryDialog.querySelector("#calendar-entry-form");
  const submit = entryDialog.querySelector("#calendar-entry-submit");
  const when = form.elements.namedItem("when");
  const targets = form.querySelector("[data-entry-platforms]");
  const title = entryDialog.querySelector("#calendar-entry-title");
  const name = entryDialog.querySelector("[data-entry-name]");
  const clipLink = entryDialog.querySelector("[data-entry-clip]");
  let dragged;
  let hovered;

  function fillEntry(entry, dateTime) {
    const platforms = entry.dataset.calendarPlatforms?.split(" ");
    title.textContent = platforms ? "Schedule clip" : "Reschedule post";
    name.textContent = entry.dataset.calendarName;
    clipLink.setAttribute("href", entry.getAttribute("href"));
    form.elements.namedItem("id").value = entry.dataset.calendarId;
    when.value = dateTime ?? entry.dataset.calendarWhen ?? "";
    targets.disabled = !platforms;
    targets.hidden = !platforms;
    for (const label of targets.querySelectorAll("label")) {
      const input = label.querySelector("input");
      label.hidden = !platforms?.includes(input.value);
      input.disabled = label.hidden;
      input.checked = false;
    }
    submit.value = platforms ? "schedule" : "move";
    submit.textContent = platforms ? "Schedule" : "Move";
  }

  function clearDrop() {
    hovered?.removeAttribute("data-drop-active");
    hovered = undefined;
    dragged = undefined;
  }

  document.addEventListener("click", (event) => {
    const entry = event.target.closest?.("a[data-calendar-id]");
    if (
      !entry ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    event.preventDefault();
    fillEntry(entry);
    entryDialog.showModal();
  });
  document.addEventListener("dragstart", (event) => {
    const entry = event.target.closest?.("[data-calendar-id]");
    if (!entry || !event.dataTransfer) return;
    dragged = entry;
    event.dataTransfer.setData("text/plain", entry.dataset.calendarId);
    event.dataTransfer.effectAllowed = "move";
  });
  document.addEventListener("dragend", clearDrop);
  document.addEventListener("dragover", (event) => {
    const cell = event.target.closest?.("[data-drop-date]");
    if (!dragged || !cell || cell.dataset.dropDate < when.min.slice(0, 10))
      return;
    event.preventDefault();
    if (hovered !== cell) {
      hovered?.removeAttribute("data-drop-active");
      hovered = cell;
      cell.setAttribute("data-drop-active", "");
    }
  });
  document.addEventListener("dragleave", (event) => {
    if (
      hovered &&
      !(
        event.relatedTarget instanceof Node &&
        hovered.contains(event.relatedTarget)
      )
    ) {
      hovered.removeAttribute("data-drop-active");
      hovered = undefined;
    }
  });
  document.addEventListener("drop", (event) => {
    const cell = event.target.closest?.("[data-drop-date]");
    if (!dragged || !cell || cell.dataset.dropDate < when.min.slice(0, 10))
      return;
    event.preventDefault();
    const time = dragged.dataset.calendarWhen?.slice(11) ?? "18:00";
    const hour = cell.dataset.dropHour;
    const dateTime = `${cell.dataset.dropDate}T${hour ? `${hour}:${time.slice(3)}` : time}`;
    fillEntry(dragged, dateTime);
    clearDrop();
    if (targets.disabled && when.checkValidity()) form.requestSubmit(submit);
    else entryDialog.showModal();
  });
}

for (const footer of document.querySelectorAll("[data-shortcut-footer]"))
  footer.hidden = false;
for (const section of document.querySelectorAll("[data-template-platform]")) {
  const select = section.querySelector("[data-template-text]");
  const update = () => {
    section.querySelector("[data-template-body]").hidden =
      select.value === "keep";
    section.querySelector("[data-template-keep]").hidden =
      select.value !== "keep";
    section.querySelector("[data-template-custom]").hidden =
      select.value !== "custom";
    section.querySelector("[data-template-mode]").textContent =
      select.selectedOptions[0].textContent;
  };
  select.addEventListener("change", update);
  update();
}

const platformSection = document.querySelector("[data-clip-posts]");
if (platformSection) {
  const panels = [...platformSection.querySelectorAll("[data-platform-panel]")];
  const links = [...platformSection.querySelectorAll("[data-platform-target]")];
  const draftPlatforms = platformSection.querySelectorAll(
    '#shared-draft input[name="platform"]',
  );
  const show = () => {
    const hash = window.location.hash.slice(1);
    const platform = panels.some((panel) => panel.id === hash)
      ? hash
      : platformSection.dataset.platform;
    platformSection.setAttribute("data-enhanced", "");
    for (const input of draftPlatforms) input.value = platform;
    for (const panel of panels) panel.hidden = panel.id !== platform;
    for (const link of links) {
      if (link.dataset.platformTarget === platform)
        link.setAttribute("aria-current", "true");
      else link.removeAttribute("aria-current");
    }
  };
  for (const link of links) {
    link.addEventListener("click", (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
        return;
      event.preventDefault();
      if (location.hash !== link.hash) history.pushState(null, "", link.hash);
      show();
    });
  }
  window.addEventListener("hashchange", show);
  window.addEventListener("popstate", show);
  show();
}

const publishConfirmation = document.querySelector(
  "[data-publish-confirmation]",
);
if (publishConfirmation?.showModal) {
  publishConfirmation.removeAttribute("open");
  publishConfirmation.showModal();
  const cancel = publishConfirmation.querySelector("[data-publish-cancel]");
  cancel.focus();
  publishConfirmation.addEventListener("cancel", (event) => {
    event.preventDefault();
    window.location.replace(cancel.href);
  });
}

function updateLength(input) {
  const counter = document.querySelector(
    `[data-count-for="${CSS.escape(input.id)}"]`,
  );
  if (!counter) return;
  const length = counter.hasAttribute("data-utf16")
    ? input.value.length
    : [...input.value].length;
  counter.textContent = `${length}/${counter.dataset.limit}`;
  counter.classList.toggle(
    "form-error",
    length > Number(counter.dataset.limit),
  );
}
document.addEventListener("input", (event) => {
  if (event.target.matches("input[id], textarea[id]"))
    updateLength(event.target);
});

for (const source of document.querySelectorAll("[data-text-source]")) {
  const input = document.getElementById(source.dataset.textSource);
  const editor = input.closest(".text-override");
  const update = () => {
    const overridden = source.value === "override";
    editor.hidden = input.disabled = !overridden;
  };
  source.addEventListener("change", update);
  update();
}

const treatment = document.querySelector("[data-treatment]");
const mediaPanel = document.querySelector("[data-clip-media]");
const preview = mediaPanel?.querySelector("[data-vertical-preview]");
const guide = mediaPanel?.querySelector("[data-safe-area-select]");
if (guide) {
  const outline = mediaPanel.querySelector("[data-safe-area-outline]");
  const note = mediaPanel.querySelector("[data-safe-area-note]");
  const update = () => {
    const { inset } = guide.selectedOptions[0].dataset;
    outline.style.inset = inset ?? "";
    outline.hidden = note.hidden = !inset;
  };
  guide.addEventListener("change", update);
  mediaPanel.querySelector("[data-safe-area-controls]").hidden = false;
  update();
}
const source = mediaPanel?.querySelector("[data-source-video]");
const still = mediaPanel?.querySelector("[data-source-still]");
if (source) {
  const note = mediaPanel.querySelector("[data-source-note]");
  const showSourceError = () => {
    note.hidden = false;
    if (still) {
      still.hidden = false;
      source.hidden = true;
    }
  };
  source.addEventListener("error", showSourceError);
  if (source.error) showSourceError();
}
for (const frame of mediaPanel?.querySelectorAll("[data-frame]") ?? []) {
  frame.addEventListener("click", () => {
    if (source) {
      if (!source.error) {
        source.pause();
        source.currentTime = Number(frame.dataset.frame);
      }
      source.poster = frame.dataset.poster;
    }
    if (still) still.src = frame.dataset.poster;
    for (const image of preview?.querySelectorAll("img") ?? [])
      image.src = frame.dataset.poster;
  });
}
const formatLibrary = document.querySelector("[data-format-library]");
if (formatLibrary) {
  import("/static/format-editor.js")
    .then(({ mountFormatEditor }) =>
      mountFormatEditor(formatLibrary, mediaPanel, { confirmAction }).setActive(
        true,
      ),
    )
    .catch(() => {
      formatLibrary.querySelector("[data-format-load-error]").hidden = false;
    });
}
if (treatment && mediaPanel) {
  const crop = treatment.elements.namedItem("cropX");
  const preset = treatment.elements.namedItem("preset");
  const normalize = treatment.elements.namedItem("normalizeAudio");
  const aspect =
    Number(mediaPanel.dataset.width) / Number(mediaPanel.dataset.height);
  const windows = mediaPanel.querySelectorAll(".crop-window");
  const output = treatment.querySelector("[data-crop-value]");
  const vertical = mediaPanel.querySelector("[data-export-video]");
  const label = mediaPanel.querySelector("[data-vertical-label]");
  const unsaved = treatment.querySelector("[data-unsaved-treatment]");
  const layout = treatment.elements.namedItem("layout");
  const savedLayout = layout?.value;
  const formatId = treatment.elements.namedItem("formatId");
  const savedFormatId = formatId?.value;
  const cropControls = treatment.querySelector("[data-crop-controls]");
  const saveLabel = treatment.querySelector("[data-treatment-save-label]");
  let formatEditor;
  const redrawCrop = () => {
    const selected = preset.value || treatment.dataset.preset;
    const x = crop.valueAsNumber;
    const enabled = selected === "crop";
    const custom = selected === "format" && Boolean(formatEditor);
    const framingChanged =
      selected !== treatment.dataset.preset ||
      (selected === "format"
        ? layout?.value !== savedLayout || formatId?.value !== savedFormatId
        : x !== Number(treatment.dataset.crop));
    output.value = x.toFixed(2);
    cropControls.hidden = !enabled;
    saveLabel.textContent = custom ? "Save & render" : "Save framing";
    unsaved.hidden =
      !framingChanged &&
      String(normalize.checked) === treatment.dataset.normalizeAudio;
    formatEditor?.setActive(custom);
    if (custom) {
      if (preview) preview.hidden = true;
    } else if (preview) {
      preview.dataset.preset = selected;
      preview.style.setProperty("--crop-position", `${x * 100}%`);
      preview.hidden = Boolean(vertical) && !framingChanged;
      if (vertical) {
        vertical.hidden = framingChanged;
        if (framingChanged) vertical.pause();
      }
      label.textContent = preview.hidden
        ? `rendered v${vertical.dataset.version}`
        : selected === "format"
          ? "frame preview"
          : enabled
            ? "crop preview"
            : "blur fit preview";
    }
    const width = Math.min(1, 9 / 16 / aspect);
    const height = Math.min(1, aspect / (9 / 16));
    for (const preview of windows) {
      preview.hidden =
        !enabled ||
        !Number.isFinite(aspect) ||
        aspect <= 0 ||
        (width === 1 && height === 1);
      if (!preview.hidden) {
        preview.style.width = `${width * 100}%`;
        preview.style.height = `${height * 100}%`;
        preview.style.left = `${(1 - width) * x * 100}%`;
        preview.style.top = `${(1 - height) * 50}%`;
      }
    }
  };
  treatment.addEventListener("input", redrawCrop);
  treatment.addEventListener("reset", () => setTimeout(redrawCrop, 0));
  if (treatment.querySelector("[data-format-tools]")) {
    import("/static/format-editor.js")
      .then(({ mountFormatEditor }) => {
        formatEditor = mountFormatEditor(treatment, mediaPanel, {
          confirmAction,
          changed: redrawCrop,
        });
        redrawCrop();
      })
      .catch(() => {
        const option = treatment.querySelector("[data-custom-format-option]");
        option.insertAdjacentText(
          "afterend",
          "The format editor could not load. Reload to try again.",
        );
      });
  }
  redrawCrop();
}

class UploadError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function uploadRequest(path, options) {
  const response = await fetch(path, {
    ...options,
    credentials: "same-origin",
    redirect: "error",
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || typeof data !== "object") {
    throw new UploadError(
      typeof data?.error === "string"
        ? data.error
        : `Upload request failed (${response.status}).`,
      response.status,
    );
  }
  return data;
}

function jsonBody(value) {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value),
  };
}

async function fingerprintOf(file) {
  const hash = globalThis.sha256.create();
  for await (const chunk of file.stream()) hash.update(chunk);
  return hash.hex();
}

async function sendFile(file, report, phase) {
  const fingerprint = await fingerprintOf(file);
  const metadata = { name: file.name, size: file.size, fingerprint };
  const open = async () => {
    const upload = await uploadRequest("/uploads", jsonBody(metadata));
    if (
      typeof upload.id !== "string" ||
      !upload.id ||
      !Number.isSafeInteger(upload.offset) ||
      upload.offset < 0 ||
      upload.offset > file.size ||
      !Number.isSafeInteger(upload.chunkSize) ||
      upload.chunkSize < 1
    ) {
      throw new Error("The server returned invalid upload details.");
    }
    return upload;
  };
  let upload = await open();
  let offset = upload.offset;
  let recovered = false;
  report(offset);
  while (offset < file.size) {
    const end = offset + Math.min(upload.chunkSize, file.size - offset);
    try {
      const result = await uploadRequest(
        `/uploads/${encodeURIComponent(upload.id)}`,
        {
          method: "PUT",
          headers: { "Upload-Offset": String(offset) },
          body: file.slice(offset, end),
        },
      );
      if (result.offset !== end)
        throw new Error("The server returned an unexpected upload offset.");
      offset = result.offset;
      report(offset);
    } catch (error) {
      if (
        !(error instanceof UploadError) ||
        error.status !== 409 ||
        !fingerprint ||
        recovered
      )
        throw error;
      recovered = true;
      upload = await open();
      offset = upload.offset;
      report(offset);
    }
  }
  phase("Checking the uploaded file…");
  const result = await uploadRequest(
    `/uploads/${encodeURIComponent(upload.id)}/finish`,
    jsonBody({ sha256: fingerprint }),
  );
  if (typeof result.id !== "string" || !result.id)
    throw new Error("The server did not return a clip ID.");
  return result.id;
}

const uploadPanel = document.querySelector("#queue-upload-panel");
if (uploadPanel) {
  const fileInput = uploadPanel.querySelector("#upload-files");
  const picker = uploadPanel.querySelector(".upload-picker");
  const feedback = uploadPanel.querySelector("#upload-feedback");
  const progress = uploadPanel.querySelector("#upload-progress");
  const status = uploadPanel.querySelector("#upload-status");
  const result = uploadPanel.querySelector("#upload-result");
  const errors = uploadPanel.querySelector("#upload-errors");
  const formats = fileInput.accept.split(",");
  const busy = () => uploadPanel.hasAttribute("data-uploading");
  const clearDrag = () => {
    if (!uploadPanel.hasAttribute("data-dragging")) return;
    uploadPanel.removeAttribute("data-dragging");
    initQueue();
  };

  async function sendBatch(files) {
    if (!files.length || busy()) return;
    uploadPanel.setAttribute("data-uploading", "");
    picker.disabled = true;
    fileInput.disabled = true;
    feedback.hidden = false;
    progress.hidden = false;
    result.hidden = true;
    errors.replaceChildren();
    errors.hidden = true;
    initQueue();
    let count = 0;
    for (const file of files) {
      status.textContent = `Checking ${file.name}…`;
      progress.removeAttribute("value");
      let lastPercent = -1;
      try {
        if (!formats.some((format) => file.name.toLowerCase().endsWith(format)))
          throw new Error("Choose an MP4, MOV, or MKV file.");
        if (!file.size) throw new Error("File is empty.");
        const id = await sendFile(
          file,
          (offset) => {
            const percent = Math.floor((100 * offset) / file.size);
            progress.value = percent;
            if (percent !== lastPercent) {
              status.textContent = `Uploading ${file.name}: ${percent}%`;
              lastPercent = percent;
            }
          },
          (text) => {
            status.textContent = text;
          },
        );
        count++;
        result.href = `/clips/${encodeURIComponent(id)}`;
      } catch (error) {
        const item = document.createElement("li");
        item.textContent = `${file.name}: ${error instanceof Error ? error.message : "Upload failed."}`;
        errors.append(item);
      }
    }
    progress.hidden = true;
    errors.hidden = !errors.childElementCount;
    result.hidden = count === 0;
    status.textContent = `Uploaded ${count} of ${files.length}.`;
    fileInput.value = "";
    uploadPanel.removeAttribute("data-uploading");
    picker.disabled = false;
    fileInput.disabled = false;
    initQueue();
    if (count) document.querySelector("#queue-filter")?.requestSubmit();
  }
  document.addEventListener("click", (event) => {
    if (event.target.closest?.("[data-pick-videos]") && !busy())
      fileInput.click();
  });
  fileInput.addEventListener("change", () => {
    void sendBatch([...fileInput.files]);
  });
  document.addEventListener("dragover", (event) => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = busy() ? "none" : "copy";
    if (!busy() && !uploadPanel.hasAttribute("data-dragging")) {
      uploadPanel.setAttribute("data-dragging", "");
      initQueue();
    }
  });
  document.addEventListener("dragleave", (event) => {
    if (!event.relatedTarget) clearDrag();
  });
  document.addEventListener("drop", (event) => {
    if (!event.dataTransfer?.files.length) return;
    event.preventDefault();
    clearDrag();
    void sendBatch([...event.dataTransfer.files]);
  });
}

initQueue();

const initializedTikTokDrafts = new WeakSet();
function initTikTokDrafts() {
  for (const form of document.querySelectorAll('[data-post-draft="tiktok"]')) {
    if (initializedTikTokDrafts.has(form)) continue;
    initializedTikTokDrafts.add(form);
    const panel = form.closest("[data-platform-panel]");
    const disclosure = form.elements.namedItem("discloseCommercial");
    const organic = form.elements.namedItem("brandOrganic");
    const branded = form.elements.namedItem("brandContent");
    const privacy = form.elements.namedItem("privacy");
    const buttons = [
      ...panel.querySelectorAll(
        'button[value="schedule_preview"], button[value="publish_preview"]',
      ),
    ];
    const blocked = buttons.map((button) => button.disabled);
    const unsaved = panel.querySelector("[data-tiktok-unsaved]");
    const shared = document.querySelector(
      "#shared-draft form:not([data-template-apply])",
    );
    const forms = [form, shared].filter(Boolean);
    const value = (input) =>
      ["checkbox", "radio"].includes(input.type) ? input.checked : input.value;
    const loaded = forms.flatMap((draft) =>
      [
        ...draft.querySelectorAll(
          'input:not([type="hidden"]), select, textarea',
        ),
      ].map((input) => [input, value(input)]),
    );
    function updateCommercial() {
      form.querySelector("[data-commercial-choices]").hidden =
        !disclosure.checked;
      branded.disabled = privacy.value === "SELF_ONLY";
      const privateOption = privacy.querySelector(
        'option[data-creator-privacy][value="SELF_ONLY"]',
      );
      if (privateOption) {
        privateOption.disabled = branded.checked;
        privateOption.title = branded.checked
          ? "Branded content visibility cannot be set to private."
          : "";
      }
      form.querySelector("[data-private-brand-reason]").hidden =
        privacy.value !== "SELF_ONLY" && !branded.checked;
      const missing =
        disclosure.checked && !organic.checked && !branded.checked;
      form.querySelector("[data-disclosure-label]").textContent = missing
        ? "You need to indicate if your content promotes yourself, a third party, or both."
        : branded.checked
          ? "Your video will be labeled as 'Paid partnership'"
          : organic.checked
            ? "Your video will be labeled as 'Promotional content'"
            : "";
      const dirty = loaded.some(
        ([input, original]) => value(input) !== original,
      );
      unsaved.hidden = !dirty;
      buttons.forEach((button, index) => {
        button.disabled =
          blocked[index] ||
          dirty ||
          missing ||
          (branded.checked && privacy.value === "SELF_ONLY");
        button.title = missing
          ? "You need to indicate if your content promotes yourself, a third party, or both."
          : "";
      });
    }
    for (const input of [disclosure, organic, branded, privacy])
      input.addEventListener("change", () => {
        if (!disclosure.checked) {
          organic.checked = false;
          branded.checked = false;
        }
        updateCommercial();
      });
    for (const draft of forms) {
      draft.addEventListener("input", updateCommercial);
      draft.addEventListener("change", updateCommercial);
      draft.addEventListener("reset", () => setTimeout(updateCommercial, 0));
    }
    updateCommercial();
  }
}
initTikTokDrafts();
document.addEventListener("htmx:afterSettle", initTikTokDrafts);
