"use client";

import { useState } from "react";
import { TicketView } from "../../ticket-view/react/index.ts";
import { flip, full, move } from "../data.ts";

export function TicketViewExample() {
  const [ticket, setTicket] = useState(full);
  return (
    <div data-slot="example-ticket-view">
      <TicketView ticket={ticket} canSetState canCheck onMove={({ state }) => setTicket(move(ticket, state))} onCheck={({ item, done }) => setTicket(flip(ticket, item, done))} />
    </div>
  );
}
