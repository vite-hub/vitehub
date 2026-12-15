<script setup lang="ts">
import type {
  AuthConsoleAction,
  AuthConsoleDescription,
  AuthConsoleField,
  AuthConsoleUserDetail,
  AuthConsoleValue,
} from "@vite-hub/auth/console";
import { Button } from "@ui-sdk/vue/button";
import { computed, ref, shallowRef, watch } from "vue";
import { authDate, authFieldValue, changeAuthConsole, readAuthConsole } from "../client/auth-management";
import { consoleDurationWords } from "../client/format";
import ConsoleAuthAction from "./console-auth-action.vue";
import ConsoleAuthUserEvents from "./console-auth-user-events.vue";
import ConsoleEmpty from "./console-empty.vue";
import Icon from "./console-icon.vue";
import type { ConsoleProperty } from "./console-facts";
import ConsolePropertyList from "./console-property-list.vue";
import ConsoleSection from "./console-section.vue";
import ConsoleState from "./console-state.vue";
import ConsoleValue from "./console-value.vue";
import ConsoleDialog from "./console-dialog.vue";
const props = defineProps<{ id?: string; description: AuthConsoleDescription }>();
const emit = defineEmits<{ close: []; changed: [] }>();
const detail = shallowRef<AuthConsoleUserDetail>();
const error = shallowRef<unknown>();
const loading = ref(false);
const paging = ref(false);
const revision = ref(0);
const action = ref<AuthConsoleAction>();
const actionId = ref<string>();
const field = shallowRef<AuthConsoleField>();
const fieldValue = ref<AuthConsoleValue>();
const open = computed({
  get: () => Boolean(props.id),
  set: (value: boolean) => {
    if (!value) emit("close");
  },
});
let sequence = 0;
async function refresh() {
  const current = ++sequence;
  if (!props.id) {
    detail.value = undefined;
    return;
  }
  loading.value = true;
  error.value = undefined;
  try {
    const value = await readAuthConsole("user", { id: props.id });
    if (current === sequence) {
      detail.value = value;
      revision.value++;
    }
  } catch (cause) {
    if (current === sequence) error.value = cause;
  } finally {
    if (current === sequence) loading.value = false;
  }
}
watch(
  () => props.id,
  () => {
    detail.value = undefined;
    action.value = undefined;
    void refresh();
  },
  { immediate: true },
);
function act(name: AuthConsoleAction, id?: string, selectedField?: AuthConsoleField) {
  actionId.value = id;
  field.value = selectedField;
  fieldValue.value = selectedField
    ? detail.value?.user.fields[selectedField.key]
    : name === "setRole"
      ? detail.value?.user.role
      : undefined;
  action.value = name;
}
async function changed(name: AuthConsoleAction) {
  emit("changed");
  if (name === "remove") emit("close");
  else await refresh();
}
async function page(kind: "sessions" | "agents", direction: number) {
  if (!detail.value || !props.id || paging.value) return;
  const currentSequence = sequence;
  paging.value = true;
  try {
    const current = detail.value[kind];
    const next = await readAuthConsole(kind, {
      query: { userId: props.id, offset: current.offset + direction * current.limit },
    });
    if (currentSequence !== sequence || !detail.value) return;
    if (kind === "sessions")
      detail.value = { ...detail.value, sessions: next as AuthConsoleUserDetail["sessions"] };
    else detail.value = { ...detail.value, agents: next as AuthConsoleUserDetail["agents"] };
  } catch (cause) {
    if (currentSequence === sequence) error.value = cause;
  } finally {
    paging.value = false;
  }
}
const profile = computed<Array<ConsoleProperty & { field?: AuthConsoleField; kind: "field" | "role" | "status" | "text" }>>(() => {
  const user = detail.value?.user;
  if (!user) return [];
  return [
    { kind: "text", label: "User ID", mono: true, value: user.id },
    { kind: "text", label: "Created", value: authDate(user.createdAt) },
    { kind: "text", label: "Last active", value: authDate(user.lastActive) },
    { kind: "role", label: "Role", value: user.role },
    { kind: "status", label: "Status", value: user.banned ? "Banned" : "Active" },
    ...props.description.fields.map((item) => ({ field: item, kind: "field" as const, label: item.label, value: authFieldValue(user.fields[item.key]) })),
  ];
});
const firstAdminBlocked = computed(() => {
  if (!props.description.firstAdminRole) return;
  if (detail.value?.user.banned) return "A banned user cannot be the first admin.";
  if (!detail.value?.emailVerified) return "This user must verify their email first.";
});
const actions = computed(() => [
  {
    id: detail.value?.user.banned ? ("unban" as const) : ("ban" as const),
    label: detail.value?.user.banned ? "Unban user" : "Ban user",
  },
  { id: "revokeSessions" as const, label: "Revoke all sessions" },
  { id: "remove" as const, label: "Remove user" },
]);
const impersonation = computed(() => {
  const settings = props.description.impersonation;
  if (!settings || !detail.value) return undefined;
  const blocked = [
    props.description.actions.impersonate,
    detail.value.impersonation ?? { enabled: false, reason: "Reload to check this user." },
  ].find((capability) => !capability.enabled);
  return {
    enabled: !blocked,
    note:
      blocked?.reason ??
      `A new tab opens the app as this user, in this browser's app session. It lasts ${consoleDurationWords(settings.duration)}. Activity records the start and the stop.`,
  };
});
const stopping = ref(false);
const stopError = ref("");
async function stopImpersonating() {
  stopping.value = true;
  stopError.value = "";
  try {
    await changeAuthConsole({ action: "stopImpersonating" });
  } catch (cause) {
    stopError.value = cause instanceof Error ? cause.message : "Could not stop impersonating.";
  } finally {
    stopping.value = false;
  }
}
</script>
<template>
  <ConsoleDialog
    v-model:open="open"
    sheet
    :title="detail?.user.name || 'User details'"
    :description="detail?.user.email || 'Profile and access'"
    :ui="{ body: 'p-0 sm:px-6 sm:py-1 sm:last:pb-6' }"
  >
    <template #body>
      <ConsoleState v-if="error" :error="error" title="Could not load user" :retry="refresh" />
      <p v-else-if="loading && !detail" role="status" class="p-4 text-sm text-muted">
        Loading user…
      </p>
      <div v-else-if="detail" class="text-sm">
        <ConsoleSection v-if="impersonation" :level="3" title="Open the app as this user" class="p-4">
          <template #actions>
            <Button
              class="shrink-0"
              aria-describedby="auth-impersonate-note"
              data-variant="outline"
              data-size="sm"
              :disabled="!impersonation.enabled"
              @click="act('impersonate')"
            >
              <Icon name="i-lucide-venetian-mask" data-slot="leadingIcon" />
              Impersonate
            </Button><Button
              class="shrink-0"
              data-variant="ghost"
              data-size="sm"
              :disabled="stopping"
              :aria-busy="stopping || undefined"
              @click="stopImpersonating"
            >
              <Icon v-if="stopping" name="i-lucide-loader-circle" data-slot="spinner" />
              Stop impersonating
            </Button>
          </template>
          <p id="auth-impersonate-note" class="text-xs text-pretty text-muted">{{ impersonation.note }}</p>
          <p v-if="stopError" role="alert" class="text-xs text-error">{{ stopError }}</p>
        </ConsoleSection>
        <ConsolePropertyList title="Profile" :items="profile" class="p-4">
          <template #value="{ item }">
            <template v-if="item.kind === 'role'">
              <div class="flex items-center justify-between gap-2">
                <span>{{ item.value }}</span
                ><Button
                  data-variant="ghost"
                  data-size="xs"
                  :disabled="description.firstAdminRole ? Boolean(firstAdminBlocked) : !description.actions.setRole.enabled"
                  @click="act('setRole')"
                >
                  {{ description.firstAdminRole ? "Appoint first admin" : "Change role" }}
                </Button>
              </div>
              <p v-if="firstAdminBlocked" class="mt-1 text-xs text-muted">{{ firstAdminBlocked }}</p>
              <p v-else-if="!description.firstAdminRole && description.actions.setRole.reason" class="mt-1 text-xs text-muted">{{ description.actions.setRole.reason }}</p>
            </template>
            <template v-else-if="item.kind === 'status'">
              <!-- The same words and colors as the Status column of the user list. -->
              <span :class="detail.user.banned ? 'text-error' : ''">{{ item.value }}</span>
              <p v-if="detail.user.banReason" class="mt-1 text-xs text-muted">{{ detail.user.banReason }}</p>
              <p v-if="detail.user.banExpires" class="text-xs text-muted">Until {{ authDate(detail.user.banExpires) }}</p>
            </template>
            <template v-else-if="item.field">
              <div class="flex items-center justify-between gap-2">
                <span class="min-w-0 break-words">{{ item.value }}</span
                ><Button
                  v-if="!item.field.computed"
                  :aria-label="`Edit ${item.label}`"
                  data-variant="ghost"
                  data-size="xs"
                  :disabled="!item.field.edit.enabled"
                  @click="act('editField', undefined, item.field)"
                >
                  Edit
                </Button>
              </div>
              <p v-if="!item.field.edit.enabled" class="mt-1 text-xs text-muted">{{ item.field.edit.reason }}</p>
            </template>
            <ConsoleValue v-else :value="item.value" />
          </template>
        </ConsolePropertyList>
        <ConsoleSection :level="3" title="Sessions" :count="detail.sessions.total" class="p-4">
          <ConsoleEmpty v-if="!detail.sessions.total" variant="naked" size="sm" icon="i-lucide-monitor-smartphone" title="No active sessions" description="A session shows here when the user signs in." />
          <ul class="space-y-3">
            <li
              v-for="session in detail.sessions.items"
              :key="session.id"
              class="flex items-start justify-between gap-3"
            >
              <div>
                <p>{{ session.device }}</p>
                <p class="text-xs text-muted">Expires {{ authDate(session.expiresAt) }}</p>
              </div>
              <Button
                :title="description.actions.revokeSession.reason"
                data-variant="ghost"
                data-size="xs"
                :disabled="!description.actions.revokeSession.enabled"
                @click="act('revokeSession', session.id)"
              >
                Revoke
              </Button>
            </li>
          </ul>
          <p v-if="description.actions.revokeSession.reason" class="text-xs text-muted">
            {{ description.actions.revokeSession.reason }}
          </p>
          <div v-if="detail.sessions.total > detail.sessions.limit" class="flex justify-between">
            <Button
              data-variant="ghost"
              data-size="xs"
              :disabled="paging || detail.sessions.offset === 0"
              @click="page('sessions', -1)"
            >
              Previous
            </Button><Button
              data-variant="ghost"
              data-size="xs"
              :disabled="
                paging || detail.sessions.offset + detail.sessions.limit >= detail.sessions.total
              "
              @click="page('sessions', 1)"
            >
              Next
            </Button>
          </div>
        </ConsoleSection>
        <ConsoleSection :level="3" title="Linked accounts" :count="detail.accountsTotal" class="p-4">
          <p v-if="detail.accountsTotal > detail.accounts.length" class="text-xs text-muted">
            Showing the first {{ detail.accounts.length }} of {{ detail.accountsTotal }} linked
            accounts.
          </p>
          <ConsoleEmpty v-if="!detail.accounts.length" variant="naked" size="sm" icon="i-lucide-link" title="No linked accounts" description="An account shows here when the user signs in with a provider." />
          <ul class="space-y-2">
            <li
              v-for="account in detail.accounts"
              :key="account.id"
              class="flex justify-between gap-3"
            >
              <span>{{ account.provider }}</span
              ><span class="truncate text-muted">{{ account.accountId }}</span>
            </li>
          </ul>
        </ConsoleSection>
        <ConsoleSection v-if="description.pages.includes('agents')" :level="3" title="Approved clients" :count="detail.agents.total" class="p-4">
          <ConsoleEmpty v-if="!detail.agents.total" variant="naked" size="sm" icon="i-lucide-bot" title="No approved clients" description="A client shows here after the user approves its access." />
          <ul class="space-y-3">
            <li
              v-for="client in detail.agents.items"
              :key="client.id"
              class="flex items-start justify-between gap-3"
            >
              <div>
                <p>{{ client.name }}</p>
                <p class="break-words text-xs text-muted">{{ client.scopes.join(", ") }}</p>
              </div>
              <Button
                data-variant="ghost"
                data-size="xs"
                :disabled="!description.actions.revokeConsent.enabled"
                @click="act('revokeConsent', client.id)"
              >
                Revoke
              </Button>
            </li>
          </ul>
          <p v-if="description.actions.revokeConsent.reason" class="text-xs text-muted">
            {{ description.actions.revokeConsent.reason }}
          </p>
          <div v-if="detail.agents.total > detail.agents.limit" class="flex justify-between">
            <Button
              data-variant="ghost"
              data-size="xs"
              :disabled="paging || detail.agents.offset === 0"
              @click="page('agents', -1)"
            >
              Previous
            </Button><Button
              data-variant="ghost"
              data-size="xs"
              :disabled="
                paging || detail.agents.offset + detail.agents.limit >= detail.agents.total
              "
              @click="page('agents', 1)"
            >
              Next
            </Button>
          </div>
        </ConsoleSection>
        <ConsoleSection v-if="description.pages.includes('organizations')" :level="3" title="Organizations" :count="detail.organizationsTotal" class="p-4">
          <p
            v-if="detail.organizationsTotal > detail.organizations.length"
            class="text-xs text-muted"
          >
            Showing the first {{ detail.organizations.length }} of
            {{ detail.organizationsTotal }} memberships.
          </p>
          <ConsoleEmpty v-if="!detail.organizations.length" variant="naked" size="sm" icon="i-lucide-building-2" title="No organizations" description="A membership shows here when the user joins an organization." />
          <ul class="space-y-2">
            <li
              v-for="org in detail.organizations"
              :key="org.id"
              class="flex justify-between gap-3"
            >
              <span>{{ org.name }}</span
              ><span class="text-muted">{{ org.role }}</span>
            </li>
          </ul>
        </ConsoleSection>
        <ConsoleAuthUserEvents
          v-if="description.events.enabled"
          :user-id="detail.user.id"
          :revision="revision"
        />
        <ConsoleSection :level="3" title="Actions" class="p-4">
          <div v-for="item in actions" :key="item.id">
            <Button
              data-variant="ghost"
              :data-color="item.id === 'remove' ? 'error' : 'neutral'"
              data-size="sm"
              :disabled="!description.actions[item.id].enabled"
              @click="act(item.id)"
            >
              {{ item.label }}
            </Button>
            <p v-if="description.actions[item.id].reason" class="px-2 text-xs text-muted">
              {{ description.actions[item.id].reason }}
            </p>
          </div>
        </ConsoleSection>
      </div>
      <ConsoleAuthAction
        :action="action"
        :first-admin-role="description.firstAdminRole"
        :id="actionId"
        :user-id="id"
        :field="field"
        :value="fieldValue"
        :name="detail?.user.email"
        :duration="description.impersonation?.duration"
        @close="action = undefined"
        @changed="changed"
      />
    </template>
  </ConsoleDialog>
</template>
