<script setup lang="ts">
import { BookOpenIcon, InboxIcon, KeyRoundIcon, LogOutIcon, NotebookPenIcon, SearchIcon, SettingsIcon, SparklesIcon, UsersIcon } from "@lucide/vue"
import { NuxtLink } from "#components"
import { t } from "vite-hub/i18n"
import type { AppShellGroup } from "@/components/AppShell.vue"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { buttonVariants } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"

const route = useRoute()
const { user, signOut } = useUserSession()
const palette = useState("palette-open", () => false)
const assistant = useState("assistant-open", () => false)

const groups = computed<AppShellGroup[]>(() => [
  {
    items: [
      { title: t`Inbox`, href: "/dashboard", icon: InboxIcon },
      { title: t`Customers`, href: "/dashboard/customers", icon: UsersIcon },
      { title: t`Posts`, href: "/dashboard/posts", icon: NotebookPenIcon },
    ],
  },
  {
    label: t`Workspace`,
    items: [
      { title: t`Settings`, href: "/dashboard/settings", icon: SettingsIcon },
      { title: t`Setup`, href: "/dashboard/setup", icon: KeyRoundIcon },
      { title: t`Help`, href: "/help", icon: BookOpenIcon },
    ],
  },
])
const heading = computed(() => groups.value.flatMap(group => group.items).find(item => item.href === route.path)?.title ?? t`Posts`)

function toggle(event: KeyboardEvent) {
  if (event.key !== "k" || !(event.metaKey || event.ctrlKey)) return
  event.preventDefault()
  palette.value = !palette.value
}
onMounted(() => window.addEventListener("keydown", toggle))
onBeforeUnmount(() => window.removeEventListener("keydown", toggle))

async function leave() {
  await signOut()
  await navigateTo("/")
}
</script>

<template>
  <AppShell title="Feedback" :heading="heading" :groups="groups" :current="route.path" :link="NuxtLink">
    <template #logo>
      <AppLogo />
    </template>
    <template #actions>
      <button type="button" :class="buttonVariants({ variant: 'outline', size: 'sm' })" class="text-muted-foreground max-sm:hidden" @click="palette = true">
        <SearchIcon aria-hidden="true" />
        {{ t`Search` }}
        <kbd class="ms-2 font-mono text-xs">Ctrl K</kbd>
      </button>
      <button type="button" :class="buttonVariants({ variant: 'ghost', size: 'icon-sm' })" class="sm:hidden" :aria-label="t`Search`" @click="palette = true">
        <SearchIcon aria-hidden="true" />
      </button>
      <button type="button" :class="buttonVariants({ variant: 'ghost', size: 'sm' })" :aria-pressed="assistant" @click="assistant = !assistant">
        <SparklesIcon aria-hidden="true" />
        <span class="max-sm:sr-only">{{ t`Assistant` }}</span>
      </button>
      <ThemeMenu />
    </template>
    <template #footer>
      <DropdownMenu>
        <DropdownMenuTrigger class="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md p-1.5 text-start text-sm hover:bg-sidebar-accent">
          <Avatar class="size-7">
            <AvatarImage v-if="user?.image" :src="user.image" alt="" />
            <AvatarFallback>{{ user?.name?.slice(0, 1).toUpperCase() }}</AvatarFallback>
          </Avatar>
          <span class="min-w-0 flex-1 truncate group-data-[collapsible=icon]:hidden">{{ user?.name }}</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" class="w-56">
          <DropdownMenuLabel class="truncate">{{ user?.email }}</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem @click="navigateTo('/dashboard/settings')">
            <SettingsIcon aria-hidden="true" />
            {{ t`Settings` }}
          </DropdownMenuItem>
          <DropdownMenuItem @click="leave">
            <LogOutIcon aria-hidden="true" />
            {{ t`Sign out` }}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </template>
    <slot />
    <CommandPalette />
    <AssistantPanel v-model:open="assistant" />
  </AppShell>
</template>
