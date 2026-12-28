type Refresher = "r" | "s";
type Status = "connected" | "reauth_required" | "revoked";
type Pc = "read" | "claim" | "recheck" | "request" | "replace" | "setStatus" | "release" | "done";
type VPc = "claim" | "provider" | "replace" | "setStatus" | "release" | "done";
const RELEASE_ATTEMPTS = 3;
let failedDeletes = 0;

let rev = 1;
let tokenGen = 1;
let tokenIsMarker = false;
let status: Status = "connected";
let grantGen = 1;
let lease: "" | Refresher | "v" = "";
let leaseExpired = false;
let pc = { r: "read" as Pc, s: "read" as Pc };
let startGen = { r: 1, s: 1 };
let storedRev = { r: 0, s: 0 };
let newRev = { r: 0, s: 0 };
let result = { r: "" as "" | "ok" | "threw", s: "" as "" | "ok" | "threw" };
let keep = { r: false, s: false };
let vpc: VPc = "claim";
let vRev = 0;
let vResult: "" | "ok" | "threw" = "";

const setStatus = (next: Status, revision: number) => {
  if (rev !== revision) return false;
  status = next;
  return true;
};

export const read = (a: Refresher) => {
  if (pc[a] !== "read") return;
  if (status !== "connected" || tokenIsMarker) {
    result[a] = "threw";
    pc[a] = "done";
    return;
  }
  if (tokenGen !== startGen[a]) {
    result[a] = "ok";
    pc[a] = "done";
    return;
  }
  storedRev[a] = rev;
  pc[a] = "claim";
};

export const claim = (a: Refresher) => {
  if (pc[a] !== "claim") return;
  if (lease === "") {
    lease = a;
    leaseExpired = false;
    pc[a] = "recheck";
    return;
  }
  if (leaseExpired) {
    setStatus("reauth_required", storedRev[a]);
    result[a] = "threw";
    pc[a] = "done";
    return;
  }
  pc[a] = "read";
};

export const recheck = (a: Refresher) => {
  if (pc[a] !== "recheck") return;
  pc[a] = rev !== storedRev[a] ? "release" : "request";
  if (rev !== storedRev[a]) result[a] = "";
};

export const request = (a: Refresher, outcome: "ok" | "lost") => {
  if (pc[a] !== "request") return;
  const accepted = grantGen !== 0 && tokenGen === grantGen;
  if (accepted) grantGen += 1;
  if (accepted && outcome === "ok") {
    pc[a] = "replace";
    return;
  }
  if (!accepted && outcome === "ok") {
    result[a] = "threw";
    pc[a] = "release";
    return;
  }
  result[a] = "threw";
  const quarantined = setStatus("reauth_required", storedRev[a]);
  keep[a] = !quarantined && !setStatus("reauth_required", rev);
  pc[a] = "release";
};

export const replace = (a: Refresher) => {
  if (pc[a] !== "replace") return;
  if (rev !== storedRev[a]) {
    result[a] = tokenIsMarker ? "threw" : "ok";
    pc[a] = "release";
    return;
  }
  rev += 1;
  tokenGen = grantGen;
  tokenIsMarker = false;
  newRev[a] = rev;
  pc[a] = "setStatus";
};

export const markConnected = (a: Refresher) => {
  if (pc[a] !== "setStatus") return;
  const stored = setStatus("connected", newRev[a]);
  result[a] = stored || !tokenIsMarker ? "ok" : "threw";
  pc[a] = "release";
};

export const release = (a: Refresher, fails: boolean) => {
  if (pc[a] !== "release") return;
  if (!keep[a] && fails) {
    failedDeletes += 1;
    if (failedDeletes < RELEASE_ATTEMPTS) return;
  }
  if (!keep[a] && !fails && lease === a) {
    failedDeletes = 0;
    lease = "";
    leaseExpired = false;
  }
  pc[a] = result[a] === "" ? "read" : "done";
};

export const leaseTimesOut = () => {
  if (lease === "" || leaseExpired) return;
  leaseExpired = true;
};

export const vClaim = () => {
  if (vpc !== "claim") return;
  if (lease === "") {
    lease = "v";
    leaseExpired = false;
    vRev = rev;
    vpc = tokenIsMarker ? "setStatus" : "provider";
    return;
  }
  if (!leaseExpired) return;
  setStatus("reauth_required", rev);
  vResult = "threw";
  vpc = "done";
};

export const vProvider = (outcome: "ok" | "lost") => {
  if (vpc !== "provider") return;
  vRev = rev;
  grantGen = 0;
  if (outcome === "lost") {
    vResult = "threw";
    vpc = "done";
    return;
  }
  vpc = "replace";
};

export const vReplace = () => {
  if (vpc !== "replace") return;
  if (rev !== vRev) {
    vResult = "threw";
    vpc = "done";
    return;
  }
  rev += 1;
  tokenIsMarker = true;
  vRev = rev;
  vpc = "setStatus";
};

export const vSetStatus = () => {
  if (vpc !== "setStatus") return;
  if (!setStatus("revoked", vRev)) {
    vResult = "threw";
    vpc = "done";
    return;
  }
  vResult = "ok";
  vpc = "release";
};

export const vRelease = (fails: boolean) => {
  if (vpc !== "release") return;
  if (fails) {
    failedDeletes += 1;
    if (failedDeletes < RELEASE_ATTEMPTS) return;
  }
  if (!fails && lease === "v") {
    failedDeletes = 0;
    lease = "";
    leaseExpired = false;
  }
  vpc = "done";
};

const quiet = () => pc.r === "done" && pc.s === "done" && vpc === "done" && lease === "";

export const settledNormallyReleasesLease = () => failedDeletes === RELEASE_ATTEMPTS || (
  !(lease === "r" && pc.r === "done" && result.r === "ok") &&
  !(lease === "s" && pc.s === "done" && result.s === "ok") &&
  !(lease === "v" && vpc === "done" && vResult === "ok"));

export const connectedMeansLiveGrant = () => !quiet() || status !== "connected" || (!tokenIsMarker && tokenGen === grantGen);

export const revokedMeansMarker = () => !quiet() || status !== "revoked" || tokenIsMarker;

export const exhaustedRetriesKeepLease = () =>
  failedDeletes !== RELEASE_ATTEMPTS || lease !== "";
