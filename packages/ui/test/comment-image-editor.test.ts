// @vitest-environment happy-dom

import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h } from "vue";

import { CommentComposer } from "../src/index.ts";
import { CommentImageEditor } from "../src/internal/comment-image-editor.ts";

const sink = new Proxy(function () {}, { get: () => sink, apply: () => sink, set: () => true }) as never;
let canvasType = "image/png";
let context: unknown = sink;

const ButtonStub = defineComponent({
  inheritAttrs: false,
  setup(_props, { attrs, slots }) {
    return () => {
      const { "data-slot": slot, ...rest } = attrs;
      return h("button", { ...rest, "data-part": slot, type: "button" }, slots.default?.());
    };
  },
});
const ModalStub = defineComponent({
  inheritAttrs: false,
  props: { open: Boolean },
  setup: (props, { slots }) => () => (props.open ? slots.content?.() : null),
});
const global = { stubs: { ViteHubButton: ButtonStub, ViteHubIcon: defineComponent({ setup: () => () => h("span") }), ViteHubModal: ModalStub } };
const shot = new File(["png"], "shot.png", { type: "image/png" });
const mounted: VueWrapper[] = [];

beforeEach(() => {
  context = sink;
  canvasType = "image/png";
  vi.stubGlobal("Path2D", class { addPath() {} });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => context as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done, type) => done(new Blob(["inked"], { type: type ?? canvasType })));
  vi.spyOn(SVGElement.prototype, "getBoundingClientRect").mockReturnValue({ height: 800, left: 0, top: 0, width: 1280 } as DOMRect);
  Object.defineProperty(Element.prototype, "setPointerCapture", { configurable: true, value: () => undefined });
  Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", { configurable: true, get: () => 1280 });
  Object.defineProperty(HTMLImageElement.prototype, "naturalHeight", { configurable: true, get: () => 800 });
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test/1");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
});

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function editor(props: Record<string, unknown> = {}) {
  const wrapper = mount(CommentImageEditor, { attachTo: document.body, global, props: { image: { file: shot, url: "blob:test/1" }, open: true, ...props } });
  mounted.push(wrapper);
  return wrapper;
}

async function draw(root: ParentNode) {
  const layer = root.querySelector("[data-slot=comment-image-editor-ink]")!;
  const at = (type: string, x: number, y: number) => layer.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y, pointerId: 1 }));
  at("pointerdown", 100, 100);
  at("pointermove", 400, 300);
  at("pointerup", 400, 300);
  await flushPromises();
}

function composer(props: Record<string, unknown> = {}) {
  const wrapper = mount(CommentComposer, { attachTo: document.body, global, props: { autofocus: false, editImages: true, files: [shot], modelValue: "Looks off", ...props } });
  mounted.push(wrapper);
  return wrapper;
}

describe("CommentImageEditor", () => {
  it("puts the picture and the drawing pill on the left and the comment on the right, in the pill's order", async () => {
    const wrapper = editor({ modelValue: "Hi" });
    await flushPromises();
    expect(wrapper.find("[data-slot=comment-image-editor-stage] [data-slot=comment-image-editor-frame]").exists()).toBe(true);
    const pill = wrapper.get("[data-slot=comment-image-editor-pill]");
    expect(pill.attributes("role")).toBe("toolbar");
    expect(pill.findAll("[data-tip]").map((button) => button.attributes("aria-label"))).toEqual(["Marker", "Pen", "Arrow", "Text"]);
    expect(pill.findAll("[data-color]").map((button) => button.attributes("data-color"))).toEqual(["pink", "amber", "blue", "green"]);
    expect(pill.findAll("[data-size]")).toHaveLength(4);
    const labels = pill.findAll("button").map((button) => button.attributes("aria-label") ?? button.text());
    expect(labels.slice(-3)).toEqual(["Undo", "Cancel", "Done"]);
    expect(wrapper.get("textarea").element.value).toBe("Hi");
    expect(wrapper.get("[data-part=comment-image-editor-send]").text()).toBe("Send");
  });

  it("keeps the tool, size and colour you pick", async () => {
    const wrapper = editor();
    await wrapper.get("[data-tip=arrow]").trigger("click");
    await wrapper.get("[data-color=blue]").trigger("click");
    await wrapper.get("button[data-size='3']").trigger("click");
    await draw(wrapper.element);
    const stroke = wrapper.get("[data-slot=comment-image-editor-ink] path");
    expect(stroke.attributes("stroke")).toBe("#2563eb");
    expect(stroke.attributes("stroke-width")).toBe("8");
    await wrapper.get("button[data-tip=arrow]").trigger("click");
    expect(wrapper.get("button[data-tip=arrow]").attributes("aria-pressed")).toBe("true");
    expect(wrapper.get("button[data-size='3']").attributes("aria-pressed")).toBe("true");
    await wrapper.get("[data-slot=comment-image-editor]").trigger("keydown", { key: "t" });
    expect(wrapper.get("button[data-tip=text]").attributes("aria-pressed")).toBe("true");
  });

  it("closes with Escape, the close button and Done, handing back the drawing as a file of the same name", async () => {
    const wrapper = editor();
    await draw(wrapper.element);
    await wrapper.get("[data-slot=comment-image-editor]").trigger("keydown", { key: "Escape" });
    await vi.waitFor(() => expect(wrapper.emitted("close")).toHaveLength(1));
    await wrapper.get("[data-part=comment-image-editor-close]").trigger("click");
    await wrapper.get("[data-slot=comment-image-editor-done]").trigger("click");
    await vi.waitFor(() => expect(wrapper.emitted("close")).toHaveLength(3));
    const [file] = wrapper.emitted<[File]>("close")![0]!;
    expect(file).toBeInstanceOf(File);
    expect(file.name).toBe("shot.png");
    expect(wrapper.emitted("cancel")).toBeUndefined();
  });

  it("gives the file no new file when nothing was drawn, and a PNG name when the type changes", async () => {
    const wrapper = editor();
    await wrapper.get("[data-slot=comment-image-editor-done]").trigger("click");
    await vi.waitFor(() => expect(wrapper.emitted("close")).toEqual([[undefined]]));
    const gif = editor({ image: { file: new File(["g"], "move.gif", { type: "image/gif" }), url: "blob:test/2" } });
    await draw(gif.element);
    await gif.get("[data-slot=comment-image-editor-done]").trigger("click");
    await vi.waitFor(() => expect(gif.emitted("close")).toHaveLength(1));
    expect(gif.emitted<[File]>("close")![0]![0].name).toBe("move.png");
  });

  it("sends with the textarea's Enter and the Send button, but not with Shift+Enter or without text", async () => {
    const wrapper = editor({ modelValue: "Hi" });
    await wrapper.get("textarea").trigger("keydown", { key: "Enter", shiftKey: true });
    expect(wrapper.emitted("send")).toBeUndefined();
    await wrapper.get("textarea").trigger("keydown", { key: "Enter" });
    await vi.waitFor(() => expect(wrapper.emitted("send")).toHaveLength(1));
    await wrapper.get("[data-part=comment-image-editor-send]").trigger("click");
    await vi.waitFor(() => expect(wrapper.emitted("send")).toHaveLength(2));
    await wrapper.setProps({ canSend: false });
    await flushPromises();
    expect(wrapper.get("[data-part=comment-image-editor-send]").attributes("disabled")).toBeDefined();
  });

  it("shares the text with the composer and stays open when the drawing cannot be saved", async () => {
    context = null;
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const wrapper = editor();
    await draw(wrapper.element);
    await wrapper.get("textarea").setValue("Typed");
    expect(wrapper.emitted("update:modelValue")).toEqual([["Typed"]]);
    await wrapper.get("[data-slot=comment-image-editor-done]").trigger("click");
    await vi.waitFor(() => expect(wrapper.get("[role=alert]").text()).toContain("Couldn't save the drawing"));
    expect(wrapper.emitted("close")).toBeUndefined();
  });

  it("keeps the original when the comment box doesn't take the type of the drawing", async () => {
    const original = new File(["g"], "move.gif", { type: "image/gif" });
    const wrapper = composer({ accept: "image/gif", files: [original] });
    await wrapper.get("[data-slot=comment-image-stack-card] > button").trigger("click");
    await draw(wrapper.element);
    await wrapper.get("[data-slot=comment-image-editor-done]").trigger("click");
    await vi.waitFor(() => expect(wrapper.get("[role=alert]").text()).toContain("doesn't take the picture"));
    await wrapper.get("[data-slot=comment-image-editor-cancel]").trigger("click");
    expect(wrapper.find("[data-slot=comment-image-editor]").exists()).toBe(false);
    expect(wrapper.emitted("update:files")).toBeUndefined();
  });

  it("cancels, removes and undoes", async () => {
    const wrapper = editor();
    await wrapper.get("[data-slot=comment-image-editor-cancel]").trigger("click");
    await wrapper.get("[data-part=comment-image-editor-remove]").trigger("click");
    expect(wrapper.emitted("cancel")).toHaveLength(1);
    expect(wrapper.emitted("remove")).toHaveLength(1);
    expect(wrapper.get("[aria-label=Undo]").attributes("disabled")).toBeDefined();
    await draw(wrapper.element);
    expect(wrapper.get("[aria-label=Undo]").attributes("disabled")).toBeUndefined();
    await wrapper.get("[aria-label=Undo]").trigger("click");
    expect(wrapper.get("[aria-label=Undo]").attributes("disabled")).toBeDefined();
    expect(wrapper.find("[data-slot=comment-image-editor-ink] path").exists()).toBe(false);
  });
});

describe("CommentImageEditor while drawing and saving", () => {
  it("undoes label changes in order and restores a deleted last label", async () => {
    context = { measureText: () => ({ width: 60 }) };
    const wrapper = editor();
    const undo = wrapper.get('[aria-label="Undo"]');
    const label = async (value: string) => {
      await wrapper.get("[data-tip=text]").trigger("click");
      await draw(wrapper.element);
      const input = wrapper.get("input");
      await input.setValue(value);
      await input.trigger("keydown", { key: "Enter" });
    };
    await label("First");
    await wrapper.get("[data-tip=arrow]").trigger("click");
    await draw(wrapper.element);
    await label("Second");
    expect(wrapper.get("svg text").text()).toBe("Second");
    await undo.trigger("click");
    expect(wrapper.get("svg text").text()).toBe("First");
    expect(wrapper.find("path.arrow").exists()).toBe(true);
    await undo.trigger("click");
    expect(wrapper.find("path.arrow").exists()).toBe(false);
    await label("");
    expect(wrapper.find("svg text").exists()).toBe(false);
    expect(undo.attributes("disabled")).toBeUndefined();
    await undo.trigger("click");
    expect(wrapper.get("svg text").text()).toBe("First");
    await undo.trigger("click");
    expect(undo.attributes("disabled")).toBeDefined();
  });

  it("ignores a second finger during a stroke", async () => {
    const wrapper = editor();
    const layer = wrapper.get("[data-slot=comment-image-editor-ink]").element;
    const at = (type: string, pointerId: number, x: number) => layer.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, clientX: x, clientY: 100, pointerId }));
    at("pointerdown", 1, 100);
    at("pointerdown", 2, 600);
    at("pointermove", 1, 300);
    at("pointerup", 2, 600);
    at("pointerup", 1, 300);
    await flushPromises();
    expect(wrapper.findAll("[data-slot=comment-image-editor-ink] path")).toHaveLength(1);
    await wrapper.get("[aria-label=Undo]").trigger("click");
    expect(wrapper.find("[data-slot=comment-image-editor-ink] path").exists()).toBe(false);
  });

  it("saves the visible stroke when Escape comes before pointerup", async () => {
    const wrapper = editor();
    const layer = wrapper.get("[data-slot=comment-image-editor-ink]");
    for (const [type, x] of [["pointerdown", 100], ["pointermove", 300]] as const) {
      layer.element.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, clientX: x, clientY: 100, pointerId: 1 }));
    }
    await wrapper.get("[data-slot=comment-image-editor]").trigger("keydown", { key: "Escape" });
    await flushPromises();
    expect(wrapper.emitted("close")?.[0]?.[0]).toBeInstanceOf(File);
  });

  it("keeps the drawing when the composer becomes busy during encoding", async () => {
    let save: (() => void) | undefined;
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) => (save = () => done(new Blob(["inked"], { type: "image/png" }))));
    const wrapper = editor();
    await draw(wrapper.element);
    await wrapper.get("[data-slot=comment-image-editor-done]").trigger("click");
    await wrapper.setProps({ busy: true });
    save!();
    await flushPromises();
    expect(wrapper.emitted("close")).toBeUndefined();
    expect(wrapper.get("[role=alert]").text()).toContain("try again");
    expect(wrapper.find("[data-slot=comment-image-editor-ink] path").exists()).toBe(true);
  });

  it("blocks Cancel, Remove and Undo until the drawing is saved", async () => {
    let save: (() => void) | undefined;
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) => (save = () => done(new Blob(["inked"], { type: "image/png" }))));
    const wrapper = editor({ modelValue: "Hi" });
    await draw(wrapper.element);
    await wrapper.get("[data-part=comment-image-editor-send]").trigger("click");
    const buttons = ["[data-slot=comment-image-editor-cancel]", "[data-part=comment-image-editor-remove]", "[aria-label=Undo]"];
    for (const button of buttons) expect(wrapper.get(button).attributes("disabled")).toBeDefined();
    expect(wrapper.get("textarea").element.readOnly).toBe(true);
    save!();
    await vi.waitFor(() => expect(wrapper.emitted("send")).toHaveLength(1));
    for (const button of buttons) expect(wrapper.get(button).attributes("disabled")).toBeUndefined();
    expect(wrapper.get("textarea").element.readOnly).toBe(false);
  });

  it("leaves Escape to the input method and keeps the stroke on a redo shortcut", async () => {
    const wrapper = editor();
    await draw(wrapper.element);
    const root = wrapper.get("[data-slot=comment-image-editor]");
    await root.trigger("keydown", { isComposing: true, key: "Escape" });
    await root.trigger("keydown", { ctrlKey: true, key: "Z", shiftKey: true });
    await flushPromises();
    expect(wrapper.emitted("close")).toBeUndefined();
    expect(wrapper.findAll("[data-slot=comment-image-editor-ink] path")).toHaveLength(1);
    await root.trigger("keydown", { ctrlKey: true, key: "z" });
    expect(wrapper.find("[data-slot=comment-image-editor-ink] path").exists()).toBe(false);
  });

  it("saves a large photo within the canvas limit of iOS", async () => {
    Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", { configurable: true, get: () => 8000 });
    Object.defineProperty(HTMLImageElement.prototype, "naturalHeight", { configurable: true, get: () => 6000 });
    let pixels = 0;
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, done) {
      pixels = this.width * this.height;
      done(new Blob(["inked"], { type: "image/png" }));
    });
    const wrapper = editor();
    await draw(wrapper.element);
    await wrapper.get("[data-slot=comment-image-editor-done]").trigger("click");
    await vi.waitFor(() => expect(wrapper.emitted("close")).toHaveLength(1));
    expect(pixels).toBeGreaterThan(16_000_000);
    expect(pixels).toBeLessThanOrEqual(4096 * 4096);
  });
});

describe("composer with the picture editor", () => {
  const thumbnail = (wrapper: VueWrapper) => wrapper.get("[aria-label='Edit shot.png']");

  it("opens the overlay from a click on the picture, which has no Remove button", async () => {
    const wrapper = composer();
    await flushPromises();
    expect(wrapper.find("[aria-label='Remove shot.png']").exists()).toBe(false);
    expect(document.querySelector("[data-slot=comment-image-editor]")).toBeNull();
    await thumbnail(wrapper).trigger("click");
    expect(document.querySelector("[data-slot=comment-image-editor]")).not.toBeNull();
  });

  it("keeps the text on close and puts the drawing in the files", async () => {
    const wrapper = composer();
    await flushPromises();
    await thumbnail(wrapper).trigger("click");
    await draw(document.body);
    const field = document.querySelector("textarea[placeholder]:not([data-slot])") as HTMLTextAreaElement;
    field.value = "Changed";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    expect(wrapper.emitted("update:modelValue")?.at(-1)).toEqual(["Changed"]);
    document.querySelector("[data-slot=comment-image-editor]")!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }));
    await vi.waitFor(() => expect(document.querySelector("[data-slot=comment-image-editor]")).toBeNull());
    const [files] = wrapper.emitted<[File[]]>("update:files")!.at(-1)!;
    expect(files).toHaveLength(1);
    expect(files[0]).not.toBe(shot);
    expect(files[0]!.name).toBe("shot.png");
  });

  it("drops the drawing on Cancel and removes the picture from inside the overlay", async () => {
    const wrapper = composer();
    await flushPromises();
    await thumbnail(wrapper).trigger("click");
    await draw(document.body);
    document.querySelector<HTMLElement>("[data-slot=comment-image-editor-cancel]")!.click();
    await vi.waitFor(() => expect(document.querySelector("[data-slot=comment-image-editor]")).toBeNull());
    expect(wrapper.emitted("update:files")).toBeUndefined();
    await thumbnail(wrapper).trigger("click");
    document.querySelector<HTMLElement>("[data-part=comment-image-editor-remove]")!.click();
    await vi.waitFor(() => expect(wrapper.emitted("update:files")?.at(-1)).toEqual([[]]));
  });

  it("keeps the composer's own Escape and mention menu out of the overlay", async () => {
    const wrapper = composer({ people: [{ id: "ada", name: "Ada" }] });
    await flushPromises();
    await thumbnail(wrapper).trigger("click");
    await draw(document.body);
    await wrapper.get("[data-slot=comment-image-editor-field] textarea").setValue("@A");
    await flushPromises();
    expect(wrapper.find("[data-slot=comment-composer-mentions]").exists()).toBe(false);
    await wrapper.get("[data-tip=pen]").trigger("keydown", { key: "Escape" });
    await vi.waitFor(() => expect(document.querySelector("[data-slot=comment-image-editor]")).toBeNull());
    expect(wrapper.get("[data-slot=comment-composer-status]").text()).toBe("");
    expect(wrapper.emitted("cancel")).toBeUndefined();
    expect(wrapper.emitted("update:files")).toHaveLength(1);
  });

  it("puts the drawing on the clicked copy of a picture that is attached twice", async () => {
    const wrapper = composer({ files: [shot, shot] });
    await flushPromises();
    await wrapper.findAll("[aria-label='Edit shot.png']").at(-1)!.trigger("click");
    await draw(document.body);
    document.querySelector<HTMLElement>("[data-slot=comment-image-editor-done]")!.click();
    await vi.waitFor(() => expect(wrapper.emitted("update:files")).toHaveLength(1));
    const [files] = wrapper.emitted<[File[]]>("update:files")![0]!;
    expect(files).toHaveLength(2);
    expect(files.filter((file) => file === shot)).toHaveLength(1);
  });

  it("ignores a pending send after switching drafts", async () => {
    let save: (() => void) | undefined;
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) => (save = () => done(new Blob(["inked"], { type: "image/png" }))));
    const wrapper = composer();
    await flushPromises();
    await thumbnail(wrapper).trigger("click");
    await draw(document.body);
    await wrapper.get("[data-part=comment-image-editor-send]").trigger("click");
    await wrapper.setProps({ files: [], modelValue: "New draft" });
    await wrapper.setProps({ files: [shot] });
    expect(wrapper.find("[data-slot=comment-image-editor]").exists()).toBe(false);
    await thumbnail(wrapper).trigger("click");
    save!();
    await flushPromises();
    expect(wrapper.emitted("submit")).toBeUndefined();
    expect(wrapper.emitted("update:files")).toBeUndefined();
    expect(wrapper.find("[data-slot=comment-image-editor]").exists()).toBe(true);
  });

  it("ends the editing session when editing is disabled", async () => {
    const wrapper = composer();
    await flushPromises();
    await thumbnail(wrapper).trigger("click");
    await wrapper.setProps({ editImages: false });
    await wrapper.setProps({ editImages: true });
    expect(wrapper.find("[data-slot=comment-image-editor]").exists()).toBe(false);
  });

  it("sends the drawing before the parent updates the files prop", async () => {
    const wrapper = composer();
    await flushPromises();
    await thumbnail(wrapper).trigger("click");
    await draw(document.body);
    document.querySelector<HTMLElement>("[data-part=comment-image-editor-send]")!.click();
    await vi.waitFor(() => expect(wrapper.emitted("submit")).toHaveLength(1));
    const sent = wrapper.emitted<[{ body: string; files: File[] }]>("submit")![0]![0];
    expect(sent.body).toBe("Looks off");
    expect(sent.files).toHaveLength(1);
    expect(sent.files[0]).not.toBe(shot);
    expect(sent.files[0]).toBe(wrapper.emitted<[File[]]>("update:files")![0]![0][0]);
  });

  it("keeps the old behaviour with edit-images off or a preview-image viewer", async () => {
    const off = composer({ editImages: false });
    await flushPromises();
    expect(off.find("[aria-label='Edit shot.png']").exists()).toBe(false);
    expect(off.find("[aria-label='Remove shot.png']").exists()).toBe(true);
    const preview = composer({ previewImage: vi.fn() });
    await flushPromises();
    expect(preview.find("[aria-label='Edit shot.png']").exists()).toBe(false);
  });
});
