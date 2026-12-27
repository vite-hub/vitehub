<script setup lang="ts">
import { ref } from "vue";
import { DocumentHeader, DocumentHeaderRow } from "../../../registry/document-header/index.ts";

const changes = ref<string[]>([]);
const refused = ref<string[]>([]);
</script>

<template>
  <div data-slot="example-document-header" style="max-width: 36rem">
    <div data-slot="example-bare"><DocumentHeader /></div>
    <div data-slot="example-title"><DocumentHeader title="Only a title" class="example-class" /></div>
    <div data-slot="example-heading">
      <DocumentHeader><template #title><h2 data-slot="example-heading-text">Custom heading</h2></template></DocumentHeader>
    </div>
    <div data-slot="example-actions">
      <DocumentHeader title="With actions"><template #actions><button type="button">Share</button></template></DocumentHeader>
    </div>
    <div data-slot="example-primary">
      <DocumentHeader title="Primary only"><DocumentHeaderRow label="Author">Ada Lovelace</DocumentHeaderRow></DocumentHeader>
    </div>
    <div data-slot="example-more">
      <DocumentHeader title="More only"><template #more><DocumentHeaderRow label="Slug">welcome</DocumentHeaderRow></template></DocumentHeader>
    </div>
    <div data-slot="example-full">
      <DocumentHeader title="Welcome to the blog" @update:expanded="changes.push(String($event))">
        <template #eyebrow><span data-slot="example-eyebrow">Blog / Drafts</span></template>
        <template #actions><button type="button">Share</button></template>
        <DocumentHeaderRow label="Author" control="author" description="Who wrote it">
          <input id="author" value="Ada Lovelace" />
          <template #icon><b data-slot="example-row-icon">@</b></template>
          <template #label-trailing><i data-slot="example-trailing">*</i></template>
        </DocumentHeaderRow>
        <DocumentHeaderRow label="Date" wide>12 March 2026</DocumentHeaderRow>
        <template #more>
          <DocumentHeaderRow label="Slug" error="Slug is taken" control="slug"><input id="slug" value="welcome" /></DocumentHeaderRow>
          <DocumentHeaderRow label="Summary" missing>Not set</DocumentHeaderRow>
        </template>
      </DocumentHeader>
      <output data-slot="example-changes">{{ `Changes: ${changes.join(", ")}` }}</output>
    </div>
    <div data-slot="example-labels">
      <DocumentHeader title="Custom words" more-label="Show details" less-label="Hide details" default-expanded>
        <template #more><DocumentHeaderRow label="Id">42</DocumentHeaderRow></template>
      </DocumentHeader>
    </div>
    <div data-slot="example-controlled">
      <DocumentHeader title="Controlled" :expanded="false" @update:expanded="refused.push(String($event))">
        <template #more><DocumentHeaderRow label="Id">7</DocumentHeaderRow></template>
      </DocumentHeader>
      <output data-slot="example-refused">{{ `Asked: ${refused.join(", ")}` }}</output>
    </div>
  </div>
</template>
