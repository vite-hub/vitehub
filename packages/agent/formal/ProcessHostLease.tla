--------------------------- MODULE ProcessHostLease ---------------------------
(***************************************************************************)
(* The process host Lease of one Agent:                                    *)
(* packages/agent/src/runtime/process-host-lease.ts, with promote and      *)
(* demote from packages/agent/src/runtime/process.ts (startHost, stopHost). *)
(*                                                                         *)
(* Atomic steps: acquire, renew and release land on the store in one step  *)
(* each, with LeaseStore semantics: acquire when free or expired, renew by *)
(* the holder while live (the end never moves earlier), release by the     *)
(* holder. A Lease call takes 0..CallMax ticks: it is sent in one step and *)
(* lands in a later one. The local deadline counts from the clock before   *)
(* the call: deadline = t0 + Window, Window = TTL - min(Interval, TTL/2).  *)
(*                                                                         *)
(* Clock: one discrete clock for the store and every server. With          *)
(* TTL 5 and Interval 1 one tick is 5 s, as agentProcessHostLeaseTtlMs and *)
(* agentProcessHostLeaseIntervalMs. Each live server runs its timer tick   *)
(* (tick() and the expiry check of expireAt) once per tick, on time.       *)
(*                                                                         *)
(* promote() takes 0..PromoteMax ticks and can end after the deadline. Its *)
(* last canStart() check and host.start() run in one synchronous block, so *)
(* the host comes up only while canStart() is true. demote() takes         *)
(* 0..DemoteMax ticks; the host is up until demote() ends. retire() sets   *)
(* running to false, waits for promote(), demotes, then releases the       *)
(* Lease. A crash stops the server and its host at once; its Lease stays   *)
(* in the store until it expires. The model drops pending Lease writes    *)
(* at crash. The bound does not cover writes that commit after a crash.   *)
(*                                                                         *)
(* Not modeled: stop(), store errors, the retry backoff after a failed     *)
(* promote, webhook forwarding, and clocks that differ. A server sends at  *)
(* most one acquire or renew at a time.                                    *)
(***************************************************************************)
EXTENDS Integers, FiniteSets, TLC

CONSTANTS
  Servers,
  NoServer,
  TTL,
  Interval,
  CallMax,
  PromoteMax,
  DemoteMax,
  MaxClock,
  MaxCrashes

Min(a, b) == IF a < b THEN a ELSE b
Window == TTL - Min(Interval, TTL \div 2)
ReplaceBound == TTL + Interval + CallMax + PromoteMax
Times == 0..(MaxClock + TTL + PromoteMax + DemoteMax + CallMax)

VARIABLES
  clock,
  slease,     \* the Lease in the store
  alive,
  ticked,     \* the timer of the server ran in this tick
  term,       \* the server has a LeaseTerm
  deadline,   \* the local deadline of the term
  running,    \* term.running
  lcall,      \* "none", "acq" or "ren" in flight
  t0,         \* clock before that call
  callDue,    \* the call lands before the clock passes this
  startup,    \* promote() runs
  promoteDue,
  retiring,   \* "no", "wait" (for promote), "demote", "release"
  demoteDue,
  lateRel,    \* a release of a Lease acquired after its deadline is in flight
  relDue,
  hostUp,
  crashes,
  crashedAt   \* ghost: when a server with the holder role crashed, or -1

vars == <<clock, slease, alive, ticked, term, deadline, running, lcall, t0, callDue,
          startup, promoteDue, retiring, demoteDue, lateRel, relDue, hostUp, crashes, crashedAt>>

TypeOK ==
  /\ clock \in 0..MaxClock
  /\ slease \in [holder : Servers \cup {NoServer}, exp : Times]
  /\ alive \in [Servers -> BOOLEAN]
  /\ ticked \in [Servers -> BOOLEAN]
  /\ term \in [Servers -> BOOLEAN]
  /\ deadline \in [Servers -> Times]
  /\ running \in [Servers -> BOOLEAN]
  /\ lcall \in [Servers -> {"none", "acq", "ren"}]
  /\ t0 \in [Servers -> 0..MaxClock]
  /\ callDue \in [Servers -> Times]
  /\ startup \in [Servers -> BOOLEAN]
  /\ promoteDue \in [Servers -> Times]
  /\ retiring \in [Servers -> {"no", "wait", "demote", "release"}]
  /\ demoteDue \in [Servers -> Times]
  /\ lateRel \in [Servers -> BOOLEAN]
  /\ relDue \in [Servers -> Times]
  /\ hostUp \in [Servers -> BOOLEAN]
  /\ crashes \in 0..MaxCrashes
  /\ crashedAt \in -1..MaxClock

Init ==
  /\ clock = 0
  /\ slease = [holder |-> NoServer, exp |-> 0]
  /\ alive = [s \in Servers |-> TRUE]
  /\ ticked = [s \in Servers |-> FALSE]
  /\ term = [s \in Servers |-> FALSE]
  /\ deadline = [s \in Servers |-> 0]
  /\ running = [s \in Servers |-> FALSE]
  /\ lcall = [s \in Servers |-> "none"]
  /\ t0 = [s \in Servers |-> 0]
  /\ callDue = [s \in Servers |-> 0]
  /\ startup = [s \in Servers |-> FALSE]
  /\ promoteDue = [s \in Servers |-> 0]
  /\ retiring = [s \in Servers |-> "no"]
  /\ demoteDue = [s \in Servers |-> 0]
  /\ lateRel = [s \in Servers |-> FALSE]
  /\ relDue = [s \in Servers |-> 0]
  /\ hostUp = [s \in Servers |-> FALSE]
  /\ crashes = 0
  /\ crashedAt = -1

Owns(s) == term[s] /\ clock < deadline[s]
Role(s) == alive[s] /\ running[s] /\ Owns(s)

(* retire(held, lost). The demote starts after promote() ends. *)
StartRetire(s, lost, startupAfter) ==
  /\ running' = [running EXCEPT ![s] = FALSE]
  /\ term' = IF lost THEN [term EXCEPT ![s] = FALSE] ELSE term
  /\ IF retiring[s] = "no"
       THEN IF startupAfter
              THEN /\ retiring' = [retiring EXCEPT ![s] = "wait"]
                   /\ UNCHANGED demoteDue
              ELSE /\ retiring' = [retiring EXCEPT ![s] = "demote"]
                   /\ demoteDue' = [demoteDue EXCEPT ![s] = clock + DemoteMax]
       ELSE UNCHANGED <<retiring, demoteDue>>

(* The timer: tick(), and the expiry check of expireAt() at the deadline. *)
ServerTick(s) ==
  /\ alive[s]
  /\ ~ticked[s]
  /\ ticked' = [ticked EXCEPT ![s] = TRUE]
  /\ IF term[s]
       THEN IF ~Owns(s)
              THEN /\ StartRetire(s, TRUE, startup[s])
                   /\ UNCHANGED <<lcall, t0, callDue>>
              ELSE /\ IF lcall[s] = "none"
                        THEN /\ lcall' = [lcall EXCEPT ![s] = "ren"]
                             /\ t0' = [t0 EXCEPT ![s] = clock]
                             /\ callDue' = [callDue EXCEPT ![s] = clock + CallMax]
                        ELSE UNCHANGED <<lcall, t0, callDue>>
                   /\ UNCHANGED <<term, running, retiring, demoteDue>>
       ELSE /\ IF retiring[s] = "no" /\ lcall[s] = "none" /\ ~lateRel[s]
                 THEN /\ lcall' = [lcall EXCEPT ![s] = "acq"]
                      /\ t0' = [t0 EXCEPT ![s] = clock]
                      /\ callDue' = [callDue EXCEPT ![s] = clock + CallMax]
                 ELSE UNCHANGED <<lcall, t0, callDue>>
            /\ UNCHANGED <<term, running, retiring, demoteDue>>
  /\ UNCHANGED <<clock, slease, alive, deadline, startup, promoteDue, lateRel, relDue, hostUp, crashes, crashedAt>>

(* take(): the acquire lands. A Lease that comes after its deadline is   *)
(* released, and take() waits for that release, so the server sends no   *)
(* new acquire before it lands. Else the term starts and promote() runs. *)
AcquireLand(s) ==
  LET free == slease.holder = NoServer \/ slease.exp <= clock
      dl == t0[s] + Window IN
  /\ alive[s]
  /\ lcall[s] = "acq"
  /\ lcall' = [lcall EXCEPT ![s] = "none"]
  /\ IF free
       THEN /\ slease' = [holder |-> s, exp |-> clock + TTL]
            /\ IF clock >= dl
                 THEN /\ lateRel' = [lateRel EXCEPT ![s] = TRUE]
                      /\ relDue' = [relDue EXCEPT ![s] = clock + CallMax]
                      /\ UNCHANGED <<term, deadline, startup, promoteDue>>
                 ELSE /\ term' = [term EXCEPT ![s] = TRUE]
                      /\ deadline' = [deadline EXCEPT ![s] = dl]
                      /\ startup' = [startup EXCEPT ![s] = TRUE]
                      /\ promoteDue' = [promoteDue EXCEPT ![s] = clock + PromoteMax]
                      /\ UNCHANGED <<lateRel, relDue>>
       ELSE UNCHANGED <<slease, term, deadline, startup, promoteDue, lateRel, relDue>>
  /\ UNCHANGED <<clock, alive, ticked, running, t0, callDue, retiring, demoteDue, hostUp, crashes, crashedAt>>

(* promote() ends. canStart() and host.start() are one synchronous block. *)
(* Then the finally block retires the term when it does not run.          *)
PromoteEnd(s) ==
  LET start == term[s] /\ clock < deadline[s] IN
  /\ alive[s]
  /\ startup[s]
  /\ startup' = [startup EXCEPT ![s] = FALSE]
  /\ hostUp' = [hostUp EXCEPT ![s] = @ \/ start]
  /\ IF retiring[s] = "wait"
       THEN /\ retiring' = [retiring EXCEPT ![s] = "demote"]
            /\ demoteDue' = [demoteDue EXCEPT ![s] = clock + DemoteMax]
            /\ running' = [running EXCEPT ![s] = FALSE]
            /\ UNCHANGED term
       ELSE IF term[s] /\ ~start
              THEN StartRetire(s, ~Owns(s), FALSE)
              ELSE /\ running' = [running EXCEPT ![s] = start]
                   /\ UNCHANGED <<term, retiring, demoteDue>>
  /\ UNCHANGED <<clock, slease, alive, ticked, deadline, lcall, t0, callDue, promoteDue, lateRel, relDue, crashes, crashedAt>>

(* keep(): the renew lands. *)
RenewLand(s) ==
  LET live == slease.holder = s /\ clock < slease.exp IN
  /\ alive[s]
  /\ lcall[s] = "ren"
  /\ lcall' = [lcall EXCEPT ![s] = "none"]
  /\ slease' = IF live THEN [slease EXCEPT !.exp = IF clock + TTL > @ THEN clock + TTL ELSE @] ELSE slease
  /\ IF ~term[s]
       THEN UNCHANGED <<term, deadline, running, retiring, demoteDue>>
       ELSE IF ~Owns(s) \/ ~live
              THEN /\ StartRetire(s, TRUE, startup[s])
                   /\ UNCHANGED deadline
              ELSE /\ deadline' = [deadline EXCEPT ![s] = t0[s] + Window]
                   /\ UNCHANGED <<term, running, retiring, demoteDue>>
  /\ UNCHANGED <<clock, alive, ticked, t0, callDue, startup, promoteDue, lateRel, relDue, hostUp, crashes, crashedAt>>

(* demote() ends, then retire() releases the Lease. *)
DemoteEnd(s) ==
  /\ alive[s]
  /\ retiring[s] = "demote"
  /\ hostUp' = [hostUp EXCEPT ![s] = FALSE]
  /\ term' = [term EXCEPT ![s] = FALSE]
  /\ retiring' = [retiring EXCEPT ![s] = "release"]
  /\ relDue' = [relDue EXCEPT ![s] = clock + CallMax]
  /\ UNCHANGED <<clock, slease, alive, ticked, deadline, running, lcall, t0, callDue, startup, promoteDue, demoteDue, lateRel, crashes, crashedAt>>

ReleaseLand(s) ==
  /\ alive[s]
  /\ retiring[s] = "release" \/ lateRel[s]
  /\ slease' = IF slease.holder = s THEN [holder |-> NoServer, exp |-> 0] ELSE slease
  /\ IF retiring[s] = "release"
       THEN retiring' = [retiring EXCEPT ![s] = "no"] /\ UNCHANGED lateRel
       ELSE lateRel' = [lateRel EXCEPT ![s] = FALSE] /\ UNCHANGED retiring
  /\ UNCHANGED <<clock, alive, ticked, term, deadline, running, lcall, t0, callDue, startup, promoteDue, demoteDue, relDue, hostUp, crashes, crashedAt>>

Crash(s) ==
  /\ alive[s]
  /\ crashes < MaxCrashes
  /\ crashes' = crashes + 1
  /\ crashedAt' = IF Role(s) /\ crashedAt = -1 THEN clock ELSE crashedAt
  /\ alive' = [alive EXCEPT ![s] = FALSE]
  /\ term' = [term EXCEPT ![s] = FALSE]
  /\ running' = [running EXCEPT ![s] = FALSE]
  /\ lcall' = [lcall EXCEPT ![s] = "none"]
  /\ startup' = [startup EXCEPT ![s] = FALSE]
  /\ retiring' = [retiring EXCEPT ![s] = "no"]
  /\ lateRel' = [lateRel EXCEPT ![s] = FALSE]
  /\ hostUp' = [hostUp EXCEPT ![s] = FALSE]
  /\ UNCHANGED <<clock, slease, ticked, deadline, t0, callDue, promoteDue, demoteDue, relDue>>

(* Time passes only when every live server ran its timer and no call,    *)
(* promote or demote would pass its bound.                                *)
Tick ==
  /\ clock < MaxClock
  /\ \A s \in Servers : alive[s] =>
       /\ ticked[s]
       /\ lcall[s] /= "none" => clock < callDue[s]
       /\ startup[s] => clock < promoteDue[s]
       /\ retiring[s] = "demote" => clock < demoteDue[s]
       /\ (retiring[s] = "release" \/ lateRel[s]) => clock < relDue[s]
  /\ clock' = clock + 1
  /\ ticked' = [s \in Servers |-> FALSE]
  /\ UNCHANGED <<slease, alive, term, deadline, running, lcall, t0, callDue, startup, promoteDue,
                 retiring, demoteDue, lateRel, relDue, hostUp, crashes, crashedAt>>

Next ==
  \/ Tick
  \/ \E s \in Servers :
       \/ ServerTick(s)
       \/ AcquireLand(s)
       \/ PromoteEnd(s)
       \/ RenewLand(s)
       \/ DemoteEnd(s)
       \/ ReleaseLand(s)
       \/ Crash(s)

Spec == Init /\ [][Next]_vars

Symmetry == Permutations(Servers)

-----------------------------------------------------------------------------

(* At most one server where role() is "holder". *)
AtMostOneHolderRole == \A s1, s2 \in Servers : s1 /= s2 => ~(Role(s1) /\ Role(s2))

(* A term that still owns its Lease locally holds it in the store, and its *)
(* local deadline is not after the end of the Lease in the store.         *)
LocalDeadlineWithinLease ==
  \A s \in Servers : (alive[s] /\ Owns(s)) => (slease.holder = s /\ deadline[s] <= slease.exp)

(* At most one host process is up, from host.start() to the end of demote(). *)
HostsUpAtMostOne == \A s1, s2 \in Servers : s1 /= s2 => ~(hostUp[s1] /\ hostUp[s2])

(* Bounded liveness: when the holder crashes and another server stays up, *)
(* a server has the holder role within Bound ticks of the crash.          *)
ReplacedInTime ==
  (crashedAt >= 0 /\ clock >= crashedAt + ReplaceBound) => \E s \in Servers : Role(s)

=============================================================================
