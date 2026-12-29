<script setup lang="ts">
import { useDocumentVisibility, useIntervalFn } from "@vueuse/core";
import { computed, defineAsyncComponent, h, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { isNavigationFailure, NavigationFailureType, useRoute, useRouter } from "vue-router";
import { consoleDiagnostic } from "../diagnostics";
import { isConsoleEmbed, tellConsoleEmbedParent } from "../client/embed";

import { consoleDocumentDestination, consoleErrorMessage, consoleListQueryFor, createConsoleDocumentsClient } from "../client/documents";
import { consoleInitials } from "../client/format";
import { provideConsoleMediaPicker } from "../client/media";
import { provideConsoleReferences } from "../client/references";
import { consoleMediaBase, consoleMediaFileUrl, consoleMediaTransformable, consoleMediaUrl, consoleMediaVariantUrl, createConsoleMediaClient, isConsoleMediaPathname } from "../client/media-library";
import { ConsoleRequestError, isConsoleSignInRequired, requestConsole } from "../client/request";
import { consoleQueryText } from "../client/route-query";
import { consoleTenant, pickConsoleTenant } from "../client/tenant";
import { resolveConsoleRouteName } from "../console-route";
import { parseConsoleSectionContent } from "../definitions";
import { consoleSectionPageRouteName, consoleSectionPageSegment, consoleSectionRouteName, rememberConsoleSection } from "../sections";
import ConsoleDocumentDashboard from "./console-document-dashboard.vue";
import ConsoleDocumentList from "./console-document-list.vue";
import ConsoleDocumentPublish from "./console-document-publish.vue";
import ConsoleDocumentSettings from "./console-document-settings.vue";
import ConsoleDocumentTrash from "./console-document-trash.vue";
import ConsoleEmpty from "./console-empty.vue";
import ConsoleMediaLibrary from "./console-media-library.vue";
import ConsoleMediaPicker from "./console-media-picker.vue";
import ConsolePageHeader from "./console-page-header.vue";
import ConsoleSearch from "./console-search.vue";
import ConsoleSelect from "./console-select.vue";
import ConsoleSetupHint from "./console-setup-hint.vue";
import ConsoleLoading from "./console-loading.vue";
import ConsoleState from "./console-state.vue";
import Icon from "./console-icon.vue";
import ConsoleTooltip from "./console-tooltip.vue";

const loadDocumentEditor = () => import("./console-document-editor.vue");
const ConsoleDocumentEditor = defineAsyncComponent({
  loader: loadDocumentEditor,
  delay: 150,
  loadingComponent: { render: () => h(ConsoleLoading, { label: "Loading the editor…" }) },
});

import type { ConsoleDocumentOverview, ConsoleDocumentState } from "../client/documents";
import type { ConsoleMediaInfo } from "../client/media-library";
import type { ConsoleContributedSection, ConsoleDocumentCollection, ConsoleDocumentSetup, ConsoleSectionPage } from "../definitions";
import ConsoleAlert from "./console-alert.vue";
import ConsoleDashboardPanel from "./console-dashboard-panel.vue";
import ConsoleDashboardCollapse from "./console-dashboard-collapse.vue";
import ConsoleDashboardSidebar from "./console-dashboard-sidebar.vue";

const props = defineProps<{
  agentsBase: string;
  definitionsBase: string;
  details: ConsoleContributedSection;
  documentsBase: string;
  kvBase: string;
  searchBase: string;
  sectionsBase: string;
}>();

const route = useRoute();
const router = useRouter();
const embed = isConsoleEmbed();
const section = computed(() => props.details.id);
const client = computed(() => createConsoleDocumentsClient(props.documentsBase, section.value));
const collections = ref<ConsoleDocumentCollection[]>([]);
const setup = shallowRef<ConsoleDocumentSetup>();
const tenants = shallowRef<readonly string[]>([]);
const defaultTenant = "";
const tenantItems = computed(() => [{ label: "Default", value: defaultTenant }, ...tenants.value.map(tenant => ({ label: tenant, value: tenant }))]);
const tenant = computed(() => consoleTenant(section.value) ?? defaultTenant);
async function changeTenant(value: unknown): Promise<void> {
  if (typeof value !== "string" || value === tenant.value) return;
  const current = section.value;
  const failure = await router.replace({ name: mainRouteName(), params: { collection: "", document: [] }, query: {} });
  if (current !== section.value || (failure && !isNavigationFailure(failure, NavigationFailureType.duplicated))) return;
  pickConsoleTenant(current, value === defaultTenant ? undefined : value);
  reload();
}
const loading = ref(true);
const error = ref<unknown>();
const sidebarOpen = ref(false);
const sidebarCollapsed = ref(false);
const changes = ref(0);
const overview = shallowRef<ConsoleDocumentOverview>();
const overviewLoading = ref(false);
const overviewError = ref<unknown>();
let overviewRequest = 0;
let collectionsRequest = 0;
function applyDefinitions(definitions: unknown): boolean {
  const content = parseConsoleSectionContent(definitions, section.value);
  if (!content || content.kind !== "document-editor") return false;
  collections.value = [...content.collections];
  setup.value = content.setup;
  tenants.value = content.tenants ?? [];
  return true;
}
function clearDocumentData(): void {
  collections.value = [];
  setup.value = undefined;
  overview.value = undefined;
}

function discardUnauthorizedData(requestError: unknown): void {
  if (!(requestError instanceof ConsoleRequestError) || ![401, 403].includes(requestError.status)) return;
  clearDocumentData();
  ++collectionsRequest;
  ++overviewRequest;
  loading.value = false;
  overviewLoading.value = false;
}

const mediaClient = computed(() => createConsoleMediaClient(consoleMediaBase(props.documentsBase), section.value));
const hasMedia = (props.details.pages ?? []).some(entry => entry.view.kind === "media-library");
const mediaPicker = ref<InstanceType<typeof ConsoleMediaPicker>>();
const mediaInfo = shallowRef<ConsoleMediaInfo>();
const mediaPending = ref(hasMedia);
if (hasMedia) {
  provideConsoleMediaPicker({
    pick: request => mediaPicker.value?.pick(request) ?? Promise.resolve([]),
    resolveSrc: src => (isConsoleMediaPathname(src) ? consoleMediaUrl(mediaInfo.value?.served, src) : undefined),
    async describe(reference) {
      const file = await mediaClient.value.get(reference.pathname).catch(() => undefined);
      if (!file) return undefined;
      const url = consoleMediaFileUrl(file, mediaInfo.value?.served);
      const thumbnail = url && consoleMediaTransformable(file.contentType) ? consoleMediaVariantUrl(url, {
        fit: file.focal ? "inside" : "cover",
        height: 96,
        version: file.updatedAt,
        width: 96,
      }) : url;
      return { ...(file.alt ? { alt: file.alt } : {}), ...(file.color ? { color: file.color } : {}), ...(file.focal ? { focal: file.focal } : {}), ...(file.width ? { width: file.width } : {}), ...(file.height ? { height: file.height } : {}), ...(thumbnail ? { thumbnail } : {}) };
    },
    async updateAlt(reference, alt) {
      await mediaClient.value.update(reference.pathname, { alt: alt || null });
    },
  });
}

provideConsoleReferences({
  async search(collection, query, cursor) {
    const search = query.trim();
    const page = await client.value.list(collection, { limit: 20, ...(search ? { search } : {}), ...(cursor ? { cursor } : {}) });
    return { items: page.items.map(item => ({ id: item.id, title: item.title })), nextCursor: page.nextCursor };
  },
  async title(collection, id) {
    const document = await client.value.get(collection, id);
    if (!document) return null;
    const target = collections.value.find(entry => entry.name === collection);
    if (target?.kind === "singleton") return target.label;
    const title = target?.titleField ? document.data[target.titleField] : undefined;
    return String(title) === title && title.trim() ? title : id;
  },
  location: (collection, id) => ({ name: mainRouteName(), params: { collection, document: id.split("/") }, query: {} }),
});

async function loadMediaInfo(): Promise<void> {
  if (!hasMedia) return;
  try {
    mediaInfo.value = await mediaClient.value.info();
  }
  catch {
    // Without media access the picker falls back to showing sources as written.
  }
  finally {
    mediaPending.value = false;
  }
}

function param(value: unknown): string | undefined {
  if (Array.isArray(value)) return value.length ? value.join("/") : undefined;
  return String(value) === value && value ? value : undefined;
}

const listCollections = computed(() => collections.value.filter(entry => consoleDocumentDestination(entry) === "collection"));
const sitePages = computed(() => collections.value.filter(entry => consoleDocumentDestination(entry) === "page"));
const settings = computed(() => collections.value.filter(entry => consoleDocumentDestination(entry) === "settings"));
const pages = computed<readonly ConsoleSectionPage[]>(() => (props.details.pages ?? []).filter(page => page.view.kind !== "document-settings" || settings.value.length || (loading.value && !collections.value.length)));
const settingsPage = computed(() => pages.value.find(page => page.view.kind === "document-settings"));
const showCollections = computed(() => loading.value || Boolean(error.value) || listCollections.value.length > 0 || !collections.value.length);
const indexPage = computed(() => pages.value.find(page => page.index));
const collectionName = computed(() => param(route.params.collection));
const documentId = computed(() => param(route.params.document));
const creating = computed(() => route.query.new !== undefined && !documentId.value);
const collection = computed(() => collections.value.find(entry => entry.name === collectionName.value));
const unknownPage = computed(() => (collectionName.value === consoleSectionPageSegment ? documentId.value ?? "" : undefined));
const page = computed<ConsoleSectionPage | undefined>(() => {
  const id = route.meta.consolePage;
  if (String(id) === id) return pages.value.find(entry => entry.id === id);
  return collectionName.value ? undefined : indexPage.value;
});
const reviewing = computed(() => page.value?.view.kind === "document-dashboard" && route.query.review !== undefined);
const counts = computed(() => new Map((overview.value?.collections ?? []).map(entry => [entry.name, entry.states])));
const reviewCount = computed(() => (overview.value?.collections ?? []).reduce((total, entry) => total + entry.changes.length, 0));

function collectionMarks(entries: readonly ConsoleDocumentCollection[]) {
  const initials = entries.map(entry => consoleInitials(entry.label));
  return new Map(entries.map((entry, index) => {
    const letters = initials[index]!;
    const shared = initials.some((other, i) => i !== index && other.startsWith(letters[0]!));
    const mark = initials.indexOf(letters) !== initials.lastIndexOf(letters)
      ? entry.label.trim().slice(0, 3)
      : letters.slice(0, shared ? 2 : 1);
    return [entry.name, mark.charAt(0).toUpperCase() + mark.slice(1).toLowerCase()];
  }));
}

const marks = computed(() => collectionMarks(listCollections.value));
const pageMarks = computed(() => collectionMarks(sitePages.value));
const leadingPages = computed(() => pages.value.filter(entry => !entry.group));
const pageGroups = computed(() => {
  const groups = new Map<string, ConsoleSectionPage[]>();
  for (const entry of pages.value) {
    if (entry.group) groups.set(entry.group, [...groups.get(entry.group) ?? [], entry]);
  }
  return [...groups].map(([label, items]) => ({ items, label }));
});

function mainRouteName(): string {
  return resolveConsoleRouteName(route.name, consoleSectionRouteName(section.value));
}

function pageRoute(entry: ConsoleSectionPage) {
  return entry.index
    ? { name: mainRouteName(), params: { collection: "", document: [] }, query: {} }
    : { name: resolveConsoleRouteName(route.name, consoleSectionPageRouteName(section.value, entry.id)), query: {} };
}

function reviewRoute() {
  return { name: mainRouteName(), params: { collection: "", document: [] }, query: { review: "1" } };
}

function collectionRoute(name: string) {
  return { name: mainRouteName(), params: { collection: name, document: [] }, query: consoleListQueryFor(name) };
}

function pendingLabel(states: Record<ConsoleDocumentState, number> | undefined): string | undefined {
  if (!states) return undefined;
  const parts = [states.draft && `${states.draft} ${states.draft === 1 ? "draft" : "drafts"}`, states.changed && `${states.changed} changed`, states.deleted && `${states.deleted} deleted`].filter(Boolean);
  return parts.length ? parts.join(", ") : undefined;
}
const editorDocumentId = computed(() => (collection.value?.kind === "singleton" ? collection.value.document : documentId.value));
const editorLocale = computed(() => {
  const locale = consoleQueryText(route.query.locale);
  const locales = collection.value?.locales;
  return editorDocumentId.value && locale && locales?.includes(locale) && locale !== locales[0] ? locale : undefined;
});
const editorClient = computed(() => (editorLocale.value ? createConsoleDocumentsClient(props.documentsBase, section.value, editorLocale.value) : client.value));

async function loadCollections(): Promise<void> {
  const current = ++collectionsRequest;
  if (!collections.value.length) loading.value = true;
  try {
    const definitions = await requestConsole(props.definitionsBase, { query: { section: section.value, tenant: consoleTenant(section.value) } });
    if (current !== collectionsRequest) return;
    if (!applyDefinitions(definitions)) throw consoleDiagnostic("CONSOLE_REQUEST_INVALID", "The Console returned invalid collections.");
    loading.value = false;
    error.value = undefined;
    if (route.meta.consolePage && !page.value) {
      await router.replace({ name: mainRouteName(), params: { collection: "", document: [] }, query: {} });
    }
    if (!collectionName.value && !page.value && collections.value[0]) {
      await router.replace({ name: mainRouteName(), params: { collection: collections.value[0].name, document: [] }, query: {} });
    }
  }
  catch (requestError) {
    if (current !== collectionsRequest) return;
    discardUnauthorizedData(requestError);
    error.value = requestError;
  }
  finally {
    if (current === collectionsRequest) loading.value = false;
  }
}

async function loadOverview(): Promise<void> {
  const current = ++overviewRequest;
  overviewLoading.value = true;
  try {
    const result = await client.value.overview();
    if (current !== overviewRequest) return;
    overview.value = result;
    overviewError.value = undefined;
  }
  catch (requestError) {
    if (current !== overviewRequest) return;
    discardUnauthorizedData(requestError);
    overviewError.value = requestError;
  }
  finally {
    if (current === overviewRequest) overviewLoading.value = false;
  }
}

function onEditorChanged(): void {
  changes.value++;
  tellConsoleEmbedParent("saved");
}

function reload(): void {
  clearDocumentData();
  void loadCollections();
  void loadOverview();
}

onMounted(() => {
  rememberConsoleSection(section.value);
  void reload();
  void loadMediaInfo();
  const preload = () => void loadDocumentEditor().catch(() => undefined);
  if ("requestIdleCallback" in window) window.requestIdleCallback(preload, { timeout: 3000 });
  else setTimeout(preload, 1000);
});

watch(section, () => {
  rememberConsoleSection(section.value);
  clearDocumentData();
  error.value = undefined;
  overviewError.value = undefined;
  loading.value = true;
  void reload();
});
watch(changes, () => void loadOverview());
const visibility = useDocumentVisibility();
watch(visibility, (state) => {
  if (state !== "visible") return;
  void loadCollections();
  void loadOverview();
});
useIntervalFn(() => {
  if (visibility.value === "visible") void loadOverview();
}, 30_000);
onBeforeUnmount(() => {
  ++collectionsRequest;
  ++overviewRequest;
});
</script>

<template>
    <ConsoleDashboardSidebar
      v-if="!setup?.sourceHeadsOnly && !embed"
      id="console-navigation"
      v-model:open="sidebarOpen"
      v-model:collapsed="sidebarCollapsed"
      class="vitehub-console__nav"
      :default-size="15"
      :collapsed-size="3.5"
      :min-size="12"
      :max-size="24"
      collapsible
      resizable
    >
      <template #header="{ collapsed }">
        <div v-if="!collapsed" class="vitehub-console__panel-title flex-1">
          <span class="min-w-0 flex-1 truncate">{{ details.label }}</span>
          <ConsoleSelect v-if="tenants.length" :model-value="tenant" :items="tenantItems" class="max-w-32" aria-label="Tenant" @update:model-value="changeTenant" />
          <ConsoleTooltip text="Collapse sidebar">
            <ConsoleDashboardCollapse class="hidden lg:inline-flex" size="xs" aria-label="Collapse sidebar" />
          </ConsoleTooltip>
        </div>
        <ConsoleTooltip v-else text="Expand sidebar" side="right">
          <ConsoleDashboardCollapse class="mx-auto" size="sm" aria-label="Expand sidebar" />
        </ConsoleTooltip>
      </template>

      <template #default="{ collapsed }">
        <nav class="vitehub-console__section-nav" :class="{ 'is-collapsed': collapsed }" :aria-label="details.label">
          <ConsoleTooltip v-for="entry in leadingPages" :key="entry.id" :text="entry.label" side="right" :disabled="!collapsed">
            <RouterLink
              :to="pageRoute(entry)"
              data-focus-inset
              class="vitehub-console__section-link"
              :aria-current="page?.id === entry.id && !reviewing ? 'page' : undefined"
              :aria-label="collapsed ? entry.label : undefined"
              @click="sidebarOpen = false"
            >
              <Icon :name="entry.icon" class="vitehub-console__section-icon" aria-hidden="true" />
              <span v-if="!collapsed" class="truncate">{{ entry.label }}</span>
            </RouterLink>
          </ConsoleTooltip>

          <template v-if="sitePages.length">
            <p v-if="!collapsed" class="vitehub-console__section-heading">Pages</p>
            <div v-else class="vitehub-console__section-rule" aria-hidden="true" />
            <ConsoleTooltip v-for="entry in sitePages" :key="entry.name" :text="entry.label" side="right" :disabled="!collapsed">
              <RouterLink
                :to="collectionRoute(entry.name)"
                data-focus-inset
                class="vitehub-console__section-link is-wrapping"
                :aria-current="!page && entry.name === collectionName ? 'page' : undefined"
                :aria-label="collapsed ? entry.label : undefined"
                @click="sidebarOpen = false"
              >
                <template v-if="!collapsed">
                  <span class="min-w-0 flex-1 wrap-anywhere">{{ entry.label }}</span>
                  <ConsoleTooltip v-if="pendingLabel(counts.get(entry.name))" :text="counts.get(entry.name)!.draft ? 'Draft, not on the site yet' : 'Changed since it was published'">
                    <span class="vitehub-console__pill">
                      <span class="vitehub-console__pill-dot" :class="counts.get(entry.name)!.draft ? 'is-draft' : 'is-changed'" aria-hidden="true" />
                      <span class="sr-only">{{ counts.get(entry.name)!.draft ? "Draft" : "Changed" }}</span>
                    </span>
                  </ConsoleTooltip>
                </template>
                <template v-else>
                  <span class="vitehub-console__collection-mark" aria-hidden="true">{{ pageMarks.get(entry.name) }}</span>
                  <span v-if="pendingLabel(counts.get(entry.name))" class="vitehub-console__collapsed-dot" aria-hidden="true" />
                </template>
              </RouterLink>
            </ConsoleTooltip>
          </template>

          <p v-if="!collapsed && pages.length && showCollections" class="vitehub-console__section-heading">Collections</p>
          <div v-else-if="pages.length && showCollections" class="vitehub-console__section-rule" aria-hidden="true" />
          <div v-if="!collapsed && error && isConsoleSignInRequired(error)" class="px-1 pb-2">
            <ConsoleAlert
              color="neutral"
              icon="i-lucide-log-in"
              title="Sign in to edit"
              description="You are not signed in, or your session ended. Sign in, then reload."
              :actions="[{ label: 'Reload', icon: 'i-lucide-refresh-cw', variant: 'outline', onClick: reload }]"
            />
          </div>
          <div v-else-if="!collapsed && error" class="px-1 pb-2">
            <ConsoleAlert
              color="error"
              icon="i-lucide-cloud-off"
              title="Couldn't load collections"
              :description="consoleErrorMessage(error)"
              :actions="[{ label: 'Try again', icon: 'i-lucide-refresh-cw', variant: 'outline', onClick: loadCollections }]"
            />
          </div>
          <template v-else-if="loading && !collections.length">
            <!-- Two rows at the 2rem height of a collection link, so a usual section keeps its sidebar layout. -->
            <div v-for="index in 2" :key="index" data-slot="skeleton" aria-hidden="true" class="h-8" />
          </template>
          <template v-else-if="listCollections.length">
            <ConsoleTooltip
              v-for="entry in listCollections"
              :key="entry.name"
              :text="[entry.label, pendingLabel(counts.get(entry.name))].filter(Boolean).join(' · ')"
              side="right"
              :disabled="!collapsed"
            >
              <RouterLink
                :to="collectionRoute(entry.name)"
                data-focus-inset
                class="vitehub-console__section-link is-wrapping"
                :aria-current="!page && entry.name === collectionName ? 'page' : undefined"
                :aria-label="collapsed ? entry.label : undefined"
                @click="sidebarOpen = false"
              >
                <!-- Collections have no icon of their own, so a monogram marks each one, also when the sidebar is collapsed. -->
                <span class="vitehub-console__collection-mark" aria-hidden="true">{{ marks.get(entry.name) }}</span>
                <template v-if="!collapsed">
                  <span class="min-w-0 flex-1 wrap-anywhere">{{ entry.label }}</span>
                  <span v-if="!entry.access.write" class="vitehub-console__section-hint shrink-0">Read-only</span>
                  <ConsoleTooltip v-else-if="pendingLabel(counts.get(entry.name))" :text="pendingLabel(counts.get(entry.name))">
                    <span class="vitehub-console__pills">
                      <span v-if="counts.get(entry.name)!.draft" class="vitehub-console__pill">
                        <span class="vitehub-console__pill-dot is-draft" aria-hidden="true" />{{ counts.get(entry.name)!.draft }}
                        <span class="sr-only">{{ counts.get(entry.name)!.draft === 1 ? "draft" : "drafts" }}</span>
                      </span>
                      <span v-if="counts.get(entry.name)!.changed + counts.get(entry.name)!.deleted" class="vitehub-console__pill">
                        <span class="vitehub-console__pill-dot is-changed" aria-hidden="true" />{{ counts.get(entry.name)!.changed + counts.get(entry.name)!.deleted }}
                        <span class="sr-only">changed</span>
                      </span>
                    </span>
                  </ConsoleTooltip>
                </template>
                <span v-else-if="pendingLabel(counts.get(entry.name))" class="vitehub-console__collapsed-dot" aria-hidden="true" />
              </RouterLink>
            </ConsoleTooltip>
          </template>
          <ConsoleEmpty v-else-if="!collapsed && !collections.length && setup?.access" variant="naked" size="xs" title="No one can read documents yet">
            <template #description><ConsoleSetupHint :hint="setup.access" inline /></template>
          </ConsoleEmpty>
          <ConsoleEmpty
            v-else-if="!collapsed && !collections.length"
            variant="naked"
            size="xs"
            title="No collections you can read"
            description="Ask an admin for read access to a collection."
           />

          <template v-for="group in pageGroups" :key="group.label">
            <p v-if="!collapsed" class="vitehub-console__section-heading">{{ group.label }}</p>
            <div v-else class="vitehub-console__section-rule" aria-hidden="true" />
            <ConsoleTooltip v-for="entry in group.items" :key="entry.id" :text="entry.label" side="right" :disabled="!collapsed">
              <RouterLink
                :to="pageRoute(entry)"
                data-focus-inset
                class="vitehub-console__section-link"
                :aria-current="page?.id === entry.id || (!page && entry.view.kind === 'document-settings' && collection && consoleDocumentDestination(collection) === 'settings') ? 'page' : undefined"
                :aria-label="collapsed ? entry.label : undefined"
                @click="sidebarOpen = false"
              >
                <Icon :name="entry.icon" class="vitehub-console__section-icon" aria-hidden="true" />
                <span v-if="!collapsed" class="truncate">{{ entry.label }}</span>
              </RouterLink>
            </ConsoleTooltip>
          </template>
        </nav>
        <div v-if="overview" class="mt-auto shrink-0 p-2">
          <ConsoleTooltip v-if="reviewCount" :text="`Review ${reviewCount === 1 ? '1 change' : `${reviewCount} changes`}`" side="right" :disabled="!collapsed">
            <RouterLink
              data-slot="button"
              data-variant="outline"
              data-size="sm"
              :data-square="collapsed || undefined"
              class="w-full justify-center"
              :to="reviewRoute()"
              :aria-current="reviewing ? 'page' : undefined"
              :aria-label="`Review ${reviewCount === 1 ? '1 change' : `${reviewCount} changes`}`"
              @click="sidebarOpen = false"
            >
              <Icon v-if="collapsed" name="i-lucide-list-checks" data-slot="leadingIcon" />
              <template v-else>
                <span data-slot="label">Review changes</span>
                <span class="tabular-nums opacity-70">{{ reviewCount }}</span>
              </template>
            </RouterLink>
          </ConsoleTooltip>
          <p v-else-if="!collapsed" class="flex h-8 items-center gap-1.5 px-2 text-xs text-dimmed">
            <Icon name="i-lucide-circle-check" class="size-3.5 shrink-0" aria-hidden="true" />
            <span class="truncate">Everything is published</span>
          </p>
        </div>
      </template>
    </ConsoleDashboardSidebar>

    <ConsoleSearch
      v-if="!embed"
      :agents-base="agentsBase"
      :definitions-base="definitionsBase"
      :kv-base="kvBase"
      :search-base="searchBase"
      :sections-base="sectionsBase"
      @changed="changes++"
    />

    <ConsoleDashboardPanel :id="`${section}-documents`">
      <ConsoleEmpty
        v-if="embed && !loading && !(collection && editorDocumentId)"
        class="min-h-0 flex-1"
        variant="naked"
        icon="i-lucide-file-question"
        title="No document here"
        description="This window shows one document. Open the Console to see the rest."
      />
      <ConsoleDocumentPublish
        v-else-if="reviewing"
        :client="client"
        :collections="collections"
        :error="overviewError ?? error"
        :loading="overviewLoading || loading"
        :overview="overview"
        :section="section"
        @changed="changes++"
        @reload="reload"
      />
      <ConsoleDocumentDashboard
        v-else-if="page?.view.kind === 'document-dashboard'"
        :client="client"
        :collections="collections"
        :error="overviewError ?? error"
        :label="page.label"
        :site-pages="sitePages"
        :loading="overviewLoading || loading"
        :overview="overview"
        :section="section"
        :setup="setup"
        @reload="reload"
      />
      <ConsoleDocumentSettings
        v-else-if="page?.view.kind === 'document-settings'"
        :error="error"
        :label="page.label"
        :loading="loading"
        :overview="overview"
        :section="section"
        :singletons="settings"
        @reload="reload"
      />
      <ConsoleDocumentTrash
        v-else-if="page?.view.kind === 'document-trash'"
        :client="client"
        :collections="collections"
        :label="page.label"
        @changed="changes++"
      />
      <ConsoleMediaLibrary
        v-else-if="page?.view.kind === 'media-library'"
        :client="mediaClient"
        :label="page.label"
        :section="section"
      />
      <template v-else-if="unknownPage !== undefined">
        <ConsolePageHeader :title="details.label" />
        <ConsoleEmpty
          class="min-h-0 flex-1"
          variant="naked"
          icon="i-lucide-file-question"
          :title="unknownPage ? `No page named ${unknownPage}` : 'No page here'"
          :description="`${details.label} has no such page.`"
          :actions="[{ label: `Open ${indexPage?.label ?? details.label}`, color: 'neutral', variant: 'outline', to: indexPage ? pageRoute(indexPage) : { name: mainRouteName() } }]"
         />
      </template>
      <template v-else-if="collection && (editorDocumentId || creating) && mediaPending">
        <ConsolePageHeader :title="collection.label" />
        <ConsoleLoading label="Preparing document…" />
      </template>
      <template v-else-if="collection && (editorDocumentId || creating)">
        <ConsoleDocumentEditor
          :key="`${collection.name}/${editorDocumentId ?? '~new'}${editorLocale ? `@${editorLocale}` : ''}`"
          :client="editorClient"
          :collection="collection"
          :document-id="editorDocumentId"
          :locale="editorLocale"
          :source-client="editorLocale ? client : undefined"
          :parent="consoleDocumentDestination(collection) === 'settings' && settingsPage ? { label: settingsPage.label, to: pageRoute(settingsPage) } : undefined"
          :changes="changes"
          :setup="setup"
          @changed="onEditorChanged"
        />
      </template>
      <template v-else-if="collection">
        <ConsoleDocumentList :key="collection.name" :client="client" :collection="collection" :changes="changes" :setup="setup" @changed="changes++" />
      </template>
      <template v-else-if="!loading && collectionName && !error">
        <ConsolePageHeader :title="details.label" />
        <ConsoleEmpty
          class="min-h-0 flex-1"
          variant="naked"
          icon="i-lucide-folder-x"
          :title="`No collection named ${collectionName}`"
          description="It does not exist, or you cannot read its drafts."
          :actions="collections[0] ? [{ label: `Open ${collections[0].label}`, to: collectionRoute(collections[0].name) }] : []"
         />
      </template>
      <template v-else>
        <ConsolePageHeader :title="details.label" />
        <ConsoleLoading v-if="loading" label="Loading collections…" />
        <ConsoleState v-else-if="error" title="Couldn't load collections" :error="error" :retry="loadCollections" />
        <div v-else class="flex min-h-0 flex-1 items-center justify-center">
          <ConsoleEmpty
            v-if="setup?.access"
            variant="naked"
            icon="i-lucide-lock"
            title="No one can read documents yet"
          >
            <template #description>
              <ConsoleSetupHint :hint="setup.access" />
            </template>
          </ConsoleEmpty>
          <ConsoleEmpty
            v-else
            variant="naked"
            :icon="details.icon"
            title="Nothing to edit yet"
            :description="details.view.notice"
           />
        </div>
      </template>
    </ConsoleDashboardPanel>
    <ConsoleMediaPicker v-if="hasMedia" ref="mediaPicker" :client="mediaClient" :section="section" />
</template>
