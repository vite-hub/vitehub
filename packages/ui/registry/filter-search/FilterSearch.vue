<script setup lang="ts">
import "../core/vitehub.css";
import "./filter-search.css";
import { LoaderCircle, X } from "@lucide/vue";
import { ChoicesInput, ChoicesInputClear, ChoicesInputError, ChoicesInputField, ChoicesInputStatus } from "@vite-hub/ui/headless";
import { computed, useSlots } from "vue";
import type { FilterSearchProps, FilterSearchSlots } from "./types.ts";

defineOptions({ name: "FilterSearch" });
const { choices, label = "Search", clearLabel = "Clear", placeholder, size = "md" } = defineProps<FilterSearchProps>();
defineSlots<FilterSearchSlots>();
const slots = useSlots();
const loading = computed(() => choices.status.value === "thinking");
const empty = computed(() => choices.text.value === "");
</script>

<template>
  <ChoicesInput :choices="choices">
    <template #render="{ props: part, children }">
      <div v-bind="part" data-slot="filter-search" :data-size="size"><component :is="children" /></div>
    </template>
    <div data-slot="filter-search-control" :data-leading="slots.leading ? '' : undefined">
      <ChoicesInputField :label="label">
        <template #render="{ props: part }">
          <input v-bind="part" data-slot="filter-search-input" :placeholder="placeholder">
        </template>
      </ChoicesInputField>
      <span v-if="slots.leading" data-slot="filter-search-leading"><slot name="leading" /></span>
      <span data-slot="filter-search-trailing">
        <slot v-if="loading" name="loading-icon"><LoaderCircle data-slot="filter-search-spinner" aria-hidden="true" /></slot>
        <ChoicesInputClear v-else-if="!empty" :label="clearLabel">
          <template #render="{ props: part, children }">
            <button v-bind="part" data-slot="filter-search-clear"><component :is="children" /></button>
          </template>
          <slot name="clear-icon"><X aria-hidden="true" /></slot>
        </ChoicesInputClear>
        <slot name="trailing" />
      </span>
    </div>
    <ChoicesInputStatus>
      <template #render="{ props: part, children }">
        <div v-bind="part" data-slot="filter-search-status"><component :is="children" /></div>
      </template>
    </ChoicesInputStatus>
    <ChoicesInputError>
      <template #render="{ props: part, children }">
        <p v-bind="part" data-slot="filter-search-error"><component :is="children" /></p>
      </template>
      <template #default="{ error }">
        <slot name="error" :error="error">{{ error?.message ?? "Something went wrong" }}</slot>
      </template>
    </ChoicesInputError>
  </ChoicesInput>
</template>
