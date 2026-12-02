<script setup lang="ts">
import { computed, ref } from "vue";
import { renderSimulatorPage, type SimulatorPlatform } from "vite-hub/channels/simulator";

const platforms = [
  { label: "Slack", value: "slack" },
  { label: "Discord", value: "discord" },
  { label: "Teams", value: "teams" },
  { label: "Telegram", value: "telegram" },
] satisfies { label: string; value: SimulatorPlatform }[];

const platform = ref<SimulatorPlatform>("slack");
const colorMode = useColorMode();

const page = computed(() =>
  renderSimulatorPage({
    agent: "Support Bot",
    messages: [
      { at: "2026-03-02T09:15:00.000Z", role: "user", text: "My March invoice shows the old address." },
      {
        at: "2026-03-02T09:15:20.000Z",
        role: "assistant",
        text: "I changed the address on invoice `INV-2041` and sent the **new invoice** to your inbox.",
      },
      { at: "2026-03-02T09:16:05.000Z", role: "user", text: "Thanks! Will April use the new address too?" },
      { at: "2026-03-02T09:16:12.000Z", role: "assistant", text: "Yes. All new invoices use the new address." },
    ],
    platform: platform.value,
    theme: colorMode.value === "dark" ? "dark" : "light",
  }),
);
</script>

<template>
  <div class="flex h-full flex-col">
    <UTabs
      v-model="platform"
      :items="platforms"
      :content="false"
      variant="link"
      size="sm"
      class="shrink-0 px-3"
      aria-label="Chat app"
    />
    <ClientOnly>
      <iframe
        :srcdoc="page"
        sandbox="allow-scripts"
        title="Simulated chat page"
        class="min-h-0 w-full flex-1 border-0"
      />
    </ClientOnly>
  </div>
</template>
