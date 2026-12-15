<script setup lang="ts">
import { CopyButton } from "@vite-hub/ui";
import { useOnline } from "@vueuse/core";
import { computed, watch } from "vue";

import { consoleProblem } from "../client/problem";
import { consoleProblemPrompt } from "../client/prompts/problem";
import { consolePrimitives } from "../sections";
import type { ConsoleAction } from "./console-action-button.vue";
import ConsoleActionButton from "./console-action-button.vue";
import ConsoleCodeText from "./console-code-text.vue";
import ConsoleCopyPrompt from "./console-copy-prompt.vue";
import ConsoleDocsButton from "./console-docs-button.vue";
import ConsoleEmpty from "./console-empty.vue";
import ConsoleTooltip from "./console-tooltip.vue";
import ConsoleAlert from "./console-alert.vue";

const props = withDefaults(
  defineProps<{
    actions?: ConsoleAction[];
    compact?: boolean;
    description?: string;
    docs?: string;
    error?: unknown;
    fix?: string;
    icon?: string;
    prompt?: string;
    retry?: () => unknown;
    section?: string;
    title: string;
  }>(),
  { actions: undefined, compact: false, description: undefined, docs: undefined, error: undefined, fix: undefined, icon: undefined, prompt: undefined, retry: undefined, section: undefined },
);

const online = useOnline();
const problem = computed(() => consoleProblem(props.error, { online: online.value }));

watch(online, (now, before) => {
  if (now && !before && problem.value?.action === "retry") void props.retry?.();
});
const primitive = computed(() => consolePrimitives.find((entry) => entry.id === props.section));
const docsURL = computed(() => problem.value ? problem.value.docs : props.docs ?? primitive.value?.setup);
const prompt = computed(() => problem.value ? consoleProblemPrompt(problem.value) : props.prompt);
const stateIcon = computed(() => {
  if (props.icon && !problem.value) return props.icon;
  if (problem.value?.action === "sign-in") return "i-lucide-log-in";
  if (problem.value?.status === 403) return "i-lucide-lock";
  if (problem.value?.code === "CONSOLE_OFFLINE") return "i-lucide-cloud-off";
  if (problem.value) return "i-lucide-circle-alert";
  return props.icon ?? "i-lucide-inbox";
});

const alertColor = computed(() => {
  if (!problem.value) return "neutral";
  return problem.value.action === "sign-in" || problem.value.status === 401 || problem.value.status === 403 ? "warning" : "error";
});

function reload(): void {
  window.location.reload();
}

const docsAction = computed<ConsoleAction | undefined>(() =>
  docsURL.value
    ? {
        label: problem.value || prompt.value ? (props.compact ? "Docs" : "Read the docs") : "Get started",
        to: docsURL.value,
        target: "_blank",
        trailingIcon: "i-lucide-arrow-up-right",
      }
    : undefined,
);

const stateActions = computed<ConsoleAction[]>(() => {
  const main: ConsoleAction[] = [];
  const action = problem.value?.action;
  if (action === "sign-in") {
    main.push({ label: "Sign in again", icon: "i-lucide-log-in", onClick: reload });
  }
  else if (action === "reload") main.push({ label: "Reload", icon: "i-lucide-refresh-cw", onClick: reload });
  else if (action === "retry" && props.retry) main.push({ label: "Try again", icon: "i-lucide-refresh-cw", onClick: () => void props.retry?.() });
  const lead: Partial<ConsoleAction> = props.compact ? { variant: "outline", size: "xs" } : {};
  const rest: Partial<ConsoleAction> = props.compact ? { variant: "ghost", size: "xs" } : { variant: "ghost" };
  const first = main[0];
  const buttons: ConsoleAction[] = first ? [{ ...lead, ...first }] : [];
  if (docsAction.value && !prompt.value) buttons.push({ ...(buttons.length ? rest : lead), ...docsAction.value });
  for (const extra of props.actions ?? []) buttons.push({ ...rest, ...extra });
  return buttons;
});

const fix = computed(() => {
  const text = problem.value ? problem.value.fix : props.fix;
  return text && text.replace(/\.$/, "") === stateActions.value[0]?.label ? undefined : text;
});
</script>

<template>
  <!-- Compact: an inline alert for sidebars and panels. -->
  <ConsoleAlert
    v-if="compact"
    :role="problem ? 'alert' : 'status'"
    :icon="stateIcon"
    :title="title"
    :color="alertColor"
  >
    <template v-if="problem?.why || description || fix || prompt || $slots.default" #description>
      <p v-if="problem?.why || description" class="text-pretty"><ConsoleCodeText :text="problem?.why ?? description ?? ''" /></p>
      <ConsoleCopyPrompt v-if="prompt" :prompt="prompt" class="mt-2 text-start">
        <p v-if="fix" class="text-pretty"><ConsoleCodeText :text="fix" /></p>
        <ConsoleDocsButton v-if="docsURL" :href="docsURL" :label="docsAction?.label" size="xs" />
      </ConsoleCopyPrompt>
      <p v-else-if="fix" class="text-pretty"><ConsoleCodeText :text="fix" /></p>
      <slot />
    </template>
    <template v-if="stateActions.length || problem" #actions>
      <ConsoleActionButton v-for="(button, index) in stateActions" :key="index" :action="button" />
      <ConsoleTooltip v-if="problem" text="Copy error code">
        <CopyButton
          :value="problem.code"
          size="xs"
          class="max-w-full text-start font-mono [overflow-wrap:anywhere]"
          :aria-label="`Copy error code ${problem.code}`"
        >
          {{ problem.code }} <span v-if="problem.status" class="whitespace-nowrap">· {{ problem.status }}</span>
        </CopyButton>
      </ConsoleTooltip>
    </template>
  </ConsoleAlert>
  <ConsoleEmpty
    v-else
    :role="problem ? 'alert' : 'status'"
    :icon="stateIcon"
    :title="title"
    variant="naked"
    class="min-h-0 flex-1"
  >
    <template v-if="problem?.why || description || (fix && !prompt)" #description>
      <p v-if="problem?.why || description" class="text-pretty"><ConsoleCodeText :text="problem?.why ?? description ?? ''" /></p>
      <p v-if="fix && !prompt" class="text-pretty text-default"><ConsoleCodeText :text="fix" /></p>
    </template>
    <template #body>
      <ConsoleCopyPrompt v-if="prompt" :prompt="prompt" class="w-full max-w-md text-start">
        <p v-if="fix" class="text-sm text-pretty text-muted"><ConsoleCodeText :text="fix" /></p>
        <ConsoleDocsButton v-if="docsURL" :href="docsURL" :label="docsAction?.label" />
      </ConsoleCopyPrompt>
      <!-- Extra content for the state, such as a code example for an empty state. -->
      <slot />
      <div v-if="stateActions.length || problem" class="flex flex-wrap items-center justify-center gap-1">
        <ConsoleActionButton v-for="(button, index) in stateActions" :key="index" :action="button" />
        <ConsoleTooltip v-if="problem" text="Copy error code">
          <CopyButton :value="problem.code" class="font-mono text-dimmed" :aria-label="`Copy error code ${problem.code}`">
            {{ problem.code }}<span v-if="problem.status"> · {{ problem.status }}</span>
          </CopyButton>
        </ConsoleTooltip>
      </div>
    </template>
  </ConsoleEmpty>
</template>
