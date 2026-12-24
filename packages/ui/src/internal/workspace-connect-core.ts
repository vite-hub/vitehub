/**
 * The token store of `useConnectStore()` without a framework. It keeps the credentials of the Connect providers in
 * memory, reads them from the browser storage on `load()`, and writes each change back. It calls `changed` with the
 * new credentials after each change, so the host can show them. A blocked or full storage never throws: the
 * credentials in memory still work. Tokens never leave the browser. It also has the labels and the states of the
 * providers that `ConnectPanel` shows.
 */
import type { ConnectCredentials, ConnectProvider, ConnectProviderKind, ConnectProviderName } from "@vite-hub/web-container/connect";

export interface UseConnectStoreOptions {
  /**
   * Where tokens are kept. `session` forgets them when the tab closes. `memory` forgets them on reload.
   * @default "session"
   */
  storage?: "session" | "local" | "memory";
  /** @default "vitehub:connect" */
  key?: string;
}

function browserStorage(kind: "session" | "local" | "memory"): Storage | undefined {
  if (kind === "memory" || typeof window === "undefined") return undefined;
  try {
    return kind === "local" ? window.localStorage : window.sessionStorage;
  }
  catch {
    return undefined;
  }
}

function read(storage: Storage | undefined, key: string): ConnectCredentials {
  try {
    const raw = storage?.getItem(key);
    if (!raw) return {};
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return {};
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  }
  catch {
    return {};
  }
}

export interface ConnectStoreCore {
  /** The credentials of now. */
  credentials: () => ConnectCredentials;
  /** Reads the stored credentials. */
  load: () => void;
  set: (provider: ConnectProviderName, token: string) => void;
  remove: (provider: ConnectProviderName) => void;
  clear: () => void;
}

export function createConnectStore(options: UseConnectStoreOptions, changed: (credentials: ConnectCredentials) => void): ConnectStoreCore {
  const key = options.key ?? "vitehub:connect";
  const storage = browserStorage(options.storage ?? "session");
  let credentials: ConnectCredentials = {};

  function show(next: ConnectCredentials) {
    credentials = next;
    changed(next);
  }
  function save(next: ConnectCredentials) {
    show(next);
    if (!storage) return;
    try {
      if (Object.keys(next).length === 0) storage.removeItem(key);
      else storage.setItem(key, JSON.stringify(next));
    }
    catch {
      // The in-memory credentials still work when persistence is blocked or full.
    }
  }

  return {
    credentials: () => credentials,
    load: () => show(read(storage, key)),
    set: (provider, token) => save({ ...credentials, [provider]: token }),
    remove(provider) {
      const { [provider]: _removed, ...rest } = credentials;
      save(rest);
    },
    clear: () => save({}),
  };
}

/**
 * - `idle`: no token yet.
 * - `connecting`: the app checks the token.
 * - `connected`: the token works. Set `account`.
 * - `error`: the provider rejected the token. Set `message` to override the default copy.
 * - `blocked`: the provider blocked a browser request. Offer a relay or a command to run locally.
 * - `needs-relay`: the provider does not accept browser requests at all.
 * - `unavailable`: this step cannot run in a browser. Set `command`.
 */
export type ConnectProviderStatus = "idle" | "connecting" | "connected" | "error" | "blocked" | "needs-relay" | "unavailable";

export interface ConnectProviderState {
  status: ConnectProviderStatus
  /** The connected account, such as a user or team name. */
  account?: string
  message?: string
  /** A command the reader runs on their machine, for `blocked` and `unavailable`. */
  command?: string
}

export const providerInfo: Record<ConnectProviderName, { label: string, tokenUrl: string }> = {
  anthropic: { label: "Anthropic", tokenUrl: "https://console.anthropic.com/settings/keys" },
  cloudflare: { label: "Cloudflare", tokenUrl: "https://dash.cloudflare.com/profile/api-tokens" },
  github: { label: "GitHub", tokenUrl: "https://github.com/settings/personal-access-tokens/new" },
  netlify: { label: "Netlify", tokenUrl: "https://app.netlify.com/user/applications#personal-access-tokens" },
  openai: { label: "OpenAI", tokenUrl: "https://platform.openai.com/api-keys" },
  vercel: { label: "Vercel", tokenUrl: "https://vercel.com/account/settings/tokens" },
};

export const groups: readonly { kind: ConnectProviderKind, label: string }[] = [
  { kind: "deploy", label: "Deploy" },
  { kind: "source", label: "Source" },
  { kind: "model", label: "Model keys" },
];

export function connectProviderLabel(name: ConnectProviderName): string {
  return providerInfo[name].label;
}

export function defaultState(provider: ConnectProvider): ConnectProviderState {
  return { status: provider.reach === "relay" ? "needs-relay" : "idle" };
}
