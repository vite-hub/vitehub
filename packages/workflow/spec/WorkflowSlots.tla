------------------------------ MODULE WorkflowSlots ------------------------------
(***************************************************************************)
(* The concurrency slots of one Workflow with `concurrency: limit`:        *)
(* packages/workflow/src/runtime/concurrency.ts (runInWorkflowPlace),      *)
(* openworkflow-slots.ts (SQLite and Postgres) and                         *)
(* cloudflare-concurrency-counter.ts (one Durable Object).                 *)
(*                                                                         *)
(* A run row is the row of the run in `workflow_runs`, or the instance of  *)
(* Cloudflare. It is "none", "live", "ended", or "canceled". A handler     *)
(* asks for a slot in a step (Acquire), waits and asks again when the      *)
(* store refuses, marks the slot (Enter), runs its body, and frees the     *)
(* slot in a step (Release). Enter finds no slot when another run took it; *)
(* then the handler asks again, and the provider refuses the step of a     *)
(* run that ended. A body stops when it fails (Fail) or parks to sleep or  *)
(* wait (Park), and the handler clears the mark (leave). A leave that      *)
(* fails keeps the mark. A parked live run resumes (Resume), and a live    *)
(* run that failed or released runs again after a retry or a crash         *)
(* (Retry). The next Acquire drops the slot of a run that ended.           *)
(*                                                                         *)
(* Eager is the SQLite and Postgres store: each Acquire first drops every  *)
(* slot whose run is not live, but keeps the slot of a canceled run while  *)
(* the slot is marked and the hold did not expire. With CancelDuringBody,  *)
(* a canceled body runs until its next step. Expire models the end of the  *)
(* hold. The spec assumes that a canceled body ends before its hold        *)
(* expires, so Expire waits for the body. Lazy is the Durable Object: it   *)
(* drops slots of runs that are not live only when the count has reached   *)
(* the limit. Cloudflare `terminate()` aborts the engine and the body, so  *)
(* for Lazy a cancel always stops the body and no mark is kept.            *)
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
  row,       \* run -> "none" | "live" | "ended" | "canceled"
  pc,        \* run -> "idle" | "ask" | "enter" | "body" | "parked" | "done" | "failed"
  slots,     \* the set of runs that hold a slot
  marked,    \* the slots whose `running_since` is set
  leftMark,  \* the runs whose last leave failed
  expired,   \* the canceled runs whose hold expired
  badRefuse  \* TRUE when a refused Acquire left a slot that the store must drop

vars == <<row, pc, slots, marked, leftMark, expired, badRefuse>>

Running == {"enter", "body"}

TypeOK ==
  /\ row \in [Runs -> {"none", "live", "ended", "canceled"}]
  /\ pc \in [Runs -> {"idle", "ask", "enter", "body", "parked", "done", "failed"}]
  /\ slots \subseteq Runs
  /\ marked \subseteq slots
  /\ leftMark \subseteq Runs
  /\ expired \subseteq Runs
  /\ badRefuse \in BOOLEAN

Init ==
  /\ row = [r \in Runs |-> "none"]
  /\ pc = [r \in Runs |-> "idle"]
  /\ slots = {}
  /\ marked = {}
  /\ leftMark = {}
  /\ expired = {}
  /\ badRefuse = FALSE

CreateRow(r) ==
  /\ row[r] = "none"
  /\ row' = [row EXCEPT ![r] = "live"]
  /\ UNCHANGED <<pc, slots, marked, leftMark, expired, badRefuse>>

Begin(r) ==
  /\ pc[r] = "idle"
  /\ RowBeforeHandler => row[r] = "live"
  /\ pc' = [pc EXCEPT ![r] = "ask"]
  /\ UNCHANGED <<row, slots, marked, leftMark, expired, badRefuse>>

Live(S) == {s \in S : row[s] = "live"}

\* The slots that an Eager store keeps: live runs, and marked canceled runs whose hold did not expire.
Kept(S) == {s \in S : row[s] = "live" \/ (row[s] = "canceled" /\ s \in marked /\ s \notin expired)}

\* A step of a run that ended fails, so a handler that asks again after a cancel stops.
Acquire(r) ==
  /\ pc[r] = "ask"
  /\ row[r] \in {"none", "live"}
  /\ LET kept == IF Lazy THEN (IF r \in slots \/ Cardinality(slots) < Limit THEN slots ELSE Live(slots)) ELSE Live(slots) \cup (slots \cap {r})
         held == r \in kept
     IN IF Lazy
        THEN IF held
          THEN /\ pc' = [pc EXCEPT ![r] = "enter"]
               /\ UNCHANGED <<slots, badRefuse>>
          ELSE IF Cardinality(kept) < Limit
            THEN /\ slots' = kept \cup {r}
                 /\ pc' = [pc EXCEPT ![r] = "enter"]
                 /\ UNCHANGED badRefuse
            ELSE /\ slots' = kept
                 /\ badRefuse' = (badRefuse \/ kept # Live(kept))
                 /\ UNCHANGED pc
        ELSE LET after == Kept(slots)
             IN IF r \in after
                THEN /\ slots' = after
                     /\ pc' = [pc EXCEPT ![r] = "enter"]
                     /\ UNCHANGED badRefuse
                ELSE IF Cardinality(after) < Limit
                  THEN /\ slots' = after \cup {r}
                       /\ pc' = [pc EXCEPT ![r] = "enter"]
                       /\ UNCHANGED badRefuse
                  ELSE /\ slots' = after
                       /\ badRefuse' = (badRefuse \/ after # Kept(after))
                       /\ UNCHANGED pc
  \* A dropped slot loses its mark, and a new slot starts without one.
  /\ marked' = marked \cap slots'
  /\ UNCHANGED <<row, leftMark, expired>>

StepRefused(r) ==
  /\ pc[r] = "ask"
  /\ row[r] \in {"ended", "canceled"}
  /\ pc' = [pc EXCEPT ![r] = "failed"]
  /\ UNCHANGED <<row, slots, marked, leftMark, expired, badRefuse>>

Enter(r) ==
  /\ pc[r] = "enter"
  /\ IF r \in slots
     THEN /\ pc' = [pc EXCEPT ![r] = "body"]
          /\ marked' = IF Lazy THEN marked ELSE marked \cup {r}
     ELSE /\ pc' = [pc EXCEPT ![r] = "ask"]
          /\ UNCHANGED marked
  /\ UNCHANGED <<row, slots, leftMark, expired, badRefuse>>

Release(r) ==
  /\ pc[r] = "body"
  /\ slots' = slots \ {r}
  /\ marked' = marked \ {r}
  /\ pc' = [pc EXCEPT ![r] = "done"]
  /\ UNCHANGED <<row, leftMark, expired, badRefuse>>

\* The body stops with an error: it failed, or it parks to sleep or wait. Leave clears the mark, or fails and keeps it.
Stop(r, to) ==
  /\ pc[r] = "body"
  /\ pc' = [pc EXCEPT ![r] = to]
  /\ \E leaveFails \in BOOLEAN :
       /\ marked' = IF leaveFails THEN marked ELSE marked \ {r}
       /\ leftMark' = IF leaveFails THEN leftMark \cup {r} ELSE leftMark \ {r}
  /\ UNCHANGED <<row, slots, expired, badRefuse>>

Fail(r) == Stop(r, "failed")

Park(r) == Stop(r, "parked")

Resume(r) ==
  /\ pc[r] = "parked"
  /\ row[r] = "live"
  /\ pc' = [pc EXCEPT ![r] = "enter"]
  /\ UNCHANGED <<row, slots, marked, leftMark, expired, badRefuse>>

\* The provider runs the handler of a live run again: a retry after a failure, or a crash after Release.
Retry(r) ==
  /\ pc[r] \in {"done", "failed"}
  /\ row[r] = "live"
  /\ pc' = [pc EXCEPT ![r] = "enter"]
  /\ UNCHANGED <<row, slots, marked, leftMark, expired, badRefuse>>

Finish(r) ==
  /\ pc[r] \in {"done", "failed"}
  /\ row[r] = "live"
  /\ row' = [row EXCEPT ![r] = "ended"]
  /\ UNCHANGED <<pc, slots, marked, leftMark, expired, badRefuse>>

\* With CancelDuringBody, OpenWorkflow lets a handler that runs go on until its next step.
Cancel(r) ==
  /\ row[r] = "live"
  /\ row' = [row EXCEPT ![r] = IF Lazy THEN "ended" ELSE "canceled"]
  /\ pc' = [pc EXCEPT ![r] = IF pc[r] \in Running /\ CancelDuringBody /\ ~Lazy THEN pc[r] ELSE IF pc[r] \in {"idle", "ask", "parked"} \cup Running THEN "failed" ELSE pc[r]]
  /\ UNCHANGED <<slots, marked, leftMark, expired, badRefuse>>

Expire(r) ==
  /\ row[r] = "canceled"
  /\ pc[r] \notin Running
  /\ r \notin expired
  /\ expired' = expired \cup {r}
  /\ UNCHANGED <<row, pc, slots, marked, leftMark, badRefuse>>

Next == \E r \in Runs :
  \/ CreateRow(r) \/ Begin(r) \/ Acquire(r) \/ StepRefused(r) \/ Enter(r) \/ Release(r) \/ Fail(r) \/ Park(r)
  \/ Resume(r) \/ Retry(r) \/ Finish(r) \/ Cancel(r) \/ Expire(r)

Spec == Init /\ [][Next]_vars

Symmetry == Permutations(Runs)

AtMostLimit == Cardinality(slots) <= Limit

BodiesAtMostLimit == Cardinality({r \in Runs : pc[r] = "body"}) <= Limit

\* Every body runs inside a slot, also a canceled body.
BodyKeepsSlot == \A r \in Runs : pc[r] = "body" => r \in slots

\* An Eager store keeps the slot of a canceled run only while its code can run, or after a leave that failed.
CanceledStoppedRunIsDropped == ~Lazy => \A r \in Runs :
  (row[r] = "canceled" /\ pc[r] \notin Running /\ r \notin leftMark) => r \notin Kept(slots)

RefuseFreesEnded == ~badRefuse

=============================================================================
