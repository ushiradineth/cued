import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

class Control extends EventTarget {
  checked = false;
  disabled = false;
  hidden = true;
  textContent = "";
  title = "";
  readonly option?: Control;
  constructor(
    public name = "",
    public type = "text",
    public value = "",
  ) {
    super();
    if (type === "select-one") this.option = new Control();
  }
  querySelector() {
    return this.option ?? null;
  }
}
class Draft extends EventTarget {
  controls: Control[];
  readonly choices = new Control();
  readonly reason = new Control();
  readonly label = new Control();
  readonly unsaved = new Control();
  readonly buttons = [new Control(), new Control()];
  constructor(blocked = false) {
    super();
    this.buttons.forEach((button) => (button.disabled = blocked));
    this.controls = [
      new Control("privacy", "select-one", "PUBLIC_TO_EVERYONE"),
      ...[
        "discloseCommercial",
        "brandOrganic",
        "brandContent",
        "consent",
        "comments",
        "duet",
        "stitch",
      ].map((name) => new Control(name, "checkbox")),
      new Control("caption", "textarea", "Caption"),
      new Control("captionSource", "select-one", "override"),
      new Control("draftVersion", "hidden", "1"),
    ];
  }
  readonly elements = {
    namedItem: (name: string) =>
      this.controls.find((input) => input.name === name)!,
  };
  closest() {
    return this;
  }
  querySelector(selector: string) {
    if (selector === "[data-tiktok-unsaved]") return this.unsaved;
    if (selector === "[data-commercial-choices]") return this.choices;
    if (selector === "[data-private-brand-reason]") return this.reason;
    if (selector === "[data-disclosure-label]") return this.label;
    return null;
  }
  querySelectorAll(selector: string) {
    return selector.startsWith("button")
      ? this.buttons
      : this.controls.filter((input) => input.type !== "hidden");
  }
}
class Document extends EventTarget {
  forms = [new Draft()];
  shared = new Draft();
  constructor() {
    super();
    this.shared.controls = [
      new Control("sharedCaption", "textarea", "Caption"),
      new Control("sharedHashtags", "textarea", "#tag"),
      new Control("platform", "hidden", "tiktok"),
    ];
  }
  querySelector(selector: string) {
    return selector.startsWith("#shared-draft form") ? this.shared : null;
  }
  querySelectorAll(selector: string) {
    return selector === '[data-post-draft="tiktok"]' ? this.forms : [];
  }
}
const script = readFileSync(
  new URL("../src/web/static/app.js", import.meta.url),
  "utf8",
);
function fixture(blocked = false, commercial = false, consented = false) {
  const document = new Document();
  document.forms = [new Draft(blocked)];
  document.forms[0].elements.namedItem("consent").checked = consented;
  if (commercial)
    for (const name of ["discloseCommercial", "brandOrganic"])
      document.forms[0].elements.namedItem(name).checked = true;
  runInNewContext(script, { document, setTimeout });
  const form = document.forms[0];
  const change = (name: string, value: string | boolean, target = form) => {
    const input = target.elements.namedItem(name);
    if (typeof value === "boolean") input.checked = value;
    else input.value = value;
    input.dispatchEvent(new Event("change"));
    target.dispatchEvent(new Event("input"));
    target.dispatchEvent(new Event("change"));
  };
  return { document, form, change };
}

test("TikTok dirty fields and shared text block both actions and restoring loaded values unblocks them", () => {
  const { document, form, change } = fixture(false, false, true);
  const enabled = () => form.buttons.every((button) => !button.disabled);
  expect(enabled()).toBe(true);
  for (const name of [
    "discloseCommercial",
    "comments",
    "duet",
    "stitch",
    "consent",
    "privacy",
    "caption",
    "captionSource",
  ]) {
    const input = form.elements.namedItem(name);
    const before = input.type === "checkbox" ? input.checked : input.value;
    change(name, typeof before === "boolean" ? !before : "Changed");
    expect(enabled()).toBe(false);
    expect(form.unsaved.hidden).toBe(false);
    change(name, before);
    expect(enabled()).toBe(true);
    expect(form.unsaved.hidden).toBe(true);
  }
  for (const name of ["sharedCaption", "sharedHashtags"]) {
    const before = document.shared.elements.namedItem(name).value;
    change(name, "Shared edit", document.shared);
    expect(enabled()).toBe(false);
    change(name, before, document.shared);
    expect(enabled()).toBe(true);
  }
  change("draftVersion", "2");
  change("platform", "youtube", document.shared);
  expect(enabled()).toBe(true);
  const commercial = fixture(false, true);
  for (const name of ["brandOrganic", "brandContent"]) {
    const original = commercial.form.elements.namedItem(name).checked;
    commercial.change(name, !original);
    expect(commercial.form.buttons.every((button) => button.disabled)).toBe(
      true,
    );
    commercial.change(name, original);
    expect(commercial.form.buttons.every((button) => !button.disabled)).toBe(
      true,
    );
  }
});

test("TikTok dirty-state updates preserve server and commercial restrictions and survive htmx events", () => {
  const { document, form, change } = fixture(true);
  change("caption", "Changed");
  change("caption", "Caption");
  expect(form.buttons.every((button) => button.disabled)).toBe(true);
  const open = fixture();
  open.change("discloseCommercial", true);
  expect(open.form.buttons.every((button) => button.disabled)).toBe(true);
  expect(open.form.label.textContent).toContain("You need to indicate");
  open.change("brandContent", true);
  expect(open.form.label.textContent).toContain("Paid partnership");
  open.change("caption", "Changed");
  open.document.dispatchEvent(new Event("htmx:afterSettle"));
  expect(open.form.unsaved.hidden).toBe(false);
  expect(open.form.buttons.every((button) => button.disabled)).toBe(true);
  const replacement = new Draft();
  open.document.forms = [replacement];
  open.document.dispatchEvent(new Event("htmx:afterSettle"));
  replacement.elements.namedItem("caption").value = "New edit";
  replacement.dispatchEvent(new Event("input"));
  expect(replacement.unsaved.hidden).toBe(false);
  expect(replacement.buttons.every((button) => button.disabled)).toBe(true);
  document.dispatchEvent(new Event("htmx:afterSettle"));
  expect(form.buttons.every((button) => button.disabled)).toBe(true);
});

test("TikTok form reset reevaluates dirty state after the browser restores defaults", async () => {
  const { form, change } = fixture();
  change("caption", "Changed");
  expect(form.unsaved.hidden).toBe(false);
  form.dispatchEvent(new Event("reset"));
  form.elements.namedItem("caption").value = "Caption";
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(form.unsaved.hidden).toBe(true);
  expect(form.buttons.every((button) => !button.disabled)).toBe(true);
});
