<script lang="ts">
  import "../../core/vitehub.css";
  import "../toast.css";
  import X from "@lucide/svelte/icons/x";
  import { Toast, ToastAction, ToastClose, ToastDescription, ToastRegion, ToastTitle } from "@ui-sdk/svelte/toast";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { ToasterProps, ToasterSlots } from "../types.ts";

  let { toaster, side = "bottom", closeLabel = "Dismiss", children: content }: SvelteProps<ToasterProps, NoEmits, ToasterSlots> = $props();
</script>

<ToastRegion data-slot="toast-region" {toaster} {side}>
  {#snippet children()}
    {#if content}{@render content()}{:else}
      <Toast data-slot="toast">
        <div data-slot="toast-content">
          <ToastTitle data-slot="toast-title" />
          <ToastDescription data-slot="toast-description" />
        </div>
        <ToastAction data-slot="toast-action" />
        <ToastClose data-slot="toast-close" aria-label={closeLabel}><X aria-hidden="true" /></ToastClose>
      </Toast>
    {/if}
  {/snippet}
</ToastRegion>
