type Actor = "a" | "b" | "c";
type Pc = "idle" | "waiting" | "woken" | "holding";
type Id = 0 | 1 | 2;

let mapId: Id | null = null;
let created = 0;
let pendingWriters = [0, 0, 0];
let readers = [0, 0, 0];
let writer = [false, false, false];
let pc = { a: "idle" as Pc, b: "idle" as Pc, c: "idle" as Pc };
let exclusive = { a: false, b: false, c: false };
let fresh = { a: false, b: false, c: false };
let ref = { a: 0 as Id, b: 0 as Id, c: 0 as Id };

const tryAcquire = (p: Actor) => {
  const s = ref[p];
  if (writer[s] || (exclusive[p] ? readers[s] > 0 : pendingWriters[s] > 0)) {
    pc[p] = "waiting";
    return;
  }
  if (exclusive[p]) {
    pendingWriters[s] = pendingWriters[s] - 1;
    writer[s] = true;
  }
  else readers[s] = readers[s] + 1;
  pc[p] = "holding";
  fresh[p] = (p !== "a" && pc.a === "woken") || (p !== "b" && pc.b === "woken") || (p !== "c" && pc.c === "woken");
};

export const enter = (p: Actor, isExclusive: boolean) => {
  if (pc[p] !== "idle") return;
  if (mapId === null) {
    if (created > 2) return;
    mapId = created as Id;
    created = created + 1;
  }
  ref[p] = mapId;
  exclusive[p] = isExclusive;
  if (isExclusive) pendingWriters[ref[p]] = pendingWriters[ref[p]] + 1;
  tryAcquire(p);
};

export const resume = (p: Actor) => {
  if (pc[p] !== "woken") return;
  tryAcquire(p);
};

export const release = (p: Actor) => {
  if (pc[p] !== "holding") return;
  if (fresh[p] && (pc.a === "woken" || pc.b === "woken" || pc.c === "woken")) return;
  const s = ref[p];
  if (exclusive[p]) writer[s] = false;
  else readers[s] = readers[s] - 1;
  let woke = 0;
  if (pc.a === "waiting" && ref.a === s) { pc.a = "woken"; woke = woke + 1; }
  if (pc.b === "waiting" && ref.b === s) { pc.b = "woken"; woke = woke + 1; }
  if (pc.c === "waiting" && ref.c === s) { pc.c = "woken"; woke = woke + 1; }
  if (!writer[s] && readers[s] === 0 && pendingWriters[s] === 0 && woke === 0 && mapId === s) mapId = null;
  pc[p] = "idle";
  fresh[p] = false;
};

const holdsW = (p: Actor) => pc[p] === "holding" && exclusive[p];
const holdsR = (p: Actor) => pc[p] === "holding" && !exclusive[p];

export const writerIsAlone = () => {
  const w = (holdsW("a") ? 1 : 0) + (holdsW("b") ? 1 : 0) + (holdsW("c") ? 1 : 0);
  const r = holdsR("a") || holdsR("b") || holdsR("c");
  return w <= 1 && !(w === 1 && r);
};
export const noOrphanState = () =>
  (pc.a === "idle" || ref.a === mapId) && (pc.b === "idle" || ref.b === mapId) && (pc.c === "idle" || ref.c === mapId);
