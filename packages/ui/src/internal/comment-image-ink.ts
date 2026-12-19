/*
 * Drawing on a picture of a comment box. The ink is the renderer of `@vite-hub/comments/anchor`, the one that Drop's
 * page tools use, so a marker, a pen, an arrow and a label look the same here. The drawing space is 1280 units wide at
 * any size, as a screenshot of a browser window is, so a stroke has the same weight on the screen and in the saved
 * picture. This module draws and saves a picture as a Blob. It stores and sends nothing.
 */
import { createCommentInk, markerColors, markerTips, type MarkerColor, type MarkerStroke, type MarkerTip } from "@vite-hub/comments/anchor";
import { computed, defineComponent, h, onBeforeUnmount, type PropType, ref, watch } from "vue";
import { uiErrorDiagnostics } from "../error-diagnostics.ts";

const ink = createCommentInk();
const space = 1280;
type Point = [number, number];
type Inked = MarkerStroke & { element: SVGElement };

/** The tools, in the order of the page pill. */
// SAFETY: markerTips is keyed by MarkerTip, so its keys are exactly the tip names.
export const inkTips = Object.keys(markerTips) as MarkerTip[];
/** The widths of each tool, from the thinnest to the widest. Each tool starts on its second width. */
export const inkSizes: Record<MarkerTip, readonly number[]> = { marker: [8, 14, 22, 32], pen: [2, 3, 5, 8], arrow: [2, 3, 5, 8], text: [16, 20, 28, 36] };
/** The diameters, in pixels, of the width buttons. */
export const inkDots = [5, 8, 11, 15] as const;

/** What the parent calls on the `ref` of `CommentImageInk`. */
export interface CommentImageInkHandle {
  /** The picture with the ink on it, or `undefined` without ink. It rejects when the browser cannot draw it. */
  bake: (type: string) => Promise<Blob | undefined>;
  /** Puts down the label being typed. */
  commit: () => void;
  undo: () => void;
}

const unit = (value: number) => `${((value / space) * 100).toFixed(3)}cqw`;

/**
 * A picture with a layer of ink over it. `tip`, `color` and `size` say what the next stroke is. `change` gives the
 * number of strokes after each stroke and each undo.
 */
export const CommentImageInk = defineComponent({
  name: "CommentImageInk",
  props: {
    src: { required: true, type: String },
    name: { default: "", type: String },
    // SAFETY: Vue checks that tip and color are strings; the editor only passes names from markerTips and markerColors.
    tip: { required: true, type: String as PropType<MarkerTip> },
    // SAFETY: as above, the editor only passes a MarkerColor.
    color: { required: true, type: String as PropType<MarkerColor> },
    size: { required: true, type: Number },
  },
  emits: { change: (_strokes: number) => true },
  setup(props, { emit, expose }) {
    const frame = ref<HTMLElement>();
    const picture = ref<HTMLImageElement>();
    const layer = ref<SVGSVGElement>();
    const natural = ref({ width: 16, height: 10 });
    const strokes: Inked[] = [];
    let current: Inked | undefined;
    let press: { at: Point; label?: Inked } | undefined;
    let editor: { input: HTMLInputElement; stroke: MarkerStroke; label?: Inked } | undefined;
    const inkColor = () => markerColors[props.color];
    const changed = () => emit("change", strokes.length);

    function point(event: PointerEvent): Point {
      const rect = layer.value!.getBoundingClientRect();
      const x = ((event.clientX - rect.left) * space) / rect.width;
      const y = ((event.clientY - rect.top) * space) / rect.width;
      return [Math.min(space, Math.max(0, x)), Math.min((space * natural.value.height) / natural.value.width, Math.max(0, y))];
    }

    function fitLabel() {
      if (!editor) return;
      const { input, stroke } = editor;
      const box = ink.labelBox({ ...stroke, text: input.value || " " });
      const set = (name: string, value: string) => input.style.setProperty(name, value);
      set("left", unit(box.left));
      set("top", unit(box.top));
      set("width", unit(box.width + 2));
      set("height", unit(box.height));
      set("padding", `0 ${unit(box.padding)}`);
      set("border-radius", unit(box.radius));
      set("font-size", unit(stroke.width ?? props.size));
      set("background", stroke.color);
      set("color", ink.labelInk(stroke.color));
    }

    function commitLabel() {
      if (!editor) return;
      const { input, stroke, label } = editor;
      editor = undefined;
      const text = input.value.trim();
      input.remove();
      if (!label) {
        if (!text) return;
        const put = { ...stroke, text };
        strokes.push({ ...put, element: ink.drawStroke(put, layer.value!) });
      } else if (!text) strokes.splice(strokes.indexOf(label), 1)[0]?.element.remove();
      else {
        label.text = text;
        label.color = stroke.color;
        label.width = stroke.width;
        // SAFETY: drawStroke draws a text stroke as an SVG group, and only text strokes reach this line.
        ink.paintLabel(label.element as SVGGElement, label);
        label.element.removeAttribute("visibility");
      }
      changed();
    }

    function editLabel(stroke: MarkerStroke, label?: Inked) {
      const input = document.createElement("input");
      input.type = "text";
      input.maxLength = 200;
      input.spellcheck = false;
      input.value = stroke.text ?? "";
      input.setAttribute("aria-label", "Text on the picture");
      input.setAttribute("data-slot", "comment-image-editor-label");
      input.setAttribute("enterkeyhint", "done");
      editor = { input, stroke: { ...stroke }, label };
      fitLabel();
      label?.element.setAttribute("visibility", "hidden");
      input.addEventListener("input", fitLabel);
      input.addEventListener("blur", commitLabel);
      input.addEventListener("keydown", (event) => {
        event.stopPropagation();
        if (event.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
        event.preventDefault();
        commitLabel();
      });
      frame.value!.append(input);
      input.focus({ preventScroll: true });
      if (label) input.select();
    }

    const labelAt = ([x, y]: Point) => strokes.findLast((stroke) => {
      if (ink.tipOf(stroke) !== "text") return false;
      const box = ink.labelBox(stroke);
      return x >= box.left && x <= box.left + box.width && y >= box.top && y <= box.top + box.height;
    });

    function down(event: PointerEvent) {
      if (event.button !== 0) return;
      event.preventDefault();
      if (editor) return commitLabel();
      const at = point(event);
      layer.value!.setPointerCapture(event.pointerId);
      if (props.tip === "text") {
        press = { at, label: labelAt(at) };
        return;
      }
      const stroke = { tip: props.tip, color: inkColor(), width: props.size, points: [at] };
      current = { ...stroke, element: ink.drawStroke(stroke, layer.value!) };
    }

    function move(event: PointerEvent) {
      if (!current) return;
      ink.extendStroke(current, point(event), event.shiftKey);
      current.element.setAttribute("d", ink.strokePath(current));
    }

    function up(event: PointerEvent) {
      if (press) {
        const { at, label } = press;
        press = undefined;
        if (event.type === "pointercancel") return;
        if (label) editLabel(label, label);
        else editLabel({ tip: "text", color: inkColor(), width: props.size, points: [[at[0] - Math.round(props.size * 0.45), at[1]]], text: "" });
        return;
      }
      const stroke = current;
      current = undefined;
      if (!stroke) return;
      if (event.type === "pointercancel" || ink.shortArrow(stroke)) return stroke.element.remove();
      strokes.push(stroke);
      changed();
    }

    watch([() => props.color, () => props.size], () => {
      if (!editor) return;
      editor.stroke.color = inkColor();
      editor.stroke.width = props.size;
      fitLabel();
    });
    onBeforeUnmount(() => editor?.input.removeEventListener("blur", commitLabel));

    async function bake(type: string): Promise<Blob | undefined> {
      commitLabel();
      const image = picture.value;
      if (!image || strokes.length === 0) return undefined;
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d");
      if (!context) throw uiErrorDiagnostics.UI_IMAGE_DRAWING_UNAVAILABLE();
      context.drawImage(image, 0, 0);
      const scale = canvas.width / space;
      context.setTransform(scale, 0, 0, scale, 0, 0);
      ink.drawInk(context, strokes);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.92));
      if (!blob) throw uiErrorDiagnostics.UI_IMAGE_DRAWING_UNAVAILABLE();
      return blob;
    }

    expose({
      bake,
      commit: commitLabel,
      undo() {
        commitLabel();
        strokes.pop()?.element.remove();
        changed();
      },
    } satisfies CommentImageInkHandle);

    const height = computed(() => (space * natural.value.height) / natural.value.width);
    return () => h("div", { "data-slot": "comment-image-editor-frame", ref: frame, style: { "--vh-ratio": natural.value.width / natural.value.height } }, [
      h("img", {
        alt: props.name,
        draggable: false,
        onLoad: () => {
          const image = picture.value;
          if (image?.naturalWidth) natural.value = { width: image.naturalWidth, height: image.naturalHeight };
        },
        ref: picture,
        src: props.src,
      }),
      h("svg", {
        "aria-hidden": "true",
        "data-slot": "comment-image-editor-ink",
        onPointercancel: up,
        onPointerdown: down,
        onPointermove: move,
        onPointerup: up,
        ref: layer,
        style: { cursor: ink.tipCursor(props.tip, inkColor(), props.size) },
        viewBox: `0 0 ${space} ${height.value}`,
      }),
    ]);
  },
});
