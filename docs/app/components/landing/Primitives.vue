<script setup lang="ts">
import { useIntersectionObserver } from "@vueuse/core";
import { landingPrimitiveGroups, landingPrimitives } from "./content";

type PrimitiveId = (typeof landingPrimitives)[number]["id"];

const bands = landingPrimitiveGroups.map((group, bandIndex) => {
  const tiles = group.ids.map((id) => landingPrimitives.find((primitive) => primitive.id === id)!);
  const count = tiles.length;
  return {
    id: `band-${bandIndex}`,
    label: group.label,
    tiles,
    rows: { six: Math.ceil(count / 6), three: Math.ceil(count / 3) },
    empty: Array.from({ length: 6 - count }, (_, index) => ({
      three: index < (3 - (count % 3)) % 3,
      two: index < count % 2,
    })),
  };
});
const order = new Map<PrimitiveId, number>(landingPrimitives.map((primitive, index) => [primitive.id, index]));

const fields = useTemplateRef<HTMLElement[]>("fields");
const visible = reactive(new Set<string>());
const activeId = ref<PrimitiveId | null>(null);
let entranceStart = 0;

useIntersectionObserver(() => fields.value ?? [], (entries) => {
  for (const entry of entries) {
    const id = entry.target.getAttribute("data-primitive")!;
    if (entry.isIntersecting) {
      entranceStart ||= entry.time;
      visible.add(id);
    } else {
      visible.delete(id);
    }
  }
});
</script>

<template>
  <section id="primitives" class="border-b border-default bg-default" aria-labelledby="primitives-title">
    <div class="mx-auto max-w-[78rem] px-4 pt-8 pb-16 sm:px-8 lg:pb-20">
      <h2 id="primitives-title" class="mb-3 font-mono text-xs/5 text-muted">Primitives</h2>
      <div class="primitive-grid" data-motion-select @pointerleave="activeId = null">
        <div v-for="band in bands" :key="band.id" class="contents" role="group" :aria-labelledby="band.id">
          <h3
            :id="band.id"
            class="band-label font-mono text-xs/5 font-normal text-muted"
            :style="{ '--rows-six': band.rows.six, '--rows-three': band.rows.three }"
          >
            {{ band.label }}
          </h3>
          <NuxtLink
            v-for="(primitive, index) in band.tiles"
            :key="primitive.id"
            :to="primitive.to"
            data-focus-inset
            class="primitive-tile"
            :class="{ 'row-start-six': index % 6 === 0, 'row-start-three': index % 3 === 0, 'row-start-two': index % 2 === 0 }"
            :data-state="activeId === primitive.id ? 'active' : undefined"
            @pointerenter="activeId = primitive.id"
          >
            <div v-if="activeId === primitive.id" data-motion-indicator class="primitive-focus" aria-hidden="true" />
            <div ref="fields" class="primitive-lines pointer-events-none absolute inset-0" :data-primitive="primitive.id" aria-hidden="true" data-motion="none">
              <LandingPrimitiveLines
                v-if="visible.has(primitive.id)"
                :icon="primitive.icon"
                :active="activeId === primitive.id"
                :start="entranceStart + 240 + (order.get(primitive.id) ?? 0) * 35"
              />
            </div>
            <span class="relative text-sm font-medium text-highlighted text-balance">{{ primitive.name }}</span>
            <span class="relative text-xs/[1.45] text-muted text-balance">{{ primitive.text }}</span>
          </NuxtLink>
          <span
            v-for="(cell, index) in band.empty"
            :key="`empty-${index}`"
            class="primitive-tile is-empty"
            :class="{ 'on-three': cell.three, 'on-two': cell.two }"
            aria-hidden="true"
          />
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
/* One hairline grid for every band. The band label takes the first column and spans the band's rows. Tiles draw their
   right and bottom lines; the first tile of each row also draws its left line. */
.primitive-grid {
  display: grid;
  grid-template-columns: 9rem repeat(6, minmax(0, 1fr));
  border-top: 1px solid var(--ui-border);
}

.band-label {
  grid-column: 1;
  grid-row: span var(--rows-six);
  padding: 0.875rem 1rem 0.875rem 0;
  border-bottom: 1px solid var(--ui-border);
}

.primitive-tile {
  position: relative;
  display: flex;
  min-width: 0;
  min-height: 9.5rem;
  flex-direction: column;
  justify-content: flex-end;
  gap: 0.125rem;
  padding: 0.875rem 1rem;
  border-right: 1px solid var(--ui-border);
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-bg);
}

.primitive-tile.row-start-six {
  grid-column: 2;
  border-left: 1px solid var(--ui-border);
}

.primitive-focus {
  position: absolute;
  z-index: 1;
  inset: -1px;
  border: 1px solid var(--ui-text-highlighted);
  pointer-events: none;
}

/* The line field takes the tile color, so hover and focus change it the same way as text. */
.primitive-lines {
  color: var(--ui-text-muted);
  opacity: 0.65;
  transition: opacity 200ms ease, color 200ms ease;
}

.primitive-tile:focus-visible .primitive-lines {
  color: var(--ui-text-highlighted);
  opacity: 1;
}

@media (hover: hover) and (pointer: fine) {
  .primitive-tile:hover .primitive-lines {
    color: var(--ui-text-highlighted);
    opacity: 1;
  }
}

@media (max-width: 73.6875rem) {
  .primitive-grid {
    grid-template-columns: 9rem repeat(3, minmax(0, 1fr));
  }

  .band-label {
    grid-row: span var(--rows-three);
  }

  .primitive-tile.row-start-six {
    grid-column: auto;
    border-left: 0;
  }

  .primitive-tile.row-start-three {
    grid-column: 2;
    border-left: 1px solid var(--ui-border);
  }

  .primitive-tile.is-empty:not(.on-three) {
    display: none;
  }
}

/* On phones the band label takes its own row and the tiles show names only. */
@media (max-width: 39.9375rem) {
  .primitive-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .band-label {
    grid-column: 1 / -1;
    grid-row: auto;
    padding: 1.25rem 0 0.5rem;
  }

  .primitive-tile,
  .primitive-tile.row-start-six,
  .primitive-tile.row-start-three {
    grid-column: auto;
    min-height: 6.5rem;
    padding: 0.75rem;
    border-left: 0;
  }

  .primitive-tile.row-start-two {
    border-left: 1px solid var(--ui-border);
  }

  .primitive-tile.is-empty.on-two {
    display: flex;
  }

  .primitive-tile.is-empty:not(.on-two) {
    display: none;
  }

  .primitive-lines {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .primitive-lines {
    transition: none;
  }
}
</style>
