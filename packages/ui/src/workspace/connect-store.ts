import { type Connect, type ConnectCredentials, type ConnectProviderName, connectEnv } from "@vite-hub/web-container/connect";
import { computed, type ComputedRef, getCurrentInstance, onMounted, type Ref, readonly, ref } from "vue";
import { createConnectStore, type UseConnectStoreOptions } from "../internal/workspace-connect-core.ts";

export type { UseConnectStoreOptions };

export interface ConnectStore {
  credentials: Readonly<Ref<ConnectCredentials>>;
  set: (provider: ConnectProviderName, token: string) => void;
  remove: (provider: ConnectProviderName) => void;
  clear: () => void;
  /** The `env` of a workspace run, such as `useWebContainer({ env: store.env(connect) })`. */
  env: (connect: Connect) => ComputedRef<Record<string, string>>;
}

/**
 * A small token store for `ConnectPanel`. Tokens stay in this browser and never go to a server. Called in a component,
 * it loads the stored tokens when the component mounts.
 */
export function useConnectStore(options: UseConnectStoreOptions = {}): ConnectStore {
  const credentials = ref<ConnectCredentials>({});
  const store = createConnectStore(options, (next) => { credentials.value = next; });
  if (getCurrentInstance()) onMounted(store.load);
  else store.load();

  return {
    credentials: readonly(credentials),
    set: store.set,
    remove: store.remove,
    clear: store.clear,
    env: connect => computed(() => connectEnv(connect, credentials.value)),
  };
}
