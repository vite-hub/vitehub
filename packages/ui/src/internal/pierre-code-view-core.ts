import {
  areOptionsEqual,
  CodeView as PierreCodeViewModel,
  File as PierreFileModel,
  FileDiff as PierreFileDiffModel,
  getSingularPatch,
  parseDiffFromFile,
  UnresolvedFile as PierreUnresolvedFileModel,
  type CodeViewItem,
  type CodeViewLineSelection,
  type CodeViewOptions,
  type DiffLineAnnotation,
  type FileContents,
  type FileDiffMetadata,
  type FileDiffOptions,
  type FileOptions,
  type LineAnnotation,
  type SelectedLineRange,
  type UnresolvedFileOptions,
} from "@pierre/diffs";
import { isRecord } from "@vite-hub/internal/object";
import { copyShallow, createLatestFunctions, sameContent, sameShallow } from "./shallow.ts";

export interface PierreDiffInput {
  fileDiff?: FileDiffMetadata;
  lineAnnotations?: readonly DiffLineAnnotation<unknown>[];
  newFile?: FileContents | null;
  oldFile?: FileContents | null;
  options?: FileDiffOptions<unknown, unknown>;
  patch?: string;
  scrollToSelectedLines?: boolean;
  selectedLines?: SelectedLineRange | null;
}

export interface PierreFileInput {
  file?: FileContents;
  lineAnnotations?: readonly LineAnnotation<unknown>[];
  options?: FileOptions<unknown, unknown>;
  scrollToSelectedLines?: boolean;
  selectedLines?: SelectedLineRange | null;
}

export interface PierreUnresolvedFileInput {
  file?: FileContents;
  lineAnnotations?: readonly DiffLineAnnotation<unknown>[];
  options?: UnresolvedFileOptions<unknown>;
  scrollToSelectedLines?: boolean;
  selectedLines?: SelectedLineRange | null;
}

export interface PierreCodeViewInput {
  items: readonly CodeViewItem<unknown>[];
  options?: CodeViewOptions<unknown, unknown>;
  scrollToSelectedLines?: boolean;
  selectedLines?: CodeViewLineSelection | null;
}

/**
 * One Pierre instance behind a host element. Call `render` after each change of the input:
 * it reaches Pierre only when the content of the input changed, so a new object with the
 * same content costs nothing. An `on*` option is called at its newest version, and a new function
 * there does not reach Pierre. Any other function in the options, such as `renderHeaderPrefix`, draws
 * content, so a new one renders again: keep those the same between renders.
 * `destroy` cleans up the instance; make a new view after it.
 */
export interface PierreView<Input, Instance> {
  render: (host: HTMLElement | null, input: Input) => void;
  getInstance: () => Instance | undefined;
  destroy: () => void;
}

class SelectionFileModel extends PierreFileModel<unknown> {
  isSourceRendered() {
    const file = this.getWorkingFile();
    const rendered = this.getRenderedFile();
    if (!file || !rendered) return false;
    if (file.cacheKey != null || rendered.cacheKey != null)
      return file.cacheKey === rendered.cacheKey;
    return (
      file.name === rendered.name &&
      file.contents === rendered.contents &&
      file.lang === rendered.lang
    );
  }
}

class SelectionDiffModel extends PierreFileDiffModel<unknown> {
  isSourceRendered() {
    return sameDiffSource(this.getWorkingDiff(), this.getRenderedDiff());
  }
}

class SelectionUnresolvedFileModel extends PierreUnresolvedFileModel<unknown> {
  isSourceRendered() {
    return sameDiffSource(this.getWorkingDiff(), this.getRenderedDiff());
  }
}

function sameDiffSource(
  diff: FileDiffMetadata | undefined,
  rendered: FileDiffMetadata | undefined,
) {
  return diff === rendered || (diff?.cacheKey != null && diff.cacheKey === rendered?.cacheKey);
}

function scrollToRow(host: HTMLElement, row: HTMLElement) {
  let scroller: HTMLElement | null = host;
  while (
    scroller &&
    !(
      /auto|scroll|overlay/.test(getComputedStyle(scroller).overflowY) &&
      scroller.scrollHeight > scroller.clientHeight
    )
  )
    scroller = scroller.parentElement;
  if (!scroller || scroller === document.body || scroller === document.documentElement) {
    row.scrollIntoView({ block: "center", inline: "nearest" });
    return;
  }
  const rect = row.getBoundingClientRect();
  scroller.scrollTop +=
    rect.top - scroller.getBoundingClientRect().top - (scroller.clientHeight - rect.height) / 2;
}

function createSelectionScroll(getHost: () => HTMLElement | null, isSourceRendered: () => boolean) {
  let key: readonly unknown[] | undefined;
  let observer: MutationObserver | undefined;
  const stop = () => {
    observer?.disconnect();
    observer = undefined;
  };
  const sync = (range: SelectedLineRange | null | undefined, source: readonly unknown[]) => {
    const next = range ? [...source, ...rangeKey(range)] : undefined;
    const previous = key;
    const host = getHost();
    const root = host?.shadowRoot;
    key = root ? next : undefined;
    if (
      next &&
      previous?.length === next.length &&
      next.every((value, index) => Object.is(value, previous[index]))
    )
      return;
    stop();
    if (!range || !host || !root) return;
    const scroll = () => {
      if (!isSourceRendered()) return;
      const rows = root.querySelectorAll<HTMLElement>(
        '[data-line][data-selected-line="first"], [data-line][data-selected-line="single"]',
      );
      const row = Array.from(rows).find((row) => {
        const line = Number(row.dataset.line);
        const side =
          row.closest("[data-deletions]") || row.dataset.lineType === "change-deletion"
            ? "deletions"
            : row.closest("[data-additions]") || row.dataset.lineType === "change-addition"
              ? "additions"
              : undefined;
        return (
          (line === range.start && (!side || side === (range.side ?? "additions"))) ||
          (line === range.end && (!side || side === (range.endSide ?? range.side ?? "additions")))
        );
      });
      if (!row) return;
      stop();
      scrollToRow(host, row);
    };
    observer = new MutationObserver(scroll);
    observer.observe(root, {
      attributeFilter: ["data-selected-line"],
      attributes: true,
      childList: true,
      subtree: true,
    });
    scroll();
  };
  return { stop, sync };
}

function rangeKey(range: SelectedLineRange) {
  return [range.start, range.end, range.side, range.endSide];
}

function accessibleOptions<
  T extends { controlledSelection?: boolean; enableLineSelection?: boolean },
>(options: T | undefined, selectedLines: unknown) {
  return {
    ...options,
    ...(selectedLines !== undefined && { controlledSelection: true }),
    enableLineSelection: false,
  };
}

function accessibleDiffOptions(
  options: FileDiffOptions<unknown, unknown> | undefined,
  selectedLines: unknown,
  fileDiff: FileDiffMetadata,
): FileDiffOptions<unknown, unknown> {
  const expandUnchanged = !fileDiff.isPartial || options?.loadDiffFiles !== undefined;
  return {
    ...accessibleOptions(options, selectedLines),
    expandUnchanged,
    ...(!expandUnchanged && { hunkSeparators: "metadata" }),
  };
}

function createLatestHandlers() {
  return createLatestFunctions((key) => /^on[A-Z]/.test(key));
}

type ViewOptions = NonNullable<Parameters<typeof areOptionsEqual>[0]>;

function sameViewOptions(left: ViewOptions, right: ViewOptions) {
  return areOptionsEqual(left, right) || sameContent(left, right);
}

function watchContent() {
  let hasSeen = false;
  let seen: unknown;
  let lastRef: unknown;
  let frozen = false;
  return (value: unknown) => {
    if (hasSeen && frozen && Object.is(lastRef, value)) return false;
    if (hasSeen && sameShallow(seen, value)) return false;
    hasSeen = true;
    lastRef = value;
    frozen = typeof value !== "object" || value === null || Object.isFrozen(value);
    seen = copyShallow(value);
    return true;
  };
}

interface ItemSnapshot {
  kind: "primitive" | "object";
  plain: boolean;
  value: unknown;
  keys?: string[];
  vals?: unknown[];
}

function hasPlainProto(value: object): boolean {
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sameValue(a: unknown, b: unknown): boolean {
  return a === b ? (a !== 0 || 1 / Number(a) === 1 / Number(b)) : (a !== a && b !== b);
}

function snapshotItem(value: unknown): ItemSnapshot {
  if (!isRecord(value)) {
    return { kind: "primitive", plain: false, value: copyShallow(value) };
  }
  const keys = Object.keys(value);
  const vals: unknown[] = [];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]!;
    if (Object.hasOwn(value, k)) vals.push(value[k]);
  }
  return { kind: "object", plain: hasPlainProto(value), value, keys, vals };
}

function sameSnapshot(snap: ItemSnapshot, value: unknown): boolean {
  if (snap.kind === "primitive") return sameShallow(snap.value, value);
  if (!isRecord(value)) return false;
  const keys = snap.keys!;
  const vals = snap.vals!;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]!;
    if (!Object.hasOwn(value, k)) return false;
    if (!sameValue(value[k], vals[i])) return false;
  }
  let count = 0;
  if (snap.plain && hasPlainProto(value)) {
    for (const _ in value) count++;
  }
  else {
    for (const k in value) {
      if (Object.hasOwn(value, k)) count++;
    }
  }
  return count === keys.length;
}

function watchItems() {
  let seen: ItemSnapshot[] | undefined;
  let lastRef: readonly unknown[] | undefined;
  let frozen = false;
  return (values: readonly unknown[] | undefined) => {
    if (frozen && Object.is(lastRef, values)) return false;
    if (values === undefined) {
      if (seen === undefined) return false;
      seen = undefined;
      lastRef = undefined;
      frozen = false;
      return true;
    }
    let changed = seen === undefined || seen.length !== values.length;
    if (!changed) {
      for (let i = 0; i < values.length; i++) {
        if (!sameSnapshot(seen![i]!, values[i])) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return false;
    lastRef = values;
    let allFrozen = Object.isFrozen(values);
    const next: ItemSnapshot[] = [];
    for (let i = 0; i < values.length; i++) {
      const item = values[i];
      if (allFrozen && typeof item === "object" && item !== null && !Object.isFrozen(item)) allFrozen = false;
      next.push(snapshotItem(item));
    }
    seen = next;
    frozen = allFrozen;
    return true;
  };
}

function createAnnotations<T>() {
  const changed = watchItems();
  let kept: T[] = [];
  return (values: readonly T[] | undefined) => {
    if (!changed(values)) return { changed: false, values: kept };
    kept = [...(values ?? [])];
    return { changed: true, values: kept };
  };
}

function createDiffSource() {
  const watch = {
    fileDiff: watchContent(),
    header: watchContent(),
    newFile: watchContent(),
    oldFile: watchContent(),
    parse: watchContent(),
  };
  let mode: "fileDiff" | "files" | "patch" | undefined;
  let patch: string | undefined;
  let diff: FileDiffMetadata | undefined;
  return (input: PierreDiffInput) => {
    const parse = input.options?.parseDiffOptions;
    const samePatch = patch === input.patch;
    patch = input.patch;
    const changed = {
      fileDiff: watch.fileDiff(input.fileDiff),
      files: [
        watch.oldFile(input.oldFile),
        watch.newFile(input.newFile),
        watch.parse(parse && { ...parse, headerOptions: undefined }),
        watch.header(parse?.headerOptions),
      ].includes(true),
      patch: !samePatch,
    };
    const next = input.fileDiff
      ? "fileDiff"
      : input.patch !== undefined
        ? "patch"
        : input.oldFile !== undefined && input.newFile !== undefined
          ? "files"
          : undefined;
    const sourceChanged =
      next === "fileDiff" ? changed.fileDiff : next === "patch" ? changed.patch : next === "files" && changed.files;
    if (next === mode && !sourceChanged) return { changed: false, diff };
    mode = next;
    if (next === "fileDiff") diff = input.fileDiff;
    else if (next === "patch") diff = getSingularPatch(input.patch!);
    else if (next === "files")
      diff = parseDiffFromFile(
        copyShallow(input.oldFile!),
        copyShallow(input.newFile!),
        parse && {
          ...parse,
          headerOptions: parse.headerOptions ? { ...parse.headerOptions } : undefined,
        },
      );
    else diff = undefined;
    return { changed: true, diff };
  };
}

interface SelectionModel {
  cleanUp: () => void;
  isSourceRendered: () => boolean;
  options: ViewOptions;
  setSelectedLines: (range: SelectedLineRange | null) => void;
}

function createSelectionView<Instance extends SelectionModel>() {
  let host: HTMLElement | null = null;
  let instance: Instance | undefined;
  let pending = false;
  let scrolls: boolean | undefined;
  const selectionChanged = watchContent();
  const selectionScroll = createSelectionScroll(
    () => host,
    () => instance?.isSourceRendered() ?? false,
  );
  return {
    clear() {
      instance?.cleanUp();
      instance = undefined;
    },
    destroy() {
      selectionScroll.stop();
      instance?.cleanUp();
      instance = undefined;
    },
    getInstance: () => instance,
    request() {
      pending = true;
    },
    sync(
      target: HTMLElement,
      input: { scrollToSelectedLines?: boolean; selectedLines?: SelectedLineRange | null },
      options: ViewOptions,
      changed: boolean,
      source: readonly unknown[],
      render: (current: Instance | undefined, force: boolean) => Instance,
    ) {
      const selected = selectionChanged(input.selectedLines);
      const sameOptions = !!instance && sameViewOptions(instance.options, options);
      const idle =
        instance &&
        !pending &&
        !changed &&
        !selected &&
        sameOptions &&
        host === target &&
        scrolls === !!input.scrollToSelectedLines;
      host = target;
      scrolls = !!input.scrollToSelectedLines;
      if (idle) return;
      pending = false;
      instance = render(instance, !sameOptions);
      if (input.selectedLines !== undefined)
        instance.setSelectedLines(input.selectedLines === null ? null : { ...input.selectedLines });
      selectionScroll.sync(input.scrollToSelectedLines ? input.selectedLines : undefined, source);
    },
  };
}

/** A `FileDiff` of Pierre for `fileDiff`, `patch`, or `oldFile` and `newFile`. */
export function createPierreDiff(
  requestRender: () => void,
): PierreView<PierreDiffInput, PierreFileDiffModel<unknown>> {
  const view = createSelectionView<SelectionDiffModel>();
  const resolve = createDiffSource();
  const annotate = createAnnotations<DiffLineAnnotation<unknown>>();
  const withLatestHandlers = createLatestHandlers();
  let rendered = false;
  const request = () => {
    view.request();
    requestRender();
  };
  return {
    destroy: view.destroy,
    getInstance: view.getInstance,
    render(host, input) {
      if (!host) return;
      const source = resolve(input);
      const { diff } = source;
      if (!diff) {
        view.clear();
        rendered = false;
        return;
      }
      const options = accessibleDiffOptions(withLatestHandlers(input.options), input.selectedLines, diff);
      const annotations = annotate(input.lineAnnotations);
      const diffChanged = rendered && source.changed;
      view.sync(
        host,
        input,
        options,
        source.changed || annotations.changed,
        [
          input.fileDiff,
          input.patch,
          input.oldFile?.name,
          input.oldFile?.contents,
          input.newFile?.name,
          input.newFile?.contents,
        ],
        (current, optionsChanged) => {
          const instance = current ?? new SelectionDiffModel(options, undefined, request);
          instance.setOptions(options);
          instance.render({
            fileContainer: host,
            fileDiff: diff,
            forceRender: diffChanged || optionsChanged,
            lineAnnotations: annotations.values,
          });
          return instance;
        },
      );
      rendered = true;
    },
  };
}

function createFileSource() {
  const changed = watchContent();
  let file: FileContents | undefined;
  return (next: FileContents | undefined) => {
    if (!changed(next)) return { changed: false, file };
    file = copyShallow(next);
    return { changed: true, file };
  };
}

/** A `File` of Pierre. */
export function createPierreFile(
  requestRender: () => void,
): PierreView<PierreFileInput, PierreFileModel<unknown>> {
  const view = createSelectionView<SelectionFileModel>();
  const resolve = createFileSource();
  const annotate = createAnnotations<LineAnnotation<unknown>>();
  const withLatestHandlers = createLatestHandlers();
  const request = () => {
    view.request();
    requestRender();
  };
  return {
    destroy: view.destroy,
    getInstance: view.getInstance,
    render(host, input) {
      if (!host) return;
      const source = resolve(input.file);
      const { file } = source;
      if (!file) {
        view.clear();
        return;
      }
      const options = accessibleOptions(withLatestHandlers(input.options), input.selectedLines);
      const annotations = annotate(input.lineAnnotations);
      view.sync(
        host,
        input,
        options,
        source.changed || annotations.changed,
        [file.name, file.contents],
        (current, optionsChanged) => {
          const instance = current ?? new SelectionFileModel(options, undefined, request);
          instance.setOptions(options);
          instance.render({
            file,
            fileContainer: host,
            forceRender: optionsChanged,
            lineAnnotations: annotations.values,
          });
          return instance;
        },
      );
    },
  };
}

/** An `UnresolvedFile` of Pierre. A new file replaces the instance. */
export function createPierreUnresolvedFile(
  requestRender: () => void,
): PierreView<PierreUnresolvedFileInput, PierreUnresolvedFileModel<unknown>> {
  const view = createSelectionView<SelectionUnresolvedFileModel>();
  const resolve = createFileSource();
  const annotate = createAnnotations<DiffLineAnnotation<unknown>>();
  const withLatestHandlers = createLatestHandlers();
  const request = () => {
    view.request();
    requestRender();
  };
  return {
    destroy: view.destroy,
    getInstance: view.getInstance,
    render(host, input) {
      if (!host) return;
      const source = resolve(input.file);
      const { file } = source;
      if (!file) {
        view.clear();
        return;
      }
      if (source.changed) view.clear();
      const options = accessibleOptions(withLatestHandlers(input.options), input.selectedLines);
      const annotations = annotate(input.lineAnnotations);
      view.sync(
        host,
        input,
        options,
        source.changed || annotations.changed,
        [file.name, file.contents],
        (current, optionsChanged) => {
          const instance = current ?? new SelectionUnresolvedFileModel(options, undefined, request);
          instance.setOptions(options);
          instance.render({
            file,
            fileContainer: host,
            forceRender: optionsChanged,
            lineAnnotations: annotations.values,
          });
          return instance;
        },
      );
    },
  };
}

/** The virtualized `CodeView` of Pierre. */
export function createPierreCodeView(): PierreView<
  PierreCodeViewInput,
  PierreCodeViewModel<unknown>
> {
  let instance: PierreCodeViewModel<unknown> | undefined;
  let scrolledTo: readonly unknown[] | undefined;
  let scrolls: boolean | undefined;
  const itemsChanged = watchItems();
  const selectionChanged = watchContent();
  const rangeChanged = watchContent();
  const withLatestHandlers = createLatestHandlers();
  return {
    destroy() {
      instance?.cleanUp();
      instance = undefined;
    },
    getInstance: () => instance,
    render(host, input) {
      if (!host) return;
      const options = accessibleOptions(withLatestHandlers(input.options), input.selectedLines);
      const didItemsChange = itemsChanged(input.items);
      const didSelectionChange = selectionChanged(input.selectedLines);
      const didRangeChange = rangeChanged(input.selectedLines?.range);
      const didScrollChange = scrolls !== !!input.scrollToSelectedLines;
      const didOptionsChange = !instance || !sameViewOptions(instance.options, options);
      scrolls = !!input.scrollToSelectedLines;
      if (!didItemsChange && !didSelectionChange && !didRangeChange && !didScrollChange && !didOptionsChange) return;
      if (!instance) {
        instance = new PierreCodeViewModel(options, undefined, true);
        instance.setup(host);
      }
      instance.setOptions(options);
      instance.setItems(input.items);
      if (input.selectedLines !== undefined)
        instance.setSelectedLines(input.selectedLines, { notify: false });
      instance.render(true);
      const selection = input.scrollToSelectedLines ? input.selectedLines : undefined;
      const key = selection ? [selection.id, ...rangeKey(selection.range)] : undefined;
      const moved = key?.some((value, index) => value !== scrolledTo?.[index]);
      scrolledTo = key;
      if (selection && moved)
        instance.scrollTo({
          align: "center",
          id: selection.id,
          range: selection.range,
          type: "range",
        });
    },
  };
}
