-------------------------- MODULE QueueJobsPause --------------------------
(***************************************************************************)
(* QueueJobs with AllowPause = TRUE: a claim can expire while its holder   *)
(* is alive, as when the event loop blocks for longer than lockSeconds.    *)
(* Then two handlers of one job can run at once, and a late delivery can   *)
(* start its handler on a row that another worker marked dead, as the docs *)
(* say. The other invariants still hold.                                   *)
(***************************************************************************)
EXTENDS QueueJobs
=============================================================================
