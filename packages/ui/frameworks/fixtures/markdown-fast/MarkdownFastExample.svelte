<script lang="ts">
  import { onDestroy } from "svelte";
  import Probe from "./Probe.svelte";
  import { Markdown } from "../../.generated/svelte/components/vitehub/markdown/index.ts";
  import { whole } from "../markdown-stream/chunks.ts";
  import { again, counting } from "./counts.ts";
  import { slow } from "./slow.ts";

  let renders = $state(0);
  let length = $state(0);
  let feeding = $state(false);
  let timer: ReturnType<typeof setInterval> | undefined;

  function start() {
    feeding = true;
    timer = setInterval(() => {
      length = Math.min(whole.length, length + 8);
      if (length < whole.length) return;
      clearInterval(timer);
      feeding = false;
    }, 4);
  }

  onDestroy(() => clearInterval(timer));
</script>

<div data-slot="example-fast" data-feeding={feeding ? "true" : "false"}>
  <button data-slot="example-start" type="button" onclick={start}>Start</button>
  <div data-slot="example-fast-out"><Markdown value={whole.slice(0, length)} streaming={feeding} plugins={slow} /></div>
  <button data-slot="example-again" type="button" onclick={() => (renders += 1)}>{`Render ${renders}`}</button>
  <div data-slot="example-again-out"><Markdown value={again} components={{ probe: Probe }} plugins={counting} /></div>
</div>
