<script lang="ts">
  import "../../core/vitehub.css";
  import "../avatar-stack.css";
  import type { HTMLAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import { RollNumber } from "../../motion/svelte/index.ts";
  import { initials } from "../initials.ts";
  import type { AvatarStackProps } from "../types.ts";

  let { people, max = 3, size = "md", variant = "solid", ...rest }: SvelteProps<AvatarStackProps> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();

  const unique = $derived.by(() => {
    const seen = new Set<string>();
    return people.filter((person) => !seen.has(person.id) && seen.add(person.id));
  });
  const shown = $derived.by(() => {
    const most = max === null ? Number.POSITIVE_INFINITY : Math.max(2, max);
    return unique.length > most ? unique.slice(0, most - 1) : unique;
  });
  const hidden = $derived(unique.slice(shown.length));
  const label = $derived(`${unique.length} ${unique.length === 1 ? "person" : "people"}: ${unique.map((person) => person.name).join(", ")}`);
</script>

<div {...rest} data-slot="avatar-stack" data-size={size} data-variant={variant} role="group" aria-label={label}>
  {#each shown as person (person.id)}
    <span data-slot="avatar-stack-item" aria-hidden="true" title={person.name} style:--vh-avatar-color={person.color}>
      {#if person.image}<img data-slot="avatar-stack-image" alt="" src={person.image} />{:else}<span data-slot="avatar-stack-fallback">{initials(person.name)}</span>{/if}
    </span>
  {/each}
  {#if hidden.length}<span data-slot="avatar-stack-count" aria-hidden="true" title={hidden.map((person) => person.name).join(", ")}>+<RollNumber value={hidden.length} /></span>{/if}
</div>
