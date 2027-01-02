<script module lang="ts">
  type RollNumberFn = typeof import("../../../src/motion/helpers/number.ts").rollNumber;

  let loadedRollNumber: RollNumberFn | undefined;
  let pendingRollNumber: Promise<RollNumberFn> | undefined;

  function loadRollNumber(): Promise<RollNumberFn> {
    return (pendingRollNumber ??= import("../../../src/motion/helpers/number.ts").then(
      (motion) => (loadedRollNumber = motion.rollNumber),
      (error) => {
        pendingRollNumber = undefined;
        throw error;
      },
    ));
  }

  function isMotionOff(element: Element): boolean {
    let node: Element | null = element;
    while (node) {
      if (node.closest('[data-motion="none"]')) return true;
      const root = node.getRootNode();
      node = root instanceof ShadowRoot ? root.host : null;
    }
    return false;
  }
</script>

<script lang="ts">
  import "../motion.css";
  import { untrack } from "svelte";
  import type { Snippet } from "svelte";
  import { createAttachmentKey } from "svelte/attachments";
  import type { Attachment } from "svelte/attachments";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { RollNumberProps, RollNumberSlots } from "../types.ts";

  let { value, format, text, render, ...rest }: SvelteProps<RollNumberProps, NoEmits, RollNumberSlots<Snippet>> & Omit<HTMLAttributes<HTMLElement>, "children"> = $props();

  const show = (next: number) => text ?? (format ?? String)(next);
  const seed = untrack(() => show(value));
  const roll: Attachment<HTMLElement> = (element) => {
    const initial = untrack(() => ({ value, text: show(value) }));
    if (element.textContent !== initial.text) element.textContent = initial.text;
    let shownValue = initial.value;
    let shownText = initial.text;
    let seeded = false;
    let runId = 0;
    let active = true;

    const setPlainText = (nextValue: number, nextText: string) => {
      if (element.textContent !== nextText) element.textContent = nextText;
      shownValue = nextValue;
      shownText = nextText;
    };
    const applyRoll = (fn: RollNumberFn, nextValue: number, prevValue: number, prevText: string, formatValue: (n: number) => string) => {
      if (!seeded) {
        fn(element, prevValue, () => prevText);
        seeded = true;
      }
      fn(element, nextValue, formatValue);
      shownValue = nextValue;
      shownText = formatValue(nextValue);
    };

    $effect(() => {
      const currentValue = value;
      const currentText = text;
      const currentFormat = format;
      const formatValue = (next: number) => currentText ?? (currentFormat ?? String)(next);
      const nextText = formatValue(currentValue);
      const generation = ++runId;
      if (nextText === shownText && currentValue === shownValue) return;
      const prevValue = shownValue;
      const prevText = shownText;
      if (loadedRollNumber) {
        applyRoll(loadedRollNumber, currentValue, prevValue, prevText, formatValue);
        return;
      }
      if (!element.isConnected || typeof requestAnimationFrame !== "function" || isMotionOff(element)) {
        setPlainText(currentValue, nextText);
        return;
      }
      void loadRollNumber().then(
        (fn) => {
          if (!active || generation !== runId) return;
          applyRoll(fn, currentValue, prevValue, prevText, formatValue);
        },
        () => {
          if (!active || generation !== runId) return;
          setPlainText(currentValue, nextText);
        },
      );
    });

    return () => {
      active = false;
    };
  };
</script>

{#snippet children()}{seed}{/snippet}

{#if render}{@render render({ props: { ...rest, "data-slot": "roll-number", [createAttachmentKey()]: roll }, children })}{:else}<span {...rest} data-slot="roll-number" {@attach roll}>{seed}</span>{/if}
