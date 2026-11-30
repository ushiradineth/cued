"use strict";

function queueBoxes(form) {
  return [...form.elements].filter(
    (input) => input instanceof HTMLInputElement && input.name === "id",
  );
}

function initQueue() {
  const queue = document.querySelector("#queue-results");
  if (!queue) return;
  const upload = queue.querySelector("[data-queue-upload]");
  upload.hidden = false;
  upload.setAttribute(
    "aria-expanded",
    String(!queue.querySelector("#queue-upload-panel").hidden),
  );
  document.querySelector("[data-queue-shortcuts]").hidden = false;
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

document.addEventListener("click", (event) => {
  const button = event.target.closest?.("[data-queue-upload]");
  if (!button) return;
  const panel = document.querySelector("#queue-upload-panel");
  panel.hidden = !panel.hidden;
  button.setAttribute("aria-expanded", String(!panel.hidden));
  if (!panel.hidden) panel.querySelector('input[type="file"]').focus();
});

document.addEventListener("submit", (event) => {
  const form = event.target;
  if (form.matches("#queue-actions") && !queueSelection(form))
    event.preventDefault();
  if (
    event.submitter?.matches("[data-confirm-publish]") &&
    !window.confirm("Publish the saved draft now?")
  )
    event.preventDefault();
});

document.addEventListener("keydown", (event) => {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  )
    return;
  const target = event.target;
  if (
    !(target instanceof Element) ||
    target.closest(
      "input, select, textarea, button, [contenteditable], video, summary",
    )
  )
    return;
  const queue = document.querySelector("#queue-results");
  if (
    !queue ||
    (!queue.contains(target) &&
      target !== document.body &&
      target.id !== "main")
  )
    return;
  const key = event.key;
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

document.addEventListener("htmx:afterSettle", (event) => {
  const element = event.detail?.elt;
  if (element?.id === "queue-results") {
    initQueue();
    element.querySelector("#queue-filter-select")?.focus();
  }
});
let draggedPost;
document.addEventListener("dragstart", (event) => {
  const item = event.target.closest?.("[data-calendar-id]");
  if (!item || !event.dataTransfer) return;
  draggedPost = item;
  event.dataTransfer.setData("text/plain", item.dataset.calendarId);
  event.dataTransfer.effectAllowed = "move";
});
document.addEventListener("dragend", () => {
  draggedPost = undefined;
});
document.addEventListener("dragover", (event) => {
  if (draggedPost && event.target.closest?.("[data-drop-date]"))
    event.preventDefault();
});
document.addEventListener("drop", (event) => {
  const day = event.target.closest?.("[data-drop-date]");
  if (!draggedPost || !day) return;
  event.preventDefault();
  const form = draggedPost.querySelector("form");
  form.elements.namedItem("when").value =
    `${day.dataset.dropDate}T${draggedPost.dataset.calendarTime}`;
  form.requestSubmit(form.querySelector('button[value="move"]'));
});

for (const button of document.querySelectorAll("[data-copy-caption]")) {
  button.hidden = false;
  button.addEventListener("click", () => {
    const textarea = button.form?.elements.namedItem("caption");
    const saved = document.querySelector("#saved-youtube-caption");
    if (textarea instanceof HTMLTextAreaElement && saved) {
      textarea.value = saved.textContent;
      textarea.focus();
    }
  });
}

const treatment = document.querySelector("[data-treatment]");
const strip = document.querySelector("[data-crop-strip]");
if (treatment && strip) {
  const crop = treatment.elements.namedItem("cropX");
  const preset = treatment.elements.namedItem("preset");
  const aspect = Number(strip.dataset.width) / Number(strip.dataset.height);
  const windows = strip.querySelectorAll(".crop-window");
  const redrawCrop = () => {
    const enabled = preset.value === "crop";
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
        preview.style.left = `${(1 - width) * crop.valueAsNumber * 100}%`;
        preview.style.top = `${(1 - height) * 50}%`;
      }
    }
  };
  treatment.addEventListener("input", redrawCrop);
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

const uploadForm = document.querySelector("#upload-form");
if (uploadForm) {
  const fileInput = uploadForm.elements.namedItem("file");
  const submit = uploadForm.querySelector('button[type="submit"]');
  const feedback = document.querySelector("#upload-feedback");
  const progress = document.querySelector("#upload-progress");
  const status = document.querySelector("#upload-status");
  const result = document.querySelector("#upload-result");
  let busy = false;
  uploadForm.hidden = false;
  async function sendBatch(files) {
    if (!files.length || busy) return;
    busy = true;
    document.querySelector("#queue-upload-panel").hidden = false;
    initQueue();
    submit.disabled = true;
    fileInput.disabled = true;
    feedback.hidden = false;
    result.hidden = true;
    progress.value = 0;
    status.classList.remove("form-error");
    const errors = [];
    let count = 0;
    for (const file of files) {
      status.textContent = `Checking ${file.name}…`;
      progress.value = 0;
      let lastPercent = -1;
      try {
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
        result.hidden = false;
      } catch (error) {
        errors.push(
          `${file.name}: ${error instanceof Error ? error.message : "Upload failed."}`,
        );
      }
    }
    status.classList.toggle("form-error", errors.length > 0);
    status.textContent = [
      `Uploaded ${count} of ${files.length}.`,
      ...errors,
    ].join(" ");
    uploadForm.reset();
    busy = false;
    submit.disabled = false;
    fileInput.disabled = false;
    if (count) document.querySelector("#queue-filter")?.requestSubmit();
  }
  uploadForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void sendBatch([...fileInput.files]);
  });
  document.addEventListener("dragover", (event) => {
    if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
  });
  document.addEventListener("drop", (event) => {
    if (!event.dataTransfer?.files.length) return;
    event.preventDefault();
    void sendBatch([...event.dataTransfer.files]);
  });
}

initQueue();
