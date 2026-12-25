<script lang="ts">
  import Bold from "@lucide/svelte/icons/bold";
  import Code from "@lucide/svelte/icons/code";
  import Heading1 from "@lucide/svelte/icons/heading-1";
  import Heading2 from "@lucide/svelte/icons/heading-2";
  import Heading3 from "@lucide/svelte/icons/heading-3";
  import Image from "@lucide/svelte/icons/image";
  import Italic from "@lucide/svelte/icons/italic";
  import List from "@lucide/svelte/icons/list";
  import ListOrdered from "@lucide/svelte/icons/list-ordered";
  import Minus from "@lucide/svelte/icons/minus";
  import Quote from "@lucide/svelte/icons/quote";
  import SquareCode from "@lucide/svelte/icons/square-code";
  import Strikethrough from "@lucide/svelte/icons/strikethrough";
  import Type from "@lucide/svelte/icons/type";
  import type { Component } from "svelte";

  const icons: Record<string, Component<any>> = {
    "i-lucide-bold": Bold,
    "i-lucide-code": Code,
    "i-lucide-heading-1": Heading1,
    "i-lucide-heading-2": Heading2,
    "i-lucide-heading-3": Heading3,
    "i-lucide-image": Image,
    "i-lucide-italic": Italic,
    "i-lucide-list": List,
    "i-lucide-list-ordered": ListOrdered,
    "i-lucide-minus": Minus,
    "i-lucide-quote": Quote,
    "i-lucide-square-code": SquareCode,
    "i-lucide-strikethrough": Strikethrough,
    "i-lucide-type": Type,
  };

  let { name }: { name?: string } = $props();
  const Icon = $derived(name ? icons[name] : undefined);
</script>

{#if Icon}<Icon aria-hidden="true" data-slot="icon" width="1em" height="1em" />{/if}
