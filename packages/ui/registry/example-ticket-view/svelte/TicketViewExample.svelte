<script lang="ts">
  import { TicketView } from "../../ticket-view/svelte/index.ts";
  import { flip, full, move } from "../data.ts";

  let ticket = $state(full);
</script>

<div data-slot="example-ticket-view">
  <TicketView ticket={ticket} canSetState canCheck onMove={({ state }) => ticket = move(ticket, state)} onCheck={({ item, done }) => ticket = flip(ticket, item, done)} />
</div>
