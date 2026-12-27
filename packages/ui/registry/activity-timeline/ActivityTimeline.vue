<script setup lang="ts">
import "../core/vitehub.css";
import "./activity-timeline.css";
import { Activity, CircleCheck, GitPullRequest, MessageSquare, Ticket } from "@lucide/vue";
import { computed, onMounted, ref } from "vue";
import { Empty } from "../empty/index.ts";
import { RelativeTime } from "../relative-time/index.ts";
import { Skeleton } from "../skeleton/index.ts";
import { groupActivityByDay, mergeActivity } from "./merge.ts";
import type { ActivityTimelineEmits, ActivityTimelineEvent, ActivityTimelineProps, ActivityTimelineSlots } from "./types.ts";

defineOptions({ name: "ActivityTimeline" });

const props = withDefaults(defineProps<ActivityTimelineProps>(), {
  order: "oldest",
  locale: "en",
  label: "Activity",
  emptyLabel: "No activity yet",
});
const emit = defineEmits<ActivityTimelineEmits>();
defineSlots<ActivityTimelineSlots>();

const icons: Record<string, typeof Activity> = { pull_request: GitPullRequest, ticket: Ticket, comment: MessageSquare, check: CircleCheck };

const markOf = (source: string) => (Object.hasOwn(icons, source) ? icons[source]! : Activity);
const tag = (event: ActivityTimelineEvent) => event.url ? "a" : event.selectable ? "button" : "span";

const mounted = ref(false);
onMounted(() => {
  mounted.value = true;
});
const zone = computed(() => props.timeZone ?? (mounted.value ? undefined : "UTC"));
const days = computed(() => groupActivityByDay(mergeActivity([props.events], props.order), zone.value));
const dayLabel = computed(() => new Intl.DateTimeFormat(props.locale, { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }));
</script>

<template>
  <section data-slot="activity-timeline" :data-order="order" :aria-label="label" :aria-busy="loading ? 'true' : undefined">
    <div v-if="loading" data-slot="activity-timeline-skeleton">
      <Skeleton v-for="line in 4" :key="line" />
    </div>
    <div v-else-if="!events.length" data-slot="activity-timeline-empty">
      <slot name="empty"><Empty size="sm" :title="emptyLabel" /></slot>
    </div>
    <template v-else>
      <div v-for="group in days" :key="group.day" data-slot="activity-timeline-day">
        <h3 data-slot="activity-timeline-date"><time :datetime="group.day">{{ dayLabel.format(new Date(group.day)) }}</time></h3>
        <ol>
          <li v-for="event in group.events" :key="event.id" data-slot="activity-timeline-event" :data-source="event.source" :data-kind="event.kind">
            <span data-slot="activity-timeline-icon" aria-hidden="true">
              <slot name="icon" :event="event"><component :is="markOf(event.source)" /></slot>
            </span>
            <component
              :is="tag(event)"
              data-slot="activity-timeline-text"
              :href="event.url"
              :type="tag(event) === 'button' ? 'button' : undefined"
              @click="tag(event) !== 'span' && emit('select', { item: event, event: $event })"
            >
              <span v-if="event.actor" data-slot="activity-timeline-actor">{{ event.actor.name ?? event.actor.login }}</span>
              <span data-slot="activity-timeline-summary">{{ event.summary }}</span>
              <RelativeTime :at="event.at" :locale="locale" data-slot="activity-timeline-time" />
            </component>
          </li>
        </ol>
      </div>
    </template>
  </section>
</template>
