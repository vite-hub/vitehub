<script setup lang="ts">
import { Rocket } from "@lucide/vue";
import { h, ref } from "vue";
import type { FunctionalComponent } from "vue";
import { AppShell, type AppShellGroup } from "../../../registry/app-shell/index.ts";

const collapsed = ref(true);
const current = ref("#deploys");
const asked = ref(0);
const frame = "contain: layout; height: 16rem; overflow: hidden";
const groups: AppShellGroup[] = [
  { items: [{ title: "Deploys", href: "#deploys", icon: Rocket, badge: "new" }, { title: "Plain" }] },
  { label: "More", items: [{ title: "Settings", children: [{ title: "General", href: "#general" }, { title: "Domains", href: "#domains" }] }] },
];
const Link: FunctionalComponent<{ to?: string }> = ({ to }, { attrs, slots }) => h("a", { ...attrs, "href": to, "data-link": "" }, slots.default?.());
Link.props = ["to"];
</script>

<template>
  <div data-slot="example-app-shell-states">
    <button data-slot="example-parent" type="button" @click="collapsed = !collapsed">{{ collapsed ? "Parent: collapsed" : "Parent: open" }}</button>
    <div data-slot="example-bound" :style="frame">
      <AppShell v-model:collapsed="collapsed" :current="current" :groups="groups" title="Bound">
        <template #logo><span data-slot="example-logo">L</span></template>
        <template #header><h2 data-slot="example-header">{{ current }}</h2></template>
        <template #actions><button data-slot="example-go" type="button" @click="current = '#domains'">Go to domains</button></template>
        <template #footer><span data-slot="example-footer">Footer</span></template>
        <p>Bound</p>
      </AppShell>
    </div>
    <div data-slot="example-linked" :style="frame">
      <AppShell current="#deploys" default-collapsed :groups="groups" heading="Linked" :link="Link" title="Linked">
        <p>Linked</p>
      </AppShell>
    </div>
    <div data-slot="example-refused" :style="frame">
      <AppShell :collapsed="true" :groups="groups" heading="Refused" title="Refused" @update:collapsed="asked += 1">
        <p data-slot="example-asked">Asked {{ asked }}</p>
      </AppShell>
    </div>
  </div>
</template>
