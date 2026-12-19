<script setup lang="ts">
import { Icon } from "@vite-hub/ui";
import { ring } from "@vite-hub/ui/motion";
import { useDocumentVisibility, useElementVisibility, useMounted, usePreferredReducedMotion, useRafFn } from "@vueuse/core";
import { cmsTemplateCommand } from "./cms-availability";

const props = defineProps<{ released: boolean }>();

const at = { site: 5400, agent: 8600, stillOld: 12400, console: 14600, compare: 17200, back: 18800, publish: 20400, live: 22000, end: 25000 };
const before = "Plans and pricing";
const after = "Pricing for small teams";
const intro = "Every plan includes one-minute checks and a public status page. Paid plans bill monthly.";
const plans = [["Free", "$0"], ["Team", "$19/mo"], ["Business", "$49/mo"]];
const sail = { background: "bay", foreground: "boat", alt: "A red sail in a breaking wave" };

const draft = {
  start: at.agent + 200,
  command: `pnpm vitehub editor draft pricing "${after}"`,
  end: at.agent + 3000,
  output: `Headline Agent saved “${after}” as a draft. Review it in /admin.`,
};
const lines = [
  { start: 0, command: cmsTemplateCommand(props.released), end: 2600, output: "Created site from the CMS template." },
  { start: 3200, command: "cd site && pnpm dev", end: 4800, output: "Local: http://localhost:3000/" },
  draft,
];
const captions = [
  [0, "Create a site from the CMS template."],
  [3200, "Start Nuxt locally."],
  [at.site, "Northping is a small uptime monitor with a pricing page."],
  [at.agent, "In a second terminal, the Agent saves a new headline as a draft."],
  [at.stillOld, `Readers still see “${before}”.`],
  [at.console, "Review the draft in /admin, next to a live preview."],
  [at.compare, "Compare it with the published page."],
  [at.back, "Choose Publish to make the change public."],
  [at.live, `The pricing page now reads “${after}”.`],
] as const;
const chapters = [
  { label: "Create", start: 0, reducedMotionFrame: 5000 },
  { label: "Draft", start: at.agent, reducedMotionFrame: at.stillOld - 200 },
  { label: "Review", start: at.console, reducedMotionFrame: at.compare - 400 },
  { label: "Publish", start: at.back, reducedMotionFrame: at.end },
];

const walkthrough = useTemplateRef("walkthrough");
const publishButton = useTemplateRef("publishButton");
const publishedTab = useTemplateRef("publishedTab");
const draftTab = useTemplateRef("draftTab");
const visible = useElementVisibility(walkthrough, { rootMargin: "-80px 0px" });
const visibility = useDocumentVisibility();
const motion = usePreferredReducedMotion();
const mounted = useMounted();
const animated = computed(() => mounted.value && motion.value !== "reduce");
const elapsed = ref(0);
const reducedMotionTime = ref<number>(at.end);
const time = computed(() => animated.value ? elapsed.value : reducedMotionTime.value);
const finished = computed(() => time.value >= at.end);
const paused = ref(false);
const action = computed(() => finished.value ? "Replay" : paused.value ? "Resume" : "Pause");

const playback = useRafFn(({ delta }) => {
  elapsed.value = Math.min(at.end, elapsed.value + delta);
}, { immediate: false, fpsLimit: 30 });

watchEffect(() => {
  if (animated.value && !finished.value && !paused.value && visible.value && visibility.value === "visible") playback.resume();
  else playback.pause();
});

function toggle() {
  if (finished.value) elapsed.value = 0;
  else paused.value = !paused.value;
}

function jump(chapter: typeof chapters[number]) {
  elapsed.value = chapter.start;
  reducedMotionTime.value = chapter.reducedMotionFrame;
}

const scene = computed(() => {
  const t = time.value;
  if (t < at.site || (t >= at.agent && t < at.stillOld)) return "terminal";
  if (t >= at.console && t < at.live) return "console";
  return "site";
});
const live = computed(() => time.value >= at.live);
const comparing = computed(() => time.value >= at.compare && time.value < at.back);
const published = computed(() => time.value >= at.publish);
const caption = computed(() => captions.findLast(([start]) => time.value >= start)![1]);
const current = computed(() => chapters.findLastIndex(chapter => time.value >= chapter.start));
const progress = computed(() => chapters.map((chapter, index) => {
  const end = chapters[index + 1]?.start ?? at.end;
  return Math.min(1, Math.max(0, (time.value - chapter.start) / (end - chapter.start)));
}));
const location = computed(() => ({ terminal: props.released ? "Terminal" : "Terminal preview", site: "localhost:3000/pricing", console: "localhost:3000/admin" })[scene.value]);

const pointer = computed(() => {
  const t = time.value;
  if (t >= at.back + 600) return { target: publishButton.value, pressing: t >= at.publish - 240 && t < at.publish };
  if (t >= at.compare - 1000 && t < at.back - 400) return { target: publishedTab.value, pressing: t >= at.compare - 240 && t < at.compare };
  return { target: draftTab.value, pressing: t >= at.back - 240 && t < at.back };
});
watch(published, (now, then) => {
  if (now && !then && animated.value && publishButton.value) ring(publishButton.value);
});

const transcript = computed(() => lines.map(line => {
  const { start, end, command } = line;
  const length = Math.floor(command.length * Math.max(0, time.value - start) / (end - start - 350));
  return { ...line, secondTerminal: line === draft, typed: command.slice(0, length), remaining: command.slice(length) };
}));
</script>

<template>
  <figure ref="walkthrough" class="overflow-clip rounded-2xl border border-accented bg-default" aria-label="Walkthrough: create Northping, let the Agent save a draft, review it in Console and publish it">
    <div class="flex min-h-13 items-center gap-2 border-b border-accented bg-neutral-950 px-4 text-sm text-neutral-50 sm:px-6">
      <Icon :name="scene === 'terminal' ? 'i-lucide-terminal' : scene === 'site' ? 'i-lucide-globe' : 'i-lucide-panels-top-left'" class="size-4 shrink-0" />
      <span class="truncate">{{ location }}</span>
      <button v-if="animated" type="button" class="ml-auto -mr-2 inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-1.5 px-2 text-xs text-neutral-300 hover:text-white" :aria-label="`${action} walkthrough animation`" @click="toggle">
        <Icon :name="finished ? 'i-lucide-rotate-ccw' : paused ? 'i-lucide-play' : 'i-lucide-pause'" class="size-3.5" />
        {{ action }}
      </button>
    </div>

    <div class="stage grid h-[24rem]">
      <div class="layer bg-neutral-950 text-neutral-50" :data-active="scene === 'terminal'" :inert="scene !== 'terminal'">
        <div class="space-y-4 p-4 font-mono text-xs/5 sm:p-6 sm:text-sm/6">
          <div v-for="{ command, output, start, end, secondTerminal, typed, remaining } in transcript" :key="command">
            <p v-if="secondTerminal" class="mb-2 border-t border-white/15 pt-4 text-xs text-neutral-400" :class="{ 'opacity-0': time < start }">Second terminal in site</p>
            <div class="grid grid-cols-[auto_1fr] gap-x-2">
              <span class="text-orange-400" :class="{ 'opacity-0': time < start }" aria-hidden="true">$</span>
              <code class="min-w-0 bg-transparent p-0 text-inherit wrap-anywhere">
                <span class="sr-only">{{ command }}</span>
                <span aria-hidden="true">{{ typed }}<span class="invisible" :class="{ cursor: time >= start && time < end }">{{ remaining }}</span></span>
              </code>
              <span class="col-start-2 text-neutral-400 motion-safe:transition-opacity" :class="{ 'opacity-0': time < end }">{{ output }}</span>
            </div>
          </div>
        </div>
      </div>

      <div class="layer" :data-active="scene === 'site'" :inert="scene !== 'site'">
        <div class="flex items-center justify-between gap-3 border-b border-default px-5 py-3">
          <span class="flex items-center gap-2 font-serif text-lg tracking-tight"><span class="size-3 rounded-full bg-orange-600" /> Northping</span>
          <span class="text-xs text-muted">Changelog · <span class="underline underline-offset-2">Pricing</span></span>
        </div>
        <LandingCmsScene :scene="sail" lazy class="aspect-[3.4] w-full" />
        <div class="p-5 font-serif">
          <h3 class="text-3xl tracking-tight text-balance">{{ live ? after : before }}</h3>
          <p class="mt-3 text-base/6">{{ intro }}</p>
        </div>
      </div>

      <div class="layer relative grid text-xs sm:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]" :data-active="scene === 'console'" :inert="scene !== 'console'">
        <div class="border-b border-default p-4 sm:border-r sm:border-b-0">
          <p class="flex items-center gap-1 text-muted"><Icon name="i-lucide-arrow-left" class="size-3" /> Pages</p>
          <p class="mt-2 text-lg/6 font-semibold tracking-tight">{{ after }}</p>
          <div class="mt-3 flex items-center gap-2">
            <span class="rounded-md border border-default px-2 py-1 text-muted">Save draft</span>
            <span ref="publishButton" class="rounded-md bg-inverted px-2.5 py-1 font-medium text-inverted">Publish</span>
          </div>
          <p class="mt-3 flex items-center gap-1.5 text-muted">
            <span class="size-1.5 rounded-full" :class="published ? 'bg-emerald-500' : 'bg-amber-500'" />
            {{ published ? "Published" : "Changed by the Headline Agent" }}
          </p>
          <p class="mt-4 hidden text-sm/5 sm:block">{{ intro }}</p>
          <dl class="mt-3 hidden divide-y divide-default border-y border-default sm:block">
            <div v-for="[plan, price] in plans" :key="plan" class="flex justify-between py-1.5"><dt>{{ plan }}</dt><dd class="tabular-nums">{{ price }}</dd></div>
          </dl>
        </div>
        <div class="min-w-0 overflow-hidden">
          <div class="flex items-center justify-between gap-2 border-b border-default px-3 py-2">
            <span class="truncate text-muted">/pricing</span>
            <span class="flex rounded-md bg-elevated p-0.5">
              <span ref="draftTab" class="rounded px-2 py-0.5" :class="{ 'bg-default shadow-xs': !comparing }">Draft</span>
              <span ref="publishedTab" class="rounded px-2 py-0.5" :class="{ 'bg-default shadow-xs': comparing }">Published</span>
            </span>
          </div>
          <div class="flex items-center gap-1.5 px-4 pt-3 font-serif text-sm"><span class="size-2 rounded-full bg-orange-600" /> Northping</div>
          <LandingCmsScene :scene="sail" lazy class="mx-4 mt-2 aspect-[3]" />
          <p class="px-4 pt-3 font-serif text-2xl/7 tracking-tight" :class="{ 'bg-amber-100 dark:bg-amber-900': !comparing && !published }">{{ comparing ? before : after }}</p>
          <p class="hidden px-4 pt-2 font-serif text-sm/5 sm:block">{{ intro }}</p>
        </div>
        <LandingCmsPointer v-if="animated && scene === 'console'" name="You" :pressing="pointer.pressing" class="text-blue-600" :target="pointer.target" />
      </div>
    </div>

    <figcaption class="border-t border-accented px-4 pt-3 sm:px-6">
      <p class="min-h-[2lh] text-sm text-pretty">{{ caption }}</p>
      <div class="grid grid-cols-4 gap-2">
        <button
          v-for="(chapter, index) in chapters" :key="chapter.label" type="button" :aria-current="current === index ? 'step' : undefined"
          class="min-h-11 cursor-pointer pt-1 text-left text-xs text-muted hover:text-highlighted aria-[current=step]:font-medium aria-[current=step]:text-highlighted"
          @click="jump(chapter)"
        >
          <span class="block h-0.5 overflow-hidden rounded-full bg-accented">
            <span class="block h-full origin-left bg-inverted" :style="{ transform: `scaleX(${animated ? progress[index] : index <= current ? 1 : 0})` }" />
          </span>
          <span class="mt-2 block">{{ chapter.label }}</span>
        </button>
      </div>
    </figcaption>
  </figure>
</template>

<style scoped>
.layer {
  grid-area: 1 / 1;
  min-width: 0;
  min-height: 0;
  overflow: clip;
  opacity: 0;
  translate: 0 0.5rem;
  visibility: hidden;
  transition: opacity 300ms cubic-bezier(0.32, 0.72, 0, 1), translate 300ms cubic-bezier(0.32, 0.72, 0, 1), visibility 0s 300ms;
}

.layer[data-active="true"] {
  opacity: 1;
  translate: 0 0;
  visibility: visible;
  transition-delay: 0s;
}

.cursor::before {
  content: "";
  visibility: visible;
  position: absolute;
  height: 1.2em;
  width: 0.55em;
  margin-top: 0.25em;
  background: var(--color-orange-400);
}

@media (prefers-reduced-motion: reduce) {
  .layer {
    translate: none;
    transition: none;
  }
}
</style>
