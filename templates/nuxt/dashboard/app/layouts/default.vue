<script setup lang="ts">
import { buttonVariants } from "@/components/ui/button"

const { loggedIn } = useUserSession()
</script>

<template>
  <div class="flex min-h-dvh flex-col">
    <header class="sticky top-0 z-20 border-b bg-background/80 backdrop-blur-md">
      <nav class="mx-auto flex h-14 max-w-5xl items-center gap-1 px-4">
        <NuxtLink to="/" class="me-auto flex items-center gap-2 rounded-md text-sm font-semibold">
          <AppLogo />
          <span>Feedback</span>
        </NuxtLink>
        <NuxtLink to="/blog" :class="buttonVariants({ variant: 'ghost', size: 'sm' })">{{ t`Blog` }}</NuxtLink>
        <NuxtLink to="/help" :class="buttonVariants({ variant: 'ghost', size: 'sm' })" class="max-sm:hidden">{{ t`Help` }}</NuxtLink>
        <LocaleMenu />
        <ThemeMenu />
        <NuxtLink :to="loggedIn ? '/dashboard' : '/login'" :class="buttonVariants({ size: 'sm' })" class="ms-1">
          {{ loggedIn ? t`Dashboard` : t`Sign in` }}
        </NuxtLink>
      </nav>
    </header>
    <main class="flex-1">
      <slot />
    </main>
    <footer class="border-t">
      <div class="mx-auto flex max-w-5xl flex-wrap items-center gap-x-4 gap-y-1 px-4 py-6 text-sm text-muted-foreground">
        <span class="me-auto">{{ t`A feedback hub built with ViteHub.` }}</span>
        <NuxtLink to="/blog" class="hover:text-foreground">{{ t`Blog` }}</NuxtLink>
        <NuxtLink to="/help" class="hover:text-foreground">{{ t`Help` }}</NuxtLink>
        <NuxtLink to="/#feedback" class="hover:text-foreground">{{ t`Send feedback` }}</NuxtLink>
      </div>
    </footer>
  </div>
</template>
