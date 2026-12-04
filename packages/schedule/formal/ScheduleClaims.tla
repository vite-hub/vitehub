--------------------------- MODULE ScheduleClaims ---------------------------
(***************************************************************************)
(* One occurrence of a Static Schedule in the Process Runtime, run by      *)
(* several processes that share one LeaseStore and one run history:       *)
(* packages/schedule/src/runtime/claims.ts (createOccurrenceClaims),       *)
(* packages/schedule/src/runtime/process.ts (held retries, recovery at     *)
(* start, the done marker TTL and the retry window),                       *)
(* packages/schedule/src/internal/process-wake-runtime.ts (scan, catch-up, *)
(* and the start deadline of a queued occurrence), and the run record of   *)
(* packages/schedule/src/runtime/execute.ts, stored by kv.ts.              *)
(*                                                                         *)
(* The occurrence is due at time 0. One tick is a third of a minute. The   *)
(* lease store is the LeaseStore module of packages/runtime/formal with    *)
(* one clock. Each step of a process is one store operation. A process can *)
(* wait (pause) at most MaxPause ticks before its next step, and its       *)
(* renewal timer can fire at most MaxPause ticks late. An idle process    *)
(* can wait any time before its next scan, which only adds behaviors.     *)
(* Processes can                                                           *)
(* crash in the states of CrashPcs and start again later. Store calls      *)
(* before the handler can fail when StoreErrors is TRUE, and at most       *)
(* MaxFaults store calls after a handler can fail. A failed renewal is     *)
(* part of an outage, so RenewErrors adds it apart.                        *)
(***************************************************************************)
EXTENDS Integers, TLC

CONSTANTS
  Procs,       \* the processes
  Minute,      \* ticks in one minute
  TTL,         \* leaseTtlMs in ticks
  RenewEvery,  \* the renewal timer period of keepAlive(): leaseTtlMs / 3
  CatchUp,     \* catchUpMs in ticks
  MaxPause,    \* the longest pause of a process, in ticks
  MaxClock,
  MaxIds,
  MaxCrashes,
  CrashPcs,    \* the states in which a process can crash
  StoreErrors, \* whether store operations before the handler can fail
  MaxFaults,   \* how many store operations after the handler can fail
  RenewErrors  \* whether a renewal can fail: an outage of the lease store

VARIABLES
  clock, store, nextId, belief, lostAt, op,  \* the LeaseStore
  up,       \* up[p]: the process runs
  pc,       \* pc[p]: where the process is in its wake of the occurrence
  due,      \* due[p]: the last minute in which p can start the occurrence, or -1
  outcome,  \* outcome[p]: the result of claims.run() so far
  stall,    \* stall[p]: ticks since the last step of p
  timer,    \* timer[p]: ticks since the renewal timer of p fired, or -1
  rec,      \* the status of the run record in the shared run history
  runs,     \* how many times a handler started
  doneAt,   \* the clock when a done marker was first written, or -1
  late,     \* a process passed the done check after a done marker was written
  crashes,
  faults,   \* failed store operations after a handler
  lostRun   \* a process stopped after its handler started and before the run end was saved

leaseVars == <<clock, store, nextId, belief, lostAt, op>>
vars == <<clock, store, nextId, belief, lostAt, op, up, pc, due, outcome, stall, timer, rec, runs, doneAt, late, crashes, faults, lostRun>>

Occ == "occurrence"
Done == "done"

(* process.ts: doneTtlMs and the startBy of a held occurrence. *)
DoneTTL == CatchUp + TTL + 2 * Minute
HeldStartBy == CatchUp + TTL + Minute
RunBy == DoneTTL

L == INSTANCE LeaseStore WITH Holders <- Procs, Keys <- {Occ, Done}, TTLs <- {TTL, DoneTTL}

(* The processes are interchangeable, so TLC checks one order of them. *)
Symmetry == Permutations(Procs)

Pcs == {"idle", "acquire", "checkDone", "readRun", "handler", "record", "markDone", "extend", "release"}
MinuteOf(t) == (t \div Minute) * Minute

(* At start, process.ts recovers pending and running runs inside the       *)
(* catch-up window, the driver catches up minutes after the newest run,    *)
(* and the first scan enqueues the current minute.                        *)
BootDue ==
  IF \/ MinuteOf(clock) = 0
     \/ CatchUp > 0 /\ rec /= "succeeded" /\ MinuteOf(clock) - CatchUp <= 0 /\ Minute <= MinuteOf(clock)
  THEN CatchUp
  ELSE -1

TypeOK ==
  /\ L!TypeOK
  /\ up \in [Procs -> BOOLEAN]
  /\ pc \in [Procs -> Pcs]
  /\ due \in [Procs -> {-1, CatchUp, HeldStartBy}]
  /\ outcome \in [Procs -> {"none", "ran", "done", "error"}]
  /\ stall \in [Procs -> 0..MaxPause]
  /\ timer \in [Procs -> -1..(RenewEvery + MaxPause)]
  /\ rec \in {"none", "running", "succeeded"}
  /\ runs \in Nat
  /\ doneAt \in -1..MaxClock
  /\ late \in BOOLEAN
  /\ crashes \in 0..MaxCrashes
  /\ faults \in 0..MaxFaults
  /\ lostRun \in BOOLEAN

Init ==
  /\ L!Init
  /\ up = [p \in Procs |-> TRUE]
  /\ pc = [p \in Procs |-> "idle"]
  /\ due = [p \in Procs |-> CatchUp]
  /\ outcome = [p \in Procs |-> "none"]
  /\ stall = [p \in Procs |-> 0]
  /\ timer = [p \in Procs |-> -1]
  /\ rec = "none"
  /\ runs = 0
  /\ doneAt = -1
  /\ late = FALSE
  /\ crashes = 0
  /\ faults = 0
  /\ lostRun = FALSE

Set(f, p, v) == [f EXCEPT ![p] = v]
Go(p, to) == pc' = Set(pc, p, to) /\ stall' = Set(stall, p, 0)
At(p, from) == up[p] /\ pc[p] = from
NoLeaseStep == UNCHANGED leaseVars
Fault == faults < MaxFaults /\ faults' = faults + 1

(* process-wake-runtime.ts take(): drop the occurrence after its last minute. *)
Take(p) ==
  /\ At(p, "idle")
  /\ due[p] >= 0
  /\ IF MinuteOf(clock) > due[p]
       THEN due' = Set(due, p, -1) /\ stall' = Set(stall, p, 0) /\ UNCHANGED pc
       ELSE Go(p, "acquire") /\ UNCHANGED due
  /\ outcome' = Set(outcome, p, "none")
  /\ NoLeaseStep
  /\ UNCHANGED <<up, timer, rec, runs, doneAt, late, crashes, faults, lostRun>>

(* claims.ts: acquire the occurrence lease and start keepAlive(). *)
AcquireWins(p) ==
  /\ At(p, "acquire")
  /\ ~L!Live(Occ)
  /\ L!Acquire(p, Occ, TTL, FALSE)
  /\ Go(p, "checkDone")
  /\ timer' = Set(timer, p, 0)
  /\ UNCHANGED <<up, due, outcome, rec, runs, doneAt, late, crashes, faults, lostRun>>

(* claims.ts returns "held". process.ts retries until HeldStartBy. *)
AcquireHeld(p) ==
  /\ At(p, "acquire")
  /\ L!Live(Occ)
  /\ Go(p, "idle")
  /\ due' = Set(due, p, HeldStartBy)
  /\ NoLeaseStep
  /\ UNCHANGED <<up, outcome, timer, rec, runs, doneAt, late, crashes, faults, lostRun>>

(* An acquire error, with or without the row written. process.ts keeps   *)
(* the start deadline of the held entry.                                 *)
AcquireFails(p) ==
  /\ StoreErrors
  /\ At(p, "acquire")
  /\ \/ NoLeaseStep
     \/ ~L!Live(Occ) /\ L!Acquire(p, Occ, TTL, TRUE)
  /\ Go(p, "idle")
  /\ UNCHANGED <<up, due, outcome, timer, rec, runs, doneAt, late, crashes, faults, lostRun>>

(* claims.ts reads the done marker. A missing marker counts only before   *)
(* RunBy: a marker written at or after the scheduled minute lasts at      *)
(* least until then. Later, run() returns "late", and process.ts drops it. *)
CheckDone(p) ==
  /\ At(p, "checkDone")
  /\ \/ L!Live(Done) /\ Go(p, "release") /\ outcome' = Set(outcome, p, "done") /\ UNCHANGED late
     \/ ~L!Live(Done) /\ clock >= RunBy /\ Go(p, "release") /\ outcome' = Set(outcome, p, "done") /\ UNCHANGED late
     \/ ~L!Live(Done) /\ clock < RunBy /\ Go(p, "readRun") /\ late' = (late \/ doneAt >= 0) /\ UNCHANGED outcome
     \/ StoreErrors /\ Go(p, "release") /\ outcome' = Set(outcome, p, "error") /\ UNCHANGED late
  /\ NoLeaseStep
  /\ UNCHANGED <<up, due, timer, rec, runs, doneAt, crashes, faults, lostRun>>

(* execute.ts createOrGetRun() and startAttempt(). A final run calls      *)
(* markFinal and returns. Otherwise markFinal is called and the handler   *)
(* starts. A run store error before markFinal leaves it retryable.        *)
ReadRun(p) ==
  /\ At(p, "readRun")
  /\ \/ rec = "succeeded" /\ Go(p, "markDone") /\ UNCHANGED <<rec, runs, outcome>>
     \/ rec /= "succeeded" /\ Go(p, "handler") /\ rec' = "running" /\ runs' = runs + 1 /\ UNCHANGED outcome
     \/ StoreErrors /\ Go(p, "release") /\ outcome' = Set(outcome, p, "error") /\ UNCHANGED <<rec, runs>>
  /\ NoLeaseStep
  /\ UNCHANGED <<up, due, timer, doneAt, late, crashes, faults, lostRun>>

Handler(p) ==
  /\ At(p, "handler")
  /\ Go(p, "record")
  /\ NoLeaseStep
  /\ UNCHANGED <<up, due, outcome, timer, rec, runs, doneAt, late, crashes, faults, lostRun>>

(* completeRun() or failRun(). A failed handler or a failed write makes   *)
(* run() throw after the done marker, so process.ts keeps the entry.      *)
(* When the write fails, the run record stays "running".                  *)
Record(p) ==
  /\ At(p, "record")
  /\ \/ rec' = "succeeded" /\ outcome' \in {outcome, Set(outcome, p, "error")} /\ UNCHANGED faults
     \/ Fault /\ outcome' = Set(outcome, p, "error") /\ UNCHANGED rec
  /\ Go(p, "markDone")
  /\ NoLeaseStep
  /\ UNCHANGED <<up, due, timer, runs, doneAt, late, crashes, lostRun>>

FirstDone == doneAt' = IF doneAt < 0 THEN clock ELSE doneAt

(* claims.ts writes the done marker, then stops keepAlive(). When the      *)
(* write fails, it extends the occurrence lease to DoneTTL and does not    *)
(* release it.                                                             *)
MarkDone(p) ==
  /\ At(p, "markDone")
  /\ outcome' = Set(outcome, p, IF outcome[p] = "error" THEN "error" ELSE "ran")
  /\ timer' = Set(timer, p, -1)
  /\ \/ ~L!Live(Done) /\ L!Acquire(p, Done, DoneTTL, FALSE) /\ FirstDone /\ Go(p, "release") /\ UNCHANGED faults
     \/ L!Live(Done) /\ NoLeaseStep /\ Go(p, "release") /\ UNCHANGED <<doneAt, faults>>
     \/ Fault /\ NoLeaseStep /\ Go(p, "extend") /\ UNCHANGED doneAt
     \/ Fault /\ ~L!Live(Done) /\ L!Acquire(p, Done, DoneTTL, TRUE) /\ FirstDone /\ Go(p, "extend")
  /\ UNCHANGED <<up, due, rec, runs, late, crashes, lostRun>>

Extend(p) ==
  /\ At(p, "extend")
  /\ \/ belief[p][Occ].id /= L!None /\ L!Renew(p, Occ, DoneTTL, FALSE) /\ UNCHANGED faults
     \/ belief[p][Occ].id = L!None /\ NoLeaseStep /\ UNCHANGED faults
     \/ Fault /\ NoLeaseStep
     \/ Fault /\ belief[p][Occ].id /= L!None /\ L!Renew(p, Occ, DoneTTL, TRUE)
  /\ Go(p, "idle")
  /\ due' = Set(due, p, IF outcome[p] = "error" THEN due[p] ELSE -1)
  /\ UNCHANGED <<up, outcome, timer, rec, runs, doneAt, late, crashes, lostRun>>

(* process.ts drops the held entry after "ran" or "done", and keeps it   *)
(* after an error.                                                       *)
Release(p) ==
  /\ At(p, "release")
  /\ \/ belief[p][Occ].id /= L!None /\ L!Release(p, Occ) /\ UNCHANGED faults
     \/ belief[p][Occ].id = L!None /\ NoLeaseStep /\ UNCHANGED faults
     \/ /\ Fault
        /\ belief' = [belief EXCEPT ![p][Occ] = L!NoLease]
        /\ UNCHANGED <<clock, store, nextId, lostAt, op>>
  /\ Go(p, "idle")
  /\ due' = Set(due, p, IF outcome[p] \in {"ran", "done"} THEN -1 ELSE due[p])
  /\ timer' = Set(timer, p, -1)
  /\ UNCHANGED <<up, outcome, rec, runs, doneAt, late, crashes, lostRun>>

(* keepAlive(): the timer fires every RenewEvery ticks, later after a pause. *)
Renew(p) ==
  /\ up[p]
  /\ timer[p] >= RenewEvery
  /\ \/ belief[p][Occ].id /= L!None /\ L!Renew(p, Occ, TTL, FALSE)
     \/ belief[p][Occ].id = L!None /\ NoLeaseStep
     \/ RenewErrors /\ NoLeaseStep
  /\ timer' = Set(timer, p, 0)
  /\ UNCHANGED <<up, pc, due, outcome, stall, rec, runs, doneAt, late, crashes, faults, lostRun>>

(* p started the handler, and neither the run record nor a done marker   *)
(* says that the run ended.                                               *)
Unsaved(p) ==
  /\ \/ pc[p] \in {"handler", "record", "markDone"}
     \/ pc[p] \in {"extend", "release"} /\ outcome[p] = "ran"
  /\ rec /= "succeeded"
  /\ doneAt < 0

Crash(p) ==
  /\ up[p]
  /\ pc[p] \in CrashPcs
  /\ crashes < MaxCrashes
  /\ IF \E k \in {Occ, Done} : belief[p][k].id /= L!None THEN L!Crash(p) ELSE NoLeaseStep
  /\ up' = Set(up, p, FALSE)
  /\ pc' = Set(pc, p, "idle")
  /\ due' = Set(due, p, -1)
  /\ outcome' = Set(outcome, p, "none")
  /\ stall' = Set(stall, p, 0)
  /\ timer' = Set(timer, p, -1)
  /\ crashes' = crashes + 1
  /\ UNCHANGED <<rec, runs, doneAt, late, faults>>
  /\ lostRun' = (lostRun \/ Unsaved(p))

Restart(p) ==
  /\ ~up[p]
  /\ up' = Set(up, p, TRUE)
  /\ due' = Set(due, p, BootDue)
  /\ NoLeaseStep
  /\ UNCHANGED <<pc, outcome, stall, timer, rec, runs, doneAt, late, crashes, faults, lostRun>>

(* Time passes only while each running process is inside its pause bound: *)
(* a step within MaxPause ticks, and the next timer fire within            *)
(* RenewEvery plus MaxPause ticks.                                         *)
Waits(p) == up[p] /\ pc[p] \notin {"idle", "handler"}

Tick ==
  /\ L!Tick
  /\ \A p \in Procs : Waits(p) => stall[p] < MaxPause
  /\ \A p \in Procs : (up[p] /\ timer[p] >= 0) => timer[p] < RenewEvery + MaxPause
  /\ stall' = [p \in Procs |-> IF Waits(p) THEN stall[p] + 1 ELSE 0]
  /\ timer' = [p \in Procs |-> IF timer[p] >= 0 THEN timer[p] + 1 ELSE -1]
  /\ UNCHANGED <<up, pc, due, outcome, rec, runs, doneAt, late, crashes, faults, lostRun>>

Step(p) ==
  \/ Take(p) \/ AcquireWins(p) \/ AcquireHeld(p) \/ AcquireFails(p)
  \/ CheckDone(p) \/ ReadRun(p) \/ Handler(p) \/ Record(p)
  \/ MarkDone(p) \/ Extend(p) \/ Release(p) \/ Renew(p)
  \/ Crash(p) \/ Restart(p)

Next == Tick \/ \E p \in Procs : Step(p)

Spec == Init /\ [][Next]_vars

(* The handler of the occurrence starts at most once, unless a process     *)
(* stopped after its handler started and before the end of the run was    *)
(* saved. Then the occurrence runs again, as the schedule README says.    *)
AtMostOnce == runs <= 1 \/ lostRun

(* No two processes run the handler at the same time. *)
Exclusive ==
  \A p, q \in Procs : p /= q => ~(up[p] /\ up[q] /\ pc[p] \in {"handler", "record"} /\ pc[q] \in {"handler", "record"})

(* After a done marker, no process gets past the done check. Every start   *)
(* in this model is inside the catch-up and retry windows.                 *)
NoClaimAfterDone == ~late
=============================================================================
