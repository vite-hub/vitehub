<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { ref } from "vue";
import ConsoleConfirm from "./console-confirm.vue";

defineProps<{ enabled: boolean; url: string }>();
const emit = defineEmits<{ change: [enabled: boolean] }>();
const confirming = ref(false);

function change(enabled: boolean) {
  confirming.value = false;
  emit("change", enabled);
  if (!enabled) window.location.reload();
}
</script>

<template>
  <Button data-variant="outline" data-size="sm" @click="enabled ? change(false) : confirming = true">
    {{ enabled ? "Disable project code" : "Enable project code" }}
  </Button>
  <ConsoleConfirm v-model:open="confirming" title="Trust this project?" confirm-label="Trust project" @confirm="change(true)">
    <p>Console apps and viewers from <strong class="break-all">{{ url }}</strong> can run JavaScript in your signed-in Console and access your other projects.</p>
    <p>Only trust this project if you trust everyone who can deploy it. This includes future apps, viewers and updates. You can disable them in this browser.</p>
  </ConsoleConfirm>
</template>
