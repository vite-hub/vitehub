<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed, shallowReactive, useId, watch } from "vue";

import type { ConsoleAccessApp, ConsoleAccessReport, ConsoleMemberAccess } from "../client/member-access";
import { accessApps, accessProblem, offeredSections, sectionLabel, sectionLimit, sectionModeOf, withSectionMode } from "../client/member-access";
import ConsoleCheckbox from "./console-checkbox.vue";
import Icon from "./console-icon.vue";
import ConsoleRadioGroup from "./console-radio-group.vue";

const props = defineProps<{
  apps: ConsoleAccessApp[];
  loadSections: (projectId: string) => Promise<ConsoleAccessReport>;
  disabled?: boolean;
}>();
const access = defineModel<ConsoleMemberAccess>({ required: true });

const base = useId();
const reported = shallowReactive(new Map<string, { report?: ConsoleAccessReport, problem?: string, loading?: boolean }>());
const scopes = [
  { label: "Read all apps", value: "read", description: "Sees every app and section, and changes nothing." },
  { label: "Write all apps", value: "write", description: "Changes every app, also apps linked later." },
  { label: "Selected apps", value: "some", description: "Leave all unchecked to block app access." },
];
const appModes = [
  { label: "App's sections", value: "app" },
  { label: "Choose sections", value: "pick" },
];
const contentModes = [
  { label: "Off", value: "off" },
  { label: "Read", value: "read" },
  { label: "Edit", value: "edit" },
  { label: "Full", value: "full" },
] as const;

const sectionModes = contentModes.filter(mode => mode.value !== "edit");

const listed = computed(() => accessApps(props.apps, access.value));
const problem = computed(() => accessProblem(access.value, listed.value));
const scope = computed({
  get: () => access.value.projectIds ? "some" : access.value.write ? "write" : "read",
  set: (value: string) => {
    access.value = value === "some" ? { projectIds: access.value.projectIds ?? [], projectSections: access.value.projectSections } : { projectIds: null, projectSections: {}, ...(value === "write" ? { write: true } : {}) };
  },
});

function selected(id: string): boolean {
  return access.value.projectIds?.includes(id) ?? false;
}

function sectionsWithout(id: string): Record<string, string[]> {
  return Object.fromEntries(Object.entries(access.value.projectSections).filter(([key]) => key !== id));
}

function toggle(id: string, on: boolean): void {
  const ids = access.value.projectIds ?? [];
  access.value = on ? { ...access.value, projectIds: [...new Set([...ids, id])] } : { ...access.value, projectIds: ids.filter(item => item !== id), projectSections: sectionsWithout(id) };
}

function appMode(id: string): string {
  return id in access.value.projectSections ? "pick" : "app";
}

function setAppMode(app: ConsoleAccessApp, value: string): void {
  const rest = sectionsWithout(app.id);
  access.value = { ...access.value, projectSections: value === "pick" ? { ...rest, [app.id]: access.value.projectSections[app.id] ?? [] } : rest };
  if (value === "pick") void load(app);
}

function modesOf(app: ConsoleAccessApp, section: string) {
  const report = reported.get(app.id)?.report;
  const modes = section === "content" ? contentModes : sectionModes;
  return modes.map(({ label, value }) => {
    if (value === "off") return { label, value, disabled: false };
    if (app.hosted) return { label, value, disabled: section !== "comments" };
    if (!report?.sections.includes(section)) return { label, value, disabled: true };
    const supported = report.supportedSectionLimits?.includes(sectionLimit(section, value)) ?? value !== "edit";
    return { label, value, disabled: !supported };
  });
}

function setSection(app: ConsoleAccessApp, section: string, value: string): void {
  const mode = modesOf(app, section).find(item => item.value === value && !item.disabled)?.value;
  if (!mode) return;
  const id = app.id;
  const list = access.value.projectSections[id] ?? [];
  access.value = { ...access.value, projectSections: { ...access.value.projectSections, [id]: withSectionMode(list, section, mode) } };
}

async function load(app: ConsoleAccessApp): Promise<void> {
  if (app.hosted || reported.get(app.id)?.report || reported.get(app.id)?.loading) return;
  reported.set(app.id, { loading: true });
  try {
    reported.set(app.id, { report: await props.loadSections(app.id) });
  }
  catch (error) {
    reported.set(app.id, { problem: error instanceof Error ? error.message : "The app did not answer." });
  }
}

function sectionsOf(app: ConsoleAccessApp) {
  const report = reported.get(app.id)?.report;
  const list = access.value.projectSections[app.id] ?? [];
  return offeredSections(app, report?.sections, list).map(section => {
    const modes = modesOf(app, section);
    const missing = report && !report.sections.includes(section);
    const unsupported = !missing && report?.supportedSectionLimits && modes.filter(mode => mode.disabled).map(mode => mode.label).join(", ");
    return { section, modes, missing, unsupported };
  });
}

watch(() => props.apps, () => {
  reported.clear();
  for (const app of listed.value) {
    if (appMode(app.id) === "pick") void load(app);
  }
}, { immediate: true });
</script>

<template>
  <div class="grid gap-4">
    <ConsoleRadioGroup v-model="scope" :items="scopes" variant="card" orientation="horizontal" fieldset-class="grid gap-2 sm:grid-cols-3" item-class="items-start" aria-label="Apps" :disabled="disabled" />

    <fieldset v-if="access.projectIds" class="grid gap-2" :disabled="disabled">
      <legend class="vitehub-account-label mb-1.5">Apps</legend>
      <p v-if="!listed.length" class="text-sm text-muted">This team has no apps yet.</p>
      <ul class="vitehub-account-list">
        <li v-for="app in listed" :key="app.id" class="grid gap-2 px-3.5 py-2.5">
          <div class="flex flex-wrap items-center gap-2">
            <ConsoleCheckbox :model-value="selected(app.id)" :label="app.name" :description="app.hosted ? 'Hosted Comments' : undefined" class="min-w-0 flex-1 wrap-anywhere max-sm:basis-full" @update:model-value="toggle(app.id, $event)" />
            <ConsoleRadioGroup v-if="selected(app.id)" :model-value="appMode(app.id)" :items="appModes" variant="segmented" :aria-label="`Sections of ${app.name}`" :disabled="disabled" @update:model-value="setAppMode(app, $event ?? 'app')" />
          </div>
          <div v-if="selected(app.id) && appMode(app.id) === 'pick'" class="grid gap-1.5 ps-7">
            <p v-if="reported.get(app.id)?.loading" class="text-xs text-muted" role="status">Asking {{ app.name }} for its sections…</p>
            <p v-else-if="reported.get(app.id)?.problem" role="alert" class="flex flex-wrap items-center gap-2 text-xs text-error">
              {{ reported.get(app.id)?.problem }}
              <Button data-variant="outline" type="button" data-size="xs" @click="load(app)"><span data-slot="label">Retry</span></Button>
            </p>
            <p v-else-if="!app.hosted && !reported.get(app.id)?.report?.supportedSectionLimits" class="text-xs text-muted">{{ app.name }} does not report which limits it supports. Update vite-hub in this app before setting limits.</p>
            <p v-if="reported.get(app.id)?.report && !sectionsOf(app).length" class="text-xs text-muted">{{ app.name }} reports no sections.</p>
            <div v-for="{ section, modes, missing, unsupported } in sectionsOf(app)" :key="section" class="flex flex-wrap items-center justify-between gap-2">
              <span :id="`${base}-${app.id}-${section}`" class="text-sm text-default">{{ sectionLabel(section) }}<span v-if="missing" class="text-xs text-muted"> · Not in the app now</span></span>
              <ConsoleRadioGroup :model-value="sectionModeOf(access.projectSections[app.id] ?? [], section)" :items="modes" variant="segmented" :aria-labelledby="`${base}-${app.id}-${section}`" :disabled="disabled" @update:model-value="setSection(app, section, $event ?? 'off')" />
              <p v-if="unsupported" class="basis-full text-xs text-muted">{{ app.name }} does not support {{ unsupported }} for {{ sectionLabel(section) }}.</p>
              <p v-else-if="section === 'content' && modes.every(mode => !mode.disabled)" class="basis-full text-xs text-muted">Edit lets members change drafts. Full also lets them publish and schedule changes.</p>
            </div>
          </div>
        </li>
      </ul>
      <p v-if="problem" role="alert" class="text-xs text-error">{{ problem }}</p>
    </fieldset>

    <p class="flex gap-2 text-xs text-pretty text-muted">
      <Icon name="i-lucide-info" class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span>You see the sections available to you. Each app can give a member less access. The Comments setting also applies on the site. Site access controls guest invites. Older apps block members with section limits.</span>
    </p>
  </div>
</template>
