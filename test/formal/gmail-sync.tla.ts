type Proc = "a" | "b";
type Pc = "idle" | "acq1" | "setPending" | "acq2" | "clearPending" | "read" | "commit" | "checkPending" | "release" | "postCheck" | "reacq";

let lock: Proc | null = null;
let lockExpired = false;
let expiries = 0;
let pending = false;
let cursor = 0;
let maxCursor = 0;
let head = 0;
let pc = { a: "idle" as Pc, b: "idle" as Pc };
let listed = { a: 0, b: 0 };
let threw = { a: false, b: false };

const acquire = (who: Proc): boolean => {
  if (lock !== null && !lockExpired) return false;
  lock = who;
  lockExpired = false;
  return true;
};
const owns = (who: Proc) => lock === who && !lockExpired;

export const notify = (who: Proc) => {
  if (pc[who] !== "idle" || head >= 2) return;
  head += 1;
  threw[who] = false;
  pc[who] = "acq1";
};
export const expire = () => {
  if (lock === null || lockExpired || expiries >= 1) return;
  lockExpired = true;
  expiries += 1;
};
export const acquireFirst = (who: Proc) => {
  if (pc[who] !== "acq1") return;
  pc[who] = acquire(who) ? "clearPending" : "setPending";
};
export const markPending = (who: Proc) => {
  if (pc[who] !== "setPending") return;
  pending = true;
  pc[who] = "acq2";
};
export const acquireSecond = (who: Proc) => {
  if (pc[who] !== "acq2") return;
  pc[who] = acquire(who) ? "clearPending" : "idle";
};
export const clearPending = (who: Proc) => {
  if (pc[who] !== "clearPending") return;
  if (!owns(who)) { threw[who] = true; pc[who] = "release"; return; }
  pending = false;
  pc[who] = "read";
};
export const readHistory = (who: Proc) => {
  if (pc[who] !== "read") return;
  listed[who] = head;
  pc[who] = "commit";
};
export const commitCursor = (who: Proc) => {
  if (pc[who] !== "commit") return;
  if (!owns(who)) { threw[who] = true; pc[who] = "release"; return; }
  cursor = listed[who];
  if (cursor > maxCursor) maxCursor = cursor;
  pc[who] = "checkPending";
};
export const checkPending = (who: Proc) => {
  if (pc[who] !== "checkPending") return;
  pc[who] = pending ? "clearPending" : "release";
};
export const release = (who: Proc) => {
  if (pc[who] !== "release") return;
  if (lock === who) { lock = null; lockExpired = false; }
  pc[who] = "postCheck";
};
export const postCheck = (who: Proc) => {
  if (pc[who] !== "postCheck") return;
  pc[who] = pending ? "reacq" : "idle";
};
export const reacquire = (who: Proc) => {
  if (pc[who] !== "reacq") return;
  pc[who] = acquire(who) ? "clearPending" : "idle";
};

export const cursorNeverMovesBackward = () => cursor === maxCursor;
export const noNotificationLost = () =>
  !(pc.a === "idle" && pc.b === "idle" && !threw.a && !threw.b && cursor !== head);
