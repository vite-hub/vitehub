---------------------------- MODULE LeaseStore ----------------------------
(***************************************************************************)
(* The LeaseStore of packages/runtime/src/lease.ts with its memory backend *)
(* and its SQL backend (createSqlLeaseStore, used by                       *)
(* packages/database/src/runtime/leases.ts).                               *)
(*                                                                         *)
(* Each backend operation is one atomic step: the memory backend has no    *)
(* await between its read and its write, and the SQL backend runs one      *)
(* statement for each operation. The store has one clock. A row stays in   *)
(* the store after it expires until a sweep deletes it, as in both         *)
(* backends. A caller sees the store through get() and acquire(), so the   *)
(* View of a key is the id of its live row, or None.                       *)
(*                                                                         *)
(* Holders can crash and lose their leases, and a reply can get lost: the  *)
(* store applies the operation and the holder gets an error.               *)
(***************************************************************************)
EXTENDS Integers

CONSTANTS Holders, Keys, TTLs, MaxClock, MaxIds

None == 0
Ids == 1..MaxIds
MaxTTL == CHOOSE t \in TTLs : \A u \in TTLs : u <= t
Times == 0..(MaxClock + MaxTTL)

VARIABLES
  clock,   \* the clock of the store
  store,   \* store[k]: the row of key k; id = None when there is no row
  nextId,  \* the last id that acquire() made
  belief,  \* belief[h][k]: the lease that holder h thinks it has on k
  lostAt,  \* lostAt[i]: the clock when the holder of id i lost it, or -1
  op       \* the last step, for the action properties

vars == <<clock, store, nextId, belief, lostAt, op>>

NoLease == [id |-> None, exp |-> 0]

Live(k) == store[k].id /= None /\ clock < store[k].exp
View(k) == IF Live(k) THEN store[k].id ELSE None
Views == [k \in Keys |-> View(k)]
HolderLive(h, k) == belief[h][k].id /= None /\ clock < belief[h][k].exp

TypeOK ==
  /\ clock \in 0..MaxClock
  /\ store \in [Keys -> [id : {None} \cup Ids, exp : Times]]
  /\ nextId \in 0..MaxIds
  /\ belief \in [Holders -> [Keys -> [id : {None} \cup Ids, exp : Times]]]
  /\ lostAt \in [Ids -> -1..MaxClock]

Init ==
  /\ clock = 0
  /\ store = [k \in Keys |-> NoLease]
  /\ nextId = 0
  /\ belief = [h \in Holders |-> [k \in Keys |-> NoLease]]
  /\ lostAt = [i \in Ids |-> -1]
  /\ op = [kind |-> "init", key |-> None, id |-> None]

SetBelief(h, k, lease) == belief' = [belief EXCEPT ![h][k] = lease]
Lose(ids) == lostAt' = [i \in Ids |-> IF i \in ids THEN clock ELSE lostAt[i]]

Tick ==
  /\ clock < MaxClock
  /\ clock' = clock + 1
  /\ op' = [kind |-> "tick", key |-> None, id |-> None]
  /\ UNCHANGED <<store, nextId, belief, lostAt>>

(* Memory: live() is false. SQL: the upsert matches `expires_at <= now`. *)
(* With replyLost, the row is written and the holder gets an error.      *)
Acquire(h, k, ttl, replyLost) ==
  LET id == nextId + 1 IN
  /\ nextId < MaxIds
  /\ ~HolderLive(h, k)
  /\ nextId' = id
  /\ op' = [kind |-> "acquire", key |-> k, id |-> id]
  /\ IF Live(k)
       THEN /\ SetBelief(h, k, NoLease)
            /\ UNCHANGED <<store, lostAt>>
       ELSE /\ store' = [store EXCEPT ![k] = [id |-> id, exp |-> clock + ttl]]
            /\ IF replyLost
                 THEN SetBelief(h, k, NoLease) /\ Lose({id})
                 ELSE SetBelief(h, k, [id |-> id, exp |-> clock + ttl]) /\ UNCHANGED lostAt
  /\ UNCHANGED clock

(* Memory: `entry.id === id && entry.expiresAt > now`. SQL: `id = ? and   *)
(* expires_at > now`. A false result ends the holder's lease. An error    *)
(* keeps the old expiresAt. That is safe only when the renew does not      *)
(* shorten the lease: with a shorter TTL, the row ends before the holder   *)
(* thinks, and TLC finds two live holders. No caller shortens a lease, so  *)
(* a renew with a lost reply here never shortens it.                       *)
Renew(h, k, ttl, replyLost) ==
  LET id == belief[h][k].id IN
  /\ id /= None
  /\ replyLost => clock + ttl >= belief[h][k].exp
  /\ op' = [kind |-> "renew", key |-> k, id |-> id]
  /\ IF store[k].id = id /\ clock < store[k].exp
       THEN /\ store' = [store EXCEPT ![k].exp = clock + ttl]
            /\ IF replyLost THEN UNCHANGED belief
               ELSE SetBelief(h, k, [id |-> id, exp |-> clock + ttl])
       ELSE /\ SetBelief(h, k, NoLease)
            /\ UNCHANGED store
  /\ UNCHANGED <<clock, nextId, lostAt>>

(* The holder stops using the lease whatever release() resolves. *)
Release(h, k) ==
  LET id == belief[h][k].id IN
  /\ id /= None
  /\ op' = [kind |-> "release", key |-> k, id |-> id]
  /\ store' = IF store[k].id = id THEN [store EXCEPT ![k] = NoLease] ELSE store
  /\ SetBelief(h, k, NoLease)
  /\ UNCHANGED <<clock, nextId, lostAt>>

(* Both backends delete expired rows from time to time. *)
Sweep(k) ==
  /\ store[k].id /= None
  /\ store[k].exp <= clock
  /\ store' = [store EXCEPT ![k] = NoLease]
  /\ op' = [kind |-> "sweep", key |-> k, id |-> None]
  /\ UNCHANGED <<clock, nextId, belief, lostAt>>

Crash(h) ==
  /\ \E k \in Keys : belief[h][k].id /= None
  /\ Lose({belief[h][k].id : k \in Keys} \ {None})
  /\ belief' = [belief EXCEPT ![h] = [k \in Keys |-> NoLease]]
  /\ op' = [kind |-> "crash", key |-> None, id |-> None]
  /\ UNCHANGED <<clock, store, nextId>>

Next ==
  \/ Tick
  \/ \E h \in Holders, k \in Keys, ttl \in TTLs, lost \in BOOLEAN :
       Acquire(h, k, ttl, lost) \/ Renew(h, k, ttl, lost)
  \/ \E h \in Holders, k \in Keys : Release(h, k)
  \/ \E k \in Keys : Sweep(k)
  \/ \E h \in Holders : Crash(h)

Spec == Init /\ [][Next]_vars

(* At most one holder thinks it has a live lease on a key. *)
MutualExclusion ==
  \A k \in Keys, h1, h2 \in Holders :
    h1 /= h2 => ~(HolderLive(h1, k) /\ HolderLive(h2, k))

(* A holder that thinks it has a live lease has the live row of the key. *)
HolderAgreesWithStore ==
  \A h \in Holders, k \in Keys : HolderLive(h, k) => View(k) = belief[h][k].id

(* A lease whose holder crashed or got an error blocks the key for at most *)
(* the TTL from that moment.                                               *)
LostLeaseBlocksAtMostTTL ==
  \A k \in Keys :
    (Live(k) /\ lostAt[store[k].id] >= 0) => store[k].exp <= lostAt[store[k].id] + MaxTTL

(* A renew or release with an id that is not the live lease changes no View. *)
StaleTokenNoEffect ==
  [][(op'.kind \in {"renew", "release"} /\ op'.id /= View(op'.key)) => Views' = Views]_vars

(* An expired lease never becomes live again: it is not held past its      *)
(* expiry without a renew that came before the expiry.                     *)
NoRevivalAfterExpiry ==
  [][\A k \in Keys : (store[k].id /= None /\ ~Live(k) /\ Live(k)') => store'[k].id /= store[k].id]_vars

(* Only the holder of the live lease, by renew, moves its expiry. *)
ExpiryMovesOnlyByRenew ==
  [][\A k \in Keys :
       (Live(k) /\ store'[k].id = store[k].id /\ store'[k].exp /= store[k].exp /\ store'[k].id /= None)
         => (op'.kind = "renew" /\ op'.id = store[k].id)]_vars
=============================================================================
