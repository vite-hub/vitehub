<script setup lang="ts">
import { Icon } from "@vite-hub/ui";
import { useDocumentVisibility, useElementVisibility, useMounted, usePreferredReducedMotion, useRafFn } from "@vueuse/core";
import { cmsTemplateCommand } from "./cms-availability";

const props = defineProps<{ released: boolean }>();
const draft = {
  start: 5600,
  command: 'pnpm vitehub editor draft pricing "Pricing for small teams"',
  end: 8500,
  output: "Headline Agent saved “Pricing for small teams” as a draft. Review it in /admin.",
};
const lines = [
  { start: 0, command: cmsTemplateCommand(props.released), end: 2600, output: "Created site from the CMS template." },
  { start: 3200, command: "cd site && pnpm dev", end: 4800, output: "Local: http://localhost:3000/" },
  draft,
];

const terminal = useTemplateRef("terminal");
const visible = useElementVisibility(terminal, { rootMargin: "-80px 0px" });
const visibility = useDocumentVisibility();
const motion = usePreferredReducedMotion();
const mounted = useMounted();
const elapsed = ref(0);
const duration = 9000;
const time = computed(() => !mounted.value || motion.value === "reduce" ? duration : elapsed.value);
const finished = computed(() => time.value >= duration);
const paused = ref(false);
const action = computed(() => finished.value ? "Replay" : paused.value ? "Resume" : "Pause");

const playback = useRafFn(({ delta }) => {
  elapsed.value += delta;
}, { immediate: false, fpsLimit: 30 });

watchEffect(() => {
  if (!finished.value && !paused.value && visible.value && visibility.value === "visible") playback.resume();
  else playback.pause();
});

function toggle() {
  if (finished.value) elapsed.value = 0;
  else paused.value = !paused.value;
}

const transcript = computed(() => lines.map(line => {
  const { start, end, command } = line;
  const length = Math.floor(command.length * Math.max(0, time.value - start) / (end - start - 350));
  return { ...line, secondTerminal: line === draft, typed: command.slice(0, length), remaining: command.slice(length) };
}));
</script>

<template>
  <figure ref="terminal" class="overflow-clip rounded-2xl border border-accented bg-neutral-950 text-neutral-50">
    <figcaption class="flex min-h-13 items-center gap-2 border-b border-white/15 px-4 text-sm sm:px-6">
      <Icon name="i-lucide-terminal" class="size-4" />
      {{ released ? "Terminal" : "Terminal preview" }}
      <button v-if="mounted && motion !== 'reduce'" type="button" class="ml-auto -mr-2 inline-flex min-h-11 cursor-pointer items-center gap-1.5 px-2 text-xs text-neutral-300 hover:text-white" :aria-label="`${action} terminal animation`" @click="toggle">
        <Icon :name="finished ? 'i-lucide-rotate-ccw' : paused ? 'i-lucide-play' : 'i-lucide-pause'" class="size-3.5" />
        {{ action }}
      </button>
    </figcaption>
    <div class="space-y-4 p-4 font-mono text-xs/5 sm:p-6 sm:text-sm/6">
      <div v-for="{ command, output, start, end, secondTerminal, typed, remaining } in transcript" :key="command">
        <p v-if="secondTerminal" class="mb-2 border-t border-white/15 pt-4 text-xs text-neutral-400" :class="{ 'opacity-0': time < start }">Second terminal in site</p>
        <div class="grid grid-cols-[auto_1fr] gap-x-2">
          <span class="text-orange-400" :class="{ 'opacity-0': time < start }" aria-hidden="true">$</span>
          <code class="min-w-0 wrap-anywhere">
            <span class="sr-only">{{ command }}</span>
            <span aria-hidden="true">{{ typed }}<span class="invisible" :class="{ cursor: time >= start && time < end }">{{ remaining }}</span></span>
          </code>
          <span class="col-start-2 text-neutral-400 motion-safe:transition-opacity" :class="{ 'opacity-0': time < end }">{{ output }}</span>
        </div>
      </div>
    </div>
    <div class="flex items-center gap-4 bg-default pr-3 text-default">
      <img src="/images/cms/sail.webp" alt="" class="h-24 w-20 object-cover sm:w-36" loading="lazy" />
      <div>
        <p class="text-xs text-muted">{{ time < draft.end ? "Published" : "Draft" }}</p>
        <p class="font-serif text-2xl tracking-tight sm:text-3xl">{{ time < draft.end ? "Plans and pricing" : "Pricing for small teams" }}</p>
      </div>
    </div>
  </figure>
</template>

<style scoped>
.cursor::before {
  content: "";
  visibility: visible;
  position: absolute;
  height: 1.2em;
  width: 0.55em;
  margin-top: 0.25em;
  background: var(--color-orange-400);
}
</style>
