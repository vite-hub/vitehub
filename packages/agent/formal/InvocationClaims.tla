--------------------------- MODULE InvocationClaims ---------------------------
(***************************************************************************)
(* Agent Invocation claims (packages/agent/src/invocations.ts and the SQL  *)
(* stores in packages/agent/src/invocations/), the journal claim protocol, *)
(* and the recovery sweep (server/recovery-sweep.ts and                    *)
(* failInterruptedAgentInvocations in server/invocation-health.ts).        *)
(*                                                                         *)
(* Atomic steps: each store call (claim, getSummary, update, release) and  *)
(* each Lease call is one step on the store. The journal reads the record  *)
(* right after a claim returns (renewClaim), so a journal claim and that   *)
(* read are one step. The sweep checks canRecover() before it sends a      *)
(* store call, and the call lands in a later step, so time can pass and    *)
(* other steps can come between the check and the landing.                 *)
(*                                                                         *)
(* Clock: one discrete clock for the store and every process (store clock  *)
(* = process clock). One tick is 10 s: Lease 3 is CLAIM_LEASE_MS, Renew 1  *)
(* is CLAIM_RENEW_INTERVAL_MS, SweepTTL 3 is two sweep intervals, Grace   *)
(* stands for agentRecoverySweepGraceMs and is 1 in the config to keep the *)
(* model small.                                                            *)
(*                                                                         *)
(* Timing assumption: an owner that is not paused sends its next heartbeat *)
(* within Renew ticks of its last claim, and its first claim in the tick   *)
(* of its create. The clock does not pass that point until it does. A      *)
(* slow store call of an owner counts as a pause. Sweep calls have no      *)
(* bound on their latency.                                                 *)
(*                                                                         *)
(* Owners are journal binds. Owner o claims with the claim id o. A Taker   *)
(* is a bind with terminalTakeover: its terminal write claims with         *)
(* replaceExisting. Owners can pause (time passes their heartbeat), resume *)
(* and crash. An owner can hand off (releaseClaim()) with the record open. *)
(*                                                                         *)
(* Fence = TRUE is the memory store and the fixed SQL stores: claim        *)
(* refuses a superseded claim id. Fence = FALSE is the SQL stores before   *)
(* the fix (vite-hub/vitehub#6248). A claim id is superseded when a        *)
(* different claim id replaces it while it is the current claim, expired   *)
(* or not. Release does not supersede. sup is that set in both modes; only *)
(* Fence = TRUE lets claim read it.                                        *)
(*                                                                         *)
(* Not modeled: record delete and prune, reopen of failed records,         *)
(* replaceClaimToken, claim rotation, store errors and timeouts, the       *)
(* terminal retry deadline, observation writes, and the status "running"   *)
(* write (pending and running are one status, "open").                     *)
(***************************************************************************)
EXTENDS Integers, FiniteSets, TLC

CONSTANTS
  Owners,    \* journal binds, 1..n; owner o claims with claim id o
  Takers,    \* owners with terminalTakeover
  Invs,      \* Invocations
  Servers,   \* servers that run the recovery sweep
  NoServer,
  Lease,     \* claim lease
  Renew,     \* heartbeat interval
  Grace,     \* the sweep skips records younger than this
  SweepTTL,  \* ttl of the sweep Lease
  MaxClock,
  MaxRec,    \* recovery claim ids that the sweep can use
  CrashBy,   \* owners crash only up to this clock (for the liveness check)
  MaxFaults, \* pauses and crashes of all owners together
  Fence

None == 0
Open == "open"
Terminal == {"completed", "failed"}
RecIds == (Cardinality(Owners) + 1)..(Cardinality(Owners) + MaxRec)
ClaimIds == Owners \cup RecIds
Times == 0..(MaxClock + Lease + SweepTTL)
NoClaim == [id |-> None, exp |-> 0]
FirstInv == CHOOSE i \in Invs : TRUE

VARIABLES
  clock,
  rec,          \* rec[i]: status of Invocation i and its create time
  claim,        \* claim[i]: the current claim in the store
  sup,          \* sup[i]: superseded claim ids
  opc,          \* owner step
  oinv,         \* the Invocation of the owner
  hb,           \* the heartbeat runs (the journal thinks it owns the record)
  due,          \* the owner claims again before the clock passes this
  paused,
  lastClaim,    \* when the last claim of the owner succeeded
  out,          \* the outcome of the Driver
  held,         \* the server thinks it holds the sweep Lease
  validUntil,   \* local validUntil of the sweep
  lcall,        \* Lease call in flight: "none", "acq" or "ren"
  lsent,        \* the server sent a Lease call in this tick (the interval is 1.5 ticks)
  t0,           \* clock before the Lease call
  aborted,      \* the AbortController of the current sweep run
  spc,          \* sweep step: "idle", or the store call in flight
  sinv,         \* the Invocation the sweep fails
  srid,         \* the recovery claim id of the sweep
  sok,          \* ghost: the owners were stalled when the sweep claim landed
  slease,       \* the sweep Lease in the LeaseStore
  nextRec,
  ownerCommits, \* ghost: owners whose terminal write committed
  sweepCommits, \* ghost: committed sweep failed writes
  badWrite,     \* ghost: an update by a superseded claim id succeeded
  stole,        \* ghost: a sweep claim replaced a live claim
  failedLive,   \* ghost: a sweep fail committed over an owner that was not stalled
  faults        \* pauses and crashes so far

storeVars == <<rec, claim, sup>>
ownerVars == <<opc, oinv, hb, due, paused, lastClaim, out>>
leaseVars == <<held, validUntil, lcall, lsent, t0, slease>>
sweepVars == <<aborted, spc, sinv, srid, sok, nextRec>>
ghostVars == <<ownerCommits, sweepCommits, badWrite, stole, failedLive, faults>>
vars == <<clock, storeVars, ownerVars, leaseVars, sweepVars, ghostVars>>

TypeOK ==
  /\ clock \in 0..MaxClock
  /\ rec \in [Invs -> [st : {"none", Open} \cup Terminal, at : 0..MaxClock]]
  /\ claim \in [Invs -> [id : {None} \cup ClaimIds, exp : Times]]
  /\ sup \in [Invs -> SUBSET ClaimIds]
  /\ opc \in [Owners -> {"init", "claim0", "run", "fin", "write", "rel", "done", "gone", "crashed"}]
  /\ oinv \in [Owners -> Invs]
  /\ hb \in [Owners -> BOOLEAN]
  /\ due \in [Owners -> Times]
  /\ paused \in [Owners -> BOOLEAN]
  /\ lastClaim \in [Owners -> 0..MaxClock]
  /\ out \in [Owners -> {"none"} \cup Terminal]
  /\ held \in [Servers -> BOOLEAN]
  /\ validUntil \in [Servers -> Times]
  /\ lcall \in [Servers -> {"none", "acq", "ren"}]
  /\ lsent \in [Servers -> BOOLEAN]
  /\ t0 \in [Servers -> 0..MaxClock]
  /\ aborted \in [Servers -> BOOLEAN]
  /\ spc \in [Servers -> {"idle", "claim", "read", "upd", "rel"}]
  /\ sinv \in [Servers -> Invs]
  /\ srid \in [Servers -> {None} \cup RecIds]
  /\ sok \in [Servers -> BOOLEAN]
  /\ slease \in [holder : Servers \cup {NoServer}, exp : Times]
  /\ nextRec \in 0..MaxRec
  /\ ownerCommits \in [Invs -> SUBSET Owners]
  /\ sweepCommits \in [Invs -> 0..MaxRec]
  /\ badWrite \in BOOLEAN
  /\ stole \in BOOLEAN
  /\ failedLive \in BOOLEAN
  /\ faults \in 0..MaxFaults

Init ==
  /\ clock = 0
  /\ rec = [i \in Invs |-> [st |-> "none", at |-> 0]]
  /\ claim = [i \in Invs |-> NoClaim]
  /\ sup = [i \in Invs |-> {}]
  /\ opc = [o \in Owners |-> "init"]
  /\ oinv = [o \in Owners |-> FirstInv]
  /\ hb = [o \in Owners |-> FALSE]
  /\ due = [o \in Owners |-> 0]
  /\ paused = [o \in Owners |-> FALSE]
  /\ lastClaim = [o \in Owners |-> 0]
  /\ out = [o \in Owners |-> "none"]
  /\ held = [s \in Servers |-> FALSE]
  /\ validUntil = [s \in Servers |-> 0]
  /\ lcall = [s \in Servers |-> "none"]
  /\ lsent = [s \in Servers |-> FALSE]
  /\ t0 = [s \in Servers |-> 0]
  /\ aborted = [s \in Servers |-> FALSE]
  /\ spc = [s \in Servers |-> "idle"]
  /\ sinv = [s \in Servers |-> FirstInv]
  /\ srid = [s \in Servers |-> None]
  /\ sok = [s \in Servers |-> FALSE]
  /\ slease = [holder |-> NoServer, exp |-> 0]
  /\ nextRec = 0
  /\ ownerCommits = [i \in Invs |-> {}]
  /\ sweepCommits = [i \in Invs |-> 0]
  /\ badWrite = FALSE
  /\ stole = FALSE
  /\ failedLive = FALSE
  /\ faults = 0

-----------------------------------------------------------------------------
(* The store. claim() with mode "plain" (no options), "expect"            *)
(* (expectedClaimIds: [cid], the heartbeat) or "force" (replaceExisting). *)
(* An absent claim passes every mode. update() needs the current claim id *)
(* and does not look at its expiry.                                       *)

ClaimOk(i, cid, mode) ==
  LET cur == claim[i] IN
  /\ rec[i].st /= "none"
  /\ ~(Fence /\ cid \in sup[i])
  /\ \/ mode = "force"
     \/ cur.id = None
     \/ cur.id = cid
     \/ mode = "plain" /\ cur.exp <= clock

Superseding(i, cid) ==
  IF claim[i].id \notin {None, cid} THEN sup[i] \cup {claim[i].id} ELSE sup[i]

TakeClaim(i, cid) ==
  /\ claim' = [claim EXCEPT ![i] = [id |-> cid, exp |-> clock + Lease]]
  /\ sup' = [sup EXCEPT ![i] = Superseding(i, cid)]

(* A claim that succeeds and finds a terminal record, then releases. *)
ClaimThenRelease(i, cid) ==
  /\ claim' = [claim EXCEPT ![i] = NoClaim]
  /\ sup' = [sup EXCEPT ![i] = Superseding(i, cid)]

ReleaseClaim(i, cid) ==
  claim' = IF claim[i].id = cid THEN [claim EXCEPT ![i] = NoClaim] ELSE claim

-----------------------------------------------------------------------------
(* Owners. *)

Heartbeating(o) == opc[o] \in {"run", "fin", "write"} /\ hb[o]
Blocks(o) == ~paused[o] /\ (opc[o] = "claim0" \/ Heartbeating(o))
StallOf(o) == clock - lastClaim[o]

Create(o, i) ==
  /\ opc[o] = "init"
  /\ oinv' = [oinv EXCEPT ![o] = i]
  /\ IF rec[i].st \in Terminal
       THEN opc' = [opc EXCEPT ![o] = "gone"] /\ UNCHANGED <<rec, due>>
       ELSE /\ rec' = IF rec[i].st = "none" THEN [rec EXCEPT ![i] = [st |-> Open, at |-> clock]] ELSE rec
            /\ opc' = [opc EXCEPT ![o] = "claim0"]
            /\ due' = [due EXCEPT ![o] = clock]
  /\ UNCHANGED <<clock, claim, sup, hb, paused, lastClaim, out, leaseVars, sweepVars, ghostVars>>

(* The first claim. A Taker that is refused still runs its Driver and    *)
(* claims with replaceExisting at its terminal write. Another owner that *)
(* is refused stops.                                                     *)
FirstClaim(o) ==
  LET i == oinv[o] IN
  /\ opc[o] = "claim0"
  /\ ~paused[o]
  /\ IF ClaimOk(i, o, "plain")
       THEN IF rec[i].st = Open
              THEN /\ TakeClaim(i, o)
                   /\ opc' = [opc EXCEPT ![o] = "run"]
                   /\ hb' = [hb EXCEPT ![o] = TRUE]
                   /\ due' = [due EXCEPT ![o] = clock + Renew]
                   /\ lastClaim' = [lastClaim EXCEPT ![o] = clock]
              ELSE /\ ClaimThenRelease(i, o)
                   /\ opc' = [opc EXCEPT ![o] = "gone"]
                   /\ UNCHANGED <<hb, due, lastClaim>>
       ELSE /\ opc' = [opc EXCEPT ![o] = IF o \in Takers THEN "run" ELSE "gone"]
            /\ UNCHANGED <<claim, sup, hb, due, lastClaim>>
  /\ UNCHANGED <<clock, rec, oinv, paused, out, leaseVars, sweepVars, ghostVars>>

(* renewClaim() from the heartbeat: expectedClaimIds: [claimId]. A false  *)
(* result stops the heartbeat and requests cancellation; the Driver still *)
(* ends and tries its terminal write. A terminal record ends the owner.   *)
Heartbeat(o) ==
  LET i == oinv[o] IN
  /\ Heartbeating(o)
  /\ ~paused[o]
  /\ IF ClaimOk(i, o, "expect")
       THEN IF rec[i].st = Open
              THEN /\ TakeClaim(i, o)
                   /\ due' = [due EXCEPT ![o] = clock + Renew]
                   /\ lastClaim' = [lastClaim EXCEPT ![o] = clock]
                   /\ UNCHANGED <<opc, hb>>
              ELSE /\ ClaimThenRelease(i, o)
                   /\ opc' = [opc EXCEPT ![o] = "gone"]
                   /\ hb' = [hb EXCEPT ![o] = FALSE]
                   /\ UNCHANGED <<due, lastClaim>>
       ELSE /\ hb' = [hb EXCEPT ![o] = FALSE]
            /\ UNCHANGED <<claim, sup, opc, due, lastClaim>>
  /\ UNCHANGED <<clock, rec, oinv, paused, out, leaseVars, sweepVars, ghostVars>>

DriverDone(o, x) ==
  /\ opc[o] = "run"
  /\ ~paused[o]
  /\ opc' = [opc EXCEPT ![o] = "fin"]
  /\ out' = [out EXCEPT ![o] = x]
  /\ UNCHANGED <<clock, storeVars, oinv, hb, due, paused, lastClaim, leaseVars, sweepVars, ghostVars>>

(* update() in finish() first calls renewClaim(force), then store.update. *)
(* A refused claim leaves the owner in "fin" to retry.                    *)
FinRenew(o) ==
  LET i == oinv[o]
      mode == IF o \in Takers THEN "force" ELSE "expect" IN
  /\ opc[o] = "fin"
  /\ ~paused[o]
  /\ IF ClaimOk(i, o, mode)
       THEN IF rec[i].st = Open
              THEN /\ TakeClaim(i, o)
                   /\ opc' = [opc EXCEPT ![o] = "write"]
                   /\ hb' = [hb EXCEPT ![o] = TRUE]
                   /\ due' = [due EXCEPT ![o] = clock + Renew]
                   /\ lastClaim' = [lastClaim EXCEPT ![o] = clock]
              ELSE /\ ClaimThenRelease(i, o)
                   /\ opc' = [opc EXCEPT ![o] = "gone"]
                   /\ hb' = [hb EXCEPT ![o] = FALSE]
                   /\ UNCHANGED <<due, lastClaim>>
       ELSE /\ hb' = [hb EXCEPT ![o] = FALSE]
            /\ UNCHANGED <<claim, sup, opc, due, lastClaim>>
  /\ UNCHANGED <<clock, rec, oinv, paused, out, leaseVars, sweepVars, ghostVars>>

(* store.update(id, { status }, claimId). A terminal record keeps its      *)
(* status. The journal counts the write as committed when the result has   *)
(* the status it wrote (terminalWriteCommitted).                           *)
FinWrite(o) ==
  LET i == oinv[o]
      ok == claim[i].id = o
      st == IF rec[i].st = Open THEN out[o] ELSE rec[i].st IN
  /\ opc[o] = "write"
  /\ ~paused[o]
  /\ IF ok
       THEN /\ rec' = [rec EXCEPT ![i].st = st]
            /\ ownerCommits' = IF st = out[o] THEN [ownerCommits EXCEPT ![i] = @ \cup {o}] ELSE ownerCommits
            /\ badWrite' = (badWrite \/ o \in sup[i])
            /\ opc' = [opc EXCEPT ![o] = "rel"]
            /\ hb' = [hb EXCEPT ![o] = FALSE]
       ELSE /\ opc' = [opc EXCEPT ![o] = "fin"]
            /\ UNCHANGED <<rec, ownerCommits, badWrite, hb>>
  /\ UNCHANGED <<clock, claim, sup, oinv, due, paused, lastClaim, out, leaseVars, sweepVars, sweepCommits, stole, failedLive, faults>>

OwnerRelease(o) ==
  /\ opc[o] = "rel"
  /\ ~paused[o]
  /\ ReleaseClaim(oinv[o], o)
  /\ opc' = [opc EXCEPT ![o] = "done"]
  /\ UNCHANGED <<clock, rec, sup, oinv, hb, due, paused, lastClaim, out, leaseVars, sweepVars, ghostVars>>

(* releaseClaim(): a hand-off that leaves the record open. *)
HandOff(o) ==
  /\ opc[o] = "run"
  /\ hb[o]
  /\ ~paused[o]
  /\ ReleaseClaim(oinv[o], o)
  /\ opc' = [opc EXCEPT ![o] = "gone"]
  /\ hb' = [hb EXCEPT ![o] = FALSE]
  /\ UNCHANGED <<clock, rec, sup, oinv, due, paused, lastClaim, out, leaseVars, sweepVars, ghostVars>>

Pause(o) ==
  /\ opc[o] \in {"claim0", "run", "fin", "write", "rel"}
  /\ ~paused[o]
  /\ faults < MaxFaults
  /\ faults' = faults + 1
  /\ paused' = [paused EXCEPT ![o] = TRUE]
  /\ UNCHANGED <<clock, storeVars, opc, oinv, hb, due, lastClaim, out, leaseVars, sweepVars,
                 ownerCommits, sweepCommits, badWrite, stole, failedLive>>

Resume(o) ==
  /\ opc[o] /= "crashed"
  /\ paused[o]
  /\ paused' = [paused EXCEPT ![o] = FALSE]
  /\ UNCHANGED <<clock, storeVars, opc, oinv, hb, due, lastClaim, out, leaseVars, sweepVars, ghostVars>>

Crash(o) ==
  /\ opc[o] \in {"claim0", "run", "fin", "write", "rel"}
  /\ clock <= CrashBy
  /\ faults < MaxFaults
  /\ faults' = faults + 1
  /\ opc' = [opc EXCEPT ![o] = "crashed"]
  /\ paused' = [paused EXCEPT ![o] = FALSE]
  /\ hb' = [hb EXCEPT ![o] = FALSE]
  /\ UNCHANGED <<clock, storeVars, oinv, due, lastClaim, out, leaseVars, sweepVars,
                 ownerCommits, sweepCommits, badWrite, stole, failedLive>>

-----------------------------------------------------------------------------
(* The sweep Lease, as LeaseStore: acquire when free or expired, renew by  *)
(* the holder while live (the end never moves earlier). validUntil counts  *)
(* from the clock before the call. A refused renew drops the Lease and     *)
(* aborts the run, as does a renew that lands after validUntil.            *)

CanRecover(s) == held[s] /\ ~aborted[s] /\ clock < validUntil[s]

LeaseStart(s) ==
  /\ lcall[s] = "none"
  /\ ~lsent[s]
  /\ lcall' = [lcall EXCEPT ![s] = IF held[s] THEN "ren" ELSE "acq"]
  /\ lsent' = [lsent EXCEPT ![s] = TRUE]
  /\ t0' = [t0 EXCEPT ![s] = clock]
  /\ aborted' = [aborted EXCEPT ![s] = @ \/ (held[s] /\ clock >= validUntil[s])]
  /\ UNCHANGED <<clock, storeVars, ownerVars, held, validUntil, slease, spc, sinv, srid, sok, nextRec, ghostVars>>

LeaseLand(s) ==
  /\ lcall[s] /= "none"
  /\ lcall' = [lcall EXCEPT ![s] = "none"]
  /\ t0' = [t0 EXCEPT ![s] = 0]
  /\ UNCHANGED lsent
  /\ IF lcall[s] = "acq"
       THEN IF slease.holder = NoServer \/ slease.exp <= clock
              THEN /\ slease' = [holder |-> s, exp |-> clock + SweepTTL]
                   /\ held' = [held EXCEPT ![s] = TRUE]
                   /\ validUntil' = [validUntil EXCEPT ![s] = t0[s] + SweepTTL]
                   /\ UNCHANGED aborted
              ELSE /\ held' = [held EXCEPT ![s] = FALSE]
                   /\ aborted' = [aborted EXCEPT ![s] = TRUE]
                   /\ validUntil' = [validUntil EXCEPT ![s] = 0]
                   /\ UNCHANGED slease
       ELSE IF slease.holder = s /\ clock < slease.exp
              THEN /\ slease' = [slease EXCEPT !.exp = IF clock + SweepTTL > @ THEN clock + SweepTTL ELSE @]
                   /\ validUntil' = [validUntil EXCEPT ![s] = t0[s] + SweepTTL]
                   /\ aborted' = [aborted EXCEPT ![s] = @ \/ clock >= validUntil[s]]
                   /\ UNCHANGED held
              ELSE /\ held' = [held EXCEPT ![s] = FALSE]
                   /\ aborted' = [aborted EXCEPT ![s] = TRUE]
                   /\ validUntil' = [validUntil EXCEPT ![s] = 0]
                   /\ UNCHANGED slease
  /\ UNCHANGED <<clock, storeVars, ownerVars, spc, sinv, srid, sok, nextRec, ghostVars>>

-----------------------------------------------------------------------------
(* One sweep run fails one Invocation: list and recover() and canRecover() *)
(* then claim with a fresh recovery_ id, canRecover(), getSummary,        *)
(* status check and canRecover(), update failed, release.                 *)

(* An owner whose Driver runs under a claim it still has a right to. An *)
(* owner before its first claim has no Driver yet: its claim reads the   *)
(* failed record and stops.                                              *)
Entitled(o, i) ==
  /\ oinv[o] = i
  /\ o \notin sup[i]
  /\ Heartbeating(o)

OwnersStalled(i) == \A o \in Owners : Entitled(o, i) => StallOf(o) >= Lease

SweepStart(s, i) ==
  /\ spc[s] = "idle"
  /\ held[s]
  /\ clock < validUntil[s]
  /\ rec[i].st = Open
  /\ clock - rec[i].at > Grace
  /\ nextRec < MaxRec
  /\ spc' = [spc EXCEPT ![s] = "claim"]
  /\ sinv' = [sinv EXCEPT ![s] = i]
  /\ aborted' = [aborted EXCEPT ![s] = FALSE]
  /\ UNCHANGED <<clock, storeVars, ownerVars, leaseVars, srid, sok, nextRec, ghostVars>>

(* The model takes a recovery id only when the claim succeeds, and a     *)
(* sweep claim waits while MaxRec ids are used (a bound of the model).   *)
SweepClaimLand(s) ==
  LET i == sinv[s]
      rid == Cardinality(Owners) + nextRec + 1 IN
  /\ spc[s] = "claim"
  /\ nextRec < MaxRec
  /\ IF ClaimOk(i, rid, "plain")
       THEN /\ TakeClaim(i, rid)
            /\ nextRec' = nextRec + 1
            /\ srid' = [srid EXCEPT ![s] = rid]
            /\ stole' = (stole \/ (claim[i].id /= None /\ claim[i].exp > clock))
            /\ sok' = [sok EXCEPT ![s] = OwnersStalled(i)]
            /\ spc' = [spc EXCEPT ![s] = IF CanRecover(s) THEN "read" ELSE "rel"]
       ELSE /\ spc' = [spc EXCEPT ![s] = "idle"]
            /\ UNCHANGED <<claim, sup, nextRec, srid, stole, sok>>
  /\ UNCHANGED <<clock, rec, ownerVars, leaseVars, aborted, sinv, ownerCommits, sweepCommits, badWrite, failedLive, faults>>

SweepReadLand(s) ==
  /\ spc[s] = "read"
  /\ spc' = [spc EXCEPT ![s] = IF CanRecover(s) /\ rec[sinv[s]].st = Open THEN "upd" ELSE "rel"]
  /\ UNCHANGED <<clock, storeVars, ownerVars, leaseVars, aborted, sinv, srid, sok, nextRec, ghostVars>>

SweepUpdateLand(s) ==
  LET i == sinv[s]
      ok == claim[i].id = srid[s]
      st == IF rec[i].st = Open THEN "failed" ELSE rec[i].st
      commit == ok /\ st = "failed" IN
  /\ spc[s] = "upd"
  /\ rec' = IF ok THEN [rec EXCEPT ![i].st = st] ELSE rec
  /\ sweepCommits' = IF commit THEN [sweepCommits EXCEPT ![i] = @ + 1] ELSE sweepCommits
  /\ failedLive' = (failedLive \/ (commit /\ ~sok[s]))
  /\ badWrite' = (badWrite \/ (ok /\ srid[s] \in sup[i]))
  /\ spc' = [spc EXCEPT ![s] = "rel"]
  /\ UNCHANGED <<clock, claim, sup, ownerVars, leaseVars, aborted, sinv, srid, sok, nextRec, ownerCommits, stole, faults>>

SweepReleaseLand(s) ==
  /\ spc[s] = "rel"
  /\ ReleaseClaim(sinv[s], srid[s])
  /\ spc' = [spc EXCEPT ![s] = "idle"]
  /\ srid' = [srid EXCEPT ![s] = None]
  /\ sok' = [sok EXCEPT ![s] = FALSE]
  /\ UNCHANGED <<clock, rec, sup, ownerVars, leaseVars, aborted, sinv, nextRec, ghostVars>>

-----------------------------------------------------------------------------

Tick ==
  /\ clock < MaxClock
  /\ \A o \in Owners : Blocks(o) => clock < due[o]
  /\ clock' = clock + 1
  /\ lsent' = [s \in Servers |-> FALSE]
  /\ UNCHANGED <<storeVars, ownerVars, held, validUntil, lcall, t0, slease, sweepVars, ghostVars>>

OwnerNext(o) ==
  \/ \E i \in Invs : Create(o, i)
  \/ FirstClaim(o)
  \/ Heartbeat(o)
  \/ \E x \in Terminal : DriverDone(o, x)
  \/ FinRenew(o)
  \/ FinWrite(o)
  \/ OwnerRelease(o)
  \/ HandOff(o)
  \/ Pause(o)
  \/ Resume(o)
  \/ Crash(o)

SweepNext(s) ==
  \/ LeaseStart(s)
  \/ LeaseLand(s)
  \/ \E i \in Invs : SweepStart(s, i)
  \/ SweepClaimLand(s)
  \/ SweepReadLand(s)
  \/ SweepUpdateLand(s)
  \/ SweepReleaseLand(s)

Next ==
  \/ Tick
  \/ \E o \in Owners : OwnerNext(o)
  \/ \E s \in Servers : SweepNext(s)

Spec == Init /\ [][Next]_vars

Symmetry == Permutations(Servers)

(* The state that TLC compares. due, lastClaim and out are dead outside   *)
(* the steps that read them, so the view sets them to one value there.   *)
View ==
  <<clock, storeVars, opc, oinv, hb,
    [o \in Owners |-> IF opc[o] = "claim0" \/ Heartbeating(o) THEN due[o] ELSE 0],
    paused,
    [o \in Owners |-> IF Heartbeating(o) THEN lastClaim[o] ELSE 0],
    [o \in Owners |-> IF opc[o] \in {"fin", "write"} THEN out[o] ELSE "none"],
    leaseVars, sweepVars, ghostVars>>

-----------------------------------------------------------------------------
(* Invariants. *)

(* A superseded claim id never holds the claim again. *)
NoReclaimAfterSupersede == \A i \in Invs : claim[i].id \notin sup[i]

(* No update by a superseded claim id succeeds. *)
NoWriteAfterSupersede == ~badWrite

(* The sweep claims only when the claim in the store is absent or expired. *)
SweepNeverStealsLiveClaim == ~stole

(* When a sweep failed write commits, every owner that still had a right   *)
(* to the Invocation had not claimed for at least Lease ticks when the     *)
(* sweep claim landed. Under the timing assumption that owner missed its   *)
(* heartbeat by Lease - Renew ticks or more. A crashed owner has no right. *)
SweepFailsOnlyStalledOwners == ~failedLive

(* At most one server can recover. *)
AtMostOneSweeper == \A s1, s2 \in Servers : s1 /= s2 => ~(CanRecover(s1) /\ CanRecover(s2))

(* The sweep fails an Invocation at most once. *)
FailedAtMostOnce == \A i \in Invs : sweepCommits[i] <= 1

(* At most one terminal write per Invocation commits, sweep or owner. *)
TerminalOnce == \A i \in Invs : Cardinality(ownerCommits[i]) + sweepCommits[i] <= 1

(* No two owners both commit the outcome of their Driver. *)
NoDoubleCompletion == \A i \in Invs : Cardinality(ownerCommits[i]) <= 1

=============================================================================
