type W = "w1" | "w2";
type R = "r1" | "r2";
type Actor = W | R;
type WPc = "idle" | "mkIntent" | "gate" | "check" | "rmdirReaders" | "critical" | "release" | "rmIntent" | "rmdirWriters";
type RPc = "idle" | "lstatGate" | "gate" | "lstatWriters2" | "mkReaders" | "openReader" | "release" | "releaseRetry"
  | "reading" | "rmReader" | "cleanupGate" | "cleanupRmdir" | "cleanupRelease";

let gate: Actor | null = null;
let readersDir = false;
let readerFile = { r1: false, r2: false };
let writersDir = false;
let intent = { w1: false, w2: false };
let wpc = { w1: "idle" as WPc, w2: "idle" as WPc };
let rpc = { r1: "idle" as RPc, r2: "idle" as RPc };
let sawWriters = { r1: false, r2: false };

export const wEnsureIntents = (w: W) => {
  if (wpc[w] !== "idle") return;
  writersDir = true;
  wpc[w] = "mkIntent";
};
export const wMkIntent = (w: W) => {
  if (wpc[w] !== "mkIntent") return;
  if (!writersDir) { wpc[w] = "idle"; return; }
  intent[w] = true;
  wpc[w] = "gate";
};
export const wGate = (w: W) => {
  if (wpc[w] !== "gate" || gate !== null) return;
  gate = w;
  wpc[w] = "check";
};
export const wGateTimeout = (w: W) => {
  if (wpc[w] !== "gate" || gate === null) return;
  wpc[w] = "rmIntent";
};
export const wCheck = (w: W) => {
  if (wpc[w] !== "check") return;
  if (readerFile.r1 || readerFile.r2) return;
  wpc[w] = "rmdirReaders";
};
export const wCheckTimeout = (w: W) => {
  if (wpc[w] !== "check" || !(readerFile.r1 || readerFile.r2)) return;
  wpc[w] = "release";
};
export const wRmdirReaders = (w: W) => {
  if (wpc[w] !== "rmdirReaders") return;
  if (!readerFile.r1 && !readerFile.r2) readersDir = false;
  wpc[w] = "critical";
};
export const wLeave = (w: W) => {
  if (wpc[w] !== "critical") return;
  wpc[w] = "release";
};
export const wRelease = (w: W) => {
  if (wpc[w] !== "release") return;
  gate = null;
  wpc[w] = "rmIntent";
};
export const wRmIntent = (w: W) => {
  if (wpc[w] !== "rmIntent") return;
  intent[w] = false;
  wpc[w] = "rmdirWriters";
};
export const wRmdirWriters = (w: W) => {
  if (wpc[w] !== "rmdirWriters") return;
  if (!intent.w1 && !intent.w2) writersDir = false;
  wpc[w] = "idle";
};

export const rLstatWriters = (r: R) => {
  if (rpc[r] !== "idle") return;
  sawWriters[r] = writersDir;
  rpc[r] = "lstatGate";
};
export const rLstatGate = (r: R) => {
  if (rpc[r] !== "lstatGate") return;
  rpc[r] = sawWriters[r] || gate !== null ? "idle" : "gate";
};
export const rGate = (r: R) => {
  if (rpc[r] !== "gate" || gate !== null) return;
  gate = r;
  rpc[r] = "lstatWriters2";
};
export const rGateTimeout = (r: R) => {
  if (rpc[r] !== "gate" || gate === null) return;
  rpc[r] = "idle";
};
export const rLstatWriters2 = (r: R) => {
  if (rpc[r] !== "lstatWriters2") return;
  rpc[r] = writersDir ? "releaseRetry" : "mkReaders";
};
export const rMkReaders = (r: R) => {
  if (rpc[r] !== "mkReaders") return;
  readersDir = true;
  rpc[r] = "openReader";
};
export const rOpenReader = (r: R) => {
  if (rpc[r] !== "openReader") return;
  if (!readersDir) { rpc[r] = "releaseRetry"; return; }
  readerFile[r] = true;
  rpc[r] = "release";
};
export const rRelease = (r: R) => {
  if (rpc[r] !== "release" && rpc[r] !== "releaseRetry") return;
  gate = null;
  rpc[r] = rpc[r] === "release" ? "reading" : "idle";
};
export const rLeave = (r: R) => {
  if (rpc[r] !== "reading") return;
  rpc[r] = "rmReader";
};
export const rRmReader = (r: R) => {
  if (rpc[r] !== "rmReader") return;
  readerFile[r] = false;
  rpc[r] = "cleanupGate";
};
export const rCleanupGate = (r: R) => {
  if (rpc[r] !== "cleanupGate") return;
  if (gate !== null) { rpc[r] = "idle"; return; }
  gate = r;
  rpc[r] = "cleanupRmdir";
};
export const rCleanupRmdir = (r: R) => {
  if (rpc[r] !== "cleanupRmdir") return;
  if (!readerFile.r1 && !readerFile.r2) readersDir = false;
  rpc[r] = "cleanupRelease";
};
export const rCleanupRelease = (r: R) => {
  if (rpc[r] !== "cleanupRelease") return;
  gate = null;
  rpc[r] = "idle";
};

export const writersExcludeEachOther = () => !(wpc.w1 === "critical" && wpc.w2 === "critical");
export const writerExcludesReaders = () =>
  !((wpc.w1 === "critical" || wpc.w2 === "critical") && (rpc.r1 === "reading" || rpc.r2 === "reading"));
export const readingMeansRegistered = () =>
  (rpc.r1 !== "reading" || (readerFile.r1 && readersDir)) && (rpc.r2 !== "reading" || (readerFile.r2 && readersDir));
