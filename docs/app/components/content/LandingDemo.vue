<script setup lang="ts">
// `:landing-demo{name="kv"}` is the demo frame in a primitive landing hero: the real files of the page in up to 3 tabs,
// beside what the lit lines produce. It plays once when it comes into view and rests on its final frame. The server
// renders that final frame, and every state of the demo has the same size, so nothing on the page moves while it
// plays or when a tab changes. Specs live in `app/utils/landing-demo/specs`.
import QueueStage from "~/components/landing-demo/QueueStage.vue";
import { highlightLines, highlightedPreClass, langOfPath, plainLines } from "~/utils/highlight";
import { demoState, demoTabs, isLandingDemoName, landingDemos, lastStepAt, rowAt, rowStates } from "~/utils/landing-demo";
import type { ChatMessage, DemoTab, ResultRow, SurfaceLine } from "~/utils/landing-demo";
import { useDemoPlayer } from "~/utils/landing-demo/player";
import { queueFrame, queuePlan } from "~/utils/landing-demo/queue";

const props = defineProps<{
  /** The primitive, such as "kv". It names a spec in `app/utils/landing-demo/specs`. */
  name: string;
}>();

if (!isLandingDemoName(props.name)) throw new Error(`No landing demo named "${props.name}".`);
const spec = landingDemos[props.name];
const { tabs, at } = demoTabs(spec);
const framework = useFramework();
const frameworkKey = computed(() => (framework.value === "Nuxt" ? "nuxt" : framework.value === "Nitro" ? "nitro" : "vite"));
const configPath = computed(() => (framework.value === "Nuxt" ? "nuxt.config.ts" : "vite.config.ts"));

// The code of every pane: each file, and the config once per framework. Each config variant gets a pane, so a
// framework switch cannot change the height either.
interface Pane { id: string; tab: number; code: string; path: string; framework?: "nuxt" | "nitro" | "vite" }
const panes = tabs.flatMap((tab, index): Pane[] => tab.kind === "file"
  ? [{ id: `${index}`, tab: index, code: tab.code, path: tab.path }]
  : (["nuxt", "nitro", "vite"] as const).map((key) => ({ id: `${index}:${key}`, tab: index, code: tab.config[key], path: key === "nuxt" ? "nuxt.config.ts" : "vite.config.ts", framework: key })));
const { data: highlighted } = await useAsyncData(`landing-demo-${props.name}`, async () =>
  Object.fromEntries(await Promise.all(panes.map(async (pane) => [pane.id, await highlightLines(pane.code, langOfPath(pane.path))] as const))));
const linesOf = (id: string, code: string) => highlighted.value?.[id] ?? plainLines(code);

// Playback.
const root = useTemplateRef<HTMLElement>("root");
const plan = spec.type === "queue" ? queuePlan(spec) : undefined;
const player = useDemoPlayer(root, spec.type === "queue"
  ? { times: [], end: queuePlan(spec).end, continuous: true }
  : { times: spec.steps.map((step) => step.at), end: lastStepAt(spec) + 300 });
const queue = computed(() => (spec.type === "queue" && plan ? queueFrame(spec, plan, player.time.value) : undefined));
const steps = computed(() => {
  if (spec.type === "queue") return undefined;
  if (spec.type === "pins") return demoState(spec.steps, player.time.value);
  if (spec.type === "chat") return demoState(spec.steps, player.time.value);
  return demoState(spec.steps, player.time.value);
});
const final = spec.type === "pins" ? demoState(spec.steps, Number.POSITIVE_INFINITY) : undefined;
const litLines = computed(() => queue.value?.lines ?? steps.value?.lines ?? []);
const lit = computed(() => new Set(litLines.value.map((index) => at[index]).filter((place) => place && place[1] >= 0).map((place) => `${place![0]}:${place![1]}`)));

// The open tab: the reader's pick, or else the tab of the first lit line.
const picked = ref<number>();
const litTab = computed(() => litLines.value.map((index) => at[index]?.[0]).find((tab) => tab !== undefined && tab >= 0));
const openTab = computed(() => picked.value ?? litTab.value ?? 0);
const tabLabel = (tab: DemoTab) => (tab.kind === "config" ? configPath.value : tab.path.split("/").at(-1) ?? tab.path);
const tabItems = computed(() => tabs.map((tab, index) => ({ label: tabLabel(tab), value: String(index) })));
const selectedTab = computed({
  get: () => String(openTab.value),
  set: (value: string) => {
    picked.value = Number(value);
  },
});
const openPath = computed(() => {
  const tab = tabs[openTab.value];
  return !tab ? "" : tab.kind === "config" ? configPath.value : tab.path;
});
const paneOn = (pane: Pane) => pane.tab === openTab.value && (!pane.framework || pane.framework === frameworkKey.value);

function replay() {
  picked.value = undefined;
  player.replay();
}

// A long file scrolls inside its pane, so playback scrolls it to the first lit line. Only the pane scrolls, never the page.
const code = useTemplateRef<HTMLElement>("code");
watch(litLines, async () => {
  await nextTick();
  const place = litLines.value.map((index) => at[index]).find((item) => item && item[1] >= 0);
  const pane = place && code.value?.querySelector<HTMLElement>(`.vh-demo-pane.is-on`);
  const line = place && pane?.querySelector<HTMLElement>(`[data-line="${place[1]}"]`);
  if (!pane || !line || pane.scrollHeight <= pane.clientHeight + 1) return;
  if (line.offsetTop >= pane.scrollTop + 12 && line.offsetTop + line.offsetHeight <= pane.scrollTop + pane.clientHeight - 12) return;
  pane.scrollTo({ top: Math.max(0, line.offsetTop - pane.clientHeight / 3), behavior: player.still.value || player.time.value === Number.POSITIVE_INFINITY ? "auto" : "smooth" });
});

// Result items. An item that a step shows starts hidden but keeps its place.
const isShown = (id: string) => steps.value?.shown.has(id) ?? true;
const isHot = (id: string) => steps.value?.hot.has(id) ?? false;
const rowTone = (row: ResultRow) => (row.verdict === "allow" ? "ok" : row.verdict === "deny" ? "err" : row.tone);
const surfaceLine = (line: SurfaceLine, state = steps.value) => ({ ...line, ...(state?.patches.get(line.id) ?? {}) });

// A row that steps patch, for example from an error to ok, also draws each of its states hidden in its own cell, so
// it has the size of its largest state from the first frame.
const rowSizes = spec.type === "code-result" || spec.type === "rule" ? spec.rows.map((row) => rowStates(row, spec.steps)) : [];
const rows = computed(() => {
  if (spec.type !== "code-result" && spec.type !== "rule") return [];
  const state = demoState(spec.steps, player.time.value);
  return spec.rows.map((row, index) => {
    const sizes = rowSizes[index]!;
    return { id: row.id, layers: [rowAt(row, state), ...(sizes.length > 1 ? sizes : [])] };
  });
});
const messageKey = (message: ChatMessage) => message.id;

// The host strip: hosts that share one provider take one row.
const hostRows = computed(() => {
  const providers = spec.hosts.map(([, provider]) => provider ?? "");
  const rows: { label: string; value: string; off?: boolean }[] = [];
  if (spec.hosts.length && providers.every((provider) => provider === providers[0])) {
    rows.push({ label: "Runs on", value: spec.hosts.map(([host]) => host).join(", ") });
    if (providers[0]) rows.push({ label: "Provider", value: providers[0] });
  }
  else for (const [host, provider] of spec.hosts) rows.push({ label: host, value: provider ?? "" });
  if (spec.off.length) rows.push({ label: "Not on", value: spec.off.join(", "), off: true });
  return rows;
});
</script>

<template>
  <figure ref="root" class="vh-demo not-prose" :data-state="player.state.value" :aria-label="spec.summary">
    <div class="vh-demo-frame">
      <div class="vh-demo-head">
        <UTabs v-model="selectedTab" :items="tabItems" :content="false" class="vh-demo-tabs items-start font-mono" aria-label="Example files" />
        <UButton
          v-if="!player.still.value"
          class="vh-demo-replay"
          variant="ghost"
          size="xs"
          color="neutral"
          icon="i-lucide-rotate-ccw"
          aria-label="Replay"
          :disabled="player.state.value === 'idle'"
          @click="replay"
        >
          <span class="vh-demo-replay-label">Replay</span>
        </UButton>
      </div>
      <div class="vh-demo-sub">
        <span class="vh-demo-path">{{ openPath }}</span>
        <FrameworkSwitch v-if="tabs[openTab]?.kind === 'config'" />
        <span class="vh-demo-label">{{ spec.label }}</span>
      </div>
      <div class="vh-demo-body">
        <div ref="code" class="vh-demo-code" data-motion="none">
          <pre
            v-for="pane in panes"
            :key="pane.id"
            class="vh-demo-pane"
            :class="[highlightedPreClass, { 'is-on': paneOn(pane) }]"
            :aria-hidden="!paneOn(pane)"
            tabindex="-1"
          ><code><span
            v-for="(line, index) in linesOf(pane.id, pane.code)"
            :key="index"
            class="vh-demo-ln"
            :class="{ 'is-hot': !pane.framework && lit.has(`${pane.tab}:${index}`) }"
            :data-line="index"
            v-html="line || ' '"
          /></code></pre>
        </div>

        <div class="vh-demo-out" data-motion="none">
          <QueueStage v-if="spec.type === 'queue' && queue" :spec="spec" :frame="queue" />

          <ol v-else-if="spec.type === 'code-result' || spec.type === 'rule'" class="vh-demo-rows">
            <li v-for="row in rows" :key="row.id" class="vh-demo-row vh-demo-it" :class="{ 'is-in': isShown(row.id), 'is-hot': isHot(row.id) }">
              <div v-for="(item, layer) in row.layers" :key="layer" class="vh-demo-row-state" :class="{ 'is-size': layer > 0 }" :aria-hidden="layer > 0 || undefined">
                <div class="vh-demo-row-top">
                  <span v-if="item.who" class="vh-demo-row-who">{{ item.who }}</span>
                  <span class="vh-demo-row-req">{{ item.req }}</span>
                  <span v-if="item.status" class="vh-demo-row-status" :class="[rowTone(item) && `is-${rowTone(item)}`, { 'is-verdict': item.verdict }]">{{ item.status }}</span>
                </div>
                <div v-if="item.body" class="vh-demo-row-body">{{ item.body }}</div>
                <div v-if="item.note" class="vh-demo-row-note">{{ item.note }}</div>
              </div>
            </li>
          </ol>

          <ol v-else-if="spec.type === 'chat'" class="vh-demo-chat">
            <li v-for="message in spec.messages" :key="messageKey(message)" class="vh-demo-msg vh-demo-it" :class="[`is-${message.role}`, { 'is-in': isShown(message.id), 'is-hot': isHot(message.id) }]">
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

          <div v-else-if="spec.type === 'pins'" class="vh-demo-pins">
            <!-- The final frame is drawn once more, hidden, in the same cell: a step that adds a tag cannot make it taller. -->
            <div v-for="layer in ['live', 'size']" :key="layer" class="vh-demo-surfaces" :class="{ 'is-size': layer === 'size', 'is-two': spec.surfaces.length > 1 }" :aria-hidden="layer === 'size' || undefined">
              <div v-for="surface in spec.surfaces" :key="surface.id" class="vh-demo-surface">
                <div class="vh-demo-surface-title"><span>{{ surface.title }}</span><span v-if="surface.meta">{{ surface.meta }}</span></div>
                <div class="vh-demo-surface-lines">
                  <div
                    v-for="line in surface.lines.map((item) => surfaceLine(item, layer === 'size' ? final : steps))"
                    :key="line.id"
                    class="vh-demo-sl"
                    :class="{ 'vh-demo-it': line.hidden, 'is-in': layer === 'size' || !line.hidden || isShown(line.id), 'is-hot': layer === 'live' && isHot(line.id), 'is-dim': line.cls === 'dim' }"
                  >
                    <span v-if="line.box !== undefined" class="vh-demo-box" :class="{ 'is-on': line.box }" aria-hidden="true" />
                    <span class="vh-demo-sl-text">{{ line.text }}</span>
                    <span v-if="line.tag" class="vh-demo-tag">{{ line.tag }}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <dl v-if="hostRows.length" class="vh-demo-hosts">
      <div v-for="row in hostRows" :key="row.label" :class="{ 'is-off': row.off }">
        <dt>{{ row.label }}</dt>
        <dd>{{ row.value }}</dd>
      </div>
    </dl>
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

.vh-demo-tabs :deep([data-slot="list"]) {
  width: max-content;
  min-width: 100%;
}

.vh-demo-tabs :deep([data-slot="trigger"]) {
  flex: none;
}

.vh-demo-replay {
  flex: none;
  transition: opacity 200ms ease;
}

.vh-demo[data-state="idle"] .vh-demo-replay {
  opacity: 0;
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
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

/* On a phone, three file names and Replay share one row: the tabs get tighter and Replay keeps only its icon. */
@container (max-width: 30rem) {
  .vh-demo-label,
  .vh-demo-replay-label {
    display: none;
  }

  .vh-demo-tabs :deep([data-slot="trigger"]) {
    padding-inline: 0.5rem;
    font-size: 0.75rem;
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
  transition: background-color 200ms ease-out, box-shadow 200ms ease-out;
}

.vh-demo-ln.is-hot {
  --vh-mark: color-mix(in srgb, var(--ui-text-highlighted) 8%, transparent);
  background-image: linear-gradient(var(--vh-mark), var(--vh-mark));
  box-shadow: inset 2px 0 0 var(--ui-text-highlighted);
}

/* The result and its hidden size copy share one grid cell, so the area has its final size from the first frame. */
.vh-demo-out {
  display: grid;
  min-width: 0;
  align-content: start;
  grid-template-columns: minmax(0, 1fr);
  padding: 0.875rem;
}

.vh-demo-out:has(.vq) {
  padding: 1rem 0 0.625rem;
}

.vh-demo-it {
  transition: opacity 220ms ease-out, background-color 200ms ease-out, border-color 200ms ease-out;
}

.vh-demo-it:not(.is-in) {
  opacity: 0;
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

.vh-demo-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius);
  padding: 0.5rem 0.625rem;
  font-family: var(--font-mono);
  font-size: 0.8125rem;
  line-height: 1.55;
}

.vh-demo-row-state {
  grid-area: 1 / 1;
  min-width: 0;
}

.vh-demo-row-state.is-size {
  visibility: hidden;
  pointer-events: none;
}

.vh-demo-row.is-hot,
.vh-demo-msg.is-hot .vh-demo-tool {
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

.vh-demo-row-status.is-verdict {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
}

.vh-demo-row-status.is-verdict::before {
  width: 6px;
  height: 6px;
  border-radius: 99px;
  background: currentColor;
  content: "";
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
}

.vh-demo-msg.is-user {
  justify-self: end;
  text-align: right;
}

.vh-demo-msg.is-tool {
  max-width: 100%;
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

.vh-demo-tool {
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius);
  font-family: var(--font-mono);
  font-size: 0.8125rem;
  line-height: 1.55;
  transition: background-color 200ms ease-out, border-color 200ms ease-out;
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

.vh-demo-pins {
  display: grid;
}

.vh-demo-surfaces {
  display: grid;
  grid-area: 1 / 1;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.625rem;
}

.vh-demo-surfaces.is-two {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.vh-demo-surfaces.is-size {
  visibility: hidden;
  pointer-events: none;
}

.vh-demo-surfaces.is-size * {
  transition: none;
}

.vh-demo-surface {
  min-height: 8rem;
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
  padding: 0.5rem 0.625rem 0;
  font-size: 0.8125rem;
  line-height: 1.55;
}

.vh-demo-sl {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  border-radius: 3px;
}

.vh-demo-sl.is-hot {
  background: var(--ui-bg-elevated);
  box-shadow: -4px 0 0 var(--ui-bg-elevated), 4px 0 0 var(--ui-bg-elevated);
}

.vh-demo-sl.is-dim {
  color: var(--ui-text-dimmed);
}

.vh-demo-box {
  position: relative;
  width: 12px;
  height: 12px;
  flex: none;
  border-radius: 3px;
  box-shadow: inset 0 0 0 1.5px var(--ui-text-dimmed);
  transition: background-color 150ms ease, box-shadow 150ms ease;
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
  border-radius: 4px;
  box-shadow: inset 0 0 0 1px var(--ui-border-accented);
  padding: 1px 6px;
  color: var(--ui-text-muted);
  font-family: var(--font-mono);
  font-size: 0.6875rem;
  line-height: 1.4;
  white-space: nowrap;
}

/* Hosts and their provider, as rows in one tone: no row looks like a link. */
.vh-demo-hosts {
  display: grid;
  max-width: 28rem;
  grid-template-columns: max-content minmax(0, 1fr);
  margin: 1rem 0 0;
  border-top: 1px solid var(--ui-border);
  font-size: 0.8125rem;
}

.vh-demo-hosts > div {
  display: contents;
}

.vh-demo-hosts dt,
.vh-demo-hosts dd {
  margin: 0;
  border-bottom: 1px solid var(--ui-border);
  padding: 0.375rem 0;
}

.vh-demo-hosts dt {
  padding-right: 1.5rem;
  color: var(--ui-text-highlighted);
}

.vh-demo-hosts dd {
  color: var(--ui-text-muted);
}

.vh-demo-hosts .is-off dt,
.vh-demo-hosts .is-off dd {
  color: var(--ui-text-dimmed);
}

@media (prefers-reduced-motion: reduce) {
  .vh-demo-frame *,
  .vh-demo-frame *::before,
  .vh-demo-frame *::after {
    transition: none !important;
  }
}
</style>
