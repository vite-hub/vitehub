export type CopyValue = string | (() => string | Promise<string>);

export interface CopyState {
  copied: boolean;
  failed: boolean;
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

export function createCopy(duration: () => number | undefined, onState: (state: CopyState) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    async copy(value: CopyValue): Promise<boolean> {
      clearTimeout(timer);
      onState({ copied: false, failed: false });
      let copied = false;
      try {
        copied = await writeClipboard(value);
      }
      catch {
        copied = false;
      }
      onState({ copied, failed: !copied });
      timer = setTimeout(() => onState({ copied: false, failed: false }), duration() ?? 2_000);
      return copied;
    },
    stop: () => clearTimeout(timer),
  };
}

function callValue(read: () => string | Promise<string>): string | Promise<string> {
  try {
    return read();
  }
  catch (error) {
    return Promise.reject(error);
  }
}

export function createCopyPreload() {
  let preloaded: { text: string | Promise<string> } | undefined;
  return {
    reset: () => (preloaded = undefined),
    start(value: CopyValue): void {
      if (preloaded || typeof value !== "function") return;
      const entry = { text: callValue(value) };
      preloaded = entry;
      if (typeof entry.text === "string") return;
      entry.text.then(
        (text) => {
          if (preloaded === entry) entry.text = text;
        },
        () => {
          if (preloaded === entry) preloaded = undefined;
        },
      );
    },
    take(value: () => string | Promise<string>): string | Promise<string> {
      const pending = preloaded?.text ?? callValue(value);
      preloaded = undefined;
      return pending;
    },
  };
}
