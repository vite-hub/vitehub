---- MODULE ChangedUnchanged ----
EXTENDS Naturals

VARIABLES x, y, z

Init == x = 0 /\ y = [p \in {1, 2} |-> 0] /\ z = 0

Step ==
  /\ x < 2
  /\ IF x = 0
       THEN /\ z' = 1
            /\ y' = [y EXCEPT ![1] = 1]
       ELSE /\ z' = 0
            /\ UNCHANGED y
  /\ UNCHANGED <<x, y>>

Spec == Init /\ [][Step]_<<x, y, z>>

TypeOK == x \in 0..2
====
