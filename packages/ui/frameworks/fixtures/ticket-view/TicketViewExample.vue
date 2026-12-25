<script setup lang="ts">
import { ref } from "vue";
import { TicketView } from "../../../registry/ticket-view/index.ts";
import type { TicketViewChecklistItem, TicketViewPullRequest, TicketViewState } from "../../../registry/ticket-view/types.ts";
import { bare, flip, full, hostile, move, single } from "./data.ts";

const log = ref<string[]>([]);
const note = (name: string, payload: unknown) => log.value.push(`${name} ${JSON.stringify(payload)}`);
const open = (name: string, { pullRequest, event }: { pullRequest: TicketViewPullRequest; event: MouseEvent }) => {
  event.preventDefault();
  note(name, { title: pullRequest.title, type: event.type });
};

const live = ref(full);
const moved = (state: TicketViewState) => {
  note("live move", state.id);
  live.value = move(live.value, state);
};
const checked = (change: { item: TicketViewChecklistItem; done: boolean }) => {
  note("live check", { id: change.item.id, done: change.done });
  live.value = flip(live.value, change.item, change.done);
};
</script>

<template>
  <div data-slot="example-ticket-view" style="max-width: 44rem">
    <div data-slot="example-full">
      <TicketView
        :ticket="full"
        can-set-state
        can-check
        class="example-class"
        @move="note('full move', { id: $event.state.id })"
        @check="note('full check', { id: $event.item.id, done: $event.done })"
        @open="open('full open', $event)"
      >
        <template #before><p data-slot="example-before">Before</p></template>
        <template #description><p data-slot="example-description">Rendered by the app</p></template>
        <p data-slot="example-default">After</p>
      </TicketView>
    </div>
    <div data-slot="example-readonly"><TicketView :ticket="full" state-label="Where it stands" /></div>
    <div data-slot="example-single"><TicketView :ticket="single" /></div>
    <div data-slot="example-bare"><TicketView :ticket="bare" /></div>
    <div data-slot="example-empty"><TicketView><p data-slot="example-default">Nothing selected</p></TicketView></div>
    <div data-slot="example-loading"><TicketView :ticket="full" loading can-set-state can-check /></div>
    <div data-slot="example-busy"><TicketView :ticket="full" can-set-state can-check busy /></div>
    <div data-slot="example-hostile"><TicketView :ticket="hostile" @open="open('hostile open', $event)" /></div>
    <div data-slot="example-live"><TicketView :ticket="live" can-set-state can-check @move="moved($event.state)" @check="checked" /></div>
    <output data-slot="example-log">{{ log.join(" | ") }}</output>
  </div>
</template>
