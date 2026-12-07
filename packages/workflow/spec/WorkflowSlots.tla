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
(* store refuses, takes a lease on the slot (Enter), runs its body, and   *)
(* frees the slot in a step (Release). Enter finds no slot when another    *)
(* run took it; then the handler asks again, and the provider refuses the  *)
(* step of a run that ended. A body stops when it fails (Fail) or parks to *)
(* sleep or wait (Park), and the handler clears the lease (leave). A leave *)
(* that fails keeps the lease. The server of a body can stop (Crash): the  *)
(* body stops and its lease stays. A parked live run resumes (Resume), and *)
(* a live run that failed or released runs again after a retry or a crash *)
(* (Retry). The next Acquire drops the slot of a run that ended. The       *)
(* provider records the release step once: a replay finds it in its cache  *)
(* and does not run it again. Release marks the slot released, the count   *)
(* skips it, and Enter of a released run finds it, so the replay goes to   *)
(* the cached release step and does not ask for a slot again.              *)
(*                                                                         *)
(* Eager is the SQLite and Postgres store: each Acquire first drops every  *)
(* slot whose run is not live, but keeps the slot of a canceled run while  *)
(* its lease runs. With CancelDuringBody, a canceled body runs until its   *)
(* next step. A lease lasts LeaseTicks ticks of time (Tick), and the       *)
(* server of a running body renews it (Renew). With Renewal, the server    *)
(* renews a running body before its lease ends: the renewal interval is    *)
(* shorter than the lease, so Tick never takes the last tick of the lease  *)
(* of a running body. Without Renewal, TLC finds a second body at          *)
(* Limit 1. Lazy is the Durable Object: it drops slots of runs that are    *)
(* not live only when the count has reached the limit. Cloudflare          *)
(* `terminate()` aborts the engine and the body, so for Lazy a cancel      *)
(* always stops the body and no lease is kept.                             *)
(* RowBeforeHandler is TRUE when the run row exists before the handler    *)
(* can ask for a slot. The runtimes create the row first.                  *)
(***************************************************************************)
EXTENDS Integers, FiniteSets, TLC

CONSTANTS
  Runs,
  Limit,
  Lazy,
  RowBeforeHandler,
  CancelDuringBody,
  Renewal

VARIABLES
  row,       \* run -> "none" | "live" | "ended" | "canceled"
  pc,        \* run -> "idle" | "ask" | "enter" | "body" | "parked" | "done" | "failed"
  slots,     \* the set of runs that hold a slot
  lease,     \* run -> the ticks left on its lease in `lease_until`, 0 when it has none
  leftMark,  \* the runs whose last leave failed or whose server stopped
  released,  \* the runs whose release step ran
  badRefuse  \* TRUE when a refused Acquire left a slot that the store must drop

vars == <<row, pc, slots, lease, leftMark, released, badRefuse>>

LeaseTicks == 2

Running == {"enter", "body"}

TypeOK ==
  /\ row \in [Runs -> {"none", "live", "ended", "canceled"}]
  /\ pc \in [Runs -> {"idle", "ask", "enter", "body", "parked", "done", "failed"}]
  /\ slots \subseteq Runs
  /\ lease \in [Runs -> 0..LeaseTicks]
  /\ \A r \in Runs : lease[r] > 0 => r \in slots
  /\ leftMark \subseteq Runs
  /\ released \subseteq Runs
  /\ badRefuse \in BOOLEAN

Init ==
  /\ row = [r \in Runs |-> "none"]
  /\ pc = [r \in Runs |-> "idle"]
  /\ slots = {}
  /\ lease = [r \in Runs |-> 0]
  /\ leftMark = {}
  /\ released = {}
  /\ badRefuse = FALSE

CreateRow(r) ==
  /\ row[r] = "none"
  /\ row' = [row EXCEPT ![r] = "live"]
  /\ UNCHANGED <<pc, slots, lease, leftMark, released, badRefuse>>

Begin(r) ==
  /\ pc[r] = "idle"
  /\ RowBeforeHandler => row[r] = "live"
  /\ pc' = [pc EXCEPT ![r] = "ask"]
  /\ UNCHANGED <<row, slots, lease, leftMark, released, badRefuse>>

Live(S) == {s \in S : row[s] = "live"}

\* The slots that an Eager store keeps: live runs, and canceled runs whose lease runs.
Kept(S) == {s \in S : row[s] = "live" \/ (row[s] = "canceled" /\ lease[s] > 0)}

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
  \* A dropped slot loses its lease, and a new slot starts without one.
  /\ lease' = [s \in Runs |-> IF s \in slots' THEN lease[s] ELSE 0]
  /\ UNCHANGED <<row, leftMark, released>>

StepRefused(r) ==
  /\ pc[r] = "ask"
  /\ row[r] \in {"ended", "canceled"}
  /\ pc' = [pc EXCEPT ![r] = "failed"]
  /\ UNCHANGED <<row, slots, lease, leftMark, released, badRefuse>>

Enter(r) ==
  /\ pc[r] = "enter"
  /\ r \notin released
  /\ IF r \in slots
     THEN /\ pc' = [pc EXCEPT ![r] = "body"]
          /\ lease' = IF Lazy THEN lease ELSE [lease EXCEPT ![r] = LeaseTicks]
     ELSE /\ pc' = [pc EXCEPT ![r] = "ask"]
          /\ UNCHANGED lease
  /\ UNCHANGED <<row, slots, leftMark, released, badRefuse>>

\* A run that replays after its release step finds its released slot. Its steps and its release step come from the cache.
EnterReleased(r) ==
  /\ pc[r] = "enter"
  /\ r \in released
  /\ pc' = [pc EXCEPT ![r] = "done"]
  /\ UNCHANGED <<row, slots, lease, leftMark, released, badRefuse>>

\* The heartbeat of a running body renews its lease. A run that lost its slot renews nothing.
Renew(r) ==
  /\ ~Lazy
  /\ pc[r] = "body"
  /\ r \in slots
  /\ lease' = [lease EXCEPT ![r] = LeaseTicks]
  /\ UNCHANGED <<row, pc, slots, leftMark, released, badRefuse>>

\* Time passes, and every lease loses one tick. With Renewal, the heartbeat renews a running body before its last tick.
Tick ==
  /\ \E r \in Runs : lease[r] > 0
  /\ Renewal => \A r \in Runs : pc[r] = "body" => lease[r] # 1
  /\ lease' = [r \in Runs |-> IF lease[r] > 0 THEN lease[r] - 1 ELSE 0]
  /\ UNCHANGED <<row, pc, slots, leftMark, released, badRefuse>>

\* The release step runs once. A replay that reaches it again gets the cached result and frees nothing.
Release(r) ==
  /\ pc[r] = "body"
  /\ slots' = IF r \in released THEN slots ELSE slots \ {r}
  /\ lease' = IF r \in released THEN lease ELSE [lease EXCEPT ![r] = 0]
  /\ released' = released \cup {r}
  /\ pc' = [pc EXCEPT ![r] = "done"]
  /\ UNCHANGED <<row, leftMark, badRefuse>>

\* The body stops with an error: it failed, or it parks to sleep or wait. Leave clears the lease, or fails and keeps it.
Stop(r, to) ==
  /\ pc[r] = "body"
  /\ pc' = [pc EXCEPT ![r] = to]
  /\ \E leaveFails \in BOOLEAN :
       /\ lease' = IF leaveFails THEN lease ELSE [lease EXCEPT ![r] = 0]
       /\ leftMark' = IF leaveFails THEN leftMark \cup {r} ELSE leftMark \ {r}
  /\ UNCHANGED <<row, slots, released, badRefuse>>

Fail(r) == Stop(r, "failed")

Park(r) == Stop(r, "parked")

\* The server that runs the body stops. The body stops with it, no leave runs, and the lease runs out with Tick.
Crash(r) ==
  /\ pc[r] \in Running
  /\ pc' = [pc EXCEPT ![r] = "failed"]
  /\ leftMark' = leftMark \cup {r}
  /\ UNCHANGED <<row, slots, lease, released, badRefuse>>

Resume(r) ==
  /\ pc[r] = "parked"
  /\ row[r] = "live"
  /\ pc' = [pc EXCEPT ![r] = "enter"]
  /\ UNCHANGED <<row, slots, lease, leftMark, released, badRefuse>>

\* The provider runs the handler of a live run again: a retry after a failure, or a crash after Release.
Retry(r) ==
  /\ pc[r] \in {"done", "failed"}
  /\ row[r] = "live"
  /\ pc' = [pc EXCEPT ![r] = "enter"]
  /\ UNCHANGED <<row, slots, lease, leftMark, released, badRefuse>>

Finish(r) ==
  /\ pc[r] \in {"done", "failed"}
  /\ row[r] = "live"
  /\ row' = [row EXCEPT ![r] = "ended"]
  /\ UNCHANGED <<pc, slots, lease, leftMark, released, badRefuse>>

\* With CancelDuringBody, OpenWorkflow lets a handler that runs go on until its next step.
Cancel(r) ==
  /\ row[r] = "live"
  /\ row' = [row EXCEPT ![r] = IF Lazy THEN "ended" ELSE "canceled"]
  /\ pc' = [pc EXCEPT ![r] = IF pc[r] \in Running /\ CancelDuringBody /\ ~Lazy THEN pc[r] ELSE IF pc[r] \in {"idle", "ask", "parked"} \cup Running THEN "failed" ELSE pc[r]]
  /\ UNCHANGED <<slots, lease, leftMark, released, badRefuse>>

Next ==
  \/ Tick
  \/ \E r \in Runs :
       \/ CreateRow(r) \/ Begin(r) \/ Acquire(r) \/ StepRefused(r) \/ Enter(r) \/ EnterReleased(r) \/ Renew(r) \/ Release(r) \/ Fail(r)
       \/ Park(r) \/ Crash(r) \/ Resume(r) \/ Retry(r) \/ Finish(r) \/ Cancel(r)

Spec == Init /\ [][Next]_vars

Symmetry == Permutations(Runs)

AtMostLimit == Cardinality(slots) <= Limit

BodiesAtMostLimit == Cardinality({r \in Runs : pc[r] = "body"}) <= Limit

\* Every body runs inside a slot, also a canceled body.
BodyKeepsSlot == \A r \in Runs : pc[r] = "body" => r \in slots

\* An Eager store keeps the slot of a canceled run only while its code can run, or after a leave that failed or a crash.
CanceledStoppedRunIsDropped == ~Lazy => \A r \in Runs :
  (row[r] = "canceled" /\ pc[r] \notin Running /\ r \notin leftMark) => r \notin Kept(slots)

RefuseFreesEnded == ~badRefuse

\* A run whose release step ran holds no slot, also after a replay.
ReleasedHoldsNoSlot == \A r \in released : r \notin slots

=============================================================================
