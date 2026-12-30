<script setup lang="ts">
import { TicketView } from "@vite-hub/ui";
import type { TicketViewTicket } from "@vite-hub/ui";
import { ref } from "vue";

const states: TicketViewTicket["states"] = [
  { id: "todo", name: "Todo", type: "unstarted" },
  { id: "progress", name: "In progress", type: "started" },
  { id: "review", name: "In review", type: "started" },
  { id: "done", name: "Done", type: "completed" },
];

const ticket = ref<TicketViewTicket>({
  ref: { source: "linear", key: "NOR-142" },
  sourceName: "Linear",
  url: "https://example.com/NOR-142",
  title: "Month range selects the first day of the next month",
  state: states[2]!,
  states,
  assignees: [{ id: "1", login: "leo", name: "Leo Park" }],
  priority: { level: "high", name: "High" },
  labels: [{ name: "bug", colour: "d73a4a" }, { name: "calendar", colour: "1d76db" }],
  checklist: [
    { id: "1", text: "The range ends on the last day of the picked month", done: true },
    { id: "2", text: "The week view keeps its range", done: false },
  ],
  pullRequests: [{ ref: { number: "128", repo: { owner: "acme", name: "calendar" } }, title: "Fix the month range", state: "open", url: "https://example.com/acme/calendar/pull/128" }],
});

function check({ item, done }: { item: { id: string }; done: boolean }) {
  ticket.value = { ...ticket.value, checklist: ticket.value.checklist.map(entry => entry.id === item.id ? { ...entry, done } : entry) };
}
</script>

<template>
  <TicketView
    :ticket="ticket"
    can-set-state
    can-check
    class="w-full max-w-md rounded-lg border border-default"
    @move="ticket = { ...ticket, state: $event.state }"
    @check="check"
  >
    <template #description>
      <p>Picking June in the range picker also selects 1 July. Reports and exports then include one extra day.</p>
    </template>
  </TicketView>
</template>
