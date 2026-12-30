type Cfg = 1 | 2;
type Actor = "p" | "q";
type Pc = "idle" | "awaitConfig" | "creating" | "done";

let runtimeConfig: 0 | Cfg = 0;
let configPromise = 0;
let nextPromise = 1;
let gen = 0;
let stored: 0 | Cfg = 0;
let pendingOwner: "" | Actor = "";
let pc = { p: "idle" as Pc, q: "idle" as Pc };
let myGen = { p: 0, q: 0 };
let myPromise = { p: 0, q: 0 };
let myCfg = { p: 0 as 0 | Cfg, q: 0 as 0 | Cfg };
let sets = 0;

export const resolve = (a: Actor) => {
  if (pc[a] !== "idle") return;
  if (stored !== 0 || pendingOwner !== "") {
    pc[a] = "done";
    return;
  }
  myGen[a] = gen;
  pendingOwner = a;
  if (runtimeConfig !== 0) {
    myCfg[a] = runtimeConfig;
    pc[a] = "creating";
    return;
  }
  if (configPromise === 0) {
    configPromise = nextPromise;
    nextPromise += 1;
  }
  myPromise[a] = configPromise;
  pc[a] = "awaitConfig";
};

export const configLoaded = (a: Actor) => {
  if (pc[a] !== "awaitConfig") return;
  myCfg[a] = 1;
  if (configPromise === myPromise[a]) runtimeConfig = 1;
  pc[a] = "creating";
};

export const created = (a: Actor) => {
  if (pc[a] !== "creating") return;
  if (myGen[a] === gen && pendingOwner === a) {
    stored = myCfg[a];
    pendingOwner = "";
  }
  pc[a] = "done";
};

export const setConfig = (config: 0 | Cfg) => {
  if (sets >= 2) return;
  if (config !== 0 && config === runtimeConfig) return;
  sets += 1;
  runtimeConfig = config;
  configPromise = 0;
  gen += 1;
  stored = 0;
  pendingOwner = "";
};

export const clearNamed = () => {
  if (sets >= 2 || (stored === 0 && pendingOwner === "")) return;
  sets += 1;
  pendingOwner = "";
  stored = 0;
};

export const storedMatchesConfig = () => stored === 0 || runtimeConfig === 0 || stored === runtimeConfig;
