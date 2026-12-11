import { getCurrentScope, type MaybeRefOrGetter, onScopeDispose, readonly, ref, type Ref, toValue } from "vue";

export type CopyValue = string | (() => string | Promise<string>);

export interface UseCopyOptions {
  duration?: MaybeRefOrGetter<number | undefined>;
}

export interface UseCopyReturn {
  copy: (value: CopyValue) => Promise<boolean>;
  copied: Readonly<Ref<boolean>>;
  failed: Readonly<Ref<boolean>>;
}

async function writeClipboard(value: CopyValue): Promise<boolean> {
  const text = typeof value === "function" ? value() : value;
  try {
    if (await writeClipboardApi(text)) return true;
  }
  catch {
    // Fall back to execCommand when the async Clipboard API rejects or is unavailable.
  }
  return copyWithCommand(await text);
}

async function writeClipboardApi(text: string | Promise<string>): Promise<boolean> {
  const clipboard = globalThis.navigator?.clipboard;
  if (typeof clipboard?.writeText !== "function") return false;
  if (typeof text === "string") await clipboard.writeText(text);
  else if (typeof ClipboardItem === "function" && typeof clipboard.write === "function") {
    await clipboard.write([new ClipboardItem({ "text/plain": text.then((resolved) => new Blob([resolved], { type: "text/plain" })) })]);
  }
  else await clipboard.writeText(await text);
  return true;
}

function copyWithCommand(text: string): boolean {
  const doc = globalThis.document;
  if (typeof doc?.execCommand !== "function" || !doc.body) return false;
  const focused = doc.activeElement;
  const area = doc.createElement("textarea");
  area.value = text;
  area.readOnly = true;
  area.style.position = "fixed";
  area.style.opacity = "0";
  doc.body.append(area);
  area.focus({ preventScroll: true });
  area.select();
  try {
    return doc.execCommand("copy");
  }
  catch {
    return false;
  }
  finally {
    area.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
}

export function useCopy(options: UseCopyOptions = {}): UseCopyReturn {
  const copied = ref(false);
  const failed = ref(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (getCurrentScope()) onScopeDispose(() => clearTimeout(timer));

  async function copy(value: CopyValue): Promise<boolean> {
    clearTimeout(timer);
    copied.value = false;
    failed.value = false;
    try {
      copied.value = await writeClipboard(value);
    }
    catch {
      copied.value = false;
    }
    failed.value = !copied.value;
    timer = setTimeout(() => {
      copied.value = false;
      failed.value = false;
    }, toValue(options.duration) ?? 2_000);
    return copied.value;
  }

  return { copy, copied: readonly(copied), failed: readonly(failed) };
}
