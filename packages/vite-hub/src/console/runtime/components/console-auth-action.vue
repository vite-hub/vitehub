<script setup lang="ts">
import type {
  AuthConsoleAction,
  AuthConsoleField,
  AuthConsoleMutation,
  AuthConsoleValue,
} from "@vite-hub/auth/console";
import { Button } from "@ui-sdk/vue/button";
import { computed, ref, watch } from "vue";
import { changeAuthConsole } from "../client/auth-management";
import { consoleClientErrorDiagnostics } from "../../../console-client-diagnostics";
import { consoleDurationWords } from "../client/format";
import { useConsoleToast } from "../client/toast";
import ConsoleField from "./console-field.vue";
import Icon from "./console-icon.vue";
import ConsoleDialog from "./console-dialog.vue";
import ConsoleInput from "./console-input.vue";
import ConsoleSelect from "./console-select.vue";
import ConsoleSwitch from "./console-switch.vue";
const props = defineProps<{
  action?: AuthConsoleAction;
  firstAdminRole?: string;
  userId?: string;
  id?: string;
  field?: AuthConsoleField;
  value?: AuthConsoleValue;
  name?: string;
  duration?: number;
}>();
const emit = defineEmits<{ close: []; changed: [action: AuthConsoleAction] }>();
const text = ref("");
const expires = ref("");
const checked = ref(false);
const unset = ref(false);
const error = ref("");
const pending = ref(false);
const destructive = computed(() =>
  ["remove", "ban", "revokeSession", "revokeSessions", "revokeConsent"].includes(
    props.action ?? "",
  ),
);
const copy = computed(() => {
  const user = props.name ?? "the user";
  const User = props.name ?? "The user";
  const field = props.field?.label ?? "field";
  switch (props.action) {
    case "ban":
      return { title: "Ban this user?", description: `${User} can no longer sign in, and every session ends.`, submit: "Ban user", pending: "Banning…" };
    case "unban":
      return { title: "Unban this user?", description: `${User} can sign in again.`, submit: "Unban user", pending: "Unbanning…" };
    case "remove":
      return { title: "Remove this user?", description: `${User} and their Auth data are deleted. This cannot be undone.`, submit: "Remove user", pending: "Removing…" };
    case "revokeSession":
      return { title: "Revoke this session?", description: `The session ends, and ${user} must sign in again on that device.`, submit: "Revoke session", pending: "Revoking…" };
    case "revokeSessions":
      return { title: "Revoke all sessions?", description: `Every session of ${user} ends, and they must sign in again.`, submit: "Revoke all sessions", pending: "Revoking…" };
    case "revokeConsent":
      return { title: "Revoke client access?", description: `The client can no longer act for ${user} until they approve it again.`, submit: "Revoke access", pending: "Revoking…" };
    case "setRole":
      if (props.firstAdminRole)
        return { title: "Appoint first admin?", description: `${User} will get the ${props.firstAdminRole} role. After this, role changes require app permission.`, submit: "Appoint first admin", pending: "Appointing…" };
      return { title: "Change role", description: `The role decides what ${user} can do in the app.`, submit: "Save", pending: "Saving…" };
    case "editField":
      return { title: `Edit ${field}`, description: `Change ${field} for ${user}.`, submit: "Save", pending: "Saving…" };
    case "impersonate":
      return { title: "Impersonate user", description: `Open the app as ${user} in a new tab.`, submit: "Impersonate", pending: "Opening the app…" };
    default:
      return { title: "Auth action", description: "", submit: "Continue", pending: "Working…" };
  }
});
const open = computed({
  get: () => Boolean(props.action),
  set: (value: boolean) => {
    if (!value && !pending.value) emit("close");
  },
});
watch(
  () => [props.action, props.field?.key, props.userId, props.id],
  () => {
    unset.value = false;
    error.value = "";
    expires.value = "";
    checked.value = props.value === true;
    text.value = Array.isArray(props.value)
      ? JSON.stringify(props.value)
      : props.value === null || props.value === undefined
        ? ""
        : String(props.value);
  },
);
const toast = useConsoleToast();
function doneTitle(action: AuthConsoleAction): string | undefined {
  switch (action) {
    case "ban":
      return "User banned";
    case "unban":
      return "User unbanned";
    case "remove":
      return "User removed";
    case "revokeSession":
      return "Session revoked";
    case "revokeSessions":
      return "Sessions revoked";
    case "revokeConsent":
      return "Client access revoked";
    case "setRole":
      return "Role changed";
    case "editField":
      return `${props.field?.label ?? "Field"} saved`;
    case "impersonate":
      return undefined;
  }
}
async function submit() {
  if (!props.action || pending.value) return;
  pending.value = true;
  error.value = "";
  try {
    let body: AuthConsoleMutation;
    switch (props.action) {
      case "ban":
        body = {
          action: "ban",
          userId: props.userId!,
          reason: text.value || undefined,
          expiresIn: expires.value ? Number(expires.value) * 86400 : undefined,
        };
        break;
      case "setRole":
        body = props.firstAdminRole
          ? { action: "setRole", userId: props.userId!, role: props.firstAdminRole, firstAdmin: true }
          : { action: "setRole", userId: props.userId!, role: text.value };
        break;
      case "editField": {
        let value: AuthConsoleValue = text.value;
        if (unset.value && !props.field?.required) value = null;
        else if (props.field?.type === "boolean") value = checked.value;
        else if (props.field?.type === "number") {
          if (!text.value.trim()) throw consoleClientErrorDiagnostics.VITE_HUB_CONSOLE_NUMBER_REQUIRED();
          value = Number(text.value);
        } else if (props.field?.type.endsWith("[]")) value = JSON.parse(text.value);
        body = { action: "editField", userId: props.userId!, field: props.field!.key, value };
        break;
      }
      case "revokeSession":
      case "revokeConsent":
        body = { action: props.action, id: props.id! };
        break;
      default:
        body = { action: props.action, userId: props.userId! };
    }
    await changeAuthConsole(body);
    const done = doneTitle(props.action);
    if (done) toast.show({ title: done });
    emit("changed", props.action);
    emit("close");
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : "The action failed.";
  } finally {
    pending.value = false;
  }
}
</script>
<template>
  <ConsoleDialog
    v-model:open="open"
    :title="copy.title"
    :description="copy.description"
    :role="destructive ? 'alertdialog' : 'dialog'"
    :dismissible="!pending"
    :close="!pending && !destructive"
  >
    <template #body>
      <form class="space-y-4" @submit.prevent="submit">
        <ul v-if="action === 'impersonate'" class="space-y-3 text-sm text-muted">
          <li class="flex gap-3">
            <Icon name="i-lucide-log-in" class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span class="text-pretty"
              >A new tab opens the app as {{ name ?? "this user" }}. This browser must be signed in to the app
              with the email of your Console account. Your own session comes back when you stop.</span
            >
          </li>
          <li class="flex gap-3">
            <Icon name="i-lucide-timer" class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span class="text-pretty"
              >The session ends after {{ consoleDurationWords(duration ?? 3600) }}. To stop sooner, select
              Stop impersonating on any user in the Console.</span
            >
          </li>
          <li class="flex gap-3">
            <Icon name="i-lucide-history" class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span class="text-pretty">Auth Activity records when you start and when you stop.</span>
          </li>
        </ul>
        <ConsoleField
          v-if="action === 'ban'"
          label="Reason"
        ><ConsoleInput
            v-model="text"
            class="w-full"
            maxlength="1000"
          /></ConsoleField>
        <ConsoleField
          v-if="action === 'ban'"
          label="Expires in days"
          help="Leave empty for no expiry."
        ><ConsoleInput
            v-model="expires"
            type="number"
            min="1"
          /></ConsoleField>
        <ConsoleField
          v-if="action === 'setRole' && !firstAdminRole"
          label="Role"
          required
        ><ConsoleInput
            v-model="text"
            required
            class="w-full"
          /></ConsoleField>
        <ConsoleField v-if="action === 'editField'" :label="field?.label" :required="field?.required">
          <ConsoleSwitch v-if="!field?.required" v-model="unset" label="Unset value" />
          <ConsoleSelect
            v-if="field?.values"
            v-model="text"
            :disabled="unset"
            :items="field.values"
            class="w-full"
          />
          <ConsoleSwitch
            v-else-if="field?.type === 'boolean'"
            v-model="checked"
            :disabled="unset"
            :label="field.label"
          />
          <ConsoleInput
            v-else
            v-model="text"
            :disabled="unset"
            :type="field?.type === 'number' ? 'number' : 'text'"
            :placeholder="field?.type === 'date' ? '2026-10-25T12:00:00Z' : undefined"
            :required="field?.required"
            class="w-full"
          />
        </ConsoleField>
        <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>
        <div class="flex justify-end gap-2">
          <Button
            data-variant="ghost"
            data-size="sm"
            :disabled="pending"
            @click="emit('close')"
          >
            Cancel
          </Button><Button
            data-variant="solid"
            :data-color="destructive ? 'error' : 'primary'"
            data-size="sm"
            type="submit"
            :disabled="pending"
          >
            {{ pending ? copy.pending : copy.submit }}
          </Button>
        </div>
      </form>
    </template>
  </ConsoleDialog>
</template>
