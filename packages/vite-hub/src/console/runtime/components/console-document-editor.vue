<script setup lang="ts">
import { consoleTimeOfDay } from "../client/format";
import { today } from "@internationalized/date";
import { Button } from "@ui-sdk/vue/button";
import { DateInput, DateInputSegment } from "@ui-sdk/vue/date-input";
import { TimeInput, TimeInputSegment } from "@ui-sdk/vue/time-input";
import { computed, markRaw, nextTick, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch } from "vue";
import { AvatarStack, ConnectionStatus, ConnectionStatusIndicator, ConnectionStatusLabel, CopyButton, Status, StatusIndicator, StatusLabel, useCopy } from "@vite-hub/ui";
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from "vue-router";

import {
  consoleDocumentSlug,
  consoleDocumentHasBody,
  consoleDocumentScheduleHint,
  consoleDocumentScheduleLabel,
  consoleDocumentScheduleTone,
  consoleDocumentStateColor,
  consoleDocumentStateLabel,
  consoleDocumentText,
  consoleErrorMessage,
  consoleFieldIssues,
  consoleFixFieldsLabel,
  consoleHintText,
  consoleLeaseHolder,
  consoleListQueryFor,
  consoleLocaleName,
  consolePublishedConflicts,
  consolePublishMismatches,
  consoleRevisionLabel,
  consoleSeoFallbacks,
  consoleSeoField,
  consoleDocumentFolders,
  consoleSingularLabel,
  consoleTranslationLabel,
  isConsoleConflict,
  isConsoleDocumentId,
  consoleLocalScheduleTime,
  stableConsoleJSON,
} from "../client/documents"
import {
  compactConsoleFieldValues,
  consoleSchemaDefaults,
  describeConsoleSchemaFields,
  groupConsoleFieldIssues,
  humanizeConsoleFieldIssues,
} from "../client/schema-form";
import { splitConsoleFrontmatter } from "../client/editor";
import { useConsoleLiveDocument } from "../client/live";
import { isRemoteProject } from "../client/project";
import { consoleLiveDefinition, consoleLiveLabel, consoleLiveUnavailable, consoleTabSession, useConsoleDocumentPresence } from "../client/presence";
import { clearConsoleLocalDraft, consolePreviewUrl, consolePreviewWidth, consolePublishPreviewUrl, readConsoleLocalDraft, writeConsoleLocalDraft } from "../client/preview";
import { useConsoleToast } from "../client/toast";
import ConsoleDocumentDiff from "./console-document-diff.vue";
import ConsoleDocumentHistory from "./console-document-history.vue";
import ConsoleDocumentPreview from "./console-document-preview.vue";
import ConsoleSchemaForm from "./console-schema-form.vue";
import ConsoleMarkdownEditor from "./console-markdown-editor.vue";
import ConsoleLoading from "./console-loading.vue";
import ConsoleState from "./console-state.vue";
import ConsolePropertyRow from "./console-property-row.vue";
import ConsolePageHeader from "./console-page-header.vue";
import ConsolePresenceAvatars from "./console-presence-avatars.vue";
import ConsoleRelativeTime from "./console-relative-time.vue";
import ConsoleSeoPanel from "./console-seo-panel.vue";

import type { RouteLocationRaw } from "vue-router";

import type { ConsoleDocument, ConsoleDocumentCollection, ConsoleDocumentPublished, ConsoleDocumentRevision, ConsoleDocumentSchedule, ConsoleDocumentsClient, ConsoleDocumentState, ConsoleDocumentTranslationState, ConsoleRawDocument } from "../client/documents";
import type { ConsoleDocumentSetup } from "../definitions";
import type { ConsoleLivePerson, ConsoleLiveReset } from "../client/live";
import type { ConsoleLocalVersion, ConsolePreviewView, ConsolePreviewViewport } from "../client/preview";
import ConsoleConfirm from "./console-confirm.vue";
import ConsoleEmpty from "./console-empty.vue";
import ConsoleField from "./console-field.vue";
import Icon from "./console-icon.vue";
import ConsoleDialog from "./console-dialog.vue";
import ConsoleInput from "./console-input.vue";
import ConsoleMenu from "./console-menu.vue";
import ConsoleSelect from "./console-select.vue";
import ConsoleTextarea from "./console-textarea.vue";
import ConsoleTooltip from "./console-tooltip.vue";
import ConsoleAlert from "./console-alert.vue";
import ConsoleTabs from "./console-tabs.vue";

/**
 * Edits one document as a page: a large title, the fields as property rows, then the body. Drafts save on their own
 * one second after typing stops, and ⌘S saves at once. Every save sends the digest of the version the editor read, so
 * a save never overwrites a newer version: a conflict pauses saving and offers a comparison. Invalid fields come back
 * from the owner validators and show inline. JSON and YAML documents have no body, so the property rows are the page.
 * A singleton, such as site settings, has no list: it starts from its defaults before its first save.
 */
const props = defineProps<{
  changes: number;
  client: ConsoleDocumentsClient;
  collection: ConsoleDocumentCollection;
  /** Undefined for a new document. */
  documentId?: string;
  /**
   * The translation to edit, in a collection with locales. Undefined for the source locale. `client` reads and writes
   * this locale. A translation has no live room, edit lease, Local only mode, preview, or schedule yet.
   */
  locale?: string;
  /** Where Back leads instead of the collection list, such as the Settings page for a singleton. */
  parent?: { label: string, to: RouteLocationRaw };
  /** Reads the source locale of a translation, to show it before Mark as up to date records it as the source. */
  sourceClient?: ConsoleDocumentsClient;
  /** What the project lacks, such as a runner for scheduled publishes. */
  setup?: ConsoleDocumentSetup;
}>();

const emit = defineEmits<{ changed: [] }>();

interface Version {
  body: string;
  data: Record<string, unknown>;
}

/** How long typing must pause before the draft saves. */
const autosaveDelay = 1_000;

const route = useRoute();
const router = useRouter();
const toast = useConsoleToast();
const creating = computed(() => props.documentId === undefined);
const single = computed(() => props.collection.kind === "singleton");
const hasBody = computed(() => consoleDocumentHasBody(props.collection));
const fields = computed(() => describeConsoleSchemaFields(props.collection.schema));
const noun = computed(() => consoleSingularLabel(props.collection));
// A singleton is named by its label, so every field, a `title` too, is a property row.
const titleField = computed(() => (single.value ? undefined : fields.value.find(field => field.name === props.collection.titleField && field.kind === "string")));
// A `seo()` field gets its own group of rows, with counters and previews, under the other properties.
const seoField = computed(() => consoleSeoField(props.collection.schema));

const loading = ref(!creating.value);
const loadError = ref<unknown>();
/** The version the editor read: the last loaded or saved document. Null for a new or deleted document. */
const base = ref<ConsoleDocument | null>(null);
const state = ref<ConsoleDocumentState | undefined>();
/** The scheduled publish of this document, as the owner reported it on load. */
const schedule = ref<ConsoleDocumentSchedule | undefined>();
const scheduleOpen = ref(false);
const scheduleDate = shallowRef<string | null>(null);
const scheduleTime = shallowRef<string | null>("09:00");
const scheduling = ref(false);
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const draft = ref<Version>({ body: "", data: creating.value || single.value ? consoleSchemaDefaults(props.collection.schema) : {} });
const newId = ref("");
const idEdited = ref(false);
const saving = ref(false);
const publishing = ref(false);
/** When this editor last saved, for `Saved 3s ago`. */
const savedAt = ref<string>();
/** Why the last save failed, when the failure is not a field issue or a conflict. */
const saveError = ref<string>();
const fieldErrors = ref<Record<string, string[]>>({});
/** A save that met a newer version. Saving stays paused until someone resolves it. */
const conflict = ref<{ mine: Version, theirs: ConsoleDocument | null }>();
const conflictOpen = ref(false);
const deleteOpen = ref(false);
const deleting = ref(false);
const historyOpen = ref(false);
const revisions = ref<ConsoleDocumentRevision[]>([]);
const revisionsCursor = ref<string>();
const revisionsLoading = ref(false);
const revisionsError = ref<unknown>();
const revisionsLoadedAt = ref(Date.now());
/** A revision as stored, next to the saved draft. Stored files show even when they no longer validate. */
const preview = ref<{ current: ConsoleRawDocument | null, document: ConsoleRawDocument | null, revision: ConsoleDocumentRevision }>();
const previewLoading = ref(false);
const restoring = ref(false);
/**
 * The version on the site, when it changed after this draft started from it. `published` is its digest, or null when the
 * site deleted it. In Local only, `shared` is the shared draft that Publish shared draft reviewed and compares instead.
 */
const siteConflict = ref<{ site: ConsoleDocument | null, published: string | null, shared?: ConsoleDocument }>();
const siteConflictOpen = ref(false);
const siteConflictLoading = ref(false);
const siteConflictError = ref<string>();
/** The reviewed shared draft that the open comparison is for, kept while the site read fails so Retry compares it again. */
const siteConflictShared = ref<ConsoleDocument>();
const resolvingSite = ref(false);
const bodyEditor = ref<InstanceType<typeof ConsoleMarkdownEditor>>();
const titleInput = ref<HTMLTextAreaElement>();
/** Rich edits the page; Source shows the stored file, with the body editable as Markdown. */
const mode = ref<"rich" | "source">("rich");
/** The stored file of the draft, for Source. */
const storedFile = ref<string>();
const outline = ref<Array<{ id: string, level: number, pos: number, text: string }>>([]);
let mounted = true;
/** `changed` events this editor sent. The section echoes them back through `changes`, which must not reload the page. */
let ownChanges = 0;
let autosaveTimer: ReturnType<typeof setTimeout> | undefined;
let saveQueued = false;

const canWrite = computed(() => props.collection.access.write);
const canPublish = computed(() => props.collection.access.publish);

/** The source locale, the first one, in a collection with locales. */
const sourceLocale = computed(() => props.collection.locales?.[0]);
/**
 * The source locale version that a locale without a translation opens with. The editor shows it, and the first edit
 * saves the translation.
 */
const untranslated = ref<Version>();
/** The source digest of `untranslated`. The first save records it, so the translation names the version it shows. */
const untranslatedSource = ref<string>();
/** The state of each translation, by locale, from the last read or save. */
const translations = ref<Record<string, ConsoleDocumentTranslationState>>();
/** The locales to switch between, source locale first, each with the state of its translation. A new document starts in the source locale. */
const localeOptions = computed(() => (creating.value ? [] : props.collection.locales ?? []).map((locale) => {
  const source = locale === sourceLocale.value;
  const state = source ? undefined : translations.value?.[locale];
  const label = source ? "Source" : state ? consoleTranslationLabel(state) : undefined;
  return { active: locale === (props.locale ?? sourceLocale.value), locale, state, hint: label ? `${consoleLocaleName(locale)} · ${label}` : consoleLocaleName(locale) };
}));
/** Not translated yet, or the source changed after the translation: one line above the page, with a way to the source. */
const translationNote = computed(() => {
  if (!props.locale || !sourceLocale.value || loading.value) return undefined;
  const source = consoleLocaleName(sourceLocale.value);
  if (untranslated.value) {
    return canWrite.value
      ? `Not translated yet · This is the ${source} version. Your first edit saves the ${consoleLocaleName(props.locale)} translation.`
      : `Not translated yet · This is the ${source} version.`;
  }
  if (stale.value) return `Out of date · The ${source} version changed after this translation was made.`;
  return undefined;
});
/** A saved translation whose source changed after it was made. */
const stale = computed(() => Boolean(props.locale && base.value && translations.value?.[props.locale] === "stale"));

/**
 * Mark as up to date: the dialog shows the current source version, and confirming saves the translation with that
 * version as its source. A normal save keeps the source version that the translation records.
 */
const markOpen = ref(false);
const markSource = ref<ConsoleDocument | null>();
const markError = ref<string>();
const markChanged = ref(false);

async function openMarkCurrent(changed = false): Promise<void> {
  if (!props.sourceClient || props.documentId === undefined) return;
  markOpen.value = true;
  markChanged.value = changed;
  markSource.value = undefined;
  markError.value = undefined;
  try {
    markSource.value = await props.sourceClient.get(props.collection.name, props.documentId);
  }
  catch (error) {
    markError.value = consoleErrorMessage(error, "Couldn't read the source version.");
  }
}

async function markCurrent(): Promise<void> {
  const digest = markSource.value?.source?.digest;
  if (!digest) return;
  await save({ sourceDigest: digest });
  if (saveError.value || conflict.value) {
    markOpen.value = false;
    return;
  }
  // The source changed again after the dialog read it: the translation stays out of date, so show the newer source.
  if (stale.value) await openMarkCurrent(true);
  else markOpen.value = false;
}

function localeRoute(locale: string) {
  const query = { ...route.query };
  if (locale === sourceLocale.value) delete query.locale;
  else query.locale = locale;
  return { query };
}

/**
 * Collaborative or Local only. Collaborative edits save to the shared draft, in the live room where Content installs
 * it. Local-only edits stay in this tab: they never save, never reach the room, and survive a reload. Apply saves
 * them over the shared draft they started from, and Discard drops them. Publish always publishes the shared draft.
 */
const editing = ref<"shared" | "local">("shared");
const local = computed(() => editing.value === "local");
/** The shared draft digest that the local edits started from, and the version they started as. */
const localBase = ref<string | null>(null);
const localStart = ref<ConsoleLocalVersion>();
const localStorageFailed = ref(false);
const localExitOpen = ref(false);
const applyingLocal = ref(false);
/** A shared draft newer than the one the local edits started from, met while applying them. */
/**
 * What a refused Apply found: the newer shared draft, null when the shared draft is gone, or why it could not be read.
 * A failed read is not a deletion, so it never offers to create the draft again.
 */
const localConflict = ref<{ theirs: ConsoleDocument | null } | { failed: string }>();
const readingConflict = ref(false);
const sharedPublishOpen = ref(false);
const sharedPublish = ref<{ draft: ConsoleDocument | null, site: ConsoleDocument | null }>();
const sharedPublishLoading = ref(false);
// Local only stores the source locale version of a document, so a translation does not read it.
if (!creating.value && props.documentId !== undefined && canWrite.value && !props.locale) {
  const stored = readConsoleLocalDraft(window.sessionStorage, props.collection.name, props.documentId);
  if (stored) {
    editing.value = "local";
    localBase.value = stored.base;
    localStart.value = stored.start;
    draft.value = clone(stored.version);
  }
}

/**
 * Presence and the edit lease. The first edit claims the lease while keystrokes stay on screen; saving waits for the
 * answer. Another tab that holds it makes this one read-only until the user takes over.
 */
const session = useConsoleDocumentPresence({
  client: props.client,
  collection: props.collection.name,
  documentId: () => (creating.value ? undefined : props.documentId),
  // Local-only edits need no lease, so a holder opens no dialog for them.
  canWrite: () => canWrite.value && !local.value,
  // While this page joins or edits in the live room, the room holds the lease for it.
  live: () => Boolean(liveRoom.value),
  onDigest: onRemoteDigest,
});
const leaseMode = session.mode;
const { dialogOpen: leaseDialogOpen, holder: leaseHolder, others: sessionOthers, presence: sessionPresence, unreachable: sessionUnreachable } = session;

/**
 * Live co-editing. Where Content installs it, a saved Markdown document opens its Realtime room: fields and body sync as
 * people type, carets and focused fields show who is where, and the room saves the draft and holds the edit lease for
 * everyone in it. The page edits alone, with the lease, when the codec cannot keep the body or the room does not answer.
 */
// The Realtime room opens a WebSocket on the app origin with the app session, so a Console on another origin edits alone.
const remote = isRemoteProject();
const liveDefinition = remote ? undefined : consoleLiveDefinition(props.setup);
const liveFallback = ref<"document" | "unreachable">();
const liveRoom = computed(() => {
  // The room of a document holds its source locale version.
  if (!liveDefinition || !hasBody.value || creating.value || liveFallback.value || local.value || props.documentId === undefined || props.locale) return undefined;
  return single.value ? props.collection.name : `${props.collection.name}/${props.documentId}`;
});
const live = liveDefinition
  ? useConsoleLiveDocument({
      definition: liveDefinition,
      room: () => liveRoom.value,
      user: () => sessionPresence.value?.user,
      onReset: onLiveReset,
    })
  : undefined;
/** This tab edits through the live room now. */
const liveActive = computed(() => Boolean(live?.ready.value && liveRoom.value));
const liveOthers = computed<ConsoleLivePerson[]>(() => (liveActive.value ? live?.others.value ?? [] : []));
/** The room connection. A drop shorter than the delay of `ConnectionStatus` still reads as Live. */
const liveStatus = computed(() => live?.status.value ?? "connecting");
/** The room document, provider, and identity for the body editor. A reset mounts the editor again for the new room. */
const liveBinding = computed(() => {
  const document = live?.document.value;
  const provider = live?.provider.value;
  const user = live?.identity.value;
  return liveActive.value && document && provider && user ? markRaw({ document, provider, user }) : undefined;
});
const liveEpoch = ref(0);
/** Live editing is installed but this page edits alone: say so where it matters, when someone else is here. */
const liveUnavailableReason = computed(() => {
  if (!hasBody.value || creating.value) return undefined;
  const live = props.setup?.live;
  if (live && "unavailable" in live) return live.unavailable;
  if (live && remote) return "Live editing needs the app origin, so this Console saves alone. Saves still refuse to overwrite a newer version.";
  if (liveFallback.value === "unreachable") return "The live session did not answer. Saves still refuse to overwrite a newer version.";
  return undefined;
});
/** Edits a reset dropped, for "Copy your unsaved edits". */
const liveUnsaved = ref<{ body: string, fields: Record<string, unknown> }>();
/** Until when a reset comes from this tab's own restore, which needs no notice. */
let ownResetUntil = 0;

if (live) {
  // A body the codec cannot keep opens read-only in the room: edit it alone, in Source, under the single-editor lease.
  watch(live.readOnlyReason, (reason) => {
    if (reason === "document") liveFallback.value = "document";
  });
  // A room that does not answer within a few seconds leaves the page to one editor at a time.
  let joinTimer: ReturnType<typeof setTimeout> | undefined;
  watch(liveRoom, (room) => {
    clearTimeout(joinTimer);
    if (room) joinTimer = setTimeout(() => {
      if (!live.ready.value && liveRoom.value === room) liveFallback.value = "unreachable";
    }, 8_000);
  }, { immediate: true });
  onBeforeUnmount(() => clearTimeout(joinTimer));
  watch(live.document, () => liveEpoch.value++);
  // Room fields show in the property rows; the draft watcher writes local edits back, field by field.
  watch(() => live.fields.value, (fields) => {
    if (!fields || !liveActive.value) return;
    if (stableConsoleJSON(compact(fields)) === stableConsoleJSON(compact(draft.value.data))) return;
    draft.value = { ...draft.value, data: clone(fields) };
  });
  // Each room save: the time, the field issues, the History list, and the state of the document.
  watch(() => live.saveStatus.value?.savedAt, (at, before) => {
    if (!at || at === before || !liveActive.value) return;
    savedAt.value = at;
    void refreshState();
    notifyChanged();
    if (revisions.value.length || historyOpen.value || panel.value === "history") void loadRevisions();
  });
  watch(() => live.issues.value, (issues) => {
    if (!liveActive.value || !live.saveStatus.value?.savedAt) return;
    const fieldIssues = issues.filter(issue => issue.field !== undefined && issue.field !== "body").map(issue => ({ field: issue.field, message: issue.message, path: issue.path ?? [] }));
    fieldErrors.value = groupConsoleFieldIssues(humanizeConsoleFieldIssues(fields.value, fieldIssues));
    errorSnapshot = Object.fromEntries(Object.entries(draft.value.data).map(([name, value]) => [name, stableConsoleJSON(value ?? null)]));
  });
}

/** The stored copy changed outside the room, such as an Agent save or a restore. The room reloaded it. */
function onLiveReset(reset: ConsoleLiveReset): void {
  if (Date.now() < ownResetUntil || reset.reason !== "source-changed") return;
  const what = single.value ? "page" : noun.value.toLowerCase();
  if (!reset.unsaved) {
    toast.show({ title: `This ${what} was updated` });
    return;
  }
  liveUnsaved.value = reset.unsaved;
  toast.show({ action: { label: "Copy your unsaved edits", onClick: () => void copyLiveUnsaved() }, title: `This ${what} changed while you typed` });
}

const clipboard = useCopy();

// The toast action and the menu items have no button to show the check, so a toast confirms the copy.
async function copyLiveUnsaved(): Promise<void> {
  const unsaved = liveUnsaved.value;
  if (!unsaved) return;
  if (await clipboard.copy(unsaved.body)) toast.show({ title: "Your edits copied" });
  else toast.error("Couldn't copy. Select the text and copy it.");
}

/** The field a focused element edits: the top-level field of its property row, or the title. */
function focusedField(target: EventTarget | null): string | undefined {
  const row = target instanceof Element ? target.closest("[data-vitehub-field]") : null;
  const control = row?.getAttribute("data-vitehub-field") ?? (target instanceof Element ? target.id : "");
  return fields.value.map(field => field.name).find(name => {
    const id = `field-${name.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
    return control === id || control.startsWith(`${id}-`);
  });
}

function onFieldFocus(event: FocusEvent): void {
  const field = focusedField(event.target);
  previewHighlight.value = field;
  if (liveActive.value) live?.focus(field);
}

function onFieldBlur(event: FocusEvent): void {
  if (focusedField(event.relatedTarget)) return;
  previewHighlight.value = undefined;
  if (liveActive.value) live?.focus(undefined);
}

/** Who else focuses each field, keyed by the id of its control, for avatars on the property rows. */
const fieldPeople = computed(() => {
  const byControl: Record<string, ConsoleLivePerson[]> = {};
  for (const person of liveOthers.value) {
    if (!person.focus) continue;
    (byControl[`field-${person.focus.replace(/[^a-zA-Z0-9_-]/g, "-")}`] ??= []).push(person);
  }
  return byControl;
});
provide("vitehubFieldPeople", fieldPeople);
/** Sessions are on, but this tab cannot check them: a failed request, or an owner without the sessions table. */
// A translation takes no edit lease, so it has nothing to check.
const sessionsUnchecked = computed(() => !creating.value && !props.locale && (sessionUnreachable.value || sessionPresence.value?.available === false));
/** The one line under the header that says who holds the lease and what this tab can do about it. */
const leaseBanner = computed<{ icon: string, text: string } | undefined>(() => {
  if (!canWrite.value || creating.value || local.value) return;
  const name = holderName.value;
  if (leaseMode.value === "blocked") {
    if (holderLive.value) return { icon: "i-lucide-users", text: `Read-only · ${name}` };
    return { icon: "i-lucide-lock", text: name === "You" ? "Read-only · You're editing this in another tab" : `Read-only · ${name} is editing` };
  }
  if (leaseMode.value === "taken") {
    const savedTime = consoleTimeOfDay(savedAt.value ?? base.value?.updatedAt);
    const by = name === "You" ? "Your other tab took over" : `${name} took over`;
    return { icon: "i-lucide-user-round-pen", text: savedTime ? `${by} · Your changes up to ${savedTime} are saved` : by };
  }
  if (leaseMode.value === "left") return { icon: "i-lucide-lock-open", text: name === "You" ? "Your other tab stopped editing" : `${name} stopped editing` };
});
const holderName = computed(() => {
  const holder = session.holder.value;
  if (holder?.kind === "live") return consoleLiveLabel(holder);
  return session.ownOtherTab.value ? "You" : holder?.user.name ?? "Someone";
});
const holderLive = computed(() => session.holder.value?.kind === "live");
/** In Local only, who holds the lease that Apply needs, while another tab edits the shared draft. */
const localLeaseHolder = computed(() => {
  const holder = sessionPresence.value?.holder;
  if (!local.value || !holder || holder.self || holder.kind === "live" || leaseMode.value === "editing") return;
  const name = holder.user.id === sessionPresence.value?.user?.id ? "You" : holder.user.name;
  return name === "You" ? "Your other tab is editing the shared draft." : `${name} is editing the shared draft.`;
});
/** Saves another tab refused while it held the lease. Their edits stay on screen. */
const refusedEdits = ref(0);
/** Whether this tab may change the document now: write access, and no other tab holds the lease. */
const editable = computed(() => canWrite.value && (local.value || creating.value || leaseMode.value === "free" || leaseMode.value === "editing"));
const leaseCompareOpen = ref(false);
const leaseCompare = ref<{ mine: Version, theirs: ConsoleDocument | null }>();
// A collection with several globs offers a folder for each. The id starts with the folder below the one that all globs share.
const folders = computed(() => consoleDocumentFolders(props.collection));
const folderIndex = ref(0);
const folderPrefix = computed(() => folders.value[folderIndex.value]?.prefix ?? "");
const id = computed(() => (creating.value ? (newId.value.trim() ? `${folderPrefix.value}${newId.value.trim()}` : "") : props.documentId!));
const savedVersion = computed<Version>(() => (base.value ? { body: base.value.body, data: base.value.data } : untranslated.value ?? { body: "", data: consoleSchemaDefaults(props.collection.schema) }));
const dirty = computed(() => {
  // The live room saves on its own, and local-only edits never save: nothing waits on this tab.
  if (liveActive.value || local.value) return false;
  if (creating.value) return Boolean(newId.value.trim()) || stableConsoleJSON(compact(draft.value.data)) !== stableConsoleJSON(compact(savedVersion.value.data)) || Boolean(draft.value.body.trim());
  // A translation that does not exist yet is dirty once it differs from the source version it opened with.
  if (!base.value && untranslated.value) return draft.value.body.trimEnd() !== untranslated.value.body.trimEnd() || stableConsoleJSON(compact(draft.value.data)) !== stableConsoleJSON(compact(untranslated.value.data));
  // A singleton that does not exist yet is dirty once it differs from its defaults.
  if (!base.value) return single.value && state.value !== "deleted" && stableConsoleJSON(compact(draft.value.data)) !== stableConsoleJSON(compact(savedVersion.value.data));
  // The editor writes canonical Markdown, which can drop a trailing newline that the stored file has.
  return draft.value.body.trimEnd() !== base.value.body.trimEnd() || dataDirty.value;
});
/**
 * The shared draft that the local edits started from is gone, such as when another editor deleted it. The local edits
 * stay on screen with Copy, Apply, and Discard: Apply compares before it creates the document again.
 */
const sharedGone = computed(() => local.value && !loading.value && !base.value && !loadError.value);
/** Local-only edits differ from the version they started as. */
const localChanged = computed(() => {
  const start = localStart.value;
  if (!local.value || !start) return false;
  return draft.value.body.trimEnd() !== start.body.trimEnd() || stableConsoleJSON(compact(draft.value.data)) !== stableConsoleJSON(compact(start.data));
});
/** Someone saved the shared draft after the local edits started from it. Apply then asks before overwriting. */
const sharedMoved = computed(() => local.value && !loading.value && Boolean(base.value) && base.value!.digest !== localBase.value);
const dataDirty = computed(() => Boolean(base.value) && stableConsoleJSON(compact(draft.value.data)) !== stableConsoleJSON(compact(base.value!.data)));
// Local-only edits keep the editor open when the shared draft is gone, so they are never hidden behind these states.
const deleted = computed(() => !creating.value && !loading.value && !base.value && !local.value && state.value === "deleted");
// A singleton that was never saved opens with its defaults instead.
const missing = computed(() => !single.value && !creating.value && !loading.value && !base.value && !untranslated.value && !local.value && !loadError.value && state.value !== "deleted");
// Local-only edits do not need a shared save, but removing the iframe still needs the page tools' exit guard.
watch(() => dirty.value || localChanged.value || sharedGone.value, value => {
  if (window.parent !== window) window.parent.postMessage({ type: "vitehub:dirty", dirty: value }, location.origin);
}, { immediate: true });
onBeforeUnmount(() => {
  if (window.parent !== window) window.parent.postMessage({ type: "vitehub:dirty", dirty: false }, location.origin);
});

// Without a shared draft, Local only has nothing to publish: Apply or Discard the local edits first.
const publishable = computed(() => canPublish.value && !creating.value && !sharedGone.value && (dirty.value || state.value === "draft" || state.value === "changed" || state.value === "deleted"));
const title = computed(() => {
  if (single.value) return props.collection.label;
  const value = titleField.value ? draft.value.data[titleField.value.name] : undefined;
  return String(value) === value && value.trim() ? value : creating.value ? `New ${noun.value.toLowerCase()}` : props.documentId!;
});
// The stored file name, such as `hello.md` or `settings.json`, for history and conflict comparisons.
const fileExtension = computed(() => /\.[\w-]+$/.exec(props.collection.path)?.[0] ?? ".md");
const fileName = computed(() => base.value?.path.split("/").pop() ?? `${id.value}${fileExtension.value}`);
const errorCount = computed(() => Object.values(fieldErrors.value).reduce((count, messages) => count + messages.length, 0));
const idError = computed(() => (creating.value && newId.value && !isConsoleDocumentId(newId.value.trim()) ? "Id can use letters, numbers, dashes, and slashes, such as hello-world or 2026/launch." : fieldErrors.value[""]?.join(" ")));
/**
 * Drafts save on their own once they exist. A new document waits for Create, since its id names the file. A singleton
 * has a fixed file, so its first edit creates it.
 */
const autosaves = computed(() => !liveActive.value && !local.value && canWrite.value && !creating.value && (Boolean(base.value) || Boolean(untranslated.value) || (single.value && state.value !== "deleted")) && !conflict.value && !publishing.value && !restoring.value && session.mayWrite.value);
const sourceParts = computed(() => (storedFile.value === undefined ? undefined : splitConsoleFrontmatter(storedFile.value)));

// "Saving…" shows only when a save takes longer than 200ms, then stays at least 400ms, so fast saves do not flicker.
const savingVisible = ref(false);
let savingShowTimer: ReturnType<typeof setTimeout> | undefined;
let savingHideTimer: ReturnType<typeof setTimeout> | undefined;
let savingShownAt = 0;
watch(saving, (value) => {
  clearTimeout(savingShowTimer);
  clearTimeout(savingHideTimer);
  if (value) {
    savingShowTimer = setTimeout(() => {
      savingVisible.value = true;
      savingShownAt = Date.now();
    }, 200);
    return;
  }
  if (savingVisible.value) savingHideTimer = setTimeout(() => (savingVisible.value = false), Math.max(0, 400 - (Date.now() - savingShownAt)));
});

type HeaderAction = "conflict" | "fields" | "retry" | "site";
/**
 * One status for the header. Problems come first and each one is a button that leads to the fix. Pending edits keep
 * the last save time: they save within a second, so the header does not flicker while someone types.
 */
const headerStatus = computed<{ action?: HeaderAction, label: string, pending?: boolean, savedAt?: string, tone: "error" | "neutral" | "success" | "warning" } | undefined>(() => {
  if (publishing.value) return { label: "Publishing…", pending: true, tone: "neutral" };
  if (applyingLocal.value) return { label: "Applying…", pending: true, tone: "neutral" };
  if (savingVisible.value) return { label: "Saving…", pending: true, tone: "neutral" };
  if (local.value) return { label: localChanged.value ? "Local edits · not saved" : "Local only", tone: localChanged.value ? "warning" : "neutral" };
  if (liveActive.value && live) {
    if (live.saveStatus.value?.error) return { action: "retry", label: "Not saved · retry", tone: "error" };
    if (errorCount.value) return { action: "fields", label: `${errorCount.value === 1 ? "1 field needs" : `${errorCount.value} fields need`} attention`, tone: "error" };
    if (base.value?.conflict) return { action: "site", label: "Changed on the site too", tone: "warning" };
    if (!state.value) return undefined;
    return { label: consoleDocumentStateLabel(state.value), savedAt: live.saveStatus.value?.savedAt ?? savedAt.value ?? base.value?.updatedAt ?? undefined, tone: consoleDocumentStateColor(state.value) };
  }
  if (conflict.value) return { action: "conflict", label: "Not saved · newer version", tone: "error" };
  if (errorCount.value) return { action: "fields", label: `${errorCount.value === 1 ? "1 field needs" : `${errorCount.value} fields need`} attention`, tone: "error" };
  if (saveError.value && dirty.value) return { action: "retry", label: "Not saved · retry", tone: "error" };
  if (base.value?.conflict) return { action: "site", label: "Changed on the site too", tone: "warning" };
  if (creating.value) return dirty.value ? { label: "Not created yet", tone: "neutral" } : undefined;
  if (untranslated.value) return { label: "Not translated yet", tone: "neutral" };
  if (!state.value) return single.value && !base.value && !loading.value ? { label: "Not saved yet", tone: "neutral" } : undefined;
  const label = dirty.value && !autosaves.value ? "Unsaved" : consoleDocumentStateLabel(state.value);
  return { label, savedAt: savedAt.value ?? base.value?.updatedAt ?? undefined, tone: dirty.value && !autosaves.value ? "warning" : consoleDocumentStateColor(state.value) };
});

function notifyChanged(): void {
  ownChanges++;
  emit("changed");
}

function updateSeo(value: Record<string, unknown> | undefined): void {
  if (!seoField.value) return;
  const data = { ...draft.value.data };
  if (value === undefined) delete data[seoField.value.name];
  else data[seoField.value.name] = value;
  draft.value = { ...draft.value, data };
}

function compact(data: Record<string, unknown>): Record<string, unknown> {
  return compactConsoleFieldValues(fields.value, data);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

/** Back leads to the parent page, or to the collection list. A singleton has no list. */
const back = computed(() => props.parent ?? (single.value ? undefined : { label: props.collection.label, to: listRoute() }));

function listRoute() {
  return { name: route.name ?? undefined, params: { collection: props.collection.name, document: [] }, query: consoleListQueryFor(props.collection.name) };
}

function documentRoute(documentId: string) {
  return { name: route.name ?? undefined, params: { collection: props.collection.name, document: documentId.split("/") }, query: {} };
}

/** Digests this editor already showed. A presence answer that crossed a save names an older one and is ignored. */
const seenDigests = new Set<string>();

function accept(document: ConsoleDocument): void {
  seenDigests.add(document.digest);
  untranslated.value = undefined;
  translations.value = document.translations;
  base.value = document;
  state.value = document.state;
  schedule.value = document.schedule;
  draft.value = { body: document.body, data: clone(document.data) };
  showSavedIssues(document);
}

/**
 * A draft saved in progress comes back with its field issues. They show inline like any other issue, autosave keeps
 * going, and Publish waits until they are fixed.
 */
function showSavedIssues(document: ConsoleDocument): void {
  if (!document.issues?.length) {
    fieldErrors.value = {};
    return;
  }
  fieldErrors.value = groupConsoleFieldIssues(humanizeConsoleFieldIssues(fields.value, document.issues));
  errorSnapshot = Object.fromEntries(Object.entries(document.data).map(([name, value]) => [name, stableConsoleJSON(value ?? null)]));
  errorBody = document.body;
}

/** A locale fallback is source content, not a stored translation to compare or overwrite. */
async function readStoredDocument(documentId: string, ref?: "draft" | "published"): Promise<ConsoleDocument | null> {
  const document = await props.client.get(props.collection.name, documentId, ref);
  return document?.fallback ? null : document;
}

async function load(): Promise<void> {
  if (creating.value) return;
  loading.value = true;
  loadError.value = undefined;
  try {
    const document = await props.client.get(props.collection.name, props.documentId!);
    if (document?.fallback) {
      openUntranslated(document);
      return;
    }
    // In a live room the fields and body come from the room, and local-only edits stay on screen. Only the stored
    // version and its state come from here.
    if (document && (liveActive.value || local.value)) {
      takeState(document);
      return;
    }
    // Someone typed while the document loaded: keep their edits and the version they started from.
    if (document && base.value && dirty.value) return;
    if (document) accept(document);
    else {
      base.value = null;
      // Local-only edits stay on screen and in storage when the shared draft is gone, such as a deleted singleton.
      if (single.value && !local.value) draft.value = { body: "", data: consoleSchemaDefaults(props.collection.schema) };
      // A document removed from the draft is still listed as deleted while it stays published.
      const listed = await props.client.list(props.collection.name, { filter: { id: props.documentId! }, limit: 1, state: "deleted" });
      state.value = listed.items[0]?.state;
      schedule.value = listed.items[0]?.schedule;
    }
    loadError.value = undefined;
  }
  catch (error) {
    loadError.value = error;
  }
  finally {
    loading.value = false;
  }
}

/**
 * A locale without a translation: the editor opens the source version that the read fell back to, and the first save
 * creates the translation. A translation deleted on the draft but still published shows as deleted instead.
 */
function openUntranslated(document: ConsoleDocument): void {
  base.value = null;
  state.value = document.state;
  schedule.value = undefined;
  translations.value = document.translations;
  if (document.state === "deleted") {
    untranslated.value = undefined;
    untranslatedSource.value = undefined;
    return;
  }
  // Someone typed while the page loaded: keep their edits and the source version they translate.
  if (untranslated.value && dirty.value) return;
  untranslated.value = { body: document.body, data: clone(document.data) };
  untranslatedSource.value = document.source?.digest;
  draft.value = { body: document.body, data: clone(document.data) };
}

/** The stored version, its state, and its schedule, without the fields and body on screen. */
function takeState(document: ConsoleDocument): void {
  // Without a translation, the read is the source version, which is not this locale's stored version.
  if (document.fallback) return;
  seenDigests.add(document.digest);
  translations.value = document.translations;
  base.value = document;
  state.value = document.state;
  schedule.value = document.schedule;
}

/**
 * Reads the shared draft again under local-only edits, such as after someone saved or deleted it. Unlike `load()`, it
 * keeps the editor mounted, so the keystrokes that the body editor has not written yet stay.
 */
async function refreshShared(): Promise<void> {
  if (creating.value || props.documentId === undefined) return;
  try {
    const document = await readStoredDocument(props.documentId);
    if (!local.value) return;
    if (document) takeState(document);
    else base.value = null;
  }
  catch {
    // The next presence answer tries again.
  }
}

/** Reads the stored version again after a room save, so Publish names the digest the room saved. */
async function refreshState(): Promise<void> {
  if (creating.value) return;
  try {
    const document = await readStoredDocument(props.documentId!);
    if (document) takeState(document);
  }
  catch {
    // The next room save tries again.
  }
}

/** The draft digest that the last room save of this tab stored. A read after it can already show a newer draft. */
let roomSaved: string | null = null;

/** Saves the live room now, such as for ⌘S or before Publish. Resolves whether the stored version is current. */
async function saveLive(): Promise<boolean> {
  if (!live) return false;
  saving.value = true;
  saveError.value = undefined;
  try {
    roomSaved = await live.save();
    await refreshState();
    return true;
  }
  catch (error) {
    saveError.value = consoleErrorMessage(error, "The request failed.");
    toast.error("Couldn't save. Try again.", { label: "Retry", onClick: () => void saveLive() });
    return false;
  }
  finally {
    saving.value = false;
  }
}

/** Focuses the first invalid field, in page order. */
async function focusFirstInvalid(): Promise<void> {
  await nextTick();
  const target = document.querySelector<HTMLElement>(".vitehub-document-editor [aria-invalid='true']");
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: "center", behavior: "instant" });
}

// Each field keeps its server issue until someone changes that field.
let errorSnapshot: Record<string, string> = {};
/** The body when the owner validators last rejected the draft. Autosave retries once the body or a field changes. */
let errorBody = "";
watch(newId, (value) => {
  if (fieldErrors.value[""] && isConsoleDocumentId(value.trim())) {
    const next = { ...fieldErrors.value };
    delete next[""];
    fieldErrors.value = next;
  }
});
watch(() => draft.value.data, (data) => {
  if (!errorCount.value) return;
  const next = Object.fromEntries(Object.entries(fieldErrors.value).filter(([path]) => {
    const name = path.split(".")[0] ?? "";
    return !name || stableConsoleJSON(data[name] ?? null) === errorSnapshot[name];
  }));
  if (Object.keys(next).length !== Object.keys(fieldErrors.value).length) fieldErrors.value = next;
}, { deep: true });

/**
 * Saves the draft. An autosave never moves focus or opens a dialog: invalid fields and conflicts show in the header
 * and inline, and saving pauses until the next edit or until someone resolves the conflict.
 */
async function save(options: { auto?: boolean, ifDigest?: string | null, sourceDigest?: string } = {}): Promise<void> {
  if (!canWrite.value) return;
  if (liveActive.value) {
    await saveLive();
    return;
  }
  // ⌘S during a save, such as an autosave in flight, saves again right after it.
  if (saving.value) {
    if (!options.auto) saveQueued = true;
    return;
  }
  clearTimeout(autosaveTimer);
  await bodyEditor.value?.commit();
  if (creating.value && !isConsoleDocumentId(id.value)) {
    fieldErrors.value = { "": [id.value ? "Id can use letters, numbers, dashes, and slashes." : "Id is required."] };
    errorSnapshot = {};
    await focusFirstInvalid();
    return;
  }
  // The first save of this tab waits for the lease. A refused claim opens the dialog and keeps the edits on screen.
  if (!creating.value && !session.mayWrite.value && !(await session.claim())) return;
  saving.value = true;
  const failedBefore = Boolean(saveError.value);
  saveError.value = undefined;
  const sent: Version = { body: draft.value.body, data: compact(draft.value.data) };
  // A new translation records the source version it opened with. An existing one keeps its own, unless marked up to date.
  const sourceDigest = options.sourceDigest ?? (untranslated.value ? untranslatedSource.value : undefined);
  try {
    const saved = await props.client.save(props.collection.name, id.value, {
      ...sent,
      ifDigest: options.ifDigest !== undefined ? options.ifDigest : base.value?.digest ?? null,
      session: consoleTabSession,
      ...(sourceDigest ? { sourceDigest } : {}),
    });
    refusedEdits.value = 0;
    conflict.value = undefined;
    conflictOpen.value = false;
    // Keep edits made while the save was running.
    const editedDuringSave = draft.value.body !== sent.body || stableConsoleJSON(compact(draft.value.data)) !== stableConsoleJSON(sent.data);
    seenDigests.add(saved.digest);
    base.value = saved;
    state.value = saved.state;
    untranslated.value = undefined;
    translations.value = saved.translations;
    if (!editedDuringSave) draft.value = { body: saved.body === sent.body ? draft.value.body : saved.body, data: clone(saved.data) };
    showSavedIssues(saved);
    savedAt.value = new Date().toISOString();
    notifyChanged();
    // A pending schedule publishes the draft it reviewed. This save moved the draft, so that run will publish nothing.
    if (schedule.value?.status === "pending" && scheduleWarned !== schedule.value.id) {
      scheduleWarned = schedule.value.id;
      toast.show({ title: "Draft changed after scheduling. Cancel the schedule and schedule again to publish this version." });
    }
    // The saved document opens at its own route. The history state tells the new editor when it saved.
    if (creating.value) await router.replace({ ...documentRoute(saved.id), state: { vitehubDocumentSavedAt: savedAt.value } });
    if (revisions.value.length || historyOpen.value || panel.value === "history") void loadRevisions();
    if (mode.value === "source") void loadStoredFile();
  }
  catch (error) {
    const issues = consoleFieldIssues(error);
    if (consoleLeaseHolder(error)) {
      // Another tab took the lease. The banner says who, keeps the edits, and offers Copy and Take back.
      refusedEdits.value++;
      await session.refresh();
      if (leaseMode.value === "free" || leaseMode.value === "editing") leaseMode.value = "taken";
    }
    else if (issues) {
      fieldErrors.value = groupConsoleFieldIssues(humanizeConsoleFieldIssues(fields.value, issues));
      errorSnapshot = Object.fromEntries(Object.entries(draft.value.data).map(([name, value]) => [name, stableConsoleJSON(value ?? null)]));
      errorBody = sent.body;
      if (!options.auto) await focusFirstInvalid();
    }
    else if (isConsoleConflict(error)) {
      const theirs = await readStoredDocument(id.value).catch(() => null);
      conflict.value = { mine: sent, theirs };
      const compare = () => {
        conflictOpen.value = true;
      };
      if (options.auto) toast.error("Someone saved a newer version. Saving is paused.", { label: "Compare", onClick: compare });
      else compare();
    }
    else {
      saveError.value = consoleErrorMessage(error, "The request failed.");
      // One toast per failure streak, so an autosave that keeps failing does not stack toasts.
      if (!options.auto || !failedBefore) toast.error("Couldn't save. Try again.", { label: "Retry", onClick: () => save() });
    }
  }
  finally {
    saving.value = false;
  }
  if (saveQueued) {
    saveQueued = false;
    if (dirty.value) return await save();
  }
  // Edits made during the save, or a failed autosave that someone edited past, save on the next pause.
  if (dirty.value && !saveError.value) scheduleAutosave();
}

/** The draft digest of each presence answer. A clean page reloads what another tab saved; a dirty one keeps the conflict flow. */
function onRemoteDigest(digest: string | null): void {
  // A live room reloads its people itself.
  if (liveActive.value) return;
  // Local-only edits stay on screen. The stored version updates, so Apply knows the shared draft moved or is gone.
  if (local.value) {
    if (!loading.value && (base.value?.digest ?? null) !== digest) void refreshShared();
    return;
  }
  if (creating.value || loading.value || saving.value || publishing.value || restoring.value || dirty.value) return;
  if ((base.value?.digest ?? null) === digest) return;
  if (!base.value && digest === null) return;
  if (digest !== null && seenDigests.has(digest)) return;
  const viewing = leaseMode.value === "free";
  const before = base.value?.digest;
  void load().then(() => {
    if (base.value?.digest === before) return;
    notifyChanged();
    if (viewing && !dirty.value) toast.show({ title: `This ${single.value ? "page" : noun.value.toLowerCase()} was updated` });
  });
}

/** Read-only from the dialog: edits typed before the claim answered are dropped. */
function openReadOnly(): void {
  session.readOnly();
  if (dirty.value && !creating.value) draft.value = { body: savedVersion.value.body, data: clone(savedVersion.value.data) };
}

/** Takes the lease from its holder, then saves edits that waited for it. */
async function takeOver(): Promise<void> {
  if (!(await session.takeover())) {
    toast.error("Couldn't take over. Try again.");
    return;
  }
  refusedEdits.value = 0;
  if (dirty.value) await save();
}

/** Joins the live room that holds the lease, after this tab could not reach it before. */
function joinLive(): void {
  leaseDialogOpen.value = false;
  session.resume();
  liveFallback.value = undefined;
}

/** After the holder left: read their last save, then edit on the next keystroke. */
async function reloadAndEdit(): Promise<void> {
  session.resume();
  await load();
}

/** Compares the version the other tab saved with the one on screen. */
async function compareWithHolder(): Promise<void> {
  const theirs = await readStoredDocument(id.value).catch(() => null);
  leaseCompare.value = { mine: { body: draft.value.body, data: compact(draft.value.data) }, theirs };
  leaseCompareOpen.value = true;
}

/** The edits another tab refused, to copy so that nothing typed is lost. */
function unsavedText(): string {
  return hasBody.value ? draft.value.body : JSON.stringify(compact(draft.value.data), null, 2);
}

/** The local edits as the stored file would hold them: the fields as JSON, then the body. */
function localText(): string {
  const data = JSON.stringify(compact(draft.value.data), null, 2);
  return hasBody.value ? `${data}\n\n${draft.value.body}` : data;
}

async function copyMenuValue(value: string, label: string): Promise<void> {
  if (await clipboard.copy(value)) toast.show({ title: `${label} copied` });
  else toast.error(`Couldn't copy the ${label.toLowerCase()}.`);
}

/** Resolves once no save is running, such as an autosave that started just before a publish. */
function settled(): Promise<void> {
  if (!saving.value) return Promise.resolve();
  return new Promise(resolve => {
    const stop = watch(saving, (value) => {
      if (value) return;
      stop();
      resolve();
    });
  });
}

function scheduleAutosave(): void {
  clearTimeout(autosaveTimer);
  if (!autosaves.value) return;
  autosaveTimer = setTimeout(() => {
    if (!dirty.value || !autosaves.value) return;
    // A field the owner validators rejected stays rejected until someone changes it.
    if (errorCount.value && !dataChangedSinceErrors()) return;
    void save({ auto: true });
  }, autosaveDelay);
}

function dataChangedSinceErrors(): boolean {
  return Object.entries(errorSnapshot).some(([name, value]) => stableConsoleJSON(draft.value.data[name] ?? null) !== value) || draft.value.body !== errorBody;
}

watch(draft, () => {
  if (local.value) {
    keepLocal();
    return;
  }
  if (liveActive.value) {
    live?.writeFields(compact(draft.value.data));
    return;
  }
  if (!dirty.value) return;
  if (!creating.value) {
    session.input();
    // The first edit claims the lease. Keystrokes stay on screen while the claim answers.
    if (!session.mayWrite.value && leaseMode.value === "free") void session.claim().then((held) => {
      if (held) scheduleAutosave();
    });
  }
  scheduleAutosave();
}, { deep: true });

function keepMine(): void {
  if (!conflict.value) return;
  const theirs = conflict.value.theirs;
  // Overwrite only the version just compared. Another save in the meantime conflicts again.
  void save({ ifDigest: theirs?.digest ?? null });
}

function useTheirs(): void {
  if (!conflict.value) return;
  const theirs = conflict.value.theirs;
  conflict.value = undefined;
  conflictOpen.value = false;
  if (theirs) accept(theirs);
  else void load();
}

/**
 * Publishes the draft on screen. Pending edits save first, and the publish names the digest of that save, so a save
 * from someone else in between fails the publish instead of publishing their draft unseen.
 */
async function publish(): Promise<void> {
  if (!canPublish.value || publishing.value || errorCount.value) return;
  // Local-only edits are not part of a publish. The person reviews the shared draft that would go live instead.
  if (local.value) {
    await openSharedPublish();
    return;
  }
  // The site changed after this draft started from it. Publishing would erase that change, so compare first.
  if (base.value?.conflict) {
    await openSiteConflict();
    return;
  }
  clearTimeout(autosaveTimer);
  await bodyEditor.value?.commit();
  await settled();
  // Publish exactly what the room holds now: save it, then name that digest.
  if (liveActive.value && !(await saveLive())) return;
  if (liveActive.value && errorCount.value) return;
  if (dirty.value) {
    await save();
    if (dirty.value || conflict.value || errorCount.value || saveError.value) return;
  }
  const before = state.value;
  const removing = deleted.value;
  publishing.value = true;
  if (!removing) state.value = "published";
  try {
    // Publish exactly the draft on screen. A deleted document has no draft to expect.
    const result = await props.client.publish(props.collection.name, [{ digest: base.value?.digest ?? null, id: id.value }]);
    const pullRequest = result.pullRequest;
    if (result.documents.length && pullRequest) toast.show({ action: pullRequestAction(pullRequest, result.previews, id.value), title: `Pull request #${pullRequest.number} opened. The changes go live when it merges.` });
    else if (result.documents.length) toast.show({ title: removing ? `${noun.value} removed from the site` : "Changes published" });
    notifyChanged();
    previewReloads.value++;
    if (removing) await router.replace(listRoute());
    // Edits made while publishing stay on screen and save as the next draft.
    else if (!dirty.value) await load();
  }
  catch (error) {
    state.value = before;
    const issues = consoleFieldIssues(error);
    if (consolePublishedConflicts(error)) {
      // The site changed after the draft started from it, for example in Git. Nothing was published.
      await load();
      await openSiteConflict();
    }
    else if (consolePublishMismatches(error)) {
      // Someone saved after this editor loaded. Show their draft so it is reviewed before it is published.
      await load();
      toast.error("Someone saved a newer draft. Review it, then publish again.");
    }
    else if (issues) {
      fieldErrors.value = groupConsoleFieldIssues(humanizeConsoleFieldIssues(fields.value, issues));
      errorSnapshot = Object.fromEntries(Object.entries(draft.value.data).map(([name, value]) => [name, stableConsoleJSON(value ?? null)]));
      errorBody = draft.value.body;
      toast.error("This draft no longer validates. Fix it, then publish.");
      await focusFirstInvalid();
    }
    else toast.error(`Couldn't publish. ${consoleErrorMessage(error, "Try again.")}`, { label: "Retry", onClick: publish });
  }
  finally {
    publishing.value = false;
  }
  if (dirty.value) scheduleAutosave();
}

/** Keeps the local-only edits in this tab's session storage, so a reload keeps them. */
function keepLocal(): void {
  if (!local.value || !localStart.value || props.documentId === undefined) return;
  localStorageFailed.value = !writeConsoleLocalDraft(window.sessionStorage, props.collection.name, props.documentId, {
    base: localBase.value,
    start: localStart.value,
    version: { body: draft.value.body, data: clone(draft.value.data) },
  });
}

/**
 * Edits in this tab only. Shared edits on screen save first, so the local edits start from the stored shared draft and
 * Apply can tell when someone else saved after it.
 */
async function startLocal(): Promise<void> {
  if (local.value || !canWrite.value || creating.value || !base.value) return;
  clearTimeout(autosaveTimer);
  await bodyEditor.value?.commit();
  await settled();
  const inRoom = liveActive.value;
  if (inRoom && !(await saveLive())) return;
  if (!inRoom && dirty.value) {
    await save();
    if (dirty.value || conflict.value || saveError.value) return;
  }
  // The local edits start from the version the room saved, fields and body, and name the digest the room save returned.
  // When someone saved or deleted the draft after the room save, the read shows their version under another digest:
  // Apply then compares instead of overwriting it. Typing after the room took its save stays on screen as a local edit:
  // the fields come from the room, the body from its editor.
  const saved = base.value;
  if (!saved) return;
  const savedDigest = inRoom ? roomSaved : saved.digest;
  const start: Version = inRoom ? { body: saved.body, data: clone(saved.data) } : { body: draft.value.body, data: clone(draft.value.data) };
  const onScreen: Version = { body: (inRoom ? await bodyEditor.value?.markdown() : undefined) ?? start.body, data: clone(draft.value.data) };
  localBase.value = savedDigest;
  localStart.value = clone(start);
  draft.value = onScreen;
  editing.value = "local";
  keepLocal();
  // Local edits need no lease: report as a viewer, so other people keep editing the shared draft.
  if (leaseMode.value === "editing") {
    session.resume();
    void session.refresh();
  }
}

/** Back to Collaborative. Changed local edits, or the only copy of a deleted draft, ask before discarding. */
async function requestShared(): Promise<void> {
  if (!local.value) return;
  await bodyEditor.value?.commit();
  if (localChanged.value || sharedGone.value) {
    localExitOpen.value = true;
    return;
  }
  void discardLocal();
}

function setEditing(next: "shared" | "local"): void {
  if (next === "local") void startLocal();
  else void requestShared();
}

function endLocal(): void {
  if (props.documentId !== undefined) clearConsoleLocalDraft(window.sessionStorage, props.collection.name, props.documentId);
  localExitOpen.value = false;
  localConflict.value = undefined;
  localStart.value = undefined;
  editing.value = "shared";
  session.resume();
}

/** Drops the local edits and shows the shared draft again. */
async function discardLocal(): Promise<void> {
  endLocal();
  base.value = null;
  await load();
}

/**
 * Saves the local edits over the shared draft they started from. When someone saved the shared draft since, nothing is
 * saved and the comparison opens; `ifDigest` then names the newer draft that the person compared.
 */
async function applyLocal(ifDigest: string | null = localBase.value): Promise<void> {
  if (!local.value || applyingLocal.value || props.documentId === undefined) return;
  await bodyEditor.value?.commit();
  // A live room holds the lease for everyone in it, so the save passes that lease; a single editor's lease still refuses it.
  const roomFor = Boolean(liveDefinition && hasBody.value && !liveFallback.value);
  // Apply asks for the lease even after this tab opened read-only or its holder left. The server still refuses it while
  // another tab edits, and the person then sees who and can apply again.
  if (!roomFor && !(await session.acquire())) {
    refuseLocal(() => void applyLocal(ifDigest));
    return;
  }
  applyingLocal.value = true;
  // Typing goes on during the request. Only this version is applied; later edits stay local and in session storage.
  const sent: Version = { body: draft.value.body, data: compact(draft.value.data) };
  try {
    const saved = await props.client.save(props.collection.name, props.documentId, {
      ...sent,
      ifDigest,
      session: consoleTabSession,
      ...(roomFor ? { live: true } : {}),
    });
    await bodyEditor.value?.commit();
    const editedDuringApply = draft.value.body !== sent.body || stableConsoleJSON(compact(draft.value.data)) !== stableConsoleJSON(sent.data);
    if (editedDuringApply) {
      // Stay in Local only, now on top of the saved shared draft, so the newer edits are neither lost nor shared.
      takeState(saved);
      showSavedIssues(saved);
      localExitOpen.value = false;
      localConflict.value = undefined;
      localBase.value = saved.digest;
      localStart.value = { body: saved.body, data: clone(saved.data) };
      keepLocal();
    }
    else {
      endLocal();
      accept(saved);
    }
    savedAt.value = new Date().toISOString();
    notifyChanged();
    toast.show({ title: editedDuringApply ? "Local edits saved to the shared draft. Edits made since stay local." : "Local edits saved to the shared draft" });
    if (revisions.value.length || historyOpen.value || panel.value === "history") void loadRevisions();
  }
  catch (error) {
    const issues = consoleFieldIssues(error);
    if (isConsoleConflict(error)) {
      localExitOpen.value = false;
      await readLocalConflict();
    }
    else if (issues) {
      fieldErrors.value = groupConsoleFieldIssues(humanizeConsoleFieldIssues(fields.value, issues));
      errorSnapshot = Object.fromEntries(Object.entries(draft.value.data).map(([name, value]) => [name, stableConsoleJSON(value ?? null)]));
      localExitOpen.value = false;
      await focusFirstInvalid();
    }
    else if (consoleLeaseHolder(error)) toast.error("Someone else is editing. Your local edits stay here. Try again when they stop.");
    else toast.error(`Couldn't apply. ${consoleErrorMessage(error, "Try again.")}`, { label: "Retry", onClick: () => void applyLocal(ifDigest) });
  }
  finally {
    applyingLocal.value = false;
    viewLocally();
  }
}

/** Reads the shared draft that refused an Apply, to compare it with the local edits. The local edits and their base stay. */
async function readLocalConflict(): Promise<void> {
  if (props.documentId === undefined) return;
  readingConflict.value = true;
  try {
    const theirs = await readStoredDocument(props.documentId);
    if (local.value) localConflict.value = { theirs };
  }
  catch (error) {
    if (local.value) localConflict.value = { failed: consoleErrorMessage(error, "The request failed.") };
  }
  finally {
    readingConflict.value = false;
  }
}

/** Says why a save from Local only did not run, and offers to try again. The local edits stay on screen and in storage. */
function refuseLocal(retry: () => void): void {
  const holder = localLeaseHolder.value;
  toast.error(holder ? `${holder} Your local edits stay here. Try again when they stop.` : "Couldn't get the edit lock. Your local edits stay here.", { label: "Retry", onClick: retry });
}

/** Local edits need no lease: after a save from Local only, this tab reports as a viewer again. */
function viewLocally(): void {
  if (local.value && leaseMode.value === "editing") {
    session.resume();
    void session.refresh();
  }
}

/** Loads the shared draft and the site version, so the person sees what Publish would put live. */
async function openSharedPublish(): Promise<void> {
  if (props.documentId === undefined) return;
  sharedPublishOpen.value = true;
  sharedPublish.value = undefined;
  sharedPublishLoading.value = true;
  try {
    const [draftDocument, site] = await Promise.all([
      readStoredDocument(props.documentId),
      readStoredDocument(props.documentId, "published"),
    ]);
    sharedPublish.value = { draft: draftDocument, site };
    if (draftDocument) takeState(draftDocument);
  }
  catch (error) {
    sharedPublishOpen.value = false;
    toast.error(`Couldn't load the shared draft. ${consoleErrorMessage(error, "Try again.")}`);
  }
  finally {
    sharedPublishLoading.value = false;
  }
}

/** The toast action after a publish opened a pull request: its signed page preview when this Console can open it, else the pull request. */
function pullRequestAction(pullRequest: { url: string }, previews: ConsoleDocumentPublished["previews"], documentId: string | undefined) {
  const preview = consolePublishPreviewUrl(previews, documentId, remote ? undefined : window.location.origin);
  const url = preview ?? pullRequest.url;
  return { label: preview ? "Open preview" : "Open pull request", onClick: () => void window.open(url, "_blank", "noopener") };
}

/** Publishes exactly the shared draft that the dialog showed. The local edits stay in this tab. */
async function publishShared(): Promise<void> {
  const reviewed = sharedPublish.value;
  if (!reviewed?.draft || publishing.value || props.documentId === undefined) return;
  if (reviewed.draft.conflict) {
    sharedPublishOpen.value = false;
    await openSiteConflict(reviewed.draft);
    return;
  }
  publishing.value = true;
  try {
    const result = await props.client.publish(props.collection.name, [{ digest: reviewed.draft.digest, id: props.documentId }]);
    sharedPublishOpen.value = false;
    // With `publish: "pr"` the store opens a pull request: nothing is live until it merges.
    const pullRequest = result.pullRequest;
    if (pullRequest) toast.show({ action: pullRequestAction(pullRequest, result.previews, props.documentId), title: `Pull request #${pullRequest.number} opened. The shared draft goes live when it merges. Your local edits are still here.` });
    else toast.show({ title: "Shared draft published. Your local edits are still here." });
    notifyChanged();
    previewReloads.value++;
    await refreshShared();
  }
  catch (error) {
    if (consolePublishMismatches(error) || consolePublishedConflicts(error)) {
      toast.error("The shared draft changed while you reviewed it. Review it again.");
      await openSharedPublish();
    }
    else if (consoleFieldIssues(error)) toast.error("The shared draft has invalid fields. Fix them in Collaborative, then publish.");
    else toast.error(`Couldn't publish. ${consoleErrorMessage(error, "Try again.")}`);
  }
  finally {
    publishing.value = false;
  }
}

const scheduleAt = computed(() => (scheduleDate.value && scheduleTime.value ? consoleLocalScheduleTime(scheduleDate.value, scheduleTime.value) : undefined));
const scheduleInPast = computed(() => scheduleAt.value !== undefined && Date.parse(scheduleAt.value) <= Date.now());
const scheduleMinDate = computed(() => today(timeZone).toString());
const scheduleHint = computed(() => (schedule.value ? consoleDocumentScheduleHint(schedule.value, props.setup) : ""));
// Schedule… is off when nothing would run the schedule; the menu names the fix and links to its docs.
const publishMenu = computed(() => {
  const runner = props.setup?.schedule;
  const scheduleItem = {
    label: "Schedule…",
    icon: "i-lucide-calendar-clock",
    disabled: Boolean(runner) || Boolean(schedule.value && schedule.value.status !== "failed"),
    ...(runner ? { description: consoleHintText(runner.message) } : {}),
    onSelect: openSchedule,
  };
  return runner?.docs
    ? [[scheduleItem], [{ label: "Set up scheduling", icon: "i-lucide-book-open", to: runner.docs, target: "_blank" }]]
    : [[scheduleItem]];
});
// Warn once per schedule when an edit makes the scheduled publish fail.
let scheduleWarned: string | undefined;

/** Saves pending edits first, like Publish, so the schedule covers exactly the draft on screen. */
async function openSchedule(): Promise<void> {
  if (props.setup?.schedule) return;
  clearTimeout(autosaveTimer);
  await bodyEditor.value?.commit();
  await settled();
  if (liveActive.value && !(await saveLive())) return;
  if (dirty.value) {
    await save();
    if (dirty.value || conflict.value || errorCount.value || saveError.value) return;
  }
  // Default to tomorrow at the last chosen time, in the browser time zone.
  scheduleDate.value = today(timeZone).add({ days: 1 }).toString();
  scheduleOpen.value = true;
}

/** Schedules exactly the draft on screen, like `publish`, for a later time. */
async function scheduleDraft(): Promise<void> {
  if (!canPublish.value || dirty.value || scheduling.value || !scheduleAt.value || scheduleInPast.value) return;
  scheduling.value = true;
  try {
    const scheduled = await props.client.schedule(props.collection.name, scheduleAt.value, [{ digest: base.value?.digest ?? null, id: id.value }]);
    schedule.value = { at: scheduled.at, id: scheduled.id, status: scheduled.status };
    scheduleOpen.value = false;
    toast.show({ title: consoleDocumentScheduleLabel(scheduled) });
    notifyChanged();
  }
  catch (error) {
    scheduleOpen.value = false;
    if (consolePublishMismatches(error)) {
      await load();
      toast.error("Someone saved a newer draft. Review it, then schedule again.");
    }
    else toast.error(`Couldn't schedule. ${consoleErrorMessage(error, "Try again.")}`);
  }
  finally {
    scheduling.value = false;
  }
}

async function unscheduleDraft(): Promise<void> {
  if (!schedule.value) return;
  const failed = schedule.value.status === "failed";
  try {
    await props.client.unschedule(props.collection.name, schedule.value.id);
    schedule.value = undefined;
    toast.show({ title: failed ? "Failed schedule dismissed" : "Schedule cancelled" });
    notifyChanged();
  }
  catch (error) {
    toast.error(`Couldn't cancel the schedule. ${consoleErrorMessage(error, "Try again.")}`);
    void load();
  }
}

async function remove(): Promise<void> {
  clearTimeout(autosaveTimer);
  await settled();
  if (!base.value) return;
  if (!(await session.claim())) {
    deleteOpen.value = false;
    return;
  }
  // In a live room, delete what the room saved last; the room then reloads it as deleted.
  const inRoom = liveActive.value;
  if (inRoom && !(await saveLive())) return;
  const removed = { id: id.value, revision: base.value.revision };
  const { client, collection } = props;
  deleting.value = true;
  try {
    if (inRoom) ownResetUntil = Date.now() + 10_000;
    await client.remove(collection.name, removed.id, base.value.digest, consoleTabSession, inRoom);
    deleteOpen.value = false;
    base.value = null;
    notifyChanged();
    await router.replace(listRoute());
    // Undo puts the saved version back and opens it again.
    toast.show({
      action: {
        label: "Undo",
        onClick: async () => {
          try {
            await client.restore(collection.name, removed.id, removed.revision, null);
            await router.push(documentRoute(removed.id));
          }
          catch {
            toast.error(`Couldn't restore the ${noun.value.toLowerCase()}. Try again from History.`);
          }
        },
      },
      title: `${noun.value} deleted`,
    });
  }
  catch (error) {
    deleteOpen.value = false;
    toast.error(isConsoleConflict(error) ? `This ${noun.value.toLowerCase()} changed since you opened it. Reload, then delete it.` : "Couldn't delete. Try again.");
  }
  finally {
    deleting.value = false;
  }
}

async function loadRevisions(more = false): Promise<void> {
  if (creating.value) return;
  revisionsLoading.value = true;
  try {
    const result = await props.client.revisions(props.collection.name, id.value, more ? revisionsCursor.value : undefined);
    revisions.value = more ? [...revisions.value, ...result.revisions] : result.revisions;
    revisionsCursor.value = result.cursor;
    revisionsLoadedAt.value = Date.now();
    revisionsError.value = undefined;
  }
  catch (error) {
    revisionsError.value = error;
  }
  finally {
    revisionsLoading.value = false;
  }
}

async function openRevision(revision: ConsoleDocumentRevision): Promise<void> {
  historyOpen.value = true;
  previewLoading.value = true;
  preview.value = { current: null, document: null, revision };
  try {
    const [document, current] = await Promise.all([
      props.client.raw(props.collection.name, id.value, revision.id),
      props.client.raw(props.collection.name, id.value),
    ]);
    preview.value = { current, document, revision };
  }
  catch {
    toast.error("Couldn't open this version. Try again.");
    preview.value = undefined;
  }
  finally {
    previewLoading.value = false;
  }
}

/**
 * Restores the previewed version without asking first: the toast offers Undo, which puts back the saved version and
 * any unsaved edits from before the restore.
 */
async function restore(): Promise<void> {
  if (!preview.value?.document) return;
  if (!(await session.claim())) return;
  clearTimeout(autosaveTimer);
  await bodyEditor.value?.commit();
  await settled();
  // In a live room, restore over what the room saved last. Everyone in the room then reloads the restored version.
  const inRoom = liveActive.value;
  if (inRoom && !(await saveLive())) return;
  const before = { document: base.value, unsaved: dirty.value ? clone(draft.value) : undefined };
  const { client, collection } = props;
  const documentId = id.value;
  restoring.value = true;
  try {
    if (inRoom) ownResetUntil = Date.now() + 10_000;
    const restored = await client.restore(collection.name, documentId, preview.value.revision.id, base.value?.digest ?? null, consoleTabSession, inRoom);
    if (inRoom) takeState(restored);
    else accept(restored);
    savedAt.value = new Date().toISOString();
    preview.value = undefined;
    historyOpen.value = false;
    notifyChanged();
    void loadRevisions();
    toast.show({
      action: {
        label: "Undo",
        onClick: async () => {
          try {
            const current = mounted ? base.value?.digest ?? restored.digest : restored.digest;
            if (inRoom) ownResetUntil = Date.now() + 10_000;
            if (before.document) {
              const reverted = await client.restore(collection.name, documentId, before.document.revision, current, inRoom ? consoleTabSession : undefined, inRoom);
              if (mounted && inRoom) takeState(reverted);
              else if (mounted) accept(reverted);
            }
            else {
              await client.remove(collection.name, documentId, current, inRoom ? consoleTabSession : undefined, inRoom);
              if (mounted) {
                base.value = null;
                state.value = "deleted";
              }
            }
            if (mounted && before.unsaved) draft.value = before.unsaved;
            notifyChanged();
          }
          catch {
            toast.error("Couldn't undo the restore. Pick the earlier version in History.");
          }
        },
      },
      title: "Version restored",
    });
  }
  catch (error) {
    toast.error(isConsoleConflict(error) ? `This ${noun.value.toLowerCase()} changed since you opened it. Reload, then restore.` : "Couldn't restore. Try again.");
  }
  finally {
    restoring.value = false;
  }
}

async function loadStoredFile(): Promise<void> {
  if (creating.value || !base.value) {
    storedFile.value = undefined;
    return;
  }
  try {
    storedFile.value = (await props.client.raw(props.collection.name, id.value))?.text;
  }
  catch {
    storedFile.value = undefined;
  }
}

// Write pending body edits first, so a shortcut pressed right after typing still saves them.
async function saveFromShortcut(): Promise<void> {
  await bodyEditor.value?.commit();
  if (dirty.value || conflict.value) await save();
}

async function changeMode(next: "rich" | "source"): Promise<void> {
  if (next === "source") await bodyEditor.value?.commit();
  mode.value = next;
}

// The Rich and Source tabs. Source commits the rich editor first, so the tab change goes through changeMode.
const modeItems = [{ label: "Rich", value: "rich" }, { label: "Source", value: "source" }];
const modeTab = computed({
  get: () => mode.value,
  set: (next: string | number) => void changeMode(next === "source" ? "source" : "rich"),
});

function toggleMode(): void {
  void changeMode(mode.value === "rich" ? "source" : "rich");
}

function onKeydown(event: KeyboardEvent): void {
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
  if (event.key.toLowerCase() === "s") {
    event.preventDefault();
    void saveFromShortcut();
  }
  if (event.key === "/" && !creating.value && hasBody.value) {
    event.preventDefault();
    toggleMode();
  }
}

function onBeforeUnload(event: BeforeUnloadEvent): void {
  // Local-only edits survive a reload of this tab, but not closing it.
  if (!dirty.value && !localChanged.value && !sharedGone.value) return;
  event.preventDefault();
}

function onHeaderAction(action: HeaderAction | undefined): void {
  if (action === "conflict") conflictOpen.value = true;
  if (action === "fields") void focusFirstInvalid();
  if (action === "retry") void save();
  if (action === "site") void openSiteConflict();
}

/**
 * Shows the version on the site next to the draft, so the person chooses before a publish erases either. In Local only
 * the comparison is with `shared`, the shared draft that was reviewed, and never with the local edits on screen.
 */
async function openSiteConflict(shared?: ConsoleDocument): Promise<void> {
  if (siteConflictLoading.value) return;
  if (local.value && !shared) {
    await openSharedPublish();
    return;
  }
  siteConflictOpen.value = true;
  siteConflict.value = undefined;
  siteConflictShared.value = shared;
  siteConflictError.value = undefined;
  siteConflictLoading.value = true;
  try {
    const site = await readStoredDocument(id.value, "published");
    // Only a successful read confirms the version (or its absence) that the person can acknowledge.
    siteConflict.value = { site, published: site?.digest ?? null, ...(shared ? { shared } : {}) };
  }
  catch (error) {
    siteConflictError.value = `Couldn't load the site version. ${consoleErrorMessage(error, "Try again.")}`;
  }
  finally {
    siteConflictLoading.value = false;
  }
}

/**
 * Saves the draft over the site version that the person compared: theirs with "Use the site version", or the draft on
 * screen with "Keep my draft". The next publish then replaces the site version with it. A newer save from someone
 * else, or another change on the site, fails the save and opens the comparison again.
 */
async function resolveSiteConflict(choice: "site" | "draft"): Promise<void> {
  const compared = siteConflict.value;
  if (!compared || !base.value || resolvingSite.value) return;
  if (compared.shared) {
    await resolveSharedSiteConflict(choice, compared.site, compared.published, compared.shared);
    return;
  }
  // The local edits on screen are never a draft to keep here. Apply is the only way they save.
  if (local.value) {
    siteConflictOpen.value = false;
    return;
  }
  if (!(await session.claim())) return;
  clearTimeout(autosaveTimer);
  await bodyEditor.value?.commit();
  await settled();
  const inRoom = liveActive.value;
  if (inRoom && !(await saveLive())) return;
  const version: Version = choice === "site" && compared.site
    ? { body: compared.site.body, data: compact(compared.site.data) }
    : { body: draft.value.body, data: compact(draft.value.data) };
  resolvingSite.value = true;
  try {
    if (inRoom) ownResetUntil = Date.now() + 10_000;
    const saved = await props.client.save(props.collection.name, id.value, {
      ...version,
      ifDigest: base.value.digest,
      ifPublishedDigest: compared.published,
      session: consoleTabSession,
      ...(inRoom ? { live: true } : {}),
    });
    if (inRoom) takeState(saved);
    else accept(saved);
    siteConflictOpen.value = false;
    siteConflict.value = undefined;
    savedAt.value = new Date().toISOString();
    notifyChanged();
    toast.show({ title: choice === "site" ? "Draft matches the site again." : "Draft kept. Publishing it replaces the site version." });
  }
  catch (error) {
    if (isConsoleConflict(error)) {
      await load();
      toast.error("It changed again while you compared. Compare the latest versions.");
      if (base.value?.conflict) await openSiteConflict();
    }
    else toast.error(`Couldn't save. ${consoleErrorMessage(error, "Try again.")}`);
  }
  finally {
    resolvingSite.value = false;
  }
}

/**
 * Resolves the site conflict of the reviewed shared draft in Local only. The save holds the site version or that shared
 * draft as it was reviewed, never the local edits, and names both digests: a newer shared save or another site change
 * fails it and the review opens again. The local edits stay in this tab; Apply then compares them with the new draft.
 */
async function resolveSharedSiteConflict(choice: "site" | "draft", site: ConsoleDocument | null, published: string | null, shared: ConsoleDocument): Promise<void> {
  if (!local.value || props.documentId === undefined) return;
  const source = choice === "site" && site ? site : shared;
  // As in Apply: a live room holds the lease for everyone in it; otherwise this tab claims the lease for the save.
  const roomFor = Boolean(liveDefinition && hasBody.value && !liveFallback.value);
  if (!roomFor && !(await session.acquire())) {
    refuseLocal(() => void resolveSharedSiteConflict(choice, site, published, shared));
    return;
  }
  resolvingSite.value = true;
  try {
    const saved = await props.client.save(props.collection.name, props.documentId, {
      body: source.body,
      data: compact(source.data),
      ifDigest: shared.digest,
      ifPublishedDigest: published,
      session: consoleTabSession,
      ...(roomFor ? { live: true } : {}),
    });
    takeState(saved);
    siteConflictOpen.value = false;
    siteConflict.value = undefined;
    notifyChanged();
    previewReloads.value++;
    toast.show({ title: choice === "site" ? "The shared draft matches the site again. Your local edits are still here." : "Shared draft kept. Review it, then publish." });
    if (choice === "draft") await openSharedPublish();
  }
  catch (error) {
    if (isConsoleConflict(error)) {
      siteConflictOpen.value = false;
      siteConflict.value = undefined;
      toast.error("The shared draft or the site changed while you compared. Review it again.");
      await openSharedPublish();
    }
    else if (consoleLeaseHolder(error)) toast.error("Someone else is editing. Your local edits stay here. Try again when they stop.");
    else toast.error(`Couldn't save. ${consoleErrorMessage(error, "Try again.")}`);
  }
  finally {
    resolvingSite.value = false;
    viewLocally();
  }
}

// Title: a large borderless field that grows with its text (`field-sizing: content`). Enter moves to the body, as in Notion.
function onTitleInput(event: Event): void {
  if (!titleField.value || !(event.target instanceof HTMLTextAreaElement)) return;
  const value = event.target.value.replace(/\r?\n/g, " ");
  draft.value = { ...draft.value, data: { ...draft.value.data, [titleField.value.name]: value } };
}

function onTitleKeydown(event: KeyboardEvent): void {
  const input = event.target;
  if (!(input instanceof HTMLTextAreaElement)) return;
  if (event.key === "Enter" && !event.isComposing && !(event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    bodyEditor.value?.focus("start");
  }
  if (event.key === "ArrowDown" && input.selectionStart === input.value.length) {
    event.preventDefault();
    bodyEditor.value?.focus("start");
  }
}

// Side browser: the page of the document, kept open in the URL as `?preview`. Its width is kept per browser.
// A preview frame renders the source locale draft, so a translation has no preview yet.
const previewUrl = computed(() => (props.locale || remote ? undefined : consolePreviewUrl(base.value?.url, window.location.origin)));
const openingPreview = ref(false);
/**
 * A Console on another origin cannot frame the page. It opens the page with its saved draft in a new tab, through the
 * app's `/_vitehub/site` with a `preview` token. Edits that are not saved yet do not show there.
 */
async function openPreviewTab(): Promise<void> {
  if (!props.documentId || openingPreview.value) return;
  openingPreview.value = true;
  try {
    await props.client.openPreview(props.collection.name, props.documentId!);
  }
  catch (error) {
    toast.error(consoleErrorMessage(error, "The Console could not open the preview."));
  }
  finally {
    openingPreview.value = false;
  }
}
const previewOpen = computed(() => route.query.preview !== undefined && !creating.value && Boolean(previewUrl.value));
const previewView = ref<ConsolePreviewView>("draft");
const previewViewport = ref<ConsolePreviewViewport>("desktop");
const previewReloads = ref(0);
/** The field focused in the editor, outlined in the page. */
const previewHighlight = ref<string>();
const previewWidthKey = "vitehub:console:preview-width";
const previewWidth = ref(Number(window.localStorage.getItem(previewWidthKey)) || 560);
const splitRoot = ref<HTMLElement>();
/** Wide screens show the preview next to the editor; small ones show it over the editor. */
const wideQuery = window.matchMedia("(min-width: 1024px)");
const wide = ref(wideQuery.matches);
const onWideChange = (event: MediaQueryListEvent) => (wide.value = event.matches);
wideQuery.addEventListener("change", onWideChange);
onBeforeUnmount(() => wideQuery.removeEventListener("change", onWideChange));
/** The live room body, read from the editor, since `v-model` does not follow it in a room. */
const liveBody = ref<string>();
let liveBodyTimer: ReturnType<typeof setTimeout> | undefined;
let liveBodyRead = 0;
onBeforeUnmount(() => clearTimeout(liveBodyTimer));
// The body is read only while the preview is open. Closing forgets it, and opening reads the room editor again, so a
// body typed while the preview was closed never shows as an older one. A new room or document also starts over.
watch([liveActive, previewOpen, liveEpoch, () => props.documentId], () => {
  clearTimeout(liveBodyTimer);
  liveBodyRead++;
  liveBody.value = undefined;
  if (liveActive.value && previewOpen.value) void readLiveBody();
});

function setPreview(open: boolean): void {
  const query = { ...route.query };
  if (open) query.preview = null;
  else delete query.preview;
  void router.replace({ query });
}

/** What the draft view renders: the fields and body on screen, saved or not. */
const previewDocument = computed(() => ({
  collection: props.collection.name,
  id: id.value,
  data: compact(draft.value.data),
  ...(hasBody.value ? { body: liveActive.value ? liveBody.value ?? base.value?.body ?? "" : draft.value.body } : {}),
}));
/** Top-level text fields, which change in place in the page while this tab can edit. */
const previewTextFields = computed(() => (editable.value ? fields.value.filter(field => field.kind === "string" || field.kind === "text").map(field => field.name) : []));

function onBodyChange(): void {
  if (!liveActive.value || !previewOpen.value) return;
  clearTimeout(liveBodyTimer);
  liveBodyTimer = setTimeout(() => void readLiveBody(), 250);
}

/** Reads the room body from the editor. A read that a newer read, the preview closing, or a new room overtook is dropped. */
async function readLiveBody(): Promise<void> {
  const read = ++liveBodyRead;
  const markdown = await bodyEditor.value?.markdown();
  if (markdown === null || markdown === undefined || read !== liveBodyRead) return;
  liveBody.value = markdown;
}

/**
 * A click on a field in the page. A text field is edited in the page, so the editor only shows its row; any other
 * field gets focus in the editor.
 */
async function onPreviewSelect(field: string): Promise<void> {
  if (!wide.value) return;
  const inPlace = previewTextFields.value.includes(field);
  if (field === "body") {
    if (!inPlace) bodyEditor.value?.focus("start");
    return;
  }
  if (titleField.value?.name === field && mode.value === "rich") {
    titleInput.value?.scrollIntoView({ block: "nearest" });
    if (!inPlace) titleInput.value?.focus({ preventScroll: true });
    return;
  }
  if (mode.value !== "rich") await changeMode("rich");
  await nextTick();
  const row = document.querySelector<HTMLElement>(`.vitehub-document-editor [data-vitehub-field="field-${field.replace(/[^a-zA-Z0-9_-]/g, "-")}"]`);
  if (!row) return;
  row.scrollIntoView({ block: "center" });
  row.animate([{ backgroundColor: "color-mix(in oklab, var(--primary) 14%, transparent)" }, { backgroundColor: "transparent" }], { duration: 1200, easing: "ease-out" });
  if (!inPlace) row.querySelector<HTMLElement>("input, textarea, select, button, [contenteditable='true']")?.focus({ preventScroll: true });
}

/** Text typed in the page, written to the field like typing in the editor. */
function onPreviewEdit(field: string, value: string): void {
  if (!editable.value || !previewTextFields.value.includes(field)) return;
  draft.value = { ...draft.value, data: { ...draft.value.data, [field]: value } };
}

function setPreviewWidth(width: number): void {
  const total = splitRoot.value?.clientWidth ?? window.innerWidth;
  previewWidth.value = consolePreviewWidth(width, total);
  window.localStorage.setItem(previewWidthKey, String(previewWidth.value));
}

const resizing = ref(false);
function onSplitterPointerDown(event: PointerEvent): void {
  if (event.button !== 0 || !(event.currentTarget instanceof HTMLElement)) return;
  event.preventDefault();
  const handle = event.currentTarget;
  handle.setPointerCapture(event.pointerId);
  resizing.value = true;
  const right = splitRoot.value?.getBoundingClientRect().right ?? window.innerWidth;
  const move = (next: PointerEvent) => setPreviewWidth(right - next.clientX);
  const stop = () => {
    resizing.value = false;
    handle.removeEventListener("pointermove", move);
    handle.removeEventListener("pointerup", stop);
    handle.removeEventListener("pointercancel", stop);
  };
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", stop);
  handle.addEventListener("pointercancel", stop);
}

/** Arrows move the divider, Shift moves it further, Home makes the preview widest, End narrowest. */
function onSplitterKeydown(event: KeyboardEvent): void {
  const step = event.shiftKey ? 96 : 32;
  const total = splitRoot.value?.clientWidth ?? window.innerWidth;
  const next = { ArrowLeft: previewWidth.value + step, ArrowRight: previewWidth.value - step, Home: total, End: 0 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  setPreviewWidth(next);
}

const editingItems = computed(() => [[
  {
    label: "Collaborative",
    description: liveDefinition && hasBody.value ? "Edit the shared draft with everyone. It saves as you type." : "Edit the shared draft. It saves as you type.",
    icon: "i-lucide-users",
    type: "checkbox" as const,
    checked: !local.value,
    onUpdateChecked: () => setEditing("shared"),
  },
  {
    label: "Local only",
    description: "Edits stay in this tab and save nowhere until you apply them.",
    icon: "i-lucide-laptop",
    type: "checkbox" as const,
    checked: local.value,
    onUpdateChecked: () => setEditing("local"),
  },
]]);

// Right rail: Outline or History, kept in the URL as `?panel=history`.
const panel = computed<"history" | "outline" | undefined>(() => (route.query.panel === "history" || route.query.panel === "outline" ? route.query.panel : undefined));
function setPanel(next: "history" | "outline" | undefined): void {
  const query = { ...route.query };
  if (next) query.panel = next;
  else delete query.panel;
  void router.replace({ query });
}
const panelItems = computed(() => [...(hasBody.value ? [{ label: "Outline", value: "outline" }] : []), { label: "History", value: "history" }]);
const panelTab = computed({
  get: () => panel.value,
  set: (next: string | number | undefined) => setPanel(next === "outline" ? "outline" : "history"),
});
function openHistory(): void {
  if (window.matchMedia("(min-width: 1024px)").matches) setPanel("history");
  else historyOpen.value = true;
}

// The id follows the title until someone edits the id.
watch(() => (titleField.value ? draft.value.data[titleField.value.name] : undefined), (value) => {
  if (creating.value && !idEdited.value) newId.value = consoleDocumentSlug(String(value ?? ""));
});
watch(historyOpen, (open) => {
  if (open && !revisions.value.length) void loadRevisions();
  if (!open) preview.value = undefined;
});
watch(panel, (value) => {
  if (value === "history") void loadRevisions();
}, { immediate: true });
watch(mode, (value) => {
  if (value === "source") void loadStoredFile();
});
watch(() => props.changes, (next, previous) => {
  const own = Math.min(ownChanges, next - previous);
  ownChanges -= own;
  if (next - previous - own <= 0) return;
  // Local only keeps its editor mounted, so a body edit that is still serializing, such as during the exit, stays.
  if (local.value) void refreshShared();
  else if (!dirty.value && !creating.value && !saving.value && !publishing.value) void load();
});

async function beforeLeaveDocument(): Promise<false | undefined> {
  await bodyEditor.value?.commit();
  // Leaving would remove this editor's unload guard while its local edits still live only in sessionStorage.
  if (localChanged.value || sharedGone.value) {
    localExitOpen.value = true;
    return false;
  }
  if (!dirty.value) return;
  // A pending autosave finishes before leaving. Anything that cannot save asks first.
  await settled();
  if (dirty.value && autosaves.value) await save({ auto: true });
  if (dirty.value && !window.confirm(creating.value ? "Leave without creating this document?" : "Leave without saving? Your changes will be lost.")) return false;
}
onBeforeRouteLeave(beforeLeaveDocument);
onBeforeRouteUpdate((to, from) => {
  // The document, collection list and other documents share a route record.
  if (local.value && to.path !== from.path) return beforeLeaveDocument();
  // Another locale opens a new editor, so pending edits save first.
  if (to.query.locale !== from.query.locale) return beforeLeaveDocument();
});
onMounted(() => {
  window.addEventListener("keydown", onKeydown);
  window.addEventListener("beforeunload", onBeforeUnload);
  const saved: unknown = window.history.state?.vitehubDocumentSavedAt;
  if (String(saved) === saved) savedAt.value = saved;
  void load();
  // A new document starts at its title.
  if (creating.value) void nextTick(() => titleInput.value?.focus());
});
onBeforeUnmount(() => {
  mounted = false;
  clearTimeout(savingShowTimer);
  clearTimeout(savingHideTimer);
  clearTimeout(autosaveTimer);
  window.removeEventListener("keydown", onKeydown);
  window.removeEventListener("beforeunload", onBeforeUnload);
});

const menuItems = computed(() => [[
  ...(!creating.value ? [{ label: "History", icon: "i-lucide-history", onSelect: openHistory }] : []),
  ...(!creating.value && hasBody.value ? [{ label: mode.value === "rich" ? "View source" : "Edit rich text", icon: "i-lucide-file-code", kbds: ["meta", "/"], onSelect: toggleMode }] : []),
  ...(canPublish.value && schedule.value
    ? [{ label: schedule.value.status === "failed" ? "Dismiss failed schedule" : "Cancel schedule", icon: "i-lucide-calendar-x", onSelect: () => void unscheduleDraft() }]
    : []),
  { label: "Copy id", icon: "i-lucide-copy", onSelect: () => void copyMenuValue(id.value, "Id") },
  ...(base.value ? [{ label: "Copy path", icon: "i-lucide-folder", onSelect: () => void copyMenuValue(base.value!.path, "Path") }] : []),
], ...(editable.value && !local.value && base.value && !single.value ? [[{ label: "Delete", icon: "i-lucide-trash-2", color: "error" as const, onSelect: () => (deleteOpen.value = true) }]] : [])]);
</script>

<template>
  <!-- Two columns, each with its own header: the editor with its page header, and the side browser with its toolbar. -->
  <div ref="splitRoot" class="relative flex min-h-0 flex-1">
  <div class="flex min-w-0 flex-1 flex-col">
  <!-- A singleton named like its page, such as Settings, shows the name once. -->
  <ConsolePageHeader :title="title" :back="back" :trail="back && back.label !== title ? [back] : []">
    <template v-if="schedule || localeOptions.length" #title-trailing>
      <nav v-if="localeOptions.length" class="flex shrink-0 items-center rounded-md p-0.5 ring-1 ring-default ring-inset" aria-label="Locales">
        <ConsoleTooltip v-for="option in localeOptions" :key="option.locale" :text="option.hint">
          <RouterLink
            :to="localeRoute(option.locale)"
            class="flex h-6 items-center gap-1.5 rounded-[4px] px-2 text-xs font-normal uppercase"
            :class="option.active ? 'bg-elevated text-highlighted' : 'text-muted hover:text-highlighted'"
            :aria-current="option.active ? 'page' : undefined"
            :aria-label="option.hint"
          >
            {{ option.locale }}
            <span
              v-if="option.state"
              class="size-1.5 shrink-0 rounded-full"
              :class="option.state === 'current' ? 'bg-success' : option.state === 'stale' ? 'bg-warning' : 'ring-1 ring-(--ui-text-dimmed) ring-inset'"
              aria-hidden="true"
            />
          </RouterLink>
        </ConsoleTooltip>
      </nav>
      <ConsoleTooltip v-if="schedule" :text="scheduleHint">
        <Status class="shrink-0" :tone="consoleDocumentScheduleTone(schedule)" :label="consoleDocumentScheduleLabel(schedule)" />
      </ConsoleTooltip>
    </template>
    <template #right>
      <template v-if="liveActive">
        <AvatarStack v-if="liveOthers.length" class="me-1" :people="liveOthers" :max="4" size="sm" variant="outline" />
        <ConsoleTooltip text="Everyone here edits together. The draft saves a few seconds after typing stops.">
          <ConnectionStatus class="me-1 hidden sm:inline-flex" :status="liveStatus">
            <ConnectionStatusIndicator />
            <ConnectionStatusLabel v-slot="{ state }">{{ state === "connected" ? "Live" : state === "reconnecting" ? "Reconnecting…" : "Connecting…" }}</ConnectionStatusLabel>
          </ConnectionStatus>
        </ConsoleTooltip>
      </template>
      <ConsolePresenceAvatars v-else-if="sessionOthers.length" class="me-1" :sessions="sessionOthers" :user="sessionPresence?.user" />
      <ConsoleTooltip v-if="!liveActive && liveUnavailableReason && sessionOthers.length" :text="liveUnavailableReason">
        <span class="me-1 hidden lg:inline-flex"><Status :label="consoleLiveUnavailable" /></span>
      </ConsoleTooltip>
      <ConsoleTooltip v-if="sessionsUnchecked" :text="sessionPresence?.reason ?? 'The Console could not reach the server. Saves still refuse to overwrite a newer version.'">
        <span class="me-1 hidden lg:inline-flex"><Status label="Can't check who else is editing" /></span>
      </ConsoleTooltip>
      <span class="me-1 inline-flex" role="status" aria-live="polite">
        <Button
          v-if="headerStatus?.action && !savingVisible"
          data-variant="ghost"
          data-size="xs"
          @click="onHeaderAction(headerStatus.action)"
        >
          <Status :label="headerStatus.label" :tone="headerStatus.tone" class="underline decoration-dotted underline-offset-4" />
        </Button>
        <ConsoleTooltip v-else-if="headerStatus" :text="creating ? 'Create saves the first draft' : 'Drafts save as you type. ⌘S saves now.'">
          <!-- On a phone only the dot shows, so the title keeps its place. Screen readers still hear the label. -->
          <Status :tone="headerStatus.tone" :pulse="headerStatus.pending">
            <StatusIndicator />
            <StatusLabel><span class="max-sm:sr-only">{{ headerStatus.label }}<template v-if="headerStatus.savedAt">
              · <ConsoleRelativeTime :value="headerStatus.savedAt" prefix="Saved" seconds />
            </template></span></StatusLabel>
          </Status>
        </ConsoleTooltip>
      </span>
      <ConsoleMenu
        v-if="canWrite && (base || local) && !creating && !missing && !deleted && !loadError && !locale"
        :items="editingItems"
        :content="{ align: 'end' }"
        :ui="{ content: 'w-72', itemDescription: 'whitespace-normal!' }"
      >
        <Button
          :aria-label="`Editing: ${local ? 'Local only' : 'Collaborative'}`"
          data-variant="ghost"
          data-size="sm"
          :disabled="applyingLocal"
          :aria-busy="applyingLocal || undefined"
        >
          <Icon v-if="applyingLocal" name="i-lucide-loader-circle" data-slot="spinner" />
          <Icon v-else :name="local ? 'i-lucide-laptop' : 'i-lucide-users'" data-slot="leadingIcon" />
          <span class="hidden sm:inline">{{ local ? "Local only" : "Collaborative" }}</span>
          <Icon name="i-lucide-chevron-down" data-slot="trailingIcon" />
        </Button>
      </ConsoleMenu>
      <!-- The preview frame shows pages of the Console origin. A Console on another origin opens the page in a new tab. -->
      <ConsoleTooltip v-if="remote && base && !creating && !missing && !locale" :text="base.url ? 'Open the page with the saved draft in a new tab' : 'Set url on the collection to preview its pages'">
        <Button
          aria-label="Open the preview in a new tab"
          data-variant="ghost"
          data-size="sm"
          data-square
          :disabled="!base.url || openingPreview"
          :aria-busy="openingPreview || undefined"
          @click="openPreviewTab"
        >
          <Icon v-if="openingPreview" name="i-lucide-loader-circle" data-slot="spinner" />
          <Icon v-else name="i-lucide-external-link" data-slot="leadingIcon" />
        </Button>
      </ConsoleTooltip>
      <ConsoleTooltip v-if="!remote && base && !creating && !missing && !locale" :text="previewUrl ? 'Preview the page' : 'Set url on the collection to preview its pages'">
        <Button
          aria-label="Preview the page"
          :aria-pressed="previewOpen"
          data-variant="ghost"
          data-size="sm"
          data-square
          :disabled="!previewUrl"
          @click="setPreview(!previewOpen)"
        >
          <Icon name="i-lucide-app-window" data-slot="leadingIcon" />
        </Button>
      </ConsoleTooltip>
      <ConsoleTooltip
        v-if="hasBody && !creating && !loading && !missing && !deleted && !loadError"
        text="Rich edits the page. Source shows the stored Markdown file."
        :kbds="['meta', '/']"
      >
        <ConsoleTabs
          v-model="modeTab"
          :items="modeItems"
          v-show="!previewOpen"
          class="self-end max-md:hidden"
          aria-label="Editing mode"
        />
      </ConsoleTooltip>
      <Button v-if="creating && canWrite" data-variant="solid" data-size="sm" :disabled="saving" :aria-busy="saving || undefined" @click="save()"><Icon v-if="saving" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Create</span></Button>
      <!-- A split button: Publish now, or Schedule… from the arrow. A deleted document publishes its deletion now only. -->
      <div v-else-if="publishable" class="relative inline-flex -space-x-px" data-orientation="horizontal">
        <ConsoleTooltip :text="errorCount ? consoleFixFieldsLabel(errorCount) : undefined" :disabled="!errorCount">
          <Button
            class="not-only:first:rounded-e-none not-only:last:rounded-s-none not-last:not-first:rounded-none focus-visible:z-[1]"
            :aria-description="errorCount ? consoleFixFieldsLabel(errorCount) : undefined"
            data-variant="solid"
            data-size="sm"
            :disabled="(Boolean(conflict) || scheduling || Boolean(errorCount)) || publishing"
            :aria-busy="publishing || undefined"
            @click="publish"
          >
            <Icon v-if="publishing" name="i-lucide-loader-circle" data-slot="spinner" />
            <span data-slot="label">{{ state === 'deleted' ? 'Publish deletion' : local ? 'Publish shared draft' : 'Publish' }}</span>
          </Button>
        </ConsoleTooltip>
        <ConsoleMenu
          v-if="state !== 'deleted' && !local && !locale"
          :items="publishMenu"
          :content="{ align: 'end' }"
          :ui="{ content: 'max-w-72', itemDescription: 'whitespace-normal!' }"
        >
          <Button class="border-s border-(--ui-bg)/25 not-only:first:rounded-e-none not-only:last:rounded-s-none not-last:not-first:rounded-none focus-visible:z-[1]" aria-label="More publish options" data-variant="solid" data-size="sm" data-square :disabled="(Boolean(conflict) || publishing || Boolean(errorCount)) || scheduling" :aria-busy="scheduling || undefined"><Icon v-if="scheduling" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-chevron-down" data-slot="leadingIcon" /></Button>
        </ConsoleMenu>
      </div>
      <ConsoleTooltip v-if="!creating && !missing" text="Outline and history">
        <Button
          class="hidden lg:inline-flex"
          aria-label="Toggle the side panel"
          :aria-pressed="Boolean(panel)"
          data-variant="ghost"
          data-size="sm"
          data-square
          @click="setPanel(panel ? undefined : hasBody ? 'outline' : 'history')"
        >
          <Icon name="i-lucide-panel-right" data-slot="leadingIcon" />
        </Button>
      </ConsoleTooltip>
      <ConsoleMenu v-if="!missing" :items="menuItems" :content="{ align: 'end' }">
        <Button aria-label="More actions" data-variant="ghost" data-size="sm" data-square><Icon name="i-lucide-ellipsis" data-slot="leadingIcon" /></Button>
      </ConsoleMenu>
    </template>
  </ConsolePageHeader>

  <p class="sr-only" role="status">{{ loading ? 'Loading document…' : '' }}</p>
  <div class="flex min-h-0 flex-1">
    <div class="vitehub-document-editor flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto" :aria-busy="loading">
      <ConsoleState
        v-if="loadError"
        class="m-4"
        :title="`Couldn't open this ${noun.toLowerCase()}`"
        :error="loadError"
        :retry="load"
      />
      <ConsoleLoading v-else-if="loading" label="Loading document…" />
      <ConsoleEmpty
        v-else-if="missing"
        class="flex-1 py-16"
        variant="naked"
        icon="i-lucide-file-question"
        :title="`This ${noun.toLowerCase()} does not exist`"
        description="It may have been deleted and published, or the id is wrong."
        :actions="[{ label: `Back to ${collection.label}`, to: listRoute() }]"
       />
      <ConsoleEmpty
        v-else-if="deleted"
        class="flex-1 py-16"
        variant="naked"
        icon="i-lucide-file-x"
        title="Deleted from the draft"
        description="It stays on the published site until you publish the deletion. Open History to restore an earlier version."
        :actions="[{ label: 'History', icon: 'i-lucide-history', variant: 'outline', onClick: () => (historyOpen = true) }]"
       />
      <article v-else class="mx-auto w-full max-w-[52rem] px-6 pt-10 pb-8 sm:px-16 sm:pt-14">
        <ConsoleAlert
          v-if="local"
          class="mb-6"
          color="warning"
          icon="i-lucide-laptop"
          title="Local only"
          role="status"
          aria-live="polite"
        >
          <template #description>
            <p>Your edits stay in this tab. Nobody sees them, and nothing saves until you apply them.</p>
            <p v-if="sharedGone" class="mt-1">
              The shared draft was deleted after your local edits started. They are still here. Copy them, apply them to create the {{ single ? "page" : noun.toLowerCase() }} again after a comparison, or discard them.
            </p>
            <p v-if="localLeaseHolder" class="mt-1">{{ localLeaseHolder }} Apply when they stop.</p>
            <p v-if="sharedMoved" class="mt-1">Someone saved the shared draft after your local edits started. Apply compares them before it saves.</p>
            <p v-if="localStorageFailed" class="mt-1 text-error">This tab can't keep your local edits after a reload. Apply or copy them before you leave.</p>
          </template>
          <template #actions>
            <CopyButton v-if="sharedGone" :value="localText" size="xs" label="Copy" aria-label="Copy your local edits" />
            <Button data-variant="ghost" data-size="xs" :disabled="(!localChanged && !sharedGone) || applyingLocal" @click="localExitOpen = true"><span data-slot="label">Discard…</span></Button>
            <Button data-variant="outline" data-size="xs" :disabled="(!localChanged && !sharedGone) || applyingLocal" :aria-busy="applyingLocal || undefined" @click="applyLocal()"><Icon v-if="applyingLocal" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Apply to shared draft</span></Button>
          </template>
        </ConsoleAlert>
        <ConsoleAlert
          v-if="leaseBanner"
          class="mb-6"
          color="neutral"
          variant="outline"
          :icon="leaseBanner.icon"
          role="status"
          aria-live="polite"
        >
          <template #description>
            <p>{{ leaseBanner.text }}</p>
            <p v-if="leaseMode === 'taken' && refusedEdits" class="mt-1 text-muted">{{ refusedEdits === 1 ? "1 edit wasn't saved." : `${refusedEdits} edits weren't saved.` }}</p>
          </template>
          <template v-if="leaseMode === 'blocked' || leaseMode === 'taken' || leaseMode === 'left'" #actions>
            <template v-if="leaseMode === 'blocked'">
              <Button v-if="holderLive && liveDefinition" data-variant="outline" data-size="xs" @click="joinLive"><span data-slot="label">Join</span></Button>
              <Button v-else-if="!holderLive" data-variant="outline" data-size="xs" @click="takeOver"><span data-slot="label">Take over</span></Button>
            </template>
            <template v-else-if="leaseMode === 'taken'">
              <CopyButton v-if="refusedEdits" :value="unsavedText" size="xs" label="Copy unsaved edits" />
              <Button data-variant="ghost" data-size="xs" @click="compareWithHolder"><span data-slot="label">Compare</span></Button>
              <Button data-variant="outline" data-size="xs" @click="takeOver"><span data-slot="label">Take back</span></Button>
            </template>
            <Button v-else data-variant="outline" data-size="xs" @click="reloadAndEdit"><span data-slot="label">Reload and edit</span></Button>
          </template>
        </ConsoleAlert>
        <div v-if="translationNote" class="mb-6 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md px-3 py-2 text-[13px] ring-1 ring-default ring-inset" role="status">
          <Icon name="i-lucide-languages" class="size-4 shrink-0 text-muted" aria-hidden="true" />
          <span class="min-w-0 flex-1 text-default">{{ translationNote }}</span>
          <RouterLink v-if="sourceLocale" data-slot="button" data-variant="outline" data-size="xs" :to="localeRoute(sourceLocale)"><span data-slot="label">{{ `Open ${consoleLocaleName(sourceLocale)}` }}</span></RouterLink>
          <Button v-if="stale && canWrite && sourceClient" data-variant="outline" data-size="xs" @click="openMarkCurrent()"><span data-slot="label">Mark as up to date</span></Button>
        </div>
        <p v-if="!canWrite" class="mb-6 flex items-center gap-2 text-[13px] text-muted">
          <Icon name="i-lucide-lock" class="size-4 shrink-0" aria-hidden="true" />
          Read-only. You can read drafts of this collection but not change them.
        </p>

        <template v-if="mode === 'rich'">
          <h1 v-if="single" class="mb-4 text-[32px]/[40px] font-semibold tracking-[-0.015em] text-highlighted">{{ collection.label }}</h1>
          <div v-else-if="titleField" class="mb-4">
            <label :for="`field-${titleField.name}`" class="sr-only">{{ titleField.label }}</label>
            <textarea
              :id="`field-${titleField.name}`"
              ref="titleInput"
              :value="String(draft.data[titleField.name] ?? '')"
              rows="1"
              class="block w-full field-sizing-content resize-none bg-transparent text-[32px]/[40px] font-semibold tracking-[-0.015em] text-highlighted placeholder:text-dimmed disabled:cursor-default"
              :placeholder="`${noun} title`"
              :disabled="!editable"
              :aria-invalid="fieldErrors[titleField.name] ? 'true' : undefined"
              :aria-describedby="fieldErrors[titleField.name] ? `field-${titleField.name}-error` : undefined"
              @input="onTitleInput"
              @keydown="onTitleKeydown"
              @focus="onFieldFocus"
              @blur="onFieldBlur"
            />
            <span v-if="fieldPeople[`field-${titleField.name}`]" class="-mt-1" role="img" :aria-label="fieldPeople[`field-${titleField.name}`]!.map(person => `${person.name} is editing this field`).join(', ')">
              <AvatarStack aria-hidden="true" :style="{ '--vh-avatar-size': '1rem' }" :people="fieldPeople[`field-${titleField.name}`]!" variant="outline" />
            </span>
            <p v-if="fieldErrors[titleField.name]" :id="`field-${titleField.name}-error`" class="mt-1 text-xs text-error">{{ fieldErrors[titleField.name]!.join(" ") }}</p>
          </div>

          <ConsoleSchemaForm
            v-model="draft.data"
            :schema="collection.schema"
            :exclude="[titleField?.name, seoField?.name].filter(name => name !== undefined)"
            :errors="fieldErrors"
            :disabled="!editable"
            :unfolded="!hasBody"
            @submit="saveFromShortcut"
            @focusin="onFieldFocus"
            @focusout="onFieldBlur"
          >
            <ConsolePropertyRow v-if="creating && folders.length > 1" icon="i-lucide-folder" label="Folder" control="field-folder">
              <ConsoleSelect
                id="field-folder"
                v-model="folderIndex"
                class="w-full font-mono"
                variant="ghost"
                :items="folders.map((entry, index) => ({ label: entry.folder || '/', value: index }))"
              />
            </ConsolePropertyRow>
            <ConsolePropertyRow v-if="creating" icon="i-lucide-file" label="Id" control="field-id" :error="idError" :missing="!newId.trim() && !idError">
              <ConsoleInput
                id="field-id"
                v-model="newId"
                class="w-full font-mono"
                variant="ghost"
                placeholder="hello-world"
                :aria-invalid="idError ? 'true' : undefined"
                :aria-describedby="idError ? 'field-id-error' : 'field-id-hint'"
                @update:model-value="idEdited = true"
              >
                <template #trailing>
                  <span id="field-id-hint" class="text-xs text-dimmed">{{ idEdited ? `${folders[folderIndex]?.folder ?? ''}${newId || '…'}${fileExtension}` : "From the title" }}</span>
                </template>
              </ConsoleInput>
            </ConsolePropertyRow>
            <ConsolePropertyRow v-else-if="base" icon="i-lucide-file" label="File">
              <span class="flex h-8 min-w-0 items-center px-2.5 font-mono text-xs text-muted" :title="base.path">
                <span class="truncate">{{ base.path }}</span>
              </span>
            </ConsolePropertyRow>
          </ConsoleSchemaForm>

          <ConsoleSeoPanel
            v-if="seoField"
            :model-value="draft.data[seoField.name] as Record<string, unknown> | undefined"
            :name="seoField.name"
            :schema="seoField.schema"
            :hint="seoField.hint"
            :fallbacks="consoleSeoFallbacks(draft.data, collection.titleField, base?.url)"
            :errors="fieldErrors"
            :disabled="!editable"
            @update:model-value="updateSeo"
          />

          <div v-if="hasBody" class="h-10" aria-hidden="true" />
        </template>

        <section v-else class="mb-4 grid gap-3" aria-label="Stored file">
          <div class="flex items-center gap-2 text-xs text-muted">
            <Icon name="i-lucide-file-code" class="size-4 shrink-0" aria-hidden="true" />
            <span class="font-mono text-highlighted">{{ base?.path }}</span>
            <span class="ms-auto">{{ liveActive ? "Read-only during a live session. Edit in Rich." : dataDirty ? "Fields are saving…" : "Fields are read-only here. Edit them in Rich." }}</span>
          </div>
          <pre
            v-if="sourceParts?.frontmatter"
            class="overflow-x-auto rounded-lg bg-muted px-4 py-3 font-mono text-[13px]/6 text-muted select-text"
            aria-label="Frontmatter, read-only"
          >{{ sourceParts.frontmatter.trimEnd() }}</pre>
        </section>

        <!-- Live: the body is the room. Each new room seed mounts a new editor. -->
        <ConsoleMarkdownEditor
          v-if="hasBody && liveBinding"
          v-show="mode === 'rich'"
          :key="`live-${liveEpoch}`"
          ref="bodyEditor"
          :model-value="draft.body"
          :live="liveBinding"
          :active="mode === 'rich'"
          :collection="collection.name"
          :components="collection.components"
          :document-id="id"
          :disabled="!editable || Boolean(live?.readOnlyReason.value)"
          label="Body"
          @change="onBodyChange"
          @outline="outline = $event"
        />
        <div v-else-if="hasBody && liveRoom" v-show="mode === 'rich'" class="flex min-h-[40vh] items-start gap-2 text-[13px] text-muted" role="status">
          <Icon name="i-lucide-loader-circle" class="mt-0.5 size-4 animate-spin" aria-hidden="true" />
          Joining the live session…
        </div>
        <ConsoleMarkdownEditor
          v-else-if="hasBody"
          v-show="mode === 'rich'"
          ref="bodyEditor"
          v-model="draft.body"
          :active="mode === 'rich'"
          :collection="collection.name"
          :components="collection.components"
          :document-id="creating ? undefined : id"
          :disabled="!editable"
          label="Body"
          @outline="outline = $event"
        />
        <pre
          v-if="hasBody && mode === 'source' && liveActive"
          class="min-h-80 overflow-x-auto font-mono text-[13px] leading-6 whitespace-pre-wrap text-muted select-text"
          aria-label="Markdown body as last saved, read-only"
        >{{ sourceParts?.body ?? draft.body }}</pre>
        <ConsoleTextarea
          v-else-if="hasBody && mode === 'source'"
          v-model="draft.body"
          :disabled="!editable"
          autoresize
          :rows="16"
          variant="none"
          class="w-full font-mono"
          aria-label="Markdown body"
        />
      </article>
    </div>

    <aside v-if="panel && !creating && !missing" class="hidden w-72 shrink-0 flex-col border-s border-default lg:flex" aria-label="Side panel">
      <div class="flex h-11 shrink-0 items-end gap-1 border-b border-default px-2">
        <ConsoleTabs v-model="panelTab" :items="panelItems" class="min-w-0" aria-label="Side panel" />
        <Button class="ms-auto self-center" aria-label="Close the side panel" data-variant="ghost" data-size="xs" data-square @click="setPanel(undefined)"><Icon name="i-lucide-x" data-slot="leadingIcon" /></Button>
      </div>
      <div class="min-h-0 flex-1 overflow-y-auto p-2">
        <nav v-if="panel === 'outline'" aria-label="Outline">
          <ConsoleEmpty v-if="!outline.length" variant="naked" size="sm" icon="i-lucide-list-tree" title="No headings yet" description="Headings in the body show here." />
          <ol v-else class="grid">
            <li v-for="heading in outline" :key="`${heading.pos}`">
              <Button
                class="w-full"
                :style="{ paddingInlineStart: `${0.5 + (heading.level - 1) * 0.75}rem` }"
                data-variant="ghost"
                data-size="xs"
                @click="bodyEditor?.scrollTo(heading.pos)"
              >
                <span data-slot="label">{{ heading.text }}</span>
              </Button>
            </li>
          </ol>
        </nav>
        <ConsoleDocumentHistory
          v-else
          :revisions="revisions"
          :cursor="revisionsCursor"
          :loading="revisionsLoading"
          :error="revisionsError"
          :loaded-at="revisionsLoadedAt"
          :selected="historyOpen ? preview?.revision.id : undefined"
          @open="openRevision"
          @more="loadRevisions(true)"
        />
      </div>
    </aside>
  </div>
  </div>

  <template v-if="previewOpen && previewUrl && base">
    <div
      v-if="wide"
      class="relative z-10 -mx-1 w-2 shrink-0 cursor-col-resize touch-none"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the preview"
      aria-controls="vitehub-document-preview"
      :aria-valuenow="previewWidth"
      :aria-valuemin="320"
      :aria-valuetext="`Preview ${previewWidth} pixels wide`"
      tabindex="0"
      @pointerdown="onSplitterPointerDown"
      @keydown="onSplitterKeydown"
    >
      <div class="mx-auto h-full w-px bg-(--border) transition-colors hover:bg-(--ui-border-accented)" :class="resizing ? 'w-0.5 bg-primary' : ''" />
    </div>
    <ConsoleDocumentPreview
      id="vitehub-document-preview"
      v-model:view="previewView"
      v-model:viewport="previewViewport"
      :class="wide ? 'shrink-0' : 'absolute inset-0 z-20'"
      :style="wide ? { width: `${previewWidth}px` } : undefined"
      :client="client"
      :collection="collection"
      :document-id="id"
      :url="previewUrl"
      :document="previewDocument"
      :text-fields="previewTextFields"
      :local="local"
      :highlight="previewHighlight"
      :reloads="previewReloads"
      :overlay="!wide"
      @close="setPreview(false)"
      @select="onPreviewSelect"
      @edit="onPreviewEdit"
    />
    <!-- While the divider moves, the page must not take the pointer. -->
    <div v-if="resizing" class="absolute inset-0 z-30 cursor-col-resize" />
  </template>
  </div>

  <ConsoleDialog
    :open="conflictOpen && Boolean(conflict)"
    :title="`This ${noun.toLowerCase()} changed since you opened it`"
    description="Someone saved a newer version, so saving paused. Compare it with yours, then choose which one to keep."
    :ui="{ content: 'sm:max-w-3xl' }"
    @update:open="(open) => { if (!open) conflictOpen = false }"
  >
    <template #body>
      <div v-if="conflict" class="grid gap-3">
        <p class="text-xs text-muted">
          <span class="font-medium text-highlighted">Removed lines</span> are in the saved version,
          <span class="font-medium text-highlighted">added lines</span> are yours.
          <template v-if="!conflict.theirs"> The saved version deleted this {{ noun.toLowerCase() }}.</template>
        </p>
        <ConsoleDocumentDiff :before="conflict.theirs ? { body: conflict.theirs.body, data: conflict.theirs.data } : null" :after="conflict.mine" :format="collection.format" :name="fileName" />
      </div>
    </template>
    <template #footer>
      <div class="flex w-full flex-wrap justify-end gap-2">
        <Button data-variant="ghost" data-size="sm" @click="conflictOpen = false"><span data-slot="label">Keep editing</span></Button>
        <Button data-variant="outline" data-size="sm" @click="useTheirs"><span data-slot="label">Load theirs</span></Button>
        <Button data-variant="solid" data-color="error" data-size="sm" :disabled="saving" :aria-busy="saving || undefined" @click="keepMine"><Icon v-if="saving" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Overwrite with mine</span></Button>
      </div>
    </template>
  </ConsoleDialog>

  <ConsoleDialog
    :open="localExitOpen"
    title="Apply your local edits?"
    description="Collaborative edits the shared draft. Save your local edits to it first, or discard them."
    :ui="{ content: 'sm:max-w-3xl' }"
    @update:open="(open) => { if (!open) localExitOpen = false }"
  >
    <template #body>
      <ConsoleDocumentDiff v-if="localStart" :before="localStart" :after="{ body: draft.body, data: compact(draft.data) }" :format="collection.format" :name="fileName" />
    </template>
    <template #footer>
      <div class="flex w-full flex-wrap justify-end gap-2">
        <Button data-variant="ghost" data-size="sm" @click="localExitOpen = false"><span data-slot="label">Keep editing locally</span></Button>
        <Button data-variant="outline" data-color="error" data-size="sm" :disabled="applyingLocal" @click="discardLocal"><span data-slot="label">Discard local edits</span></Button>
        <Button data-variant="solid" data-size="sm" :disabled="applyingLocal" :aria-busy="applyingLocal || undefined" @click="applyLocal()"><Icon v-if="applyingLocal" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Apply to shared draft</span></Button>
      </div>
    </template>
  </ConsoleDialog>

  <ConsoleDialog
    :open="Boolean(localConflict)"
    :title="localConflict && 'failed' in localConflict ? 'Couldn\'t read the shared draft' : localConflict && !localConflict.theirs ? 'The shared draft was deleted' : 'The shared draft changed'"
    :description="localConflict && 'failed' in localConflict
      ? 'Someone changed the shared draft after your local edits started from it, so nothing was saved. Read it again to compare. Your local edits stay here.'
      : localConflict && !localConflict.theirs
        ? 'Someone deleted the shared draft after your local edits started from it, so nothing was saved. Create it again from your local edits, or keep them here.'
        : 'Someone saved the shared draft after your local edits started from it, so nothing was saved. Compare them, then choose.'"
    :ui="{ content: 'sm:max-w-3xl' }"
    @update:open="(open) => { if (!open) localConflict = undefined }"
  >
    <template #body>
      <p v-if="localConflict && 'failed' in localConflict" class="text-sm text-error" role="alert">
        {{ localConflict.failed }}
      </p>
      <div v-else-if="localConflict" class="grid gap-3">
        <p class="text-xs text-muted">
          <span class="font-medium text-highlighted">Removed lines</span> are in the shared draft,
          <span class="font-medium text-highlighted">added lines</span> are your local edits.
        </p>
        <ConsoleDocumentDiff :before="localConflict.theirs ? { body: localConflict.theirs.body, data: localConflict.theirs.data } : null" :after="{ body: draft.body, data: compact(draft.data) }" :format="collection.format" :name="fileName" />
      </div>
    </template>
    <template #footer>
      <div class="flex w-full flex-wrap justify-end gap-2">
        <Button data-variant="ghost" data-size="sm" @click="localConflict = undefined"><span data-slot="label">Keep editing locally</span></Button>
        <Button v-if="localConflict && 'failed' in localConflict" data-variant="solid" data-size="sm" :disabled="readingConflict" :aria-busy="readingConflict || undefined" @click="readLocalConflict"><Icon v-if="readingConflict" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Retry</span></Button>
        <template v-else-if="localConflict">
          <Button data-variant="outline" data-size="sm" :disabled="applyingLocal" @click="discardLocal"><span data-slot="label">Discard mine</span></Button>
          <Button data-variant="solid" data-color="error" data-size="sm" :disabled="applyingLocal" :aria-busy="applyingLocal || undefined" @click="applyLocal(localConflict.theirs?.digest ?? null)"><Icon v-if="applyingLocal" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">{{ localConflict.theirs ? 'Overwrite with mine' : 'Create again from mine' }}</span></Button>
        </template>
      </div>
    </template>
  </ConsoleDialog>

  <ConsoleDialog
    :open="sharedPublishOpen"
    title="Publish the shared draft?"
    description="This publishes the shared draft that everyone edits. Your local edits are not part of it and stay in this tab."
    :ui="{ content: 'sm:max-w-3xl' }"
    @update:open="(open) => { if (!open) sharedPublishOpen = false }"
  >
    <template #body>
      <ConsoleLoading v-if="sharedPublishLoading" label="Loading the shared draft…" />
      <div v-else-if="sharedPublish" class="grid gap-3">
        <p class="text-xs text-muted">
          <span class="font-medium text-highlighted">Removed lines</span> are on the site,
          <span class="font-medium text-highlighted">added lines</span> are the shared draft.
        </p>
        <ConsoleDocumentDiff
          :before="sharedPublish.site ? { body: sharedPublish.site.body, data: sharedPublish.site.data } : null"
          :after="sharedPublish.draft ? { body: sharedPublish.draft.body, data: sharedPublish.draft.data } : null"
          :format="collection.format"
          :name="fileName"
        />
      </div>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <Button data-variant="ghost" data-size="sm" @click="sharedPublishOpen = false"><span data-slot="label">Cancel</span></Button>
        <Button data-variant="solid" data-size="sm" :disabled="!sharedPublish?.draft || publishing" :aria-busy="publishing || undefined" @click="publishShared"><Icon v-if="publishing" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Publish shared draft</span></Button>
      </div>
    </template>
  </ConsoleDialog>

  <ConsoleDialog
    :open="siteConflictOpen"
    title="This page also changed on the site"
    description="It changed on the site after your draft started from it, for example with a Git commit. Publishing your draft would erase that change, so nothing was published. Compare them and choose what to keep."
    :ui="{ content: 'sm:max-w-3xl' }"
    @update:open="(open) => { if (!open) siteConflictOpen = false }"
  >
    <template #body>
      <ConsoleLoading v-if="siteConflictLoading" label="Loading the site version…" />
      <div v-else-if="siteConflictError" class="grid justify-items-start gap-3">
        <p role="alert" class="text-sm text-muted">{{ siteConflictError }}</p>
        <Button data-variant="outline" data-size="sm" @click="openSiteConflict(siteConflictShared)"><span data-slot="label">Retry</span></Button>
      </div>
      <div v-else-if="siteConflict" class="grid gap-3">
        <p class="text-xs text-muted">
          <span class="font-medium text-highlighted">Removed lines</span> are on the site,
          <span class="font-medium text-highlighted">added lines</span> are {{ siteConflict.shared ? "the shared draft. Your local edits are not part of it" : "your draft" }}.
          <template v-if="!siteConflict.site"> The site no longer has this {{ noun.toLowerCase() }}. Keep {{ siteConflict.shared ? "the shared" : "your" }} draft to publish it again.</template>
        </p>
        <ConsoleDocumentDiff
          :before="siteConflict.site ? { body: siteConflict.site.body, data: siteConflict.site.data } : null"
          :after="siteConflict.shared ? { body: siteConflict.shared.body, data: compact(siteConflict.shared.data) } : { body: draft.body, data: compact(draft.data) }"
          :format="collection.format"
          :name="fileName"
        />
      </div>
    </template>
    <template #footer>
      <div class="flex w-full flex-wrap justify-end gap-2">
        <Button data-variant="ghost" data-size="sm" @click="siteConflictOpen = false"><span data-slot="label">Keep editing</span></Button>
        <Button v-if="siteConflict?.site" data-variant="outline" data-size="sm" :disabled="resolvingSite" :aria-busy="resolvingSite || undefined" @click="resolveSiteConflict('site')"><Icon v-if="resolvingSite" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Use the site version</span></Button>
        <Button data-variant="solid" data-size="sm" :disabled="!siteConflict || resolvingSite" :aria-busy="resolvingSite || undefined" @click="resolveSiteConflict('draft')"><Icon v-if="resolvingSite" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">{{ siteConflict?.shared ? 'Keep the shared draft' : 'Keep my draft' }}</span></Button>
      </div>
    </template>
  </ConsoleDialog>

  <ConsoleDialog
    :open="leaseDialogOpen"
    :title="holderLive ? holderName : holderName === 'You' ? 'You\'re editing this in another tab' : `${holderName} is editing this page`"
    :description="holderLive
      ? (liveDefinition ? 'Join to edit together. Everyone\'s edits save to the draft.' : 'Open it read-only until the live session ends.')
      : holderName === 'You' ? 'Open it read-only here, or take over from the other tab. Everything you saved stays in history.' : `Open it read-only, or take over. Everything ${holderName} saved stays in history.`"
    @update:open="(open) => { if (!open) openReadOnly() }"
  >
    <template v-if="leaseHolder?.since || liveUnavailableReason" #body>
      <p v-if="leaseHolder?.since" class="text-[13px] text-muted tabular-nums">{{ holderLive ? "Live since" : "Editing since" }} {{ consoleTimeOfDay(leaseHolder.since) }}</p>
      <p v-if="liveUnavailableReason && !holderLive" class="mt-1 text-xs text-dimmed">{{ consoleLiveUnavailable }}</p>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <Button data-variant="outline" data-size="sm" @click="openReadOnly"><span data-slot="label">Open read-only</span></Button>
        <Button v-if="canWrite && holderLive && liveDefinition" data-variant="solid" data-size="sm" @click="joinLive"><span data-slot="label">Join</span></Button>
        <Button v-else-if="canWrite && !holderLive" data-variant="solid" data-size="sm" @click="takeOver"><span data-slot="label">Take over</span></Button>
      </div>
    </template>
  </ConsoleDialog>

  <ConsoleDialog
    :open="leaseCompareOpen && Boolean(leaseCompare)"
    :title="`${holderName === 'You' ? 'Your other tab' : holderName} took over`"
    description="Removed lines are in their saved version, added lines are on your screen."
    :ui="{ content: 'sm:max-w-3xl' }"
    @update:open="(open) => { if (!open) leaseCompareOpen = false }"
  >
    <template #body>
      <ConsoleDocumentDiff v-if="leaseCompare" :before="leaseCompare.theirs ? { body: leaseCompare.theirs.body, data: leaseCompare.theirs.data } : null" :after="leaseCompare.mine" :format="collection.format" :name="fileName" />
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <Button data-variant="ghost" data-size="sm" @click="leaseCompareOpen = false"><span data-slot="label">Close</span></Button>
        <CopyButton :value="unsavedText" variant="outline" label="Copy mine" />
      </div>
    </template>
  </ConsoleDialog>

  <ConsoleDialog
    v-model:open="scheduleOpen"
    title="Schedule publishing"
    :description="`Publish this draft of ${title} later. Saving it again before then makes the schedule fail instead of publishing changes nobody reviewed.`"
  >
    <template #body>
      <div class="flex flex-wrap items-end gap-3">
        <ConsoleField label="Date">
          <DateInput v-model:value="scheduleDate" :min="scheduleMinDate" data-console="date-input" data-variant="outline" class="w-40">
            <template #default="{ state }">
              <DateInputSegment
                v-for="segment in state.segments"
                :key="segment.key"
                :segment="segment"
                :data-console="segment.editable ? 'date-segment' : 'date-literal'"
                :aria-label="segment.editable ? `Publish date, ${segment.label}` : undefined"
              />
            </template>
          </DateInput>
        </ConsoleField>
        <ConsoleField label="Time">
          <TimeInput v-model:value="scheduleTime" :hour-cycle="24" data-console="date-input" data-variant="outline" class="w-24">
            <template #default="{ state }">
              <TimeInputSegment
                v-for="segment in state.segments"
                :key="segment.key"
                :segment="segment"
                :data-console="segment.editable ? 'date-segment' : 'date-literal'"
                :aria-label="segment.editable ? `Publish time, ${segment.label}` : undefined"
              />
            </template>
          </TimeInput>
        </ConsoleField>
        <span class="pb-2 text-xs text-dimmed">{{ timeZone }}</span>
      </div>
      <p v-if="scheduleInPast" class="mt-2 text-xs text-error">Choose a time in the future.</p>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <Button data-variant="ghost" data-size="sm" @click="scheduleOpen = false"><span data-slot="label">Cancel</span></Button>
        <Button data-variant="solid" data-size="sm" :disabled="(!scheduleAt || scheduleInPast) || scheduling" :aria-busy="scheduling || undefined" @click="scheduleDraft"><Icon v-if="scheduling" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Schedule</span></Button>
      </div>
    </template>
  </ConsoleDialog>

  <ConsoleDialog
    :open="markOpen"
    :title="`Mark the ${consoleLocaleName(locale ?? '')} translation as up to date?`"
    :description="`Check that it matches the ${consoleLocaleName(sourceLocale ?? '')} version below. The translation then records this version as its source.`"
    :ui="{ content: 'sm:max-w-3xl' }"
    @update:open="(open) => { if (!open) markOpen = false }"
  >
    <template #body>
      <p v-if="markError" role="alert" class="text-sm text-muted">{{ markError }}</p>
      <ConsoleLoading v-else-if="markSource === undefined" :label="`Loading the ${consoleLocaleName(sourceLocale ?? '')} version…`" />
      <p v-else-if="!markSource" class="text-sm text-muted">The {{ consoleLocaleName(sourceLocale ?? "") }} version no longer exists on the draft.</p>
      <div v-else class="grid gap-3">
        <p v-if="markChanged" class="text-xs text-muted" role="status">The {{ consoleLocaleName(sourceLocale ?? "") }} version changed again while you checked it. This is the newer version.</p>
        <pre class="max-h-[60vh] overflow-auto rounded-md bg-elevated/50 px-4 py-3 font-mono text-[13px]/6 whitespace-pre-wrap text-muted select-text" :aria-label="`${consoleLocaleName(sourceLocale ?? '')} version, read-only`">{{ consoleDocumentText({ body: markSource.body, data: markSource.data }, collection.format) }}</pre>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <Button data-variant="ghost" data-size="sm" @click="markOpen = false"><span data-slot="label">Cancel</span></Button>
        <Button data-variant="solid" data-size="sm" :disabled="!markSource?.source || saving" :aria-busy="saving || undefined" @click="markCurrent"><Icon v-if="saving" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Mark as up to date</span></Button>
      </div>
    </template>
  </ConsoleDialog>

  <ConsoleConfirm
    v-model:open="deleteOpen"
    :title="`Delete this ${noun.toLowerCase()}?`"
    :description="`${title} is removed from the draft. It stays on the published site until you publish the deletion, and History can restore it.`"
    confirm-label="Delete"
    destructive
    :loading="deleting"
    @confirm="remove"
  />

  <ConsoleDialog v-model:open="historyOpen" sheet title="History" :description="`Saves and publishes of ${id}`" :ui="{ content: 'sm:max-w-xl', footer: 'justify-end' }">
    <template #body>
      <div v-if="preview" class="grid gap-3">
        <div class="flex items-center gap-2">
          <Button data-variant="ghost" data-size="xs" @click="preview = undefined"><Icon name="i-lucide-arrow-left" data-slot="leadingIcon" /><span data-slot="label">All versions</span></Button>
        </div>
        <div>
          <p class="text-sm font-medium text-highlighted">
            {{ consoleRevisionLabel(preview.revision) }} <ConsoleRelativeTime :value="preview.revision.createdAt" /><template v-if="preview.revision.author"> by {{ preview.revision.author }}</template>
          </p>
          <p class="text-xs text-muted">Compared with the saved draft.</p>
        </div>
        <div v-if="previewLoading" class="flex justify-center py-8"><Icon name="i-lucide-loader-circle" class="size-4 animate-spin text-muted" /></div>
        <p v-else-if="!preview.document" class="text-xs text-muted">The {{ noun.toLowerCase() }} does not exist in this version.</p>
        <ConsoleDocumentDiff v-else :before="preview.current?.text ?? null" :after="preview.document.text" :format="collection.format" :name="fileName" />
      </div>
      <ConsoleDocumentHistory
        v-else
        :revisions="revisions"
        :cursor="revisionsCursor"
        :loading="revisionsLoading"
        :error="revisionsError"
        :loaded-at="revisionsLoadedAt"
        @open="openRevision"
        @more="loadRevisions(true)"
      />
    </template>
    <template v-if="preview?.document && editable && !local" #footer>
      <Button data-variant="solid" data-size="sm" :disabled="restoring" :aria-busy="restoring || undefined" @click="restore"><Icon v-if="restoring" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-rotate-ccw" data-slot="leadingIcon" /><span data-slot="label">Restore this version</span></Button>
    </template>
  </ConsoleDialog>
</template>
