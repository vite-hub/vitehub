<script setup lang="ts">
import { LogOutIcon, MessageSquarePlusIcon, SettingsIcon, Trash2Icon } from "@lucide/vue"
import { NuxtLink } from "#components"
import { Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupLabel, SidebarHeader, SidebarInset, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar"
import { toast } from "@/components/ui/toast"

const route = useRoute()
const { signOut } = useUserSession()
const { data: chats, error } = await useFetch("/api/chats", { key: "chats", default: () => [] })
const signedInWithoutOwnerRole = error.value?.statusCode === 403
if (signedInWithoutOwnerRole) await navigateTo("/claim")

async function deleteChat(id: string) {
  try {
    await $fetch(`/api/chats/${id}`, { method: "DELETE" })
  }
  catch {
    toast.error("The chat was not deleted. Try again.")
    return
  }
  await refreshNuxtData("chats")
  if (route.params.id === id) await navigateTo("/")
}
</script>

<template>
  <SidebarProvider v-slot="{ closeMobile }">
    <Sidebar collapsible="offcanvas" label="Chats">
      <SidebarHeader>
        <div class="flex h-8 items-center gap-2 px-2 font-semibold">
          Agent
        </div>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton :as="NuxtLink" to="/" :is-active="route.path === '/'" @click="closeMobile">
              <MessageSquarePlusIcon aria-hidden="true" />
              <span>New chat</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Chats</SidebarGroupLabel>
          <p v-if="chats.length === 0" class="m-0 px-2 py-1 text-sm text-muted-foreground">
            Your chats show up here.
          </p>
          <SidebarMenu v-else>
            <SidebarMenuItem v-for="chat in chats" :key="chat.id">
              <SidebarMenuButton :as="NuxtLink" :to="`/chat/${chat.id}`" :is-active="route.params.id === chat.id" class="pe-8" @click="closeMobile">
                <span>{{ chat.title }}</span>
              </SidebarMenuButton>
              <button
                type="button"
                :aria-label="`Delete ${chat.title}`"
                class="absolute end-1 top-1 inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity group-hover/menu-item:opacity-100 group-has-data-active/menu-item:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100 pointer-coarse:opacity-100 [&_svg]:size-3.5"
                @click="deleteChat(chat.id)"
              >
                <Trash2Icon aria-hidden="true" />
              </button>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter>
        <div class="flex items-center gap-1">
          <SidebarMenu class="min-w-0 flex-1">
            <SidebarMenuItem>
              <SidebarMenuButton :as="NuxtLink" to="/setup" :is-active="route.path === '/setup'" @click="closeMobile">
                <SettingsIcon aria-hidden="true" />
                <span>Setup</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton @click="signOut({ redirectTo: '/login' })">
                <LogOutIcon aria-hidden="true" />
                <span>Sign out</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
          <ThemeMenu />
        </div>
      </SidebarFooter>
    </Sidebar>

    <SidebarInset class="h-svh">
      <header class="flex h-12 shrink-0 items-center gap-2 px-3">
        <SidebarTrigger />
      </header>
      <slot />
    </SidebarInset>
  </SidebarProvider>
</template>
