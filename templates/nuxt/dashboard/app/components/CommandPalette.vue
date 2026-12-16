<script setup lang="ts">
import { BookOpenIcon, InboxIcon, KeyRoundIcon, MoonIcon, NotebookPenIcon, PenLineIcon, SettingsIcon, SparklesIcon, SunIcon, UsersIcon } from "@lucide/vue"
import { useShortcut } from "@ui-sdk/vue/shortcuts"
import { t } from "vite-hub/i18n"
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandItemText, CommandList } from "@/components/ui/command"

const open = useState("palette-open", () => false)
const assistant = useState("assistant-open", () => false)
const theme = useTheme()
const list = useTemplateRef("list")

useShortcut("mod+k", () => { open.value = true })
useShortcut(() => list.value ? "mod+k" : null, () => { open.value = false }, () => ({ layer: list.value?.$el }))

const pages = computed(() => [
  { value: "/dashboard", title: t`Inbox`, icon: InboxIcon, keywords: ["feedback", "messages"] },
  { value: "/dashboard/customers", title: t`Customers`, icon: UsersIcon, keywords: ["people", "companies"] },
  { value: "/dashboard/posts", title: t`Posts`, icon: NotebookPenIcon, keywords: ["blog", "cms"] },
  { value: "/dashboard/settings", title: t`Settings`, icon: SettingsIcon, keywords: ["avatar", "language", "theme"] },
  { value: "/dashboard/setup", title: t`Setup`, icon: KeyRoundIcon, keywords: ["env", "keys"] },
  { value: "/help", title: t`Help`, icon: BookOpenIcon, keywords: ["docs"] },
])

async function run(value: string) {
  if (value === "assistant") assistant.value = true
  else if (value === "theme") theme.value = theme.value === "dark" ? "light" : "dark"
  else if (value === "new-post") await navigateTo("/dashboard/posts/new")
  else await navigateTo(value)
}
</script>

<template>
  <CommandDialog v-model:open="open" :title="t`Command palette`" :description="t`Go to a page or run an action.`" @action="run">
    <CommandInput :placeholder="t`Type a command or search`" />
    <CommandList ref="list">
      <CommandEmpty>{{ t`No results.` }}</CommandEmpty>
      <CommandGroup :heading="t`Pages`">
        <CommandItem v-for="page in pages" :key="page.value" :value="page.value" :keywords="page.keywords">
          <component :is="page.icon" aria-hidden="true" />
          <CommandItemText>{{ page.title }}</CommandItemText>
        </CommandItem>
      </CommandGroup>
      <CommandGroup :heading="t`Actions`">
        <CommandItem value="assistant" :keywords="['ask', 'ai', 'agent']">
          <SparklesIcon aria-hidden="true" />
          <CommandItemText>{{ t`Ask the assistant` }}</CommandItemText>
        </CommandItem>
        <CommandItem value="new-post" :keywords="['write', 'blog']">
          <PenLineIcon aria-hidden="true" />
          <CommandItemText>{{ t`Write a post` }}</CommandItemText>
        </CommandItem>
        <CommandItem value="theme" :keywords="['dark', 'light', 'mode']">
          <MoonIcon v-if="theme !== 'dark'" aria-hidden="true" />
          <SunIcon v-else aria-hidden="true" />
          <CommandItemText>{{ theme === "dark" ? t`Use light theme` : t`Use dark theme` }}</CommandItemText>
        </CommandItem>
      </CommandGroup>
    </CommandList>
  </CommandDialog>
</template>
