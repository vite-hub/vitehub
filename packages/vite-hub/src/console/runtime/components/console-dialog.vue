<script setup lang="ts">
import { portalTargetInjectionKey } from "@nuxt/ui/composables/usePortal";
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@ui-sdk/vue/alert-dialog";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/vue/dialog";
import type { DialogInitialFocus } from "@ui-sdk/vue/dialog";
import { computed, provide, useId } from "vue";

import Icon from "./console-icon.vue";

/**
 * A Console dialog on ui-sdk: a centered modal, or with `sheet` a panel on the right, or on the left with `sheet:
 * "left"`. It has the props and slots of Nuxt UI's `UModal` and `USlideover` that the Console used. The title, the
 * description, and a Close button make the header;
 * `body` and `footer` follow. `content` replaces all three and keeps the title and the description for screen readers.
 * `role="alertdialog"` renders an alert dialog, which an outside press does not close. The look comes from
 * `client/overlay.css`, and `ui` adds classes to each part.
 *
 * The dialog is in the top layer, so Nuxt UI menus and tooltips inside it teleport into its content, not into `body`.
 * Escape closes such a menu first and leaves the dialog open.
 */
export interface ConsoleDialogUI {
  backdrop?: string;
  content?: string;
  header?: string;
  title?: string;
  description?: string;
  body?: string;
  footer?: string;
}

const props = withDefaults(
  defineProps<{
    title?: string;
    description?: string;
    sheet?: boolean | "left";
    role?: "dialog" | "alertdialog";
    dismissible?: boolean;
    close?: boolean | { disabled?: boolean };
    initialFocus?: DialogInitialFocus;
    ui?: ConsoleDialogUI;
  }>(),
  { title: undefined, description: undefined, role: "dialog", dismissible: true, close: true, initialFocus: undefined, ui: () => ({}) },
);
const open = defineModel<boolean>("open", { default: false });
const emit = defineEmits<{ "after:leave": [] }>();
const slots = defineSlots<{
  body?(props: { close: () => void }): unknown;
  footer?(props: { close: () => void }): unknown;
  content?(props: { close: () => void }): unknown;
}>();

const alert = computed(() => props.role === "alertdialog");
const parts = computed(() =>
  alert.value
    ? { root: AlertDialog, backdrop: AlertDialogBackdrop, content: AlertDialogContent, title: AlertDialogTitle, description: AlertDialogDescription, close: AlertDialogClose }
    : { root: Dialog, backdrop: DialogBackdrop, content: DialogContent, title: DialogTitle, description: DialogDescription, close: DialogClose },
);
const container = typeof document === "undefined" ? undefined : document.body;
const portal = useId();
const portalTarget = `[data-console-portal="${portal}"]`;
provide(portalTargetInjectionKey, computed(() => portalTarget));

const header = computed(() => !slots.content && Boolean(props.title || props.description || props.close));
const closeDisabled = computed(() => typeof props.close === "object" && Boolean(props.close.disabled));

function close() {
  open.value = false;
}

function onOpenChange(next: boolean, details: { reason: string; cancel: () => void }) {
  if (!next && details.reason === "escape-key" && document.querySelector(`${portalTarget} [data-reka-popper-content-wrapper]`)) {
    details.cancel();
    return;
  }
  open.value = next;
}

function onOpenChangeComplete(next: boolean) {
  if (!next) emit("after:leave");
}
</script>

<template>
  <component
    :is="parts.root"
    :open="open"
    :dismissible="dismissible"
    :container="container"
    @open-change="onOpenChange"
    @open-change-complete="onOpenChangeComplete"
  >
    <component :is="parts.backdrop" class="console-dialog__backdrop" :class="[{ 'console-dialog__backdrop--sheet': sheet }, ui.backdrop]" />
    <component
      :is="parts.content"
      class="console-dialog"
      :class="[sheet ? 'console-dialog--sheet' : 'console-dialog--modal', { 'console-dialog--sheet-left': sheet === 'left' }, ui.content]"
      :data-console-portal="portal"
      :initial-focus="initialFocus"
    >
      <template v-if="!header">
        <component :is="parts.title" v-if="title" class="sr-only">{{ title }}</component>
        <component :is="parts.description" v-if="description" class="sr-only">{{ description }}</component>
      </template>
      <slot name="content" :close="close">
        <div v-if="header" class="console-dialog__header" :class="ui.header">
          <div v-if="title || description" class="console-dialog__wrapper">
            <component :is="parts.title" v-if="title" class="console-dialog__title" :class="ui.title">{{ title }}</component>
            <component :is="parts.description" v-if="description" class="console-dialog__description" :class="ui.description">
              {{ description }}
            </component>
          </div>
          <component :is="parts.close" v-if="close" aria-label="Close" class="console-dialog__close" :disabled="closeDisabled">
            <Icon name="i-lucide-x" class="console-dialog__close-icon" />
          </component>
        </div>
        <div v-if="slots.body" class="console-dialog__body" :class="ui.body">
          <slot name="body" :close="close" />
        </div>
        <div v-if="slots.footer" class="console-dialog__footer" :class="ui.footer">
          <slot name="footer" :close="close" />
        </div>
      </slot>
    </component>
  </component>
</template>
