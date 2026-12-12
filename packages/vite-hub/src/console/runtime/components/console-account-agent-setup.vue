<script setup lang="ts">
import { useConsoleProjects } from "../client/project-session";
import ConsoleCopyPrompt from "./console-copy-prompt.vue";
import ConsoleSettingsValue from "./console-settings-value.vue";

const { account, pageOrigin } = useConsoleProjects();
const mcpUrl = `${pageOrigin}/mcp/account`;
const prompt = `Add ${mcpUrl} as an HTTP MCP server named vitehub. Ask me to sign in with OAuth, then call whoami to check my account and team.`;
</script>

<template>
  <div class="grid gap-4">
    <ConsoleCopyPrompt v-if="account" :prompt />
    <div class="grid gap-1.5">
      <p class="text-sm text-pretty text-muted">{{ account ? "Or add this URL as an HTTP server in your agent’s MCP settings." : "Add this URL to your agent’s MCP settings, then sign in when prompted." }}</p>
      <ConsoleSettingsValue label="MCP server URL" :value="mcpUrl" mono wrap copy />
    </div>
  </div>
</template>
