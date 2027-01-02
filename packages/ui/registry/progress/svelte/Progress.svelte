<script lang="ts">
  import "../../core/vitehub.css";
  import "../progress.css";
  import { createProgress } from "../../../src/motion/create-progress.ts";
  import type { Progress as ProgressController } from "../../../src/motion/create-progress.ts";
  import type { HTMLAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { ProgressProps } from "../types.ts";

  let { value, done = false, label, ...rest }: SvelteProps<ProgressProps> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();
  let root: HTMLDivElement;
  let progress: ProgressController | undefined;
  $effect(() => {
    const created = createProgress(root);
    progress = created;
    return () => created.destroy();
  });
  $effect(() => {
    if (done) progress?.done();
    else if (value === undefined) progress?.reset();
    else progress?.set(value);
  });
  const now = $derived(done ? 100 : typeof value === "number" ? Math.round(Math.max(0, Math.min(1, value)) * 100) : undefined);
</script>

<div {...rest} bind:this={root} data-slot="progress" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={now}></div>
