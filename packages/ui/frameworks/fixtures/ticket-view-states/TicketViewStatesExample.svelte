<script lang="ts">
  import { TicketView } from "../../.generated/svelte/components/vitehub/ticket-view/index.ts";
  import type { TicketViewChecklistItem, TicketViewPullRequest, TicketViewState } from "../../.generated/svelte/components/vitehub/ticket-view/index.ts";
  import { bare, flip, full, hostile, move, single } from "./data.ts";

  let log = $state<string[]>([]);
  let live = $state(full);
  const note = (name: string, payload: unknown) => log.push(`${name} ${JSON.stringify(payload)}`);
  const open = (name: string) => ({ pullRequest, event }: { pullRequest: TicketViewPullRequest; event: MouseEvent }) => {
    event.preventDefault();
    note(name, { title: pullRequest.title, type: event.type });
  };
  const moved = ({ state }: { state: TicketViewState }) => {
    note("live move", state.id);
    live = move(live, state);
  };
  const checked = (change: { item: TicketViewChecklistItem; done: boolean }) => {
    note("live check", { id: change.item.id, done: change.done });
    live = flip(live, change.item, change.done);
  };
</script>

<div data-slot="example-ticket-view" style="max-width: 44rem">
  <div data-slot="example-full">
    <TicketView
      ticket={full}
      canSetState
      canCheck
      class="example-class"
      onMove={({ state }) => note("full move", { id: state.id })}
      onCheck={({ item, done }) => note("full check", { id: item.id, done })}
      onOpen={open("full open")}
    >
      {#snippet before()}<p data-slot="example-before">Before</p>{/snippet}
      {#snippet description()}<p data-slot="example-description">Rendered by the app</p>{/snippet}
      <p data-slot="example-default">After</p>
    </TicketView>
  </div>
  <div data-slot="example-readonly"><TicketView ticket={full} stateLabel="Where it stands" /></div>
  <div data-slot="example-single"><TicketView ticket={single} /></div>
  <div data-slot="example-bare"><TicketView ticket={bare} /></div>
  <div data-slot="example-empty"><TicketView><p data-slot="example-default">Nothing selected</p></TicketView></div>
  <div data-slot="example-loading"><TicketView ticket={full} loading canSetState canCheck /></div>
  <div data-slot="example-busy"><TicketView ticket={full} canSetState canCheck busy /></div>
  <div data-slot="example-hostile"><TicketView ticket={hostile} onOpen={open("hostile open")} /></div>
  <div data-slot="example-live"><TicketView ticket={live} canSetState canCheck onMove={moved} onCheck={checked} /></div>
  <output data-slot="example-log">{log.join(" | ")}</output>
</div>
