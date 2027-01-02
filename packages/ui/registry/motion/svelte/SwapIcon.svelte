<script lang="ts">
  import "../motion.css";
  import { swapIcon } from "../../../src/motion/helpers/icon.ts";
  import { tick, untrack } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { SwapIconProps, SwapIconSlots } from "../types.ts";

  let { name, exit, enter, spin = false, children }: SvelteProps<SwapIconProps, NoEmits, SwapIconSlots> = $props();

  let container: HTMLElement | undefined = $state();
  let icons = $state.raw(untrack(() => [{ key: 0, name, spin }]));
  let latest = 0;
  $effect(() => {
    const icon = { name, spin };
    untrack(() => {
      const last = icons.find((item) => item.key === latest);
      if (last?.name === icon.name && last.spin === icon.spin) return;
      const key = ++latest;
      icons = [...icons, { key, ...icon }];
      void tick().then(() => {
        const element = container?.querySelector(`[data-icon-key="${key}"]`);
        if (!container || !element) return;
        swapIcon(container, element, {
          exit,
          enter,
          onRemove: (old) => {
            const gone = Number(old.getAttribute("data-icon-key"));
            icons = icons.filter((item) => item.key !== gone);
          },
        });
      });
    });
  });
</script>

<span bind:this={container} data-slot="swap-icon" aria-hidden="true" style="display: inline-flex; flex-shrink: 0">
  {#each icons as icon (icon.key)}
    <span data-slot="swap-icon-item" data-icon-key={icon.key} data-spin={icon.spin ? "" : undefined} style="display: inline-flex">{@render children?.({ name: icon.name, spin: icon.spin })}</span>
  {/each}
</span>
