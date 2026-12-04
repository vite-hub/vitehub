---------------------------- MODULE KVRateLimit ----------------------------
(***************************************************************************)
(* The fixed-window algorithm of kvRateLimitDriver() in                    *)
(* packages/rate-limit/src/drivers/kv.ts, as it is coded.                  *)
(*                                                                         *)
(* The KV store has atomic get and increment, and nothing else. Each KV    *)
(* call is one step, so the steps of different callers interleave between *)
(* any two calls. A counter key is a pair <<window, generation>>.           *)
(*                                                                         *)
(* consume(): read the generation of the current window, read :refunds and *)
(* :rejected in any order, increment the counter and decide, and when the  *)
(* request is over the limit, increment :rejected before it returns.       *)
(* refund(): increment :refunds of the counter key in the token of the    *)
(* allowed decision. It reads nothing, so a reset or the end of the window *)
(* can come before it. reset(): increment the generation.                 *)
(*                                                                         *)
(* Each caller sends one request. An allowed caller can refund it once. A  *)
(* rejected decision has no token, so it cannot refund. A caller holds a   *)
(* slot from an allowed decision until its refund lands.                   *)
(*                                                                         *)
(* RejectsOnlyWhenFull does not hold, by design: consume() reads :refunds  *)
(* before its increment, so a refund that lands after that read does not   *)
(* help it, and the request can be rejected while a slot is free.          *)
(*                                                                         *)
(* Not modeled: KV errors and timeouts, keys that expire while an          *)
(* operation on them is in flight, and clocks that differ between servers. *)
(***************************************************************************)
EXTENDS Integers, FiniteSets, TLC

CONSTANTS Callers, Limits, MaxWindow, MaxResets

N == Cardinality(Callers)
Windows == 0..MaxWindow
Gens == 0..MaxResets
None == -1
Max(a, b) == IF a > b THEN a ELSE b

States == {"idle", "credits", "holding", "rejectWrite", "rejected", "released"}

NoResult == [allowed |-> FALSE, remaining |-> None]
NoCheck == [overstated |-> FALSE, falseReject |-> FALSE, rise |-> FALSE]

VARIABLES
  limit,      \* the limit of the policy, fixed for a behavior
  now,        \* the current window
  gen,        \* gen[w]: the value of <window key>:generation
  cnt,        \* cnt[w][g]: the counter
  ref,        \* ref[w][g]: <counter key>:refunds
  rej,        \* rej[w][g]: <counter key>:rejected
  pc,         \* pc[c]: where caller c is
  kw, kg,     \* the counter key of the request of c
  rR, rJ,     \* :refunds and :rejected as consume() of c read them
  res,        \* res[c]: the decision of the request of c
  allowedOn,  \* allowedOn[w][g]: allowed decisions on a counter key
  lastRem,    \* lastRem[w][g]: remaining of the last allowed decision
  seenAtRem,  \* seenAtRem[w][g]: :refunds plus :rejected that decision read
  check       \* what the last step saw, for the step invariants

vars == <<limit, now, gen, cnt, ref, rej, pc, kw, kg, rR, rJ, res, allowedOn, lastRem, seenAtRem, check>>

Zero == [w \in Windows |-> [g \in Gens |-> 0]]

Held(w, g) == Cardinality({c \in Callers : pc[c] = "holding" /\ kw[c] = w /\ kg[c] = g})

TypeOK ==
  /\ limit \in Limits
  /\ now \in Windows
  /\ gen \in [Windows -> Gens]
  /\ cnt \in [Windows -> [Gens -> 0..N]]
  /\ ref \in [Windows -> [Gens -> 0..N]]
  /\ rej \in [Windows -> [Gens -> 0..N]]
  /\ pc \in [Callers -> States]
  /\ kw \in [Callers -> Windows] /\ kg \in [Callers -> Gens]
  /\ rR \in [Callers -> None..N] /\ rJ \in [Callers -> None..N]

Init ==
  /\ limit \in Limits
  /\ now = 0
  /\ gen = [w \in Windows |-> 0]
  /\ cnt = Zero /\ ref = Zero /\ rej = Zero /\ allowedOn = Zero
  /\ pc = [c \in Callers |-> "idle"]
  /\ kw = [c \in Callers |-> 0] /\ kg = [c \in Callers |-> 0]
  /\ rR = [c \in Callers |-> None] /\ rJ = [c \in Callers |-> None]
  /\ res = [c \in Callers |-> NoResult]
  /\ lastRem = [w \in Windows |-> [g \in Gens |-> None]]
  /\ seenAtRem = Zero
  /\ check = NoCheck

Quiet == check' = NoCheck

Tick ==
  /\ now < MaxWindow
  /\ now' = now + 1
  /\ Quiet
  /\ UNCHANGED <<limit, gen, cnt, ref, rej, pc, kw, kg, rR, rJ, res, allowedOn, lastRem, seenAtRem>>

Reset ==
  /\ gen[now] < MaxResets
  /\ gen' = [gen EXCEPT ![now] = @ + 1]
  /\ Quiet
  /\ UNCHANGED <<limit, now, cnt, ref, rej, pc, kw, kg, rR, rJ, res, allowedOn, lastRem, seenAtRem>>

ConsumeReadGeneration(c) ==
  /\ pc[c] = "idle"
  /\ pc' = [pc EXCEPT ![c] = "credits"]
  /\ kw' = [kw EXCEPT ![c] = now]
  /\ kg' = [kg EXCEPT ![c] = gen[now]]
  /\ Quiet
  /\ UNCHANGED <<limit, now, gen, cnt, ref, rej, rR, rJ, res, allowedOn, lastRem, seenAtRem>>

ConsumeReadRefunds(c) ==
  /\ pc[c] = "credits" /\ rR[c] = None
  /\ rR' = [rR EXCEPT ![c] = ref[kw[c]][kg[c]]]
  /\ Quiet
  /\ UNCHANGED <<limit, now, gen, cnt, ref, rej, pc, kw, kg, rJ, res, allowedOn, lastRem, seenAtRem>>

ConsumeReadRejected(c) ==
  /\ pc[c] = "credits" /\ rJ[c] = None
  /\ rJ' = [rJ EXCEPT ![c] = rej[kw[c]][kg[c]]]
  /\ Quiet
  /\ UNCHANGED <<limit, now, gen, cnt, ref, rej, pc, kw, kg, rR, res, allowedOn, lastRem, seenAtRem>>

(* count = increment(key); used = max(0, count - refunds);               *)
(* admitted = max(0, used - rejected); allowed when admitted <= limit.   *)
ConsumeIncrement(c) ==
  LET w == kw[c]
      g == kg[c]
      count == cnt[w][g] + 1
      admitted == Max(0, Max(0, count - rR[c]) - rJ[c])
      allowed == admitted <= limit
      remaining == limit - admitted
  IN
  /\ pc[c] = "credits" /\ rR[c] /= None /\ rJ[c] /= None
  /\ cnt' = [cnt EXCEPT ![w][g] = count]
  /\ IF allowed
       THEN /\ pc' = [pc EXCEPT ![c] = "holding"]
            /\ res' = [res EXCEPT ![c] = [allowed |-> TRUE, remaining |-> remaining]]
            /\ allowedOn' = [allowedOn EXCEPT ![w][g] = @ + 1]
            /\ lastRem' = [lastRem EXCEPT ![w][g] = remaining]
            /\ seenAtRem' = [seenAtRem EXCEPT ![w][g] = rR[c] + rJ[c]]
            /\ check' = [overstated |-> remaining > limit - (Held(w, g) + 1),
                         falseReject |-> FALSE,
                         rise |-> lastRem[w][g] /= None /\ rR[c] + rJ[c] <= seenAtRem[w][g] /\ remaining > lastRem[w][g]]
       ELSE /\ pc' = [pc EXCEPT ![c] = "rejectWrite"]
            /\ res' = [res EXCEPT ![c] = [allowed |-> FALSE, remaining |-> 0]]
            /\ check' = [NoCheck EXCEPT !.falseReject = Held(w, g) < limit]
            /\ UNCHANGED <<allowedOn, lastRem, seenAtRem>>
  /\ UNCHANGED <<limit, now, gen, ref, rej, kw, kg, rR, rJ>>

ConsumeWriteRejected(c) ==
  /\ pc[c] = "rejectWrite"
  /\ rej' = [rej EXCEPT ![kw[c]][kg[c]] = @ + 1]
  /\ pc' = [pc EXCEPT ![c] = "rejected"]
  /\ Quiet
  /\ UNCHANGED <<limit, now, gen, cnt, ref, kw, kg, rR, rJ, res, allowedOn, lastRem, seenAtRem>>

(* refund(): increment :refunds of the key in the token. *)
Refund(c) ==
  /\ pc[c] = "holding"
  /\ ref' = [ref EXCEPT ![kw[c]][kg[c]] = @ + 1]
  /\ pc' = [pc EXCEPT ![c] = "released"]
  /\ Quiet
  /\ UNCHANGED <<limit, now, gen, cnt, rej, kw, kg, rR, rJ, res, allowedOn, lastRem, seenAtRem>>

Next ==
  \/ Tick
  \/ Reset
  \/ \E c \in Callers :
       \/ ConsumeReadGeneration(c)
       \/ ConsumeReadRefunds(c)
       \/ ConsumeReadRejected(c)
       \/ ConsumeIncrement(c)
       \/ ConsumeWriteRejected(c)
       \/ Refund(c)

Spec == Init /\ [][Next]_vars

Symmetry == Permutations(Callers)

Keys == Windows \X Gens

(* Allowed decisions on a counter key minus the refunds that landed on it. *)
AdmittedMinusRefundedAtMostLimit == \A k \in Keys : allowedOn[k[1]][k[2]] - ref[k[1]][k[2]] <= limit

(* Callers that hold a slot on a counter key. *)
HeldAtMostLimit == \A k \in Keys : Held(k[1], k[2]) <= limit

RefundsAtMostAdmitted == \A k \in Keys : ref[k[1]][k[2]] <= allowedOn[k[1]][k[2]]

(* An allowed decision never reports more free slots than its key has. *)
RemainingNotOverstated == ~check.overstated

(* A request is rejected only when its key has no free slot. *)
RejectsOnlyWhenFull == ~check.falseReject

(* remaining of allowed decisions on a key, in increment order, rises     *)
(* only when the later decision read more credits. A decision that read  *)
(* :refunds before a refund landed reports less than the free slots, so  *)
(* the next one can report more without a new refund.                    *)
RemainingRisesOnlyWithNewCredits == ~check.rise
=============================================================================
