import { DIFFS_TAG_NAME } from "@pierre/diffs";
import {
  defineComponent,
  type ExtractPublicPropTypes,
  h,
  onBeforeUnmount,
  shallowRef,
  type SlotsType,
  type VNode,
  toRaw,
  type VNodeRef,
  watchEffect,
} from "vue";
import {
  createPierreCodeView,
  createPierreDiff,
  createPierreFile,
  createPierreUnresolvedFile,
  type PierreView,
} from "./pierre-code-view-core.ts";
import { pierrePropTypes } from "./pierre-props.ts";

const selectedLinesProp = {
  default: undefined,
  type: pierrePropTypes.selectedLines,
};

const scrollToSelectedLinesProp = { default: false, type: Boolean };

function trackShallow<T>(value: T): T {
  const objectValue = Object(value);
  if (!Object.is(objectValue, value)) return toRaw(value);
  for (const key of Reflect.ownKeys(objectValue)) Reflect.get(objectValue, key);
  return toRaw(value);
}

function trackArrayItems<T extends readonly unknown[] | undefined>(values: T): T {
  if (!values) return values;
  for (const value of values) trackShallow(value);
  return toRaw(values);
}

function usePierreHost() {
  let host: HTMLElement | null = null;
  const setHost: VNodeRef = (node) => {
    host = node instanceof HTMLElement ? node : null;
  };
  return { get: () => host, setHost };
}

function usePierreView<Input, Instance>(
  create: (requestRender: () => void) => PierreView<Input, Instance>,
  read: () => Input,
) {
  const host = usePierreHost();
  const requests = shallowRef(0);
  const view = create(() => {
    requests.value++;
  });
  watchEffect(
    () => {
      void requests.value;
      const container = host.get();
      if (container) view.render(container, read());
    },
    { flush: "post" },
  );
  onBeforeUnmount(view.destroy);
  return { getInstance: view.getInstance, setHost: host.setHost };
}

function trackDiffOptions<T extends { parseDiffOptions?: { headerOptions?: unknown } }>(
  options: T | undefined,
) {
  trackShallow(options?.parseDiffOptions);
  trackShallow(options?.parseDiffOptions?.headerOptions);
  return trackShallow(options);
}

const pierreDiffProps = {
  fileDiff: { type: pierrePropTypes.fileDiff },
  lineAnnotations: { type: pierrePropTypes.diffLineAnnotations },
  newFile: { type: pierrePropTypes.nullableFileContents },
  oldFile: { type: pierrePropTypes.nullableFileContents },
  options: { type: pierrePropTypes.fileDiffOptions },
  patch: { type: String },
  scrollToSelectedLines: scrollToSelectedLinesProp,
  selectedLines: selectedLinesProp,
};
export type PierreDiffProps = ExtractPublicPropTypes<typeof pierreDiffProps>;
export interface PierreDiffSlots {
  default?: () => VNode[];
}

export const PierreDiff = defineComponent({
  name: "ViteHubPierreDiff",
  inheritAttrs: false,
  props: pierreDiffProps,
  // SAFETY: Vue uses Object as its runtime slots marker.
  slots: Object as SlotsType<PierreDiffSlots>,
  setup(props, { attrs, expose, slots }) {
    const { getInstance, setHost } = usePierreView(createPierreDiff, () => ({
      fileDiff: trackShallow(props.fileDiff),
      lineAnnotations: trackArrayItems(props.lineAnnotations),
      newFile: trackShallow(props.newFile),
      oldFile: trackShallow(props.oldFile),
      options: trackDiffOptions(props.options),
      patch: props.patch,
      scrollToSelectedLines: props.scrollToSelectedLines,
      selectedLines: trackShallow(props.selectedLines),
    }));
    expose({ getInstance });
    return () =>
      h(DIFFS_TAG_NAME, { "data-slot": "pierre-diff", ...attrs, ref: setHost }, slots.default?.());
  },
});

const pierreFileProps = {
  file: { type: pierrePropTypes.fileContents },
  lineAnnotations: { type: pierrePropTypes.lineAnnotations },
  options: { type: pierrePropTypes.fileOptions },
  scrollToSelectedLines: scrollToSelectedLinesProp,
  selectedLines: selectedLinesProp,
};
export type PierreFileProps = ExtractPublicPropTypes<typeof pierreFileProps>;

export const PierreFile = defineComponent({
  name: "ViteHubPierreFile",
  inheritAttrs: false,
  props: pierreFileProps,
  setup(props, { attrs, expose }) {
    const { getInstance, setHost } = usePierreView(createPierreFile, () => ({
      file: trackShallow(props.file),
      lineAnnotations: trackArrayItems(props.lineAnnotations),
      options: trackShallow(props.options),
      scrollToSelectedLines: props.scrollToSelectedLines,
      selectedLines: trackShallow(props.selectedLines),
    }));
    expose({ getInstance });
    return () => h(DIFFS_TAG_NAME, { "data-slot": "pierre-file", ...attrs, ref: setHost });
  },
});

const pierreUnresolvedFileProps = {
  file: { type: pierrePropTypes.fileContents },
  lineAnnotations: { type: pierrePropTypes.diffLineAnnotations },
  options: { type: pierrePropTypes.unresolvedFileOptions },
  scrollToSelectedLines: scrollToSelectedLinesProp,
  selectedLines: selectedLinesProp,
};
export type PierreUnresolvedFileProps = ExtractPublicPropTypes<typeof pierreUnresolvedFileProps>;

export const PierreUnresolvedFile = defineComponent({
  name: "ViteHubPierreUnresolvedFile",
  inheritAttrs: false,
  props: pierreUnresolvedFileProps,
  setup(props, { attrs, expose }) {
    const { getInstance, setHost } = usePierreView(createPierreUnresolvedFile, () => ({
      file: trackShallow(props.file),
      lineAnnotations: trackArrayItems(props.lineAnnotations),
      options: trackShallow(props.options),
      scrollToSelectedLines: props.scrollToSelectedLines,
      selectedLines: trackShallow(props.selectedLines),
    }));
    expose({ getInstance });
    return () =>
      h(DIFFS_TAG_NAME, { "data-slot": "pierre-unresolved-file", ...attrs, ref: setHost });
  },
});

const pierreCodeViewProps = {
  items: { required: true as const, type: pierrePropTypes.codeViewItems },
  options: { type: pierrePropTypes.codeViewOptions },
  scrollToSelectedLines: scrollToSelectedLinesProp,
  selectedLines: {
    default: undefined,
    type: pierrePropTypes.codeViewSelection,
  },
};
export type PierreCodeViewProps = ExtractPublicPropTypes<typeof pierreCodeViewProps>;

export const PierreCodeView = defineComponent({
  name: "ViteHubPierreCodeView",
  inheritAttrs: false,
  props: pierreCodeViewProps,
  setup(props, { attrs, expose }) {
    const { getInstance, setHost } = usePierreView(createPierreCodeView, () => {
      trackShallow(props.selectedLines?.range);
      return {
        items: trackArrayItems(props.items),
        options: trackShallow(props.options),
        scrollToSelectedLines: props.scrollToSelectedLines,
        selectedLines: trackShallow(props.selectedLines),
      };
    });
    expose({ getInstance });
    return () => h("div", { "data-slot": "pierre-code-view", ...attrs, ref: setHost });
  },
});
