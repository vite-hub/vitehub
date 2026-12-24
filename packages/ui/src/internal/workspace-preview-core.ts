export function join(base: string, path: string) {
  try {
    return new URL(path || "/", base).href;
  }
  catch {
    return base;
  }
}

export function previewScript(withState: boolean) {
  return `(() => {
  if (window.top === window) return;
  const { port1: port, port2 } = new MessageChannel();
  const navigation = window.navigation;
  const report = () => port.postMessage({
    type: "location",
    path: location.pathname + location.search + location.hash,
    back: navigation ? navigation.canGoBack : true,
    forward: navigation ? navigation.canGoForward : true,
  });
  for (const name of ["pushState", "replaceState"]) {
    const original = history[name];
    history[name] = function (...args) {
      const result = original.apply(this, args);
      report();
      return result;
    };
  }
  addEventListener("popstate", report);
  addEventListener("hashchange", report);
  const initial = ${withState} ? Promise.withResolvers() : undefined;
  if (initial) window.vitehubPreviewState = initial.promise;
  port.onmessage = ({ data }) => {
    if (data?.type === "initial") initial?.resolve(data.state);
    else if (data === "back") history.back();
    else if (data === "forward") history.forward();
    else if (data === "reload") location.reload();
  };
  window.top.postMessage({ type: "vitehub:preview", initial: !!initial }, "*", [port2]);
  report();
})();`;
}

/**
 * Runs first in every HTML page of the preview: pass it to `useWebContainer({ previewScript })`. The preview is
 * cross-origin, so the page around it cannot read its address or its history. This script sends the page address to
 * `WorkspacePreview` through a `MessagePort`, and goes Back, Forward, or reloads when the preview asks. A page that runs
 * in its own tab does nothing.
 */
export const workspacePreviewScript = previewScript(false);

export interface PreviewLocation {
  path: string;
  back: boolean;
  forward: boolean;
}

export function readLocation(data: unknown): PreviewLocation | undefined {
  if (!data || typeof data !== "object") return undefined;
  const path: unknown = Reflect.get(data, "path");
  if (Reflect.get(data, "type") !== "location" || typeof path !== "string") return undefined;
  return { path, back: Reflect.get(data, "back") === true, forward: Reflect.get(data, "forward") === true };
}

export function isInside(source: MessageEventSource | null, frame: Window | null | undefined): boolean {
  let current: unknown = source;
  for (let depth = 0; frame && current && typeof current === "object" && depth < 8; depth++) {
    if (current === frame) return true;
    const parent: unknown = Reflect.get(current, "parent");
    if (parent === current) return false;
    current = parent;
  }
  return false;
}

