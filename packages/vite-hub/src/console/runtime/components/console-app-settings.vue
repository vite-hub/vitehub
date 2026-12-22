<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { Status, type StatusTone } from "@vite-hub/ui";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

import type { ConsoleAccountAppStatus, ConsoleAccountCheck } from "../client/account";
import type { ConsoleNavigation } from "../client/sections";
import { accountAppStatusLabels, checkConsoleAccountProject } from "../client/account";
import { useConsoleApp } from "../client/app-identity";
import { canManageConsoleProjects, useConsoleProjects } from "../client/project-session";
import { loadConsoleNavigation, resolveConsoleSectionDetails, subscribeConsoleNavigation } from "../client/sections";
import { consoleAddPrimitiveOpen } from "../client/sidebar";
import { consoleUpdatePrompt } from "../client/prompts/empty";
import { consoleUnlinkDocs, consoleUnlinkPrompt } from "../client/prompts/link";
import { hostedCommentsInstallInstructions } from "../client/site-access";
import { resolveConsoleRouteName } from "../console-route";
import { consoleSectionGroupLabels, groupConsoleSections, isConsoleToolSection, resolveConsoleSectionGroup } from "../sections";
import ConsoleAccountMove from "./console-account-move.vue";
import ConsoleAccountUnlink from "./console-account-unlink.vue";
import ConsoleHostedCommentsEmbed from "./console-hosted-comments-embed.vue";
import ConsoleSearch from "./console-search.vue";
import ConsoleAppLogo from "./console-app-logo.vue";
import ConsoleCopyPrompt from "./console-copy-prompt.vue";
import ConsolePageHeader from "./console-page-header.vue";
import ConsoleSectionIcon from "./console-section-icon.vue";
import ConsoleSettings from "./console-settings.vue";
import ConsoleSettingsCard from "./console-settings-card.vue";
import ConsoleSettingsValue from "./console-settings-value.vue";
import Icon from "./console-icon.vue";
import ConsoleDashboardPanel from "./console-dashboard-panel.vue";

const props = defineProps<{ agentsBase: string; definitionsBase: string; kvBase: string; searchBase: string; sectionsBase: string }>();

const route = useRoute();
const router = useRouter();
const projects = useConsoleProjects();
const app = useConsoleApp();
const current = computed(() => projects.current.value);
const link = computed(() => projects.mode === "account" ? projects.account.value?.projects.find(project => project.id === current.value?.id) : undefined);
const manage = computed(() => projects.account.value ? canManageConsoleProjects(projects.account.value) : false);
const updatePrompt = consoleUpdatePrompt();
const origin = computed(() => current.value ? new URL(current.value.url).origin : window.location.origin);

const sections = computed(() => [
  { id: "general", label: "General" },
  { id: "primitives", label: "Primitives" },
  ...(link.value ? [{ id: "connection", label: "Connection" }] : []),
  ...(link.value && manage.value ? [{ id: "danger", label: "Danger zone" }] : []),
].map(item => ({ ...item, href: router.resolve(settingsRoute(item.id)).href })));
const section = computed(() => {
  const requested = String(route.params.section ?? "");
  return sections.value.some(item => item.id === requested) ? requested : "general";
});

function settingsRoute(id: string) {
  return { name: resolveConsoleRouteName(route.name, "vitehub-console-app-settings"), params: id === "general" ? {} : { section: id } };
}

function select(id: string): void {
  void router.push(settingsRoute(id));
}

const navigation = shallowRef<ConsoleNavigation>();
const navigationFailed = ref(false);
const primitiveGroups = computed(() =>
  groupConsoleSections((navigation.value?.sections ?? []).flatMap((id) => {
    const details = isConsoleToolSection(id) ? undefined : resolveConsoleSectionDetails(navigation.value, id);
    return details ? [{ id, ...details, to: { name: resolveConsoleRouteName(route.name, details.routeName) } }] : [];
  })).map(items => ({ label: consoleSectionGroupLabels[resolveConsoleSectionGroup(items[0]!.id)], items })),
);

async function loadNavigation(): Promise<void> {
  navigationFailed.value = false;
  const result = await loadConsoleNavigation(props.sectionsBase);
  if (result) navigation.value = result;
  else navigationFailed.value = true;
}

function addPrimitive(): void {
  consoleAddPrimitiveOpen.value = true;
}

const statusTones: Record<ConsoleAccountAppStatus, StatusTone> = {
  checking: "neutral",
  connected: "success",
  setup: "warning",
  unconfigured: "warning",
  unreachable: "error",
  site: "success",
};
const check = shallowRef<ConsoleAccountCheck & { at: Date }>();
const checking = ref(false);
const checkFailed = ref(false);
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const checkNote = computed(() => {
  if (checking.value) return "Checking…";
  if (!check.value) return "";
  return `${checkFailed.value ? "Last completed check" : "Checked"} at ${timeFormat.format(check.value.at)}.`;
});

async function runCheck(): Promise<void> {
  const id = link.value?.id;
  if (!id || checking.value) return;
  checking.value = true;
  checkFailed.value = false;
  try {
    check.value = { ...await checkConsoleAccountProject(id), at: new Date() };
  }
  catch {
    checkFailed.value = true;
  }
  checking.value = false;
}

watch(section, (value) => {
  if (value === "connection" && !check.value) void runCheck();
}, { immediate: true });

const unlinking = ref(false);
const moving = ref(false);

let unsubscribe: (() => void) | undefined;
onMounted(() => {
  unsubscribe = subscribeConsoleNavigation(props.sectionsBase, (result) => { navigation.value = result; });
  void loadNavigation();
});
onBeforeUnmount(() => unsubscribe?.());
</script>

<template>
  <ConsoleSearch
    :agents-base="agentsBase"
    :definitions-base="definitionsBase"
    :kv-base="kvBase"
    :search-base="searchBase"
    :sections-base="sectionsBase"
  />
  <ConsoleDashboardPanel id="console-app-settings">
    <template #header>
      <ConsolePageHeader title="Settings" :toggle="false" />
    </template>

    <template #body>
      <main class="vitehub-console-page">
        <ConsoleSettings label="App settings" :sections="sections" :current="section" @select="select">
          <template v-if="section === 'general'">
            <ConsoleSettingsCard title="App name">
              <ConsoleSettingsValue label="App name" :value="app.name" />
              <template #footer>
                <template v-if="app.nameSource === 'label'">Set in the Console with <strong>Rename app</strong>, in the app's menu on the Apps page. Clear it there to show the name in the app's <code>package.json</code>.</template>
                <template v-else-if="app.nameSource === 'app'">Set by <code>name</code> in the app's <code>package.json</code>, or its folder name. Change it there and deploy.</template>
                <template v-else>The app did not report a name, so the Console shows its address.</template>
              </template>
            </ConsoleSettingsCard>

            <ConsoleSettingsCard title="App icon">
              <ConsoleAppLogo :app="app" class="vitehub-app-settings__logo" />
              <template #footer>
                <span>The first of the site's <a :href="`${origin}/favicon.ico`" target="_blank" rel="noreferrer" class="hover:underline"><code>/favicon.ico</code></a>, <code>/favicon.svg</code>, <code>/favicon.png</code>, or <code>/icon.svg</code> that loads, or the first letter of the name. Replace the file and deploy.</span>
              </template>
            </ConsoleSettingsCard>

            <ConsoleSettingsCard title="URL">
              <ConsoleSettingsValue label="URL" :value="current?.url" copy>
                <a :href="current?.url" target="_blank" rel="noreferrer" class="hover:underline">{{ app.host || current?.url }}</a>
              </ConsoleSettingsValue>
              <template #footer>
                <template v-if="link">The address that the app was linked with. To change it, unlink the app and link the new address.</template>
                <template v-else>The address of this page. The Console runs in the app.</template>
              </template>
            </ConsoleSettingsCard>

            <ConsoleSettingsCard v-if="link" title="App ID">
              <ConsoleSettingsValue label="App ID" :value="link.id" mono copy />
              <template #footer>Links such as <code>?app=</code> use it.</template>
            </ConsoleSettingsCard>

            <ConsoleSettingsCard v-if="projects.info.value?.vitehub" title="ViteHub version">
              <ConsoleSettingsValue label="ViteHub version" :value="projects.info.value.vitehub" mono />
              <ConsoleCopyPrompt :prompt="updatePrompt" class="mt-4">
                <p class="text-sm text-pretty text-muted">Run <code>vitehub update</code> in the app folder, or update <code>vite-hub</code> in <code>package.json</code>, then deploy.</p>
              </ConsoleCopyPrompt>
              <template #footer>The app reports it to the Console.</template>
            </ConsoleSettingsCard>
          </template>

          <template v-else-if="section === 'primitives'">
            <ConsoleSettingsCard title="Primitives">
              <template v-if="!navigation && !navigationFailed">
                <div v-for="index in 3" :key="index" class="vitehub-app-settings__row" aria-hidden="true">
                  <div data-slot="skeleton" aria-hidden="true" class="size-4 shrink-0 rounded-sm" />
                  <div data-slot="skeleton" aria-hidden="true" class="h-3 w-24" />
                </div>
              </template>
              <div v-else-if="navigationFailed" class="vitehub-app-settings__row">
                <span class="flex-1 text-muted" role="alert">The primitives did not load.</span>
                <Button data-variant="ghost" data-size="xs" @click="loadNavigation"><span data-slot="label">Retry</span></Button>
              </div>
              <p v-else-if="!primitiveGroups.length" class="text-sm text-muted">No primitive in this app has a Console page yet.</p>
              <div v-for="group in primitiveGroups" :key="group.label" class="vitehub-app-settings__group">
                <h3 class="vitehub-app-settings__group-label">{{ group.label }}</h3>
                <ul>
                  <li v-for="primitive in group.items" :key="primitive.id">
                    <RouterLink :to="primitive.to" class="vitehub-app-settings__row vitehub-app-settings__link" data-focus-inset>
                      <ConsoleSectionIcon :icon="primitive.icon" :letter="primitive.letter" class="size-4 shrink-0 text-muted" />
                      <span class="min-w-0 flex-1 truncate text-highlighted">{{ primitive.label }}</span>
                      <Icon name="i-lucide-chevron-right" class="vitehub-app-settings__chevron size-4 shrink-0 text-dimmed" aria-hidden="true" />
                    </RouterLink>
                  </li>
                </ul>
              </div>
              <template #footer>
                <template v-if="navigation?.scoped">Your access shows some of the app's primitives.</template>
                <template v-else>Set in the ViteHub config of the app, such as <code>vite.config.ts</code> or <code>nuxt.config.ts</code>.</template>
              </template>
              <template #action>
                <Button data-variant="solid" data-size="sm" @click="addPrimitive"><Icon name="i-lucide-plus" data-slot="leadingIcon" /><span data-slot="label">Add primitive</span></Button>
              </template>
            </ConsoleSettingsCard>
          </template>

          <template v-else-if="section === 'connection' && link">
            <ConsoleSettingsCard v-if="link.publicKey" title="Console key" description="The app checks each Console call with this public key. The Console server keeps the private key.">
              <div class="grid grid-cols-[minmax(0,1fr)] gap-3">
                <div class="grid grid-cols-[minmax(0,1fr)] gap-1.5">
                  <span class="text-xs text-muted">Variable name</span>
                  <ConsoleSettingsValue label="Variable name" :value="link.keyVariable ?? undefined" mono copy />
                </div>
                <div class="grid grid-cols-[minmax(0,1fr)] gap-1.5">
                  <span class="text-xs text-muted">Public key</span>
                  <ConsoleSettingsValue label="Public key" :value="link.publicKey" mono copy />
                </div>
              </div>
              <template #footer>Set as an environment variable of the app. Linking the app again makes a new key.</template>
            </ConsoleSettingsCard>

            <ConsoleSettingsCard title="Hosted Comments" :description="hostedCommentsInstallInstructions">
              <ConsoleHostedCommentsEmbed :project-id="link.id" />
              <template #footer>The Console serves the script at <code>/hosted-comments.js</code>.</template>
            </ConsoleSettingsCard>

            <ConsoleSettingsCard title="Connection check" description="The Console server calls the app with a signed request.">
              <p class="flex min-h-8 items-center gap-2 text-sm text-highlighted" role="status">
                <div v-if="checking || (!check && !checkFailed)" data-slot="skeleton" aria-hidden="true" class="h-3 w-48" />
                <template v-else-if="checkFailed">
                  <Status tone="error" />
                  The Console server did not answer.
                </template>
                <template v-else-if="check">
                  <Status :tone="statusTones[check.status]" />
                  {{ accountAppStatusLabels[check.status] }}
                  <span v-if="check.code" class="text-muted tabular-nums">· HTTP {{ check.code }}</span>
                </template>
              </p>
              <template #footer><span class="tabular-nums">{{ checkNote }}</span></template>
              <template #action>
                <Button data-variant="outline" data-size="sm" :disabled="checking" :aria-busy="checking || undefined" @click="runCheck"><Icon v-if="checking" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-refresh-cw" data-slot="leadingIcon" /><span data-slot="label">Check again</span></Button>
              </template>
            </ConsoleSettingsCard>
          </template>

          <template v-else-if="section === 'danger' && link">
            <ConsoleSettingsCard title="Move app" :description="`Move ${app.name} to another team where you are an owner or admin. Members of this team lose access to it unless they are in that team too.`" danger>
              <template #action>
                <Button data-variant="outline" data-size="sm" @click="moving = true"><Icon name="i-lucide-arrow-right-left" data-slot="leadingIcon" /><span data-slot="label">Move app</span></Button>
              </template>
            </ConsoleSettingsCard>
            <ConsoleAccountMove v-model:open="moving" :project-id="link.id" :name="app.name" />

            <ConsoleSettingsCard title="Unlink app" :description="`Unlink ${app.name} for the whole team and permanently delete its hosted comments. The site keeps running.`" danger>
              <ConsoleCopyPrompt v-if="link.keyVariable" :prompt="consoleUnlinkPrompt(link.keyVariable)">
                <p class="text-sm text-pretty text-muted">After unlinking, remove <code class="break-all">{{ link.keyVariable }}</code> from the host. Follow the <a class="text-primary underline" :href="consoleUnlinkDocs">unlink steps</a> to deploy without linking the app again.</p>
              </ConsoleCopyPrompt>
              <template #action>
                <Button data-variant="outline" data-size="sm" @click="unlinking = true"><Icon name="i-lucide-unlink" data-slot="leadingIcon" /><span data-slot="label">Unlink app</span></Button>
              </template>
            </ConsoleSettingsCard>
            <ConsoleAccountUnlink v-model:open="unlinking" :project-id="link.id" :name="app.name" />
          </template>
        </ConsoleSettings>
      </main>
    </template>
  </ConsoleDashboardPanel>
</template>

<style>
.vitehub-app-settings__logo {
  border-radius: 0.5rem;
  font-size: 1.125rem;
  height: 3rem;
  width: 3rem;
}

.vitehub-app-settings__group + .vitehub-app-settings__group {
  margin-top: 1rem;
}

.vitehub-app-settings__group-label {
  color: var(--ui-text-dimmed);
  font-size: 0.75rem;
  font-weight: 500;
  margin-bottom: 0.25rem;
}

.vitehub-app-settings__row {
  align-items: center;
  display: flex;
  font-size: 0.875rem;
  gap: 0.75rem;
  min-height: 2.25rem;
}

.vitehub-app-settings__group li + li {
  border-top: 1px solid var(--border);
}

.vitehub-app-settings__link {
  border-radius: 0.375rem;
  margin-inline: -0.5rem;
  padding-inline: 0.5rem;
}

.vitehub-app-settings__link:hover {
  background: var(--muted);
}

.vitehub-app-settings__chevron {
  opacity: 0;
}

.vitehub-app-settings__link:is(:hover, :focus-visible) .vitehub-app-settings__chevron {
  opacity: 1;
}

@media (pointer: coarse) {
  .vitehub-app-settings__row {
    min-height: 2.75rem;
  }

  .vitehub-app-settings__chevron {
    opacity: 1;
  }
}
</style>
