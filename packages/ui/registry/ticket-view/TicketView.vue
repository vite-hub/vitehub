<script setup lang="ts">
import "../core/vitehub.css";
import "./ticket-view.css";
import { Circle, CircleCheck, ExternalLink, GitPullRequest, Signal, Tag, User } from "@lucide/vue";
import { computed, useId } from "vue";
import { Avatar } from "../avatar/index.ts";
import { initials } from "../avatar-stack/initials.ts";
import { Skeleton } from "../skeleton/index.ts";
import type { TicketViewChecklistItem, TicketViewEmits, TicketViewProps, TicketViewPullRequest, TicketViewSlots } from "./types.ts";

defineOptions({ name: "TicketView" });

const props = withDefaults(defineProps<TicketViewProps>(), { stateLabel: "Ticket state" });
const emit = defineEmits<TicketViewEmits>();
defineSlots<TicketViewSlots>();

const pullStates: Record<TicketViewPullRequest["state"], string> = { open: "Open", closed: "Closed", merged: "Merged", unknown: "" };

const titleId = useId();
const states = computed(() => props.ticket?.states?.length ? props.ticket.states : props.ticket ? [props.ticket.state] : []);
const pullName = ({ ref }: TicketViewPullRequest) => ref?.number && `${ref.repo.owner}/${ref.repo.name} #${ref.displayNumber ?? ref.number}`;

function check(item: TicketViewChecklistItem, event: Event) {
  if (!(event.target instanceof HTMLInputElement)) return;
  const done = event.target.checked;
  event.target.checked = item.done;
  emit("check", { item, done });
}
</script>

<template>
  <section
    data-slot="ticket-view"
    :data-loading="loading ? '' : undefined"
    :aria-busy="loading ? 'true' : undefined"
    :aria-labelledby="ticket && !loading ? titleId : undefined"
  >
    <div v-if="ticket && !loading" data-slot="ticket-view-bar">
      <div v-if="canSetState" data-slot="ticket-view-states" role="group" :aria-label="stateLabel">
        <button
          v-for="state in states"
          :key="state.id"
          type="button"
          data-slot="ticket-view-state"
          :data-type="state.type"
          :aria-pressed="state.id === ticket.state.id ? 'true' : 'false'"
          :disabled="busy"
          @click="state.id !== ticket.state.id && emit('move', { state })"
        >{{ state.name }}</button>
      </div>
      <ol v-else data-slot="ticket-view-states" :aria-label="stateLabel">
        <li
          v-for="state in states"
          :key="state.id"
          data-slot="ticket-view-state"
          :data-type="state.type"
          :aria-current="state.id === ticket.state.id ? 'step' : undefined"
        >{{ state.name }}</li>
      </ol>
    </div>

    <div data-slot="ticket-view-body">
      <slot name="before" />

      <div v-if="loading" data-slot="ticket-view-skeleton">
        <Skeleton v-for="line in 4" :key="line" />
      </div>

      <template v-else-if="ticket">
        <header data-slot="ticket-view-head">
          <div data-slot="ticket-view-top">
            <span data-slot="ticket-view-source">{{ ticket.sourceName }}</span>
            <a
              v-if="ticket.url"
              data-slot="ticket-view-key"
              :href="ticket.url"
              target="_blank"
              rel="noopener"
              :aria-label="`Open ${ticket.ref.key} in ${ticket.sourceName}`"
            >{{ ticket.ref.key }}<ExternalLink aria-hidden="true" /></a>
            <span v-else data-slot="ticket-view-key">{{ ticket.ref.key }}</span>
          </div>
          <h2 :id="titleId" data-slot="ticket-view-title">{{ ticket.title }}</h2>
        </header>

        <div v-if="$slots.description" data-slot="ticket-view-description">
          <slot name="description" />
        </div>

        <dl v-if="ticket.assignees.length || ticket.priority || ticket.labels.length || ticket.pullRequests.length" data-slot="ticket-view-meta">
          <div v-if="ticket.assignees.length" data-slot="ticket-view-assignees">
            <dt><User aria-hidden="true" />{{ ticket.assignees.length === 1 ? "Assignee" : "Assignees" }}</dt>
            <dd>
              <ul>
                <li v-for="person in ticket.assignees" :key="person.id" data-slot="ticket-view-person">
                  <Avatar size="xs" :src="person.avatarUrl" :fallback="initials(person.name ?? person.login)" aria-hidden="true" />
                  <span data-slot="ticket-view-person-name">{{ person.name ?? person.login }}</span>
                </li>
              </ul>
            </dd>
          </div>
          <div v-if="ticket.priority" data-slot="ticket-view-priority" :data-level="ticket.priority.level">
            <dt><Signal aria-hidden="true" />Priority</dt>
            <dd>{{ ticket.priority.name }}</dd>
          </div>
          <div v-if="ticket.labels.length" data-slot="ticket-view-labels">
            <dt><Tag aria-hidden="true" />Labels</dt>
            <dd>
              <ul>
                <li
                  v-for="label in ticket.labels"
                  :key="label.name"
                  data-slot="ticket-view-label"
                  :title="label.description"
                  :style="label.colour ? { '--vh-label-color': `#${label.colour}` } : undefined"
                >{{ label.name }}</li>
              </ul>
            </dd>
          </div>
          <div v-if="ticket.pullRequests.length" data-slot="ticket-view-pull-requests">
            <dt><GitPullRequest aria-hidden="true" />{{ ticket.pullRequests.length === 1 ? "Pull request" : "Pull requests" }}</dt>
            <dd>
              <ul>
                <li v-for="(pullRequest, index) in ticket.pullRequests" :key="index" data-slot="ticket-view-pull-request" :data-pull="pullRequest.state">
                  <component
                    :is="pullRequest.url ? 'a' : 'button'"
                    data-slot="ticket-view-pull-request-link"
                    :href="pullRequest.url"
                    :type="pullRequest.url ? undefined : 'button'"
                    @click="emit('open', { pullRequest, event: $event })"
                  >
                    <span v-if="pullName(pullRequest)" data-slot="ticket-view-pull-request-name">{{ pullName(pullRequest) }}</span>
                    <span data-slot="ticket-view-pull-request-title">{{ pullRequest.title }}</span>
                  </component>
                  <span v-if="pullStates[pullRequest.state]" data-slot="ticket-view-pull-request-state">{{ pullStates[pullRequest.state] }}</span>
                </li>
              </ul>
            </dd>
          </div>
        </dl>

        <ul v-if="ticket.checklist.length" data-slot="ticket-view-checklist">
          <li v-for="item in ticket.checklist" :key="item.id" data-slot="ticket-view-checklist-item" :data-done="item.done ? '' : undefined">
            <label v-if="canCheck">
              <input type="checkbox" :checked="item.done" :disabled="busy" @change="check(item, $event)">
              <span>{{ item.text }}</span>
            </label>
            <template v-else>
              <component :is="item.done ? CircleCheck : Circle" role="img" :aria-label="item.done ? 'Done' : 'Not done'" />
              <span>{{ item.text }}</span>
            </template>
          </li>
        </ul>
      </template>

      <slot />
    </div>
  </section>
</template>
