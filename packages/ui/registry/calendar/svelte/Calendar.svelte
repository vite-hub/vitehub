<script lang="ts">
  import "../../core/vitehub.css";
  import "../calendar.css";
  import ChevronLeft from "@lucide/svelte/icons/chevron-left";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import { Calendar as CalendarPart, CalendarDay, CalendarGrid, CalendarHeading, CalendarNext, CalendarPrevious, CalendarWeekday, CalendarWeekdays, CalendarWeeks } from "@ui-sdk/svelte/calendar";
  import type { HTMLAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { CalendarEmits, CalendarProps, CalendarSlots } from "../types.ts";

  type Contract = SvelteProps<CalendarProps, CalendarEmits, CalendarSlots>;

  let { value = $bindable(), onValueChange, disabled = false, readOnly = false, "previous-icon": previousIcon, "next-icon": nextIcon, children, ...rest }: Contract & Omit<HTMLAttributes<HTMLDivElement>, keyof Contract> = $props();
</script>

<CalendarPart {...rest} bind:value={() => value, (next) => (value = typeof next === "string" ? next : null)} onValueChange={(next) => onValueChange?.(typeof next === "string" ? next : null)} disabled={disabled || undefined} readOnly={readOnly || undefined}>
  {#if children}
    {@render children()}
  {:else}
    <CalendarPrevious>{#if previousIcon}{@render previousIcon()}{:else}<ChevronLeft aria-hidden="true" />{/if}</CalendarPrevious>
    <CalendarHeading />
    <CalendarNext>{#if nextIcon}{@render nextIcon()}{:else}<ChevronRight aria-hidden="true" />{/if}</CalendarNext>
    <CalendarGrid>
      <CalendarWeekdays>
        {#snippet children(index)}<CalendarWeekday {index} />{/snippet}
      </CalendarWeekdays>
      <CalendarWeeks>
        {#snippet children(cell)}<CalendarDay value={cell.date} />{/snippet}
      </CalendarWeeks>
    </CalendarGrid>
  {/if}
</CalendarPart>
