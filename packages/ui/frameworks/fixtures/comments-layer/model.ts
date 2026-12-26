import { createCommentsClient, type CommentsClient } from "@vite-hub/comments/client";
import { createMemoryTransport } from "@vite-hub/comments/testing";

export function options() {
  let ids = 0;
  crypto.randomUUID = () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`;
  const user = { id: "ana", name: "Ana Ruiz" };
  const client = createCommentsClient({ transport: createMemoryTransport({ now: () => 1_700_000_300_000, user, users: [user] }), user });
  return { client, subject: { kind: "page", id: "/" } as const, hotkey: "c" };
}

export function observePage(client: CommentsClient, select: (active: boolean) => void, quote: (text: string) => void) {
  const selection = () => select(Boolean(document.querySelector("#passage")?.contains(document.getSelection()?.anchorNode ?? null) && !document.getSelection()?.isCollapsed));
  document.addEventListener("selectionchange", selection);
  const stop = client.onChange(() => {
    const anchor = client.threads.at(-1)?.anchor;
    quote(anchor?.kind === "text" ? anchor.exact : "");
  });
  return () => {
    stop();
    document.removeEventListener("selectionchange", selection);
  };
}
