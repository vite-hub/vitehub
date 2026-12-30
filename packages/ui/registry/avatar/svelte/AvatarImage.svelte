<script lang="ts">
  import { AvatarImage as AvatarImagePart } from "@ui-sdk/svelte/avatar";
  import type { ComponentProps } from "svelte";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { AvatarImageProps } from "../types.ts";

  let { alt = "", ...rest }: SvelteProps<AvatarImageProps> & Omit<ComponentProps<typeof AvatarImagePart>, "src" | "alt"> = $props();
</script>

<AvatarImagePart {...rest} data-slot="avatar-image" {alt} />
