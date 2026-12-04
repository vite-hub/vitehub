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
(* refund(): read the generation of the current window, read :refunds and  *)
(* :rejected, read the counter, and increment :refunds when                *)
(* count - refunds - rejected > 0. reset(): increment the generation.      *)
(*                                                                         *)
(* Each caller sends one request and can refund it once. A caller holds a  *)
(* slot from an allowed decision until its refund ends. A caller that does *)
(* not refund holds its slot until the window ends.                        *)
(*                                                                         *)
(* RefundCrosses lets a reset or the end of the window come between a      *)
(* request and the start of its refund. RefundRejected lets a rejected     *)
(* caller call refund, which the docs tell callers not to do.              *)
(*                                                                         *)
(* Not modeled: KV errors and timeouts, keys that expire while an          *)
(* operation on them is in flight, and clocks that differ between servers. *)
(***************************************************************************)
EXTENDS Integers, FiniteSets, TLC

CONSTANTS Callers, Limits, MaxWindow, MaxResets, RefundCrosses, RefundRejected

N == Cardinality(Callers)
Windows == 0..MaxWindow
Gens == 0..MaxResets
None == -1
Max(a, b) == IF a > b THEN a ELSE b

HoldStates == {"holding", "refCredits", "refCount", "refIncr"}
States == {"idle", "credits", "rejectWrite", "rejected", "released"} \cup HoldStates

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
  fw, fg,     \* the counter key that the refund of c uses
  fR, fJ,     \* :refunds and :rejected as refund() of c read them
  res,        \* res[c]: the decision of the request of c
  allowedOn,  \* allowedOn[w][g]: allowed decisions on a counter key
  lastRem,    \* lastRem[w][g]: remaining of the last allowed decision
  refAtRem,   \* refAtRem[w][g]: :refunds when that decision was made
  check       \* what the last step saw, for the step invariants

vars == <<limit, now, gen, cnt, ref, rej, pc, kw, kg, rR, rJ, fw, fg, fR, fJ, res, allowedOn, lastRem, refAtRem, check>>

Zero == [w \in Windows |-> [g \in Gens |-> 0]]

Held(w, g) == Cardinality({c \in Callers : pc[c] \in HoldStates /\ res[c].allowed /\ kw[c] = w /\ kg[c] = g})

TypeOK ==
  /\ limit \in Limits
  /\ now \in Windows
  /\ gen \in [Windows -> Gens]
  /\ cnt \in [Windows -> [Gens -> 0..N]]
  /\ ref \in [Windows -> [Gens -> 0..N]]
  /\ rej \in [Windows -> [Gens -> 0..N]]
  /\ pc \in [Callers -> States]
  /\ kw \in [Callers -> Windows] /\ kg \in [Callers -> Gens]
  /\ fw \in [Callers -> Windows] /\ fg \in [Callers -> Gens]
  /\ rR \in [Callers -> None..N] /\ rJ \in [Callers -> None..N]
  /\ fR \in [Callers -> None..N] /\ fJ \in [Callers -> None..N]

Init ==
  /\ limit \in Limits
  /\ now = 0
  /\ gen = [w \in Windows |-> 0]
  /\ cnt = Zero /\ ref = Zero /\ rej = Zero /\ allowedOn = Zero
  /\ pc = [c \in Callers |-> "idle"]
  /\ kw = [c \in Callers |-> 0] /\ kg = [c \in Callers |-> 0]
  /\ fw = [c \in Callers |-> 0] /\ fg = [c \in Callers |-> 0]
  /\ rR = [c \in Callers |-> None] /\ rJ = [c \in Callers |-> None]
  /\ fR = [c \in Callers |-> None] /\ fJ = [c \in Callers |-> None]
  /\ res = [c \in Callers |-> NoResult]
  /\ lastRem = [w \in Windows |-> [g \in Gens |-> None]]
  /\ refAtRem = Zero
  /\ check = NoCheck

Quiet == check' = NoCheck

Tick ==
  /\ now < MaxWindow
  /\ now' = now + 1
  /\ Quiet
  /\ UNCHANGED <<limit, gen, cnt, ref, rej, pc, kw, kg, rR, rJ, fw, fg, fR, fJ, res, allowedOn, lastRem, refAtRem>>

Reset ==
  /\ gen[now] < MaxResets
  /\ gen' = [gen EXCEPT ![now] = @ + 1]
  /\ Quiet
  /\ UNCHANGED <<limit, now, cnt, ref, rej, pc, kw, kg, rR, rJ, fw, fg, fR, fJ, res, allowedOn, lastRem, refAtRem>>

ConsumeReadGeneration(c) ==
  /\ pc[c] = "idle"
  /\ pc' = [pc EXCEPT ![c] = "credits"]
  /\ kw' = [kw EXCEPT ![c] = now]
  /\ kg' = [kg EXCEPT ![c] = gen[now]]
  /\ Quiet
  /\ UNCHANGED <<limit, now, gen, cnt, ref, rej, rR, rJ, fw, fg, fR, fJ, res, allowedOn, lastRem, refAtRem>>

ConsumeReadRefunds(c) ==
  /\ pc[c] = "credits" /\ rR[c] = None
  /\ rR' = [rR EXCEPT ![c] = ref[kw[c]][kg[c]]]
  /\ Quiet
  /\ UNCHANGED <<limit, now, gen, cnt, ref, rej, pc, kw, kg, rJ, fw, fg, fR, fJ, res, allowedOn, lastRem, refAtRem>>

ConsumeReadRejected(c) ==
  /\ pc[c] = "credits" /\ rJ[c] = None
  /\ rJ' = [rJ EXCEPT ![c] = rej[kw[c]][kg[c]]]
  /\ Quiet
  /\ UNCHANGED <<limit, now, gen, cnt, ref, rej, pc, kw, kg, rR, fw, fg, fR, fJ, res, allowedOn, lastRem, refAtRem>>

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
            /\ refAtRem' = [refAtRem EXCEPT ![w][g] = ref[w][g]]
            /\ check' = [overstated |-> remaining > limit - (Held(w, g) + 1),
                         falseReject |-> FALSE,
                         rise |-> lastRem[w][g] /= None /\ refAtRem[w][g] = ref[w][g] /\ remaining > lastRem[w][g]]
       ELSE /\ pc' = [pc EXCEPT ![c] = "rejectWrite"]
            /\ res' = [res EXCEPT ![c] = [allowed |-> FALSE, remaining |-> 0]]
            /\ check' = [NoCheck EXCEPT !.falseReject = Held(w, g) < limit]
            /\ UNCHANGED <<allowedOn, lastRem, refAtRem>>
  /\ UNCHANGED <<limit, now, gen, ref, rej, kw, kg, rR, rJ, fw, fg, fR, fJ>>

ConsumeWriteRejected(c) ==
  /\ pc[c] = "rejectWrite"
  /\ rej' = [rej EXCEPT ![kw[c]][kg[c]] = @ + 1]
  /\ pc' = [pc EXCEPT ![c] = "rejected"]
  /\ Quiet
  /\ UNCHANGED <<limit, now, gen, cnt, ref, kw, kg, rR, rJ, fw, fg, fR, fJ, res, allowedOn, lastRem, refAtRem>>

MayRefund(c) ==
  \/ pc[c] = "holding" /\ (RefundCrosses \/ (now = kw[c] /\ gen[now] = kg[c]))
  \/ pc[c] = "rejected" /\ RefundRejected

RefundReadGeneration(c) ==
  /\ MayRefund(c)
  /\ pc' = [pc EXCEPT ![c] = "refCredits"]
  /\ fw' = [fw EXCEPT ![c] = now]
  /\ fg' = [fg EXCEPT ![c] = gen[now]]
  /\ Quiet
  /\ UNCHANGED <<limit, now, gen, cnt, ref, rej, kw, kg, rR, rJ, fR, fJ, res, allowedOn, lastRem, refAtRem>>

RefundReadRefunds(c) ==
  /\ pc[c] = "refCredits" /\ fR[c] = None
  /\ fR' = [fR EXCEPT ![c] = ref[fw[c]][fg[c]]]
  /\ Quiet
  /\ UNCHANGED <<limit, now, gen, cnt, ref, rej, pc, kw, kg, rR, rJ, fw, fg, fJ, res, allowedOn, lastRem, refAtRem>>

RefundReadRejected(c) ==
  /\ pc[c] = "refCredits" /\ fJ[c] = None
  /\ fJ' = [fJ EXCEPT ![c] = rej[fw[c]][fg[c]]]
  /\ Quiet
  /\ UNCHANGED <<limit, now, gen, cnt, ref, rej, pc, kw, kg, rR, rJ, fw, fg, fR, res, allowedOn, lastRem, refAtRem>>

RefundReadCount(c) ==
  /\ pc[c] = "refCredits" /\ fR[c] /= None /\ fJ[c] /= None
  /\ pc' = [pc EXCEPT ![c] = IF cnt[fw[c]][fg[c]] - fR[c] - fJ[c] <= 0 THEN "released" ELSE "refIncr"]
  /\ Quiet
  /\ UNCHANGED <<limit, now, gen, cnt, ref, rej, kw, kg, rR, rJ, fw, fg, fR, fJ, res, allowedOn, lastRem, refAtRem>>

RefundIncrement(c) ==
  /\ pc[c] = "refIncr"
  /\ ref' = [ref EXCEPT ![fw[c]][fg[c]] = @ + 1]
  /\ pc' = [pc EXCEPT ![c] = "released"]
  /\ Quiet
  /\ UNCHANGED <<limit, now, gen, cnt, rej, kw, kg, rR, rJ, fw, fg, fR, fJ, res, allowedOn, lastRem, refAtRem>>

Next ==
  \/ Tick
  \/ Reset
  \/ \E c \in Callers :
       \/ ConsumeReadGeneration(c)
       \/ ConsumeReadRefunds(c)
       \/ ConsumeReadRejected(c)
       \/ ConsumeIncrement(c)
       \/ ConsumeWriteRejected(c)
       \/ RefundReadGeneration(c)
       \/ RefundReadRefunds(c)
       \/ RefundReadRejected(c)
       \/ RefundReadCount(c)
       \/ RefundIncrement(c)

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

(* remaining of allowed decisions on a key does not rise without a refund. *)
RemainingNeverRisesWithoutRefund == ~check.rise
=============================================================================
