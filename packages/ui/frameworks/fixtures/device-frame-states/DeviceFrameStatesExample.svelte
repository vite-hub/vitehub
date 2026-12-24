<script lang="ts">
  import { DeviceFrame, type DeviceFrameSize, DeviceFrameToolbar } from "../../.generated/svelte/components/vitehub/device-frame/index.ts";

  let frame = $state<DeviceFrame>();
  let asked = $state(0);
  const fixed: DeviceFrameSize = { on: true, id: "ipad", width: 820, height: 1180, zoom: 0.25 };
  const bands = [{ label: "Small", width: 320 }, { label: "Medium", width: 768 }];
  const box = "display: flex; flex-direction: column; height: 22rem";
  const ask = () => {
    asked += 1;
  };
</script>

{#snippet start()}<span data-slot="example-start">Start</span>{/snippet}
{#snippet end()}<span data-slot="example-end">End</span>{/snippet}
{#snippet deviceIcon({ kind }: { kind: string })}<span data-slot="example-kind">{kind}</span>{/snippet}
{#snippet rotateIcon()}<span>R</span>{/snippet}
{#snippet closeIcon()}<span>C</span>{/snippet}

<div data-slot="example-device-frame-states">
  <div data-slot="example-free" style={box}>
    <DeviceFrame bind:this={frame} breakpoints={bands} defaultValue={{ on: true, zoom: 0.5 }} insetBottom={24} rulers storageKey="frameworks:device-frame">
      {#snippet toolbar()}
        <DeviceFrameToolbar label="Screen" {start} {end} device-icon={deviceIcon} rotate-icon={rotateIcon} close-icon={closeIcon} />
      {/snippet}
      <p>Free</p>
    </DeviceFrame>
    <div>
      <button data-slot="example-rotate" type="button" onclick={() => frame?.rotate()}>Rotate from outside</button>
      <button data-slot="example-fit" type="button" onclick={() => frame?.fit()}>Fit from outside</button>
    </div>
  </div>
  <div data-slot="example-refused" style={box}>
    <DeviceFrame bind:value={() => fixed, ask}><p>Refused</p></DeviceFrame>
    <p data-slot="example-asked">Asked {asked}</p>
  </div>
  <div data-slot="example-off" style={box}>
    <DeviceFrame defaultValue={{ on: true }} disabled rulers><p>Off</p></DeviceFrame>
  </div>
</div>
