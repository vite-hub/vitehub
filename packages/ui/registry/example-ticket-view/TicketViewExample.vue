<script setup lang="ts">
import { ref } from "vue";
import { TicketView } from "../ticket-view/index.ts";
import { flip, full, move } from "./data.ts";

const ticket = ref(full);
</script>

<template>
  <div data-slot="example-ticket-view">
    <TicketView :ticket can-set-state can-check @move="ticket = move(ticket, $event.state)" @check="ticket = flip(ticket, $event.item, $event.done)" />
  </div>
</template>
