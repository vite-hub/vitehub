import type { PierreView } from "@vite-hub/ui/diffs/core";

export type PierreCore = typeof import("@vite-hub/ui/diffs/core");

export function pierreView<Input>(create: (core: PierreCore, requestRender: () => void) => PierreView<Input, unknown>, host: () => HTMLElement | undefined, input: () => Input): void {
  let view = $state.raw<PierreView<Input, unknown>>();
  let requests = $state(0);
  $effect(() => {
    let active = true;
    let created: PierreView<Input, unknown> | undefined;
    void import("@vite-hub/ui/diffs/core").then((core) => {
      if (!active) return;
      created = create(core, () => {
        requests += 1;
      });
      view = created;
    });
    return () => {
      active = false;
      created?.destroy();
    };
  });
  $effect(() => {
    void requests;
    view?.render(host() ?? null, input());
  });
}
