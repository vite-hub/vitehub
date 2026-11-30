<script setup lang="ts">
import { Textarea } from "@ui-sdk/vue/textarea";
import { computed, nextTick, onMounted, ref, useAttrs, watch } from "vue";

/**
 * A ui-sdk `Textarea` with the props of Nuxt UI's `UTextarea` that the Console used. `class` goes to the wrapper and
 * the other attributes go to the `textarea`. `textareaClass` styles the `textarea` itself. `autoresize` grows the
 * textarea with its text, up to `maxrows` rows when set, as `UTextarea` did. `invalid` draws the error ring. The look
 * comes from `client/form.css`.
 */
export interface ConsoleTextareaProps {
  rows?: number;
  maxrows?: number;
  autoresize?: boolean;
  variant?: "outline" | "ghost" | "none";
  invalid?: boolean;
  autofocus?: boolean;
  textareaClass?: string;
}

defineOptions({ inheritAttrs: false });

const props = withDefaults(defineProps<ConsoleTextareaProps>(), { rows: 3, maxrows: 0, variant: "outline" });
const model = defineModel<string | null | undefined>();
const attrs = useAttrs();

const root = ref<HTMLElement>();
const textareaRef = ref<HTMLTextAreaElement>();
const text = computed(() => model.value ?? "");
const textareaAttrs = computed(() => {
  const { class: _class, style: _style, ...rest } = attrs;
  return rest;
});

function autoResize() {
  const textarea = textareaRef.value;
  if (!props.autoresize || !textarea) return;
  textarea.rows = props.rows;
  const overflow = textarea.style.overflow;
  textarea.style.overflow = "hidden";
  const styles = window.getComputedStyle(textarea);
  const paddingTop = Number.parseInt(styles.paddingTop);
  const paddingBottom = Number.parseInt(styles.paddingBottom);
  const padding = paddingTop + paddingBottom;
  const lineHeight = Number.parseInt(styles.lineHeight);
  const { scrollHeight } = textarea;
  const newRows = (scrollHeight - padding) / lineHeight;
  if (newRows > props.rows) textarea.rows = props.maxrows ? Math.min(newRows, props.maxrows) : newRows;
  textarea.style.overflow = overflow;
}

watch(text, () => nextTick(autoResize));

onMounted(() => {
  textareaRef.value = root.value?.querySelector("textarea") ?? undefined;
  if (props.autofocus) setTimeout(() => textareaRef.value?.focus(), 0);
  setTimeout(autoResize, 0);
});

defineExpose({ textareaRef });
</script>

<template>
  <div
    ref="root"
    data-console="textarea"
    :data-variant="variant"
    :data-invalid="invalid || undefined"
    :class="attrs.class"
    :style="attrs.style"
  >
    <Textarea
      v-bind="textareaAttrs"
      data-console="textarea-control"
      :data-focus-ring-frame="variant === 'outline' ? (invalid ? 'error' : '') : undefined"
      :model-value="text"
      :class="textareaClass"
      :rows="rows"
      @update:model-value="model = $event"
    />
  </div>
</template>
