------------------------------ MODULE WorkflowSlots ------------------------------
(***************************************************************************)
(* The concurrency slots of one Workflow with `concurrency: limit`:        *)
(* packages/workflow/src/runtime/concurrency.ts (runInWorkflowPlace),      *)
(* openworkflow-slots.ts (SQLite and Postgres) and                         *)
(* cloudflare-concurrency-counter.ts (one Durable Object).                 *)
(*                                                                         *)
(* A run row is the row of the run in `workflow_runs`, or the instance of  *)
(* Cloudflare. It is "none", "live", or "ended". A handler asks for a slot *)
(* in a step (Acquire), waits and asks again when the store refuses, runs  *)
(* its body, and frees the slot in a step (Release). A failed handler      *)
(* frees nothing, and the next Acquire drops its slot because its run      *)
(* ended. A cancel ends the row, but the handler can still run its body.   *)
(*                                                                         *)
(* Eager is the SQLite and Postgres store: each Acquire first drops every  *)
(* slot whose run is not live. Lazy is the Durable Object: it drops them   *)
(* only when the count has reached the limit.                              *)
(* RowBeforeHandler is TRUE when the run row exists before the handler    *)
(* can ask for a slot. The runtimes create the row first.                  *)
(***************************************************************************)
EXTENDS Integers, FiniteSets, TLC

CONSTANTS
  Runs,
  Limit,
  Lazy,
  RowBeforeHandler,
  CancelDuringBody

VARIABLES
  row,       \* run -> "none" | "live" | "ended"
  pc,        \* run -> "idle" | "ask" | "body" | "done" | "failed"
  slots,     \* the set of runs that hold a slot
  badRefuse  \* TRUE when a refused Acquire left a slot of a run that is not live

vars == <<row, pc, slots, badRefuse>>

TypeOK ==
  /\ row \in [Runs -> {"none", "live", "ended"}]
  /\ pc \in [Runs -> {"idle", "ask", "body", "done", "failed"}]
  /\ slots \subseteq Runs
  /\ badRefuse \in BOOLEAN

Init ==
  /\ row = [r \in Runs |-> "none"]
  /\ pc = [r \in Runs |-> "idle"]
  /\ slots = {}
  /\ badRefuse = FALSE

CreateRow(r) ==
  /\ row[r] = "none"
  /\ row' = [row EXCEPT ![r] = "live"]
  /\ UNCHANGED <<pc, slots, badRefuse>>

Begin(r) ==
  /\ pc[r] = "idle"
  /\ RowBeforeHandler => row[r] = "live"
  /\ pc' = [pc EXCEPT ![r] = "ask"]
  /\ UNCHANGED <<row, slots, badRefuse>>

Live(S) == {s \in S : row[s] = "live"}

Acquire(r) ==
  /\ pc[r] = "ask"
  /\ LET kept == IF Lazy THEN (IF r \in slots \/ Cardinality(slots) < Limit THEN slots ELSE Live(slots)) ELSE Live(slots) \cup (slots \cap {r})
         held == r \in kept
     IN IF Lazy
        THEN IF held
          THEN /\ pc' = [pc EXCEPT ![r] = "body"]
               /\ UNCHANGED <<slots, badRefuse>>
          ELSE IF Cardinality(kept) < Limit
            THEN /\ slots' = kept \cup {r}
                 /\ pc' = [pc EXCEPT ![r] = "body"]
                 /\ UNCHANGED badRefuse
            ELSE /\ slots' = kept
                 /\ badRefuse' = (badRefuse \/ kept # Live(kept))
                 /\ UNCHANGED pc
        ELSE LET after == Live(slots)
             IN IF r \in after
                THEN /\ slots' = after
                     /\ pc' = [pc EXCEPT ![r] = "body"]
                     /\ UNCHANGED badRefuse
                ELSE IF Cardinality(after) < Limit
                  THEN /\ slots' = after \cup {r}
                       /\ pc' = [pc EXCEPT ![r] = "body"]
                       /\ UNCHANGED badRefuse
                  ELSE /\ slots' = after
                       /\ badRefuse' = (badRefuse \/ after # Live(after))
                       /\ UNCHANGED pc
  /\ UNCHANGED row

Release(r) ==
  /\ pc[r] = "body"
  /\ slots' = slots \ {r}
  /\ pc' = [pc EXCEPT ![r] = "done"]
  /\ UNCHANGED <<row, badRefuse>>

Fail(r) ==
  /\ pc[r] = "body"
  /\ pc' = [pc EXCEPT ![r] = "failed"]
  /\ UNCHANGED <<row, slots, badRefuse>>

Finish(r) ==
  /\ pc[r] \in {"done", "failed"}
  /\ row[r] = "live"
  /\ row' = [row EXCEPT ![r] = "ended"]
  /\ UNCHANGED <<pc, slots, badRefuse>>

Cancel(r) ==
  /\ row[r] = "live"
  /\ row' = [row EXCEPT ![r] = "ended"]
  /\ pc' = [pc EXCEPT ![r] = IF pc[r] = "body" /\ CancelDuringBody THEN "body" ELSE IF pc[r] \in {"idle", "ask", "body"} THEN "failed" ELSE pc[r]]
  /\ UNCHANGED <<slots, badRefuse>>

Next == \E r \in Runs : CreateRow(r) \/ Begin(r) \/ Acquire(r) \/ Release(r) \/ Fail(r) \/ Finish(r) \/ Cancel(r)

Spec == Init /\ [][Next]_vars

Symmetry == Permutations(Runs)

AtMostLimit == Cardinality(slots) <= Limit

BodiesAtMostLimit == Cardinality({r \in Runs : pc[r] = "body"}) <= Limit

LiveBodyKeepsSlot == \A r \in Runs : (pc[r] = "body" /\ row[r] = "live") => r \in slots

RefuseFreesEnded == ~badRefuse

=============================================================================
