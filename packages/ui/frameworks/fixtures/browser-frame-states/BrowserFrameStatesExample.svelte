<script lang="ts">
  import { BrowserFrame } from "../../.generated/svelte/components/vitehub/browser-frame/index.ts";

  let asked = $state(0);
  const box = "display: flex; flex-direction: column; height: 18rem";
  const bands = [{ label: "Small", width: 200 }, { label: "Medium", width: 360 }];
  const ask = () => {
    asked += 1;
  };
</script>

{#snippet start()}<span data-slot="example-start">Start</span>{/snippet}
{#snippet actions()}<span data-slot="example-actions">Actions</span>{/snippet}
{#snippet end()}<span data-slot="example-end">End</span>{/snippet}
{#snippet leading()}<span data-slot="example-leading">L</span>{/snippet}
{#snippet trailing()}<span data-slot="example-trailing">T</span>{/snippet}

<div data-slot="example-browser-frame-states">
  <div data-slot="example-free" style={box}>
    <BrowserFrame breakpoints={bands} defaultRulers defaultViewport="mobile" label="Preview" openLabel="Open" reloadLabel="Again" rulersLabel="Measure" url="free.test" viewportLabel="Screen" {start} {actions} {end} address-leading={leading} address-trailing={trailing}>
      {#snippet children({ viewport, width })}<p>Free {viewport} {width}</p>{/snippet}
    </BrowserFrame>
  </div>
  <div data-slot="example-refused" style={box}>
    <BrowserFrame controls={["viewport", "rulers"]} bind:rulers={() => false, ask} bind:viewport={() => "desktop", ask}>
      <p data-slot="example-asked">Asked {asked}</p>
    </BrowserFrame>
  </div>
  <div data-slot="example-bare" style={box}>
    <BrowserFrame controls={[]}><p>Bare</p></BrowserFrame>
  </div>
</div>
