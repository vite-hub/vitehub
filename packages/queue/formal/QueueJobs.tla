----------------------------- MODULE QueueJobs -----------------------------
(***************************************************************************)
(* The job life cycle of the postgres Queue provider,                       *)
(* packages/queue/src/providers/postgres.ts.                                *)
(*                                                                         *)
(* Each SQL statement is one atomic step: claim (the update over the        *)
(* FOR UPDATE SKIP LOCKED select), the insert with ON CONFLICT on the       *)
(* partial unique index of (queue, idempotency_key), the ack (delete), the  *)
(* retry (update to pending), markDead, renew, and the revive of retry()    *)
(* and retryDead(). The ack, the retry, markDead, and renew have the guard  *)
(* locked_by = worker and attempts = claimed attempts, as in the code.      *)
(*                                                                         *)
(* A worker can have several deliveries in flight (concurrency), but never  *)
(* two of one job: the claim skips the ids in its running map. A delivery   *)
(* is claimed, then begins (the check of attempts > limit + 1, then the     *)
(* handler), then the handler ends, then the worker stores the result.      *)
(* Between two steps any other step can run.                                *)
(*                                                                         *)
(* A worker can crash and lose its deliveries. A claim expires only when    *)
(* its holder has no delivery of it in flight (crash), unless AllowPause is *)
(* TRUE: then a claim can also expire under a live delivery, as when the    *)
(* event loop blocks or renewals fail for longer than lockSeconds. Run_at   *)
(* is not modeled: every job is due, which allows more interleavings.       *)
(*                                                                         *)
(* retryDead() revives a dead row only when no live row and no newer dead   *)
(* row holds its key. retry() revives it when no live row holds its key.    *)
(* Both run the same update under the same unique index, so Revive(j) with  *)
(* the weaker filter of retry() covers both.                                *)
(***************************************************************************)
EXTENDS Integers, FiniteSets, TLC

CONSTANTS Workers, Keys, MaxSends, Limit, MaxCrashes, MaxRevives, AllowPause

None == "none"
NoKey == "nokey"
Jobs == 1..MaxSends
Gens == 0..MaxRevives
MaxAttempts == Limit + 2
Live == {"pending", "running"}

VARIABLES
  rows,       \* rows[j]: the row of job j; status "absent" before the insert and "deleted" after the ack.
              \* gen is not a column: it counts the revives of the row, so (gen, att) names one claim.
  inflight,   \* the deliveries that workers hold in memory
  sends,      \* the number of rows inserted
  crashes,    \* the number of crashes so far
  revives,    \* the number of revives so far
  runs,       \* runs[j][g]: handlers started for job j in generation g (a revive starts a generation)
  succeeded,  \* succeeded[j]: a handler of job j returned without error
  ranDead,    \* a handler started on a dead row
  staleWrite  \* a store step passed the guard for a claim that is not the last claim of the row

vars == <<rows, inflight, sends, crashes, revives, runs, succeeded, ranDead, staleWrite>>

Row == [status : {"absent", "pending", "running", "dead", "deleted"}, att : 0..MaxAttempts,
        by : Workers \cup {None}, locked : BOOLEAN, key : Keys \cup {NoKey}, gen : Gens]
Delivery == [w : Workers, j : Jobs, att : 1..MaxAttempts, gen : Gens,
             phase : {"claimed", "handling", "ok", "fail", "fatal"}]

TypeOK ==
  /\ rows \in [Jobs -> Row]
  /\ inflight \subseteq Delivery
  /\ sends \in 0..MaxSends
  /\ crashes \in 0..MaxCrashes
  /\ revives \in 0..MaxRevives
  /\ runs \in [Jobs -> [Gens -> Nat]]
  /\ succeeded \in [Jobs -> BOOLEAN]
  /\ ranDead \in BOOLEAN
  /\ staleWrite \in BOOLEAN

Init ==
  /\ rows = [j \in Jobs |-> [status |-> "absent", att |-> 0, by |-> None, locked |-> FALSE, key |-> NoKey, gen |-> 0]]
  /\ inflight = {}
  /\ sends = 0
  /\ crashes = 0
  /\ revives = 0
  /\ runs = [j \in Jobs |-> [g \in Gens |-> 0]]
  /\ succeeded = [j \in Jobs |-> FALSE]
  /\ ranDead = FALSE
  /\ staleWrite = FALSE

KeyHeld(k, self) == k /= NoKey /\ \E j \in Jobs \ {self} : rows[j].status \in Live /\ rows[j].key = k

(* The guard of every store step of a delivery: where locked_by = worker and attempts = claimed attempts. *)
Guard(d) == rows[d.j].status \notin {"absent", "deleted"} /\ rows[d.j].by = d.w /\ rows[d.j].att = d.att

(* Applies the update of delivery d when its guard passes, and notes a write by a stale claim. *)
Store(d, row) ==
  IF Guard(d)
  THEN /\ rows' = [rows EXCEPT ![d.j] = row]
       /\ staleWrite' = (staleWrite \/ rows[d.j].gen /= d.gen)
  ELSE UNCHANGED <<rows, staleWrite>>

Dead(d) == [rows[d.j] EXCEPT !.status = "dead", !.by = None, !.locked = FALSE]

(* insert ... on conflict (queue, idempotency_key) where idempotency_key is not null and status <> 'dead' *)
Send(k) ==
  /\ sends < MaxSends
  /\ ~KeyHeld(k, 0)
  /\ rows' = [rows EXCEPT ![sends + 1] = [@ EXCEPT !.status = "pending", !.key = k]]
  /\ sends' = sends + 1
  /\ UNCHANGED <<inflight, crashes, revives, runs, succeeded, ranDead, staleWrite>>

(* status = 'pending' or (status = 'running' and locked_until < now()), and id not in the running map *)
Claim(w, j) ==
  /\ \/ rows[j].status = "pending"
     \/ rows[j].status = "running" /\ ~rows[j].locked
  /\ rows[j].att < MaxAttempts
  /\ ~\E d \in inflight : d.w = w /\ d.j = j
  /\ rows' = [rows EXCEPT ![j] = [@ EXCEPT !.status = "running", !.att = @ + 1, !.by = w, !.locked = TRUE]]
  /\ inflight' = inflight \cup {[w |-> w, j |-> j, att |-> rows[j].att + 1, gen |-> rows[j].gen, phase |-> "claimed"]}
  /\ UNCHANGED <<sends, crashes, revives, runs, succeeded, ranDead, staleWrite>>

(* deliver(): if attempts > limit + 1, markDead without a run; else start the handler *)
Begin(d) ==
  /\ d \in inflight
  /\ d.phase = "claimed"
  /\ IF d.att > Limit + 1
     THEN /\ Store(d, Dead(d))
          /\ inflight' = inflight \ {d}
          /\ UNCHANGED <<runs, ranDead>>
     ELSE /\ inflight' = (inflight \ {d}) \cup {[d EXCEPT !.phase = "handling"]}
          /\ runs' = [runs EXCEPT ![d.j][d.gen] = @ + 1]
          /\ ranDead' = (ranDead \/ rows[d.j].status = "dead")
          /\ UNCHANGED <<rows, staleWrite>>
  /\ UNCHANGED <<sends, crashes, revives, succeeded>>

(* The handler returns, throws an error that a retry can fix, or throws one that it cannot fix. *)
Finish(d, result) ==
  /\ d \in inflight
  /\ d.phase = "handling"
  /\ inflight' = (inflight \ {d}) \cup {[d EXCEPT !.phase = result]}
  /\ succeeded' = IF result = "ok" THEN [succeeded EXCEPT ![d.j] = TRUE] ELSE succeeded
  /\ UNCHANGED <<rows, sends, crashes, revives, runs, ranDead, staleWrite>>

(* The delete after a success, or the update to pending or dead after a failure. *)
Save(d) ==
  /\ d \in inflight
  /\ d.phase \in {"ok", "fail", "fatal"}
  /\ Store(d, CASE d.phase = "ok" -> [rows[d.j] EXCEPT !.status = "deleted", !.by = None, !.locked = FALSE]
                [] d.phase = "fail" /\ d.att <= Limit -> [rows[d.j] EXCEPT !.status = "pending", !.by = None, !.locked = FALSE]
                [] OTHER -> Dead(d))
  /\ inflight' = inflight \ {d}
  /\ UNCHANGED <<sends, crashes, revives, runs, succeeded, ranDead>>

(* The renew interval of a live delivery. *)
Renew(d) ==
  /\ d \in inflight
  /\ d.phase \in {"claimed", "handling"}
  /\ Guard(d)
  /\ ~rows[d.j].locked
  /\ Store(d, [rows[d.j] EXCEPT !.locked = TRUE])
  /\ UNCHANGED <<inflight, sends, crashes, revives, runs, succeeded, ranDead>>

HeldByLiveDelivery(j) == \E d \in inflight : d.j = j /\ d.w = rows[j].by /\ d.att = rows[j].att /\ d.gen = rows[j].gen

(* locked_until passes. Without AllowPause, only the claim of a crashed delivery expires. *)
Expire(j) ==
  /\ rows[j].status = "running"
  /\ rows[j].locked
  /\ AllowPause \/ ~HeldByLiveDelivery(j)
  /\ rows' = [rows EXCEPT ![j].locked = FALSE]
  /\ UNCHANGED <<inflight, sends, crashes, revives, runs, succeeded, ranDead, staleWrite>>

Crash(w) ==
  /\ crashes < MaxCrashes
  /\ \E d \in inflight : d.w = w
  /\ inflight' = {d \in inflight : d.w /= w}
  /\ crashes' = crashes + 1
  /\ UNCHANGED <<rows, sends, revives, runs, succeeded, ranDead, staleWrite>>

(* set status = 'pending', attempts = 0 where status = 'dead', under the unique index of live keys *)
Revive(j) ==
  /\ revives < MaxRevives
  /\ rows[j].status = "dead"
  /\ ~KeyHeld(rows[j].key, j)
  /\ rows' = [rows EXCEPT ![j] = [@ EXCEPT !.status = "pending", !.att = 0, !.gen = @ + 1]]
  /\ revives' = revives + 1
  /\ UNCHANGED <<inflight, sends, crashes, runs, succeeded, ranDead, staleWrite>>

Next ==
  \/ \E k \in Keys \cup {NoKey} : Send(k)
  \/ \E w \in Workers, j \in Jobs : Claim(w, j)
  \/ \E d \in inflight : Begin(d) \/ Renew(d) \/ Save(d) \/ \E result \in {"ok", "fail", "fatal"} : Finish(d, result)
  \/ \E j \in Jobs : Expire(j) \/ Revive(j)
  \/ \E w \in Workers : Crash(w)

Spec == Init /\ [][Next]_vars

WorkerSymmetry == Permutations(Workers)

(* A row goes away only by the ack of a handler that returned. *)
NoLostJob == \A j \in Jobs : rows[j].status = "deleted" => succeeded[j]

(* No handler starts on a dead row. *)
DeadNeverRuns == ~ranDead

(* A worker whose claim another claim replaced cannot ack, retry, kill, or renew the job. *)
LostClaimHasNoEffect == ~staleWrite

(* At most one pending or running row for each idempotency key. *)
OneLiveJobPerKey == \A k \in Keys : Cardinality({j \in Jobs : rows[j].status \in Live /\ rows[j].key = k}) <= 1

(* At most retries.limit + 1 handler runs for each job and generation, with crashes. *)
DeliveryBound == \A j \in Jobs, g \in Gens : runs[j][g] <= Limit + 1

(* At most one handler of a job runs at once. *)
OneHandlerPerJob == \A j \in Jobs : Cardinality({d \in inflight : d.j = j /\ d.phase = "handling"}) <= 1
=============================================================================
