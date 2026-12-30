import { useState } from "react";
import { TicketView } from "../../.generated/react/components/vitehub/ticket-view/index.ts";
import type { TicketViewChecklistItem, TicketViewPullRequest } from "../../.generated/react/components/vitehub/ticket-view/index.ts";
import { bare, flip, full, hostile, move, single } from "./data.ts";

export function TicketViewStatesExample() {
  const [log, setLog] = useState<string[]>([]);
  const [live, setLive] = useState(full);
  const note = (name: string, payload: unknown) => setLog((list) => [...list, `${name} ${JSON.stringify(payload)}`]);
  const open = (name: string) => ({ pullRequest, event }: { pullRequest: TicketViewPullRequest; event: MouseEvent }) => {
    event.preventDefault();
    note(name, { title: pullRequest.title, type: event.type });
  };
  return (
    <div data-slot="example-ticket-view" style={{ maxWidth: "44rem" }}>
      <div data-slot="example-full">
        <TicketView
          ticket={full}
          canSetState
          canCheck
          className="example-class"
          onMove={({ state }) => note("full move", { id: state.id })}
          onCheck={({ item, done }) => note("full check", { id: item.id, done })}
          onOpen={open("full open")}
          before={<p data-slot="example-before">Before</p>}
          description={<p data-slot="example-description">Rendered by the app</p>}
        >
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
      <div data-slot="example-live">
        <TicketView
          ticket={live}
          canSetState
          canCheck
          onMove={({ state }) => {
            note("live move", state.id);
            setLive((ticket) => move(ticket, state));
          }}
          onCheck={(change: { item: TicketViewChecklistItem; done: boolean }) => {
            note("live check", { id: change.item.id, done: change.done });
            setLive((ticket) => flip(ticket, change.item, change.done));
          }}
        />
      </div>
      <output data-slot="example-log">{log.join(" | ")}</output>
    </div>
  );
}
