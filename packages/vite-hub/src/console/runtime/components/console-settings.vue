<script setup lang="ts">
withDefaults(defineProps<{
  sections?: readonly { id: string, label: string, href: string }[];
  current?: string;
  label?: string;
}>(), { sections: () => [] });

const emit = defineEmits<{ select: [id: string] }>();

function follow(event: MouseEvent, id: string): void {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
  event.preventDefault();
  emit("select", id);
}
</script>

<template>
  <div class="vitehub-settings" :data-menu="sections.length > 1 ? '' : undefined">
    <nav v-if="sections.length > 1" class="vitehub-settings__menu" :aria-label="label">
      <a
        v-for="section in sections"
        :key="section.id"
        :href="section.href"
        class="vitehub-settings__menu-item"
        :aria-current="section.id === current ? 'page' : undefined"
        @click="follow($event, section.id)"
      >{{ section.label }}</a>
    </nav>
    <div class="vitehub-settings__cards">
      <slot />
    </div>
  </div>
</template>

<style>
.vitehub-settings {
  display: grid;
  gap: 2.5rem;
  grid-template-columns: 12.5rem minmax(0, 47.5rem);
  margin-inline: auto;
  max-width: 62.5rem;
}

.vitehub-settings__menu {
  align-self: start;
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
  position: sticky;
  top: 0;
}

.vitehub-settings__menu-item {
  align-items: center;
  border-radius: 0.375rem;
  color: var(--muted-foreground);
  display: inline-flex;
  font-size: 0.875rem;
  min-height: 2.5rem;
  padding: 0.375rem 0.625rem;
  transition-duration: 150ms;
  transition-property: color, background-color;
}

.vitehub-settings__menu-item:hover {
  background: var(--muted);
  color: var(--foreground);
}

.vitehub-settings__menu-item[aria-current="page"] {
  background: var(--ui-bg-accented);
  color: var(--foreground);
}

.vitehub-settings__cards {
  display: grid;
  gap: 1.25rem;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
}

/* A page with a menu puts its cards in the second column. Without a menu the cards are the only column. */
.vitehub-settings[data-menu] .vitehub-settings__cards {
  grid-column: 2;
}

.vitehub-settings:not([data-menu]) {
  grid-template-columns: minmax(0, 47.5rem);
  justify-content: center;
}

@media (max-width: 56rem) {
  .vitehub-settings {
    gap: 1.25rem;
    grid-template-columns: minmax(0, 1fr);
  }

  .vitehub-settings__menu {
    flex-flow: row wrap;
    position: static;
  }

  .vitehub-settings[data-menu] .vitehub-settings__cards {
    grid-column: 1;
  }
}
</style>
