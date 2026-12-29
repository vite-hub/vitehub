<script setup lang="ts">
import { CopyButton, TabList } from "@vite-hub/ui";
import { highlightedPreClass, plainLines } from "~/utils/highlight-plain";
import { demoFinal, demoHosts, demoItems, demoPanes, demoSurfaceLabel, demoTabs, isLandingDemoName, loadLandingDemo } from "~/utils/landing-demo/runtime";
import type { ChatMessage, DemoPane, DemoTab, ResultRow, SurfaceLine } from "~/utils/landing-demo/runtime";

const SearchDemo = defineAsyncComponent(() => import("~/components/landing/SearchDemo.vue"));

const props = defineProps<{
  name: string;
}>();

if (!isLandingDemoName(props.name)) throw new Error(`No landing demo named "${props.name}".`);
const name = props.name;
const framework = useFramework();
const frameworkKey = computed(() => (framework.value === "Nuxt" ? "nuxt" : "vite"));
const configPath = computed(() => (framework.value === "Nuxt" ? "nuxt.config.ts" : "vite.config.ts"));

const highlightPath = `/api/_docs/landing-demo/${name}.json`;
if (import.meta.server) prerenderRoutes([highlightPath]);
const highlightedRequest = useAsyncData(
  `landing-demo-${name}`,
  () => $fetch<Record<string, string[]>>(highlightPath),
);
const [spec, { data: highlighted }] = await Promise.all([loadLandingDemo(name), highlightedRequest]);
const { tabs, at } = demoTabs(spec);
const panes = demoPanes(tabs);
const linesOf = (id: string, code: string) => highlighted.value?.[id] ?? plainLines(code);

const final = demoFinal<object>(spec.steps);
const patched = <T extends { id: string }>(item: T): T => ({ ...item, ...final.patches.get(item.id) });
const items = demoItems(spec, at);
const itemsById = new Map(items.map((item) => [item.id, item]));
const selected = ref(items[0]?.id);
const optionId = (id: string) => `vh-demo-${name}-${id}`;

const lit = computed(() => {
  const places = (itemsById.get(selected.value ?? "")?.lines ?? []).map((index) => at[index]).filter((place) => place && place[1] >= 0);
  return new Set(places.map((place) => `${place![0]}:${place![1]}`));
});
const published = ref(true);
const removedLine = computed(() => published.value ? undefined : itemsById.get("draft")?.primary?.join(":"));
const openTab = ref(items[0]?.primary?.[0] ?? 0);
const tabLabel = (tab: DemoTab) => (tab.kind === "config" ? configPath.value : tab.path.split("/").at(-1) ?? tab.path);
const tabItems = computed(() => tabs.map((tab, index) => ({ label: tabLabel(tab), value: String(index) })));
const selectedTab = computed({
  get: () => String(openTab.value),
  set: (value: string) => {
    openTab.value = Number(value);
  },
});
const openPane = computed(() => panes.find((pane) => paneOn(pane)));
const openPath = computed(() => openPane.value?.path ?? "");
const copied = computed(() => openPane.value?.code.split("\n").filter((_, index) => removedLine.value !== `${openPane.value!.tab}:${index}`).join("\n") ?? "");
const paneOn = (pane: DemoPane) => pane.tab === openTab.value && (!pane.framework || pane.framework === frameworkKey.value);

const rowTone = (row: ResultRow) => (row.verdict === "allow" ? "ok" : row.verdict === "deny" ? "err" : row.tone);
const rows = spec.type === "code-result" || spec.type === "rule" ? spec.rows.map(patched) : [];
const messages = spec.type === "chat" ? spec.messages : [];
const surfaces = spec.type === "pins"
  ? spec.surfaces.map((surface) => ({ ...surface, lines: surface.lines.filter((line) => !line.hidden || final.shown.has(line.id)).map(patched) }))
  : [];

function describe(id: string): string {
  const row = rows.find((item) => item.id === id);
  if (row) return [row.who, row.req, row.status].filter(Boolean).join(" · ");
  const message: ChatMessage | undefined = messages.find((item) => item.id === id);
  if (message) return message.role === "tool" ? [message.name, message.status].filter(Boolean).join(" · ") : `${message.who ?? message.role}: ${message.text}`;
  const line: SurfaceLine | undefined = surfaces.flatMap((surface) => surface.lines).find((item) => item.id === id);
  return line ? [line.text, line.tag].filter(Boolean).join(" · ") : id;
}

const status = computed(() => {
  const index = items.findIndex((item) => item.id === selected.value);
  if (index < 0) return spec.label;
  const primary = items[index]?.primary;
  const tab = primary && tabs[primary[0]];
  const where = primary && tab?.kind === "file" ? ` · ${tabLabel(tab)} line ${primary[1] + 1}` : "";
  return `Step ${index + 1} of ${items.length}: ${describe(selected.value!)}${where}`;
});

const code = useTemplateRef<HTMLElement>("code");
async function select(id: string) {
  const item = itemsById.get(id);
  if (!item) return;
  selected.value = id;
  if (item.primary) openTab.value = item.primary[0];
  await nextTick();
  const pane = code.value?.querySelector<HTMLElement>(".vh-demo-pane.is-on");
  const line = pane?.querySelector<HTMLElement>(".vh-demo-ln.is-hot");
  if (!pane || !line || pane.scrollHeight <= pane.clientHeight + 1) return;
  const bounds = pane.getBoundingClientRect();
  const mark = line.getBoundingClientRect();
  if (mark.top < bounds.top || mark.bottom > bounds.bottom) pane.scrollTo({ top: pane.scrollTop + mark.top - bounds.top - pane.clientHeight / 3, behavior: "instant" });
}

const out = useTemplateRef<HTMLElement>("out");
function onKeydown(event: KeyboardEvent) {
  const index = items.findIndex((item) => item.id === selected.value);
  const next = event.key === "ArrowDown" ? index + 1
    : event.key === "ArrowUp" ? index - 1
      : event.key === "Home" ? 0
        : event.key === "End" ? items.length - 1
          : event.key === "Enter" || event.key === " " ? index
            : undefined;
  if (next === undefined) return;
  event.preventDefault();
  const item = items[Math.min(Math.max(next, 0), items.length - 1)];
  if (!item) return;
  void select(item.id);
  out.value?.querySelector<HTMLElement>(`#${CSS.escape(optionId(item.id))}`)?.focus();
}

const option = (id: string) => ({
  id: optionId(id),
  role: "option",
  "aria-selected": itemsById.has(id) ? selected.value === id : undefined,
  "aria-disabled": itemsById.has(id) ? undefined : true,
  tabindex: !itemsById.has(id) ? undefined : selected.value === id ? 0 : -1,
  "data-focus-inset": "",
  onClick: () => select(id),
});

const hosts = demoHosts(name, spec);
</script>

<template>
  <figure class="vh-demo not-prose" :aria-label="spec.summary">
    <div class="vh-demo-frame">
      <div class="vh-demo-head">
        <TabList v-model="selectedTab" :items="tabItems" class="vh-demo-tabs font-mono" aria-label="Example files" />
        <CopyButton v-if="openPane" :key="openPane.id" :value="copied" size="xs" :aria-label="`Copy ${openPath}`" />
      </div>
      <div class="vh-demo-sub">
        <span class="vh-demo-path">{{ openPath }}</span>
        <FrameworkSwitch v-if="tabs[openTab]?.kind === 'config'" />
        <span class="vh-demo-label">{{ spec.label }}</span>
      </div>
      <div class="vh-demo-body">
        <div ref="code" class="vh-demo-code">
          <pre
            v-for="pane in panes"
            :key="pane.id"
            class="vh-demo-pane"
            :class="[highlightedPreClass, { 'is-on': paneOn(pane) }]"
            :aria-hidden="!paneOn(pane)"
            :tabindex="paneOn(pane) ? 0 : undefined"
            role="region"
            :aria-label="pane.path"
          ><code><span
            v-for="(line, index) in linesOf(pane.id, pane.code)"
            :key="index"
            class="vh-demo-ln"
            :class="{ 'is-hot': !pane.framework && lit.has(`${pane.tab}:${index}`), 'is-removed': removedLine === `${pane.tab}:${index}` }"
            :data-line="index"
            v-html="line || ' '"
          /></code></pre>
        </div>

        <SearchDemo v-if="name === 'search'" v-model:published="published" class="vh-demo-out" @select="select" />
        <div v-else ref="out" class="vh-demo-out">
          <p class="vh-demo-status" aria-live="polite">{{ status }}</p>

          <ol v-if="rows.length" class="vh-demo-rows" role="listbox" aria-label="Result" @keydown="onKeydown">
            <li v-for="row in rows" :key="row.id" class="vh-demo-row vh-demo-option" v-bind="option(row.id)">
              <div class="vh-demo-row-top">
                <span v-if="row.who" class="vh-demo-row-who">{{ row.who }}</span>
                <span class="vh-demo-row-req">{{ row.req }}</span>
                <span v-if="row.status" class="vh-demo-row-status" :class="rowTone(row) && `is-${rowTone(row)}`">{{ row.status }}</span>
              </div>
              <div v-if="row.body" class="vh-demo-row-body">{{ row.body }}</div>
              <div v-if="row.note" class="vh-demo-row-note">{{ row.note }}</div>
            </li>
          </ol>

          <ol v-else-if="messages.length" class="vh-demo-chat" role="listbox" aria-label="Conversation" @keydown="onKeydown">
            <li v-for="message in messages" :key="message.id" class="vh-demo-msg vh-demo-option" :class="`is-${message.role}`" v-bind="option(message.id)">
              <div v-if="message.role === 'tool'" class="vh-demo-tool">
                <div class="vh-demo-tool-head">
                  <span class="vh-demo-tool-name">{{ message.name }}</span>
                  <span v-if="message.status" class="vh-demo-row-status" :class="message.tone && `is-${message.tone}`">{{ message.status }}</span>
                </div>
                <div class="vh-demo-tool-io">{{ message.input }}<template v-if="message.output"><br><span class="vh-demo-arrow">→</span> <span :class="message.tone && `is-${message.tone}`">{{ message.output }}</span></template></div>
              </div>
              <template v-else>
                <span v-if="message.who" class="vh-demo-msg-who">{{ message.who }}</span>
                <span class="vh-demo-msg-text">{{ message.text }}</span>
              </template>
            </li>
          </ol>

          <div v-else class="vh-demo-surfaces" :class="{ 'is-two': surfaces.length > 1 }" role="listbox" aria-label="Result" @keydown="onKeydown">
            <div v-for="surface in surfaces" :key="surface.id" class="vh-demo-surface" role="group" :aria-label="demoSurfaceLabel(surface)">
              <div class="vh-demo-surface-title" aria-hidden="true">
                <span>{{ surface.title }}</span><span v-if="surface.meta">{{ surface.meta }}</span>
              </div>
              <div class="vh-demo-surface-lines">
                <div v-for="line in surface.lines" :key="line.id" class="vh-demo-sl vh-demo-option" :class="{ 'is-dim': line.cls === 'dim' }" v-bind="option(line.id)">
                  <span v-if="line.box !== undefined" class="vh-demo-box" :class="{ 'is-on': line.box }" aria-hidden="true" />
                  <span class="vh-demo-sl-text">{{ line.text }}</span>
                  <span data-slot="vh-badge" v-if="line.tag" class="vh-demo-tag">{{ line.tag }}</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <ul v-if="hosts.length" class="vh-demo-hosts" aria-label="Hosts">
        <li v-for="row in hosts" :key="row.host" :class="{ 'is-off': row.status === 'not supported' }">
          <span class="vh-demo-host">{{ row.host }}</span>
          <span class="vh-demo-provider">{{ row.provider }}</span>
          <span data-slot="vh-badge" v-if="row.status" class="vh-demo-host-status">{{ row.status }}</span>
        </li>
      </ul>
    </div>
  </figure>
</template>

<style scoped>
.vh-demo {
  margin: 0;
}

.vh-demo-frame {
  container-type: inline-size;
  overflow: hidden;
  border: 1px solid var(--ui-border);
  border-radius: calc(var(--ui-radius) * 2);
  background: var(--ui-bg);
}

.vh-demo-head {
  display: flex;
  min-height: 2.5rem;
  align-items: center;
  gap: 0.5rem;
  border-bottom: 1px solid var(--ui-border);
  padding-right: 0.5rem;
}

.vh-demo-tabs {
  min-width: 0;
  flex: 1;
  overflow-x: auto;
  scrollbar-width: none;
}

.vh-demo-sub {
  display: flex;
  min-height: 2.25rem;
  align-items: center;
  gap: 1rem;
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
  padding: 0 0.875rem;
  color: var(--ui-text-muted);
  font-family: var(--font-mono);
  font-size: 0.75rem;
}

.vh-demo-path {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vh-demo-label {
  margin-left: auto;
  white-space: nowrap;
}

@container (max-width: 30rem) {
  .vh-demo-label {
    display: none;
  }
}

.vh-demo-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
}

@container (min-width: 47.5rem) {
  .vh-demo-body {
    grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
  }

  .vh-demo-code {
    border-right: 1px solid var(--ui-border);
    border-bottom: 0;
  }
}

/* Every pane sits in one grid cell, so the code area keeps the height of the tallest file while tabs switch. A pane
   shows 16 lines at most, and a longer file scrolls inside it. */
.vh-demo-code {
  display: grid;
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
}

.vh-demo-pane {
  grid-area: 1 / 1;
  max-height: calc(16 * 1.7em + 1.5rem);
  margin: 0;
  overflow: hidden auto;
  overscroll-behavior: contain;
  border: 0;
  background: transparent;
  padding: 0.75rem 0;
  font-family: var(--font-mono);
  font-size: 0.8125rem;
  line-height: 1.7;
  tab-size: 2;
  scrollbar-width: thin;
}

.vh-demo-pane:not(.is-on) {
  visibility: hidden;
  pointer-events: none;
}

/* The whole file shows: long lines wrap with a hanging indent, since a hidden sideways scroll is easy to miss. */
.vh-demo-ln {
  display: block;
  min-height: 1.7em;
  padding-left: calc(0.875rem + 4ch);
  padding-right: 0.875rem;
  overflow-wrap: anywhere;
  text-indent: -4ch;
  white-space: pre-wrap;
  box-shadow: inset 2px 0 0 transparent;
}

.vh-demo-ln.is-hot {
  background-image: linear-gradient(var(--vh-line-mark), var(--vh-line-mark));
  box-shadow: inset 2px 0 0 var(--ui-text-highlighted);
}

.vh-demo-ln.is-removed {
  opacity: 0.6;
  text-decoration: line-through;
}

.vh-demo-out {
  display: grid;
  min-width: 0;
  align-content: start;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.625rem;
  padding: 0.875rem;
}

/* One line, always: a long step label is cut, so picking a step never moves the rows below. */
.vh-demo-status {
  margin: 0;
  overflow: hidden;
  color: var(--ui-text-muted);
  font-size: 0.75rem;
  line-height: 1.25rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vh-demo-rows,
.vh-demo-chat {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.5rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.vh-demo-option[aria-selected] {
  cursor: pointer;
}

.vh-demo-option[aria-selected="false"]:hover {
  background: var(--ui-bg-elevated);
}

.vh-demo-row {
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius);
  padding: 0.5rem 0.625rem;
  font-family: var(--font-mono);
  font-size: 0.8125rem;
  line-height: 1.55;
}

.vh-demo-row[aria-selected="true"],
.vh-demo-msg[aria-selected="true"] .vh-demo-tool,
.vh-demo-msg.is-agent[aria-selected="true"],
.vh-demo-sl[aria-selected="true"] {
  border-color: var(--ui-border-inverted);
  background: var(--ui-bg-elevated);
}

.vh-demo-row-top,
.vh-demo-tool-head {
  display: flex;
  align-items: baseline;
  gap: 0.625rem;
}

.vh-demo-row-who {
  color: var(--ui-text-muted);
  font-family: var(--font-sans);
  white-space: nowrap;
}

.vh-demo-row-req {
  min-width: 0;
  color: var(--ui-text-highlighted);
  overflow-wrap: anywhere;
}

.vh-demo-row-status {
  margin-left: auto;
  color: var(--ui-text-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.vh-demo .is-ok {
  color: var(--vh-text-success);
}

.vh-demo .is-err {
  color: var(--vh-text-error);
}

.vh-demo-row-body {
  margin-top: 0.25rem;
  white-space: pre-wrap;
  word-break: break-word;
}

.vh-demo-row-note {
  margin-top: 0.25rem;
  color: var(--ui-text-muted);
  font-family: var(--font-sans);
}

.vh-demo-msg {
  display: grid;
  max-width: 92%;
  gap: 3px;
  border-radius: var(--ui-radius);
}

.vh-demo-msg.is-user {
  justify-self: end;
  text-align: right;
}

.vh-demo-msg.is-tool {
  max-width: 100%;
}

.vh-demo-msg.is-agent {
  padding: 0.25rem 0.375rem;
}

.vh-demo-msg-who {
  color: var(--ui-text-dimmed);
  font-family: var(--font-mono);
  font-size: 0.75rem;
}

.vh-demo-msg-text {
  color: var(--ui-text-highlighted);
  font-size: 0.8125rem;
  line-height: 1.55;
}

.vh-demo-msg.is-user .vh-demo-msg-text {
  border-radius: calc(var(--ui-radius) * 2);
  background: var(--ui-bg-elevated);
  padding: 0.4375rem 0.625rem;
  text-align: left;
}

.vh-demo-msg.is-user[aria-selected="true"] .vh-demo-msg-text {
  box-shadow: inset 0 0 0 1px var(--ui-border-inverted);
}

.vh-demo-tool {
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius);
  font-family: var(--font-mono);
  font-size: 0.8125rem;
  line-height: 1.55;
}

.vh-demo-tool-head {
  padding: 0.375rem 0.625rem;
}

.vh-demo-tool-name {
  color: var(--ui-text-highlighted);
}

.vh-demo-tool-io {
  padding: 0 0.625rem 0.4375rem;
  word-break: break-word;
}

.vh-demo-arrow {
  color: var(--ui-text-dimmed);
}

.vh-demo-surfaces {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.625rem;
}

@container (min-width: 30rem) {
  .vh-demo-surfaces.is-two {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.vh-demo-surface {
  overflow: hidden;
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius);
  padding-bottom: 0.625rem;
}

.vh-demo-surface-title {
  display: flex;
  gap: 0.5rem;
  border-bottom: 1px solid var(--ui-border-muted);
  padding: 0.375rem 0.625rem;
  color: var(--ui-text-muted);
  font-family: var(--font-mono);
  font-size: 0.75rem;
  line-height: 1.4;
}

.vh-demo-surface-title span:last-child {
  margin-left: auto;
}

.vh-demo-surface-lines {
  display: grid;
  gap: 2px;
  padding: 0.5rem 0.375rem 0;
  font-size: 0.8125rem;
  line-height: 1.55;
}

.vh-demo-sl {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  border-radius: calc(var(--ui-radius) * 0.75);
  padding: 0.125rem 0.25rem;
}

.vh-demo-sl.is-dim {
  color: var(--ui-text-dimmed);
}

/* A picture of a checked item in the sample app, not a control. */
.vh-demo-box {
  position: relative;
  width: 12px;
  height: 12px;
  flex: none;
  border-radius: 3px;
  box-shadow: inset 0 0 0 1.5px var(--ui-text-dimmed);
}

.vh-demo-box.is-on {
  background: var(--ui-text-highlighted);
  box-shadow: none;
}

.vh-demo-box.is-on::after {
  position: absolute;
  top: 1.5px;
  left: 4px;
  width: 3px;
  height: 6px;
  border: solid var(--ui-bg);
  border-width: 0 1.5px 1.5px 0;
  content: "";
  rotate: 45deg;
}

.vh-demo-sl:has(.vh-demo-box.is-on) .vh-demo-sl-text {
  color: var(--ui-text-muted);
  text-decoration: line-through;
}

.vh-demo-sl-text {
  min-width: 0;
}

.vh-demo-tag {
  margin-left: auto;
  flex: none;
}

/* Hosts, their provider, and what the host needs, as rows in one tone: no row looks like a link. */
.vh-demo-hosts {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr) max-content;
  column-gap: 1.5rem;
  margin: 0;
  border-top: 1px solid var(--ui-border);
  padding: 0.25rem 0.875rem;
  font-size: 0.8125rem;
  list-style: none;
}

.vh-demo-hosts > li {
  display: grid;
  grid-column: 1 / -1;
  grid-template-columns: subgrid;
  align-items: center;
  border-bottom: 1px solid var(--ui-border-muted);
  padding: 0.375rem 0;
}

.vh-demo-hosts > li:last-child {
  border-bottom: 0;
}

.vh-demo-host {
  color: var(--ui-text-highlighted);
}

.vh-demo-provider {
  color: var(--ui-text-muted);
}

.vh-demo-hosts .is-off .vh-demo-host {
  color: var(--ui-text-dimmed);
}

.vh-demo-host-status {
  grid-column: 3;
  justify-self: end;
}

@container (max-width: 30rem) {
  .vh-demo-hosts {
    grid-template-columns: minmax(0, 1fr) max-content;
  }

  .vh-demo-provider {
    grid-column: 1;
    grid-row: 2;
  }

  .vh-demo-host-status {
    grid-column: 2;
    grid-row: 1 / span 2;
  }
}
</style>
