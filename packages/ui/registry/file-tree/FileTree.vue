<script setup lang="ts">
import "../core/vitehub.css";
import "./file-tree.css";
import { type FileTreeModel, PierreFileTree } from "@vite-hub/ui/file-tree";
import { shallowRef, useTemplateRef } from "vue";
import type { FileTreeEmits, FileTreeExposed, FileTreeProps } from "./types.ts";

defineOptions({ name: "FileTree" });

const { model, options, paths = [], searchLabel = "Search files", selectedPath, defaultSelectedPath } = defineProps<FileTreeProps>();
const emit = defineEmits<FileTreeEmits>();
const viewerPath = shallowRef(defaultSelectedPath);
const tree = useTemplateRef<{ getModel: () => FileTreeModel }>("tree");

function select(path: string) {
  if (!model || defaultSelectedPath !== undefined) viewerPath.value = path;
  emit("update:selectedPath", path);
}

defineExpose<FileTreeExposed>({ getModel: () => tree.value?.getModel() });
</script>

<template>
  <PierreFileTree ref="tree" data-slot="file-tree" :model="model" :options="options" :paths="paths" :search-label="searchLabel" :selected-path="selectedPath ?? (model && defaultSelectedPath === undefined ? undefined : viewerPath)" @update:selected-path="select" />
</template>
