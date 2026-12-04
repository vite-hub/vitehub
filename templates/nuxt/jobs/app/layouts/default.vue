<script setup lang="ts">
const route = useRoute()
const { loggedIn, signOut } = useUserSession()
const links = [
  { to: "/", label: "Repositories" },
  { to: "/setup", label: "Setup" },
]
</script>

<template>
  <div class="flex min-h-dvh flex-col">
    <header class="border-b">
      <nav class="mx-auto flex h-12 w-full max-w-3xl items-center gap-1 px-4" aria-label="Main">
        <NuxtLink to="/" class="me-3 rounded-md font-semibold focus-visible:outline-2">
          Jobs
        </NuxtLink>
        <NuxtLink
          v-for="link in links"
          :key="link.to"
          :to="link.to"
          :aria-current="route.path === link.to ? 'page' : undefined"
          class="rounded-md px-2 py-1 text-sm text-muted-foreground transition-colors hover:text-foreground aria-[current=page]:text-foreground aria-[current=page]:font-medium"
        >
          {{ link.label }}
        </NuxtLink>
        <div class="ms-auto flex items-center gap-1">
          <button v-if="loggedIn" type="button" class="cursor-pointer rounded-md px-2 py-1 text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2" @click="signOut({ redirectTo: '/login' })">
            Sign out
          </button>
          <ThemeMenu />
        </div>
      </nav>
    </header>
    <main class="mx-auto flex w-full max-w-3xl flex-1 flex-col px-4 pt-6 pb-16">
      <slot />
    </main>
  </div>
</template>
