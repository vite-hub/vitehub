export class MissingFactoryError {
    /**
     * @param {string} id
     */
    constructor(id: string);
    id: string;
}
export class DevRuntime {
    /**
     * @param {string} [clientId]
     */
    constructor(clientId?: string);
    /**
     * An id the dev client may use in its own messages. The runtime does not use it.
     * @type {string}
     */
    clientId: string;
    /**
     * Static import edges from `registerGraph` — entries persist across `removeModuleCache`
     * and change only by replacement from a newer payload (last write wins).
     * `bindings` is the payload row as sent; `getImportedBindings` resolves a missing entry.
     * @type {Map<string, { edges: string[], bindings: (string[] | null)[] | undefined }>}
     */
    staticImports: Map<string, {
        edges: string[];
        bindings: (string[] | null)[] | undefined;
    }>;
    /**
     * Reverse index over the static imports.
     * @type {Map<string, Set<string>>}
     */
    importers: Map<string, Set<string>>;
    /**
     * Dynamic `import()` edges from `registerGraph`, keyed by importer — mirror of
     * `staticImports` for the dynamic reverse index.
     * @type {Map<string, { edges: string[] }>}
     */
    dynamicImports: Map<string, {
        edges: string[];
    }>;
    /**
     * Reverse index over the dynamic imports.
     * @type {Map<string, Set<string>>}
     */
    dynamicImporters: Map<string, Set<string>>;
    /** @type {Set<string>} */
    entries: Set<string>;
    /**
     * The module cache. Membership means "this module's side effects ran in this tab" —
     * registration is emitted ahead of every module body, and nothing un-registers on
     * unwind, so a factory that throws mid-body stays registered. A `Map` rather than a
     * plain object: HMR eviction deletes entries, and a `delete` on an object drops V8
     * into dictionary mode, taxing every later lookup on the hottest read path.
     * @type {Map<string, Module>}
     */
    moduleCache: Map<string, Module>;
    /**
     * Re-runnable factories from pulled payloads. The initial bundle stays
     * scope-hoisted and contributes none.
     * @type {Map<string, (id: string) => void>}
     */
    factories: Map<string, (id: string) => void>;
    /**
     * The ids of `factories` whose module is not in the module cache. A request names only these
     * factories and those of the update, and there are few of them.
     * @type {Set<string>}
     */
    factoriesNotRun: Set<string>;
    /**
     * The generation of the payload whose row each id has. A late payload (a slow lazy load after
     * an HMR patch) must not replace a row from a newer one. Full-build rows have no entry.
     * @type {Map<string, number>}
     */
    rowGens: Map<string, number>;
    /**
     * For each id, the larger of the generation of the installed factory and the floor that
     * `markStale` set, so a payload rendered before an update cannot install an old factory. It is
     * kept apart from `rowGens`: a full-build row must not lower this floor.
     * @type {Map<string, number>}
     */
    factoryGens: Map<string, number>;
    /**
     * The payloads that `pullPatch` is importing, by the nonce of their request. A payload passes
     * its nonce to `beginPayload`. Two imports can overlap, so "the payload that started last" is not
     * enough to tell them apart.
     * @type {Map<number, PulledPayload>}
     */
    pulledPayloads: Map<number, PulledPayload>;
    /**
     * The payload that registered each installed factory, for factories from `pullPatch` imports.
     * @type {Map<string, PulledPayload>}
     */
    factoryPayloads: Map<string, PulledPayload>;
    /**
     * The payload whose factory ran each module in the module cache, for factories from `pullPatch`
     * imports. A module keeps running that code after its factory is replaced or dropped.
     * @type {Map<string, PulledPayload>}
     */
    modulePayloads: Map<string, PulledPayload>;
    /** The generation of the newest payload that ran. */
    lastPayloadGen: number;
    /**
     * Session numbers of the modules, from `registerGraph`. A request names modules by them.
     * @type {Map<string, number>}
     */
    nums: Map<string, number>;
    /** The highest number in `nums`. */
    maxNum: number;
    /**
     * The epoch of the dev engine whose output this page runs. Set by the first full-build rows.
     * @type {number | undefined}
     */
    epoch: number | undefined;
    /**
     * The newest generation up to which this client heard of every update. Every factory it holds
     * is fresh as of this generation. It starts at the generation of the output the page loaded
     * (`setOutputGeneration`). A push raises it only to the next generation, and a catch-up to the
     * server's generation. -1 means the client does not know the generation of its output: then a
     * request leaves out `g`, and the dev engine uses the generation of its last output.
     */
    knownGen: number;
    /**
     * The newest generation a push announced. When it is above `knownGen`, the client missed an
     * update, and `ensureRunnable` asks the server for the catch-up.
     */
    pushedGen: number;
    /**
     * The newest generation whose changes the client walked and applied. A push at or below it
     * only marks modules stale.
     */
    appliedGen: number;
    /**
     * Changed ids from catch-ups that no walk handled yet, each with the generation of the update
     * that changed it. `ensureRunnable` hands them to its caller.
     * @type {Map<string, number>}
     */
    caughtUpChangedIds: Map<string, number>;
    /**
     * Modules whose factory `markStale` dropped and that did not run, while a module that ran
     * reaches them through static imports (`isDroppedDep`). A `require()` inside a function runs
     * such a module later, and it cannot wait for a request. So the next pull asks for them again
     * (`refetchDropped` when no update pulls).
     * @type {Set<string>}
     */
    droppedDeps: Set<string>;
    /** @type {Promise<void> | undefined} */
    refetching: Promise<void> | undefined;
    /**
     * A query longer than this is sent first in a POST body to `haveUrl()`, and the request URL
     * carries only the token that the server answers. Node's default header limit (16 KiB for the
     * request line and all headers) answers a longer request with 431, and the other headers need
     * room too. A client with no such limit sets `Infinity`.
     * @type {number}
     */
    maxQueryLength: number;
    /**
     * Counts `registerModule` calls. A module that ran while the HMR client waited may import a
     * module of the update, so the client walks again when the count changed.
     */
    registerCount: number;
    /**
     * Set when the server answered a request with a reload. The server cannot serve this client
     * any more, so nothing requests again.
     * @type {string | undefined}
     */
    reloadReason: string | undefined;
    /**
     * Installed by the dev client at boot. The runtime is a store + executor and makes
     * no HMR decisions; accepting, disposing, and reloading live behind these hooks.
     * @type {DevRuntimeHooks | null}
     */
    hooks: DevRuntimeHooks | null;
    /**
     * The first statement of every payload: `const __rolldown_payload__ =
     * __rolldown_runtime__.beginPayload(gen, nonce)`. `gen` is the server's generation when it
     * rendered the payload, and every row, factory and catch-up of the payload is as of `gen`.
     * `nonce` is the `n` of the request, so the runtime knows which of its pulls the payload
     * answers. The server leaves it out when the request has no `n`.
     * @param {number} gen
     * @param {number} [nonce]
     * @returns {PayloadScope}
     */
    beginPayload(gen: number, nonce?: number): PayloadScope;
    /**
     * Full-build chunks call this with no `gen`. Their code runs right away, so their rows always
     * replace the old ones. A payload's rows (through `beginPayload`) replace only rows of an
     * older or the same generation.
     * @param {ModuleGraphDelta} delta
     * @param {number} [gen]
     */
    registerGraph(delta: ModuleGraphDelta, gen?: number): void;
    /**
     * Payloads call this through `beginPayload`, which passes the payload's generation and, for a
     * payload that `pullPatch` imports, the payload.
     * @param {string} id
     * @param {(id: string) => void} fn
     * @param {number} [gen]
     * @param {PulledPayload} [payload]
     * @returns {boolean} whether the factory was installed
     */
    registerFactory(id: string, fn: (id: string) => void, gen?: number, payload?: PulledPayload): boolean;
    /**
     * Records `payload` for `id` in `payloads` (`factoryPayloads` or `modulePayloads`), or no
     * payload. The payload recorded before is released when that was its last use.
     * @internal
     * @param {Map<string, PulledPayload>} payloads
     * @param {string} id
     * @param {PulledPayload | undefined} payload
     */
    setPayloadOf(payloads: Map<string, PulledPayload>, id: string, payload: PulledPayload | undefined): void;
    /**
     * @internal
     * @param {PulledPayload} payload
     */
    releaseIfUnused(payload: PulledPayload): void;
    /**
     * The release runs inside a payload, a push or an update, so an error from the host's hook is
     * logged instead of stopping them.
     * @internal
     * @param {string} url
     */
    releasePayload(url: string): void;
    /**
     * @param {string} id
     * @param {{ exports: any }} [exportsHolder]
     * @param {boolean | 0 | 1} [isCommonJs]
     */
    registerModule(id: string, exportsHolder?: {
        exports: any;
    }, isCommonJs?: boolean | 0 | 1): void;
    /**
     * @param {string} id
     * @returns {string[]}
     */
    getImporters(id: string): string[];
    /**
     * `"*"` means the whole namespace, an empty list a side-effect-only import, `undefined` no edge.
     * @param {string} importer
     * @param {string} id
     * @returns {string[] | undefined}
     */
    getImportedBindings(importer: string, id: string): string[] | undefined;
    /**
     * @param {string} id
     */
    isEntry(id: string): any;
    /**
     * @param {string} id
     */
    isExecuted(id: string): any;
    /**
     * @param {string} id
     */
    hasFactory(id: string): any;
    /**
     * Module-cache delete only — static imports and factories persist. Removal is what
     * re-arms a cache-gated factory for `initModule`.
     * @param {string} id
     */
    removeModuleCache(id: string): void;
    /**
     * The one re-execution gate: registered → return the live exports; otherwise run the
     * mapped factory (which registers itself first, then runs the body).
     * @param {string} id
     */
    initModule(id: string): any;
    /**
     * @param {string} id
     */
    loadExports(id: string): any;
    /** @type {Map<string, Promise<any>>} */
    lazyRequests: Map<string, Promise<any>>;
    /**
     * The entry point for a lazy `import()`. `id` is the module the boundary stands for. When the
     * client cannot run it yet, it pulls with `id` as a lazy root (`l`): the server compiles the
     * route on its first visit, then answers like any pull.
     *
     * Nothing is registered under the boundary id, deliberately. A cache entry with no factory
     * behind it reads as "executed" to the HMR boundary walk, and `applyUpdate` turns an
     * updated-but-factory-less module into a full page reload.
     *
     * A failed load (a failed request, or a factory still missing after two requests) is not
     * memoized, so the next `import()` asks again, for example after the user fixed the file. An
     * error thrown by the module's body is memoized, matching `import()` of a module that threw:
     * a factory registers its module before running its body, so running `initModule` again would
     * return half-initialized exports as success.
     *
     * A client that missed an update requests first, so it does not run a factory it holds before
     * the catch-up.
     *
     * A CommonJS module resolves to its `__toESM` view, as in a production build. The runtime
     * decides from the registration: the importer is compiled before the importee is in the
     * graph. `isNodeMode` is the importer's choice, so the view is built per call, not memoized.
     *
     * @param {string} id
     * @param {boolean | 0 | 1} [isNodeMode]
     * @returns {Promise<any>}
     */
    requestLazy(id: string, isNodeMode?: boolean | 0 | 1): Promise<any>;
    /**
     * The entry point for a plain (not lazy) `import()` in a factory. Its target is not a static
     * dep, so the payload that carried the importer did not carry it: the client may have never
     * run it nor received its factory. Then the client pulls it, with the target as the update
     * root, and runs it. Like `requestLazy`, it gives up after two pulls and requests a reload, and
     * a failed pull rejects.
     * @param {string} id
     * @returns {Promise<any>}
     */
    loadDynamic(id: string): Promise<any>;
    /**
     * @internal
     * @param {string} id
     */
    pullAndInit(id: string): unknown;
    /**
     * Whether `id` needs a request before it runs outside an update: something its run reaches is
     * missing, or the client missed an update, so a factory it holds may be old.
     * @internal
     * @param {string} id
     */
    needsRequest(id: string): boolean;
    /**
     * @internal
     * @param {Iterable<string>} roots
     */
    throwIfMissing(roots: Iterable<string>): void;
    /**
     * A request outside an update (a lazy load, a dynamic import, a refetch) can bring a
     * catch-up. Its changes would wait for the next push, and the page would run their old code
     * until then. So the client is told, and it runs them as an update. Called once the request
     * settled: after the module ran, or after the request failed, so the update does not race with
     * the module.
     * @internal
     */
    notifyCaughtUp(): void;
    /**
     * Whether a catch-up brought changes that no walk handled yet. A catch-up can land after an
     * update of the same generation became ready but before it applied. That update runs those
     * changes, so ids at or below `appliedGen` are dropped here.
     */
    hasCaughtUpChanges(): boolean;
    /**
     * Whether `id` can run without the server: every module its run reaches through static
     * imports already ran or has a factory. A factory alone is not enough, because a patch
     * can ship a module without the static imports it never needed (#11028).
     * @internal
     * @param {string} id
     */
    isRunnableHere(id: string): boolean;
    /**
     * Whether the update `updateIds` can run: its modules are removed from the module cache and
     * run again, so they count as not executed.
     * @param {Set<string>} updateIds
     */
    canRun(updateIds: Set<string>): boolean;
    /**
     * The first module that a run of `roots` reaches through static imports and that has no
     * factory. Modules in `updateIds` count as not executed. With `needsRow`, a module with no
     * row also counts as missing: its static imports are unknown.
     * @internal
     * @param {Iterable<string>} roots
     * @param {Set<string>} updateIds
     * @param {boolean} needsRow
     * @returns {string | undefined}
     */
    findMissing(roots: Iterable<string>, updateIds: Set<string>, needsRow: boolean): string | undefined;
    /**
     * Sets the generation of the full-build output this page loaded. The output code does not
     * carry it, so that an edit and its undo give the same bytes, and the server that served the
     * page tells it (`hmrGeneration` of the dev engine's output). Call it before the first push
     * arrives.
     * @param {number} gen
     */
    setOutputGeneration(gen: number): void;
    /**
     * Drops the factories of `ids` that are older than the update at `gen`. `gen` becomes a floor,
     * so a payload rendered before that update cannot install an old copy later. Runs on every
     * push, also when the update needs nothing here.
     *
     * Generations are consecutive: each update and each engine full reload adds 1. So a push that
     * skips a generation means the client missed an update, for example one pushed before it
     * connected. Only the server knows what that update changed. So `knownGen` stays, and
     * `ensureRunnable` requests the catch-up.
     *
     * A push that comes before the page ran its output (no full-build rows yet) does not raise
     * `knownGen` either. The output then runs the code from before the push, so the push counts as
     * missed, and the caller pulls the catch-up after the output ran (`missedUpdate`).
     * @param {string[]} ids
     * @param {number} gen
     */
    markStale(ids: string[], gen: number): void;
    /**
     * Whether a push announced a generation that the client does not know all updates up to. A
     * client that ran nothing yet has nothing to catch up: a module runner gets pushes before it
     * loads its entry, and the entry then gives the generation.
     */
    missedUpdate(): boolean;
    /**
     * @internal
     * @param {string} id
     * @param {number} gen
     */
    markStaleAt(id: string, gen: number): void;
    /**
     * A module with no factory that did not run, while a module that ran reaches it through static
     * imports (`hasExecutedAncestor`). A `require()` inside a function can run it later, and it
     * cannot wait for a request.
     * @internal
     * @param {string} id
     */
    isDroppedDep(id: string): boolean;
    /**
     * Whether a module that ran reaches `id` through static imports, passing only modules that did
     * not run and hold a factory. Only a factory calls `initModule` on its deps, so a module that
     * did not run and holds no factory ends the path.
     * @internal
     * @param {string} id
     */
    hasExecutedAncestor(id: string): boolean;
    /**
     * Pulls the dropped factories that no update pull carried (`droppedDeps`). At most one such
     * pull runs at a time. A failed pull is ignored: the module then reloads the page when it runs,
     * as before.
     * @returns {Promise<void>}
     */
    refetchDropped(): Promise<void>;
    /**
     * Called by a payload rendered at generation `gen`, newer than the request's `g`, through
     * `beginPayload`. It runs before the payload's rows and factories. Each entry acts like the
     * push the client missed.
     * @param {number} gen
     * @param {HmrMissedUpdate[]} missed
     */
    catchUp(gen: number, missed: HmrMissedUpdate[]): void;
    /**
     * Makes sure the update `updateIds` can run, pulling the missing factories from the server
     * if needed. Call it before anything is removed from the module cache.
     * @param {Set<string>} updateIds
     * @returns {Promise<EnsureRunnableResult>}
     */
    ensureRunnable(updateIds: Set<string>): Promise<EnsureRunnableResult>;
    /**
     * Run by the body that the server sends instead of a payload when it cannot serve this client:
     * the client runs the output of another dev engine, its generation is too old to catch up, or
     * the request is bad. Only a reload fixes that. A failed request would only reject the
     * `import()` that made it.
     * @param {string} reason
     */
    reloadNeeded(reason: string): void;
    /** @internal */
    throwIfReloadNeeded(): void;
    /**
     * What the client holds, as the query of a pull: `s` epoch, `g` known generation, `u` the
     * update, `l` lazy `import()` targets, `e` executed modules minus the update, `f` held
     * factories of modules that are not in `e`, `n` a nonce. The server never reads a factory of
     * a module in `e`: such a module keeps its exports. An empty set is left out, and so is `g`
     * while the client does not know it.
     * @param {Set<string>} updateIds
     * @param {Set<string>} [lazyIds]
     * @param {number} [nonce]
     */
    encodeHave(updateIds: Set<string>, lazyIds?: Set<string>, nonce?: number): string;
    /**
     * The query of the next pull: `encodeHave(updateIds, lazyIds)`, or `t=<token>&n=<nonce>` when
     * that is longer than `maxQueryLength`. A failed POST rejects, like a failed request.
     * @param {Set<string>} updateIds
     * @param {Set<string>} [lazyIds]
     * @param {number} [nonce]
     * @returns {Promise<string>}
     */
    requestQuery(updateIds: Set<string>, lazyIds?: Set<string>, nonce?: number): Promise<string>;
    /**
     * The URL that stores a long query and answers a token for it. A server with another output
     * base overrides this method, like `patchUrl`.
     *
     * The two do not resolve against the same base. `fetch` resolves a path-absolute URL against
     * the page: the document base URL, which `<base href>` can change. The URLs that go to
     * `import()` resolve against the URL of the runtime's own script. So when the page and the
     * scripts come from different origins, the default POST goes to the page's server. A server
     * for such pages overrides this method to return an absolute URL on the dev server, for example
     * `new URL(path, import.meta.url).href` from an ES module, as Vite does.
     * @returns {string}
     */
    haveUrl(): string;
    /**
     * The URL of a patch, for a query from `requestQuery`. The patch is served next to the output
     * files, so a server with another output base overrides this method.
     * @param {string} query
     * @returns {string}
     */
    patchUrl(query: string): string;
    /**
     * Pulls the patch that the update `updateIds` needs. `loadDynamic` passes its target here: a
     * root the client never ran is carried with its static deps the same way. `requestLazy`
     * passes its target as a lazy root (`lazyIds`). The dropped factories of `droppedDeps` are
     * roots too. When the pull settles, with a payload, a reload body or a failure, each dropped
     * module that still has no factory goes back to `droppedDeps`, and so does each dropped dep
     * below the dropped modules it brought (`recordDroppedDepsBelow`). See `onPayloadReleased` in
     * `DevRuntimeHooks` for when the payload is released.
     * @internal
     * @param {Set<string>} updateIds
     * @param {Set<string>} [lazyIds]
     * @returns {Promise<number>} how many dropped modules went back
     */
    pullPatch(updateIds: Set<string>, lazyIds?: Set<string>): Promise<number>;
    /**
     * Adds to `droppedDeps` each static dep of `ids` that has no factory and did not run, walking
     * through deps that did not run and hold a factory. A dep can lose its factory while the pull
     * that brings its importer is on the way. The request said that the client held the dep, so
     * the server did not carry it.
     * @internal
     * @param {Iterable<string>} ids
     */
    recordDroppedDepsBelow(ids: Iterable<string>): void;
    /**
     * @param {string} url
     * @returns {Promise<unknown>}
     */
    importPatch(url: string): Promise<unknown>;
    /**
     * @param {string} moduleId
     */
    createModuleHotContext(moduleId: string): any;
    /** @internal */
    __toESM: any;
    /** @internal */
    __toCommonJS: any;
    /** @internal */
    __exportAll: any;
    /** @internal */
    __reExport: any;
}
/**
 * Compiler-emitted module-graph delta — topology (static + dynamic edges).
 * `ids[0, localCount)` are the modules this payload carries; `ids[localCount, …)` are foreign edge targets.
 * `edges[i]` / `dynamicEdges[i]` are the static / dynamic-`import()` out-edges of `ids[i]`.
 * `bindings[i][j]` are the export names `ids[i]` imports through `edges[i][j]`. `bindings` holds
 * only some rows; a missing row, or a missing or `null` entry, means the whole namespace.
 * `dynamicEdges` also holds only some rows; a missing row means no dynamic edges.
 * `nums[i]` is the session number of `ids[i]`, foreign edge targets included. Requests name
 * modules by these numbers.
 * `epoch` tells dev engines apart. Only full-build rows carry it. A payload's rows get the
 * payload's generation from `beginPayload`. The generation of a full-build output comes from
 * `setOutputGeneration`.
 * `entries` lists the rows whose module is an entry.
 */
export type ModuleGraphDelta = {
    ids: string[];
    localCount: number;
    edges: number[][];
    bindings?: Record<number, (string[] | null)[]>;
    dynamicEdges?: Record<number, number[]>;
    nums?: number[];
    epoch?: number;
    entries?: number[];
};
export type DevRuntimeHooks = {
    createModuleHotContext: (moduleId: string) => any;
    onModuleCacheRemoval: (moduleId: string) => void;
    onMissingFactory?: ((moduleId: string) => void) | undefined;
    onReloadNeeded?: ((reason: string) => void) | undefined;
    onCaughtUp?: (() => void) | undefined;
    /**
     * Called at most once for each URL that
     * `pullPatch` imported. A host that keeps something per payload, such as its sourcemap, can drop
     * it then. It is called when the payload ran with this request's nonce, its import settled, and
     * nothing from it is left: no factory it installed is installed (a newer factory replaced it, or
     * `markStale` dropped it), and no module that one of its factories ran is in the module cache. A
     * closure that outlives its module, such as an event handler, is not tracked. A failed import is
     * released when it settles. An import that ran no payload for this nonce (a reload body, or a
     * server that did not get `n`) is never released, because the runtime cannot know what it
     * installed. An error the hook throws is logged, so it cannot stop the payload or the update that
     * released it.
     */
    onPayloadReleased?: ((url: string) => void) | undefined;
};
/**
 * One update a client missed, sent at the start of a payload when the server is at a newer
 * generation than the request's `g`. It acts like the push the client did not get. A missing
 * `changedIds` is empty.
 */
export type HmrMissedUpdate = {
    gen: number;
    changedIds?: string[];
    staleIds: string[];
};
/**
 * The object `beginPayload` returns. A payload calls these instead of the runtime's own methods,
 * so its rows, factories and catch-up all carry the payload's generation.
 */
export type PayloadScope = {
    catchUp(missed: HmrMissedUpdate[]): void;
    registerGraph(delta: ModuleGraphDelta): void;
    registerFactory(id: string, fn: (id: string) => void): void;
};
/**
 * A payload that `pullPatch` imports. `uses` counts its installed factories and the modules in the
 * module cache that its factories ran. `loading` is true until its import settled, and `ran` is
 * true once a payload called `beginPayload` with its nonce.
 */
export type PulledPayload = {
    url: string;
    uses: number;
    loading: boolean;
    ran: boolean;
};
/**
 * What `ensureRunnable` found. `caught-up`: a payload brought news of updates the client
 * missed, so the caller walks again with `changedIds` added to its changed modules.
 */
export type EnsureRunnableResult = {
    type: "ready";
} | {
    type: "caught-up";
    changedIds: string[];
} | {
    type: "reload";
    reason: string;
};
declare class Module {
    /**
     * @param {string} id
     */
    constructor(id: string);
    /**
     * @type {{ exports: any }}
     */
    exportsHolder: {
        exports: any;
    };
    /**
     * @type {string}
     */
    id: string;
    /**
     * A CommonJS module registers its raw `module.exports`; `requestLazy` builds the `__toESM`
     * view on top. ESM registers its namespace, used as is.
     * @type {boolean}
     */
    isCommonJs: boolean;
    /**
     * The session number, when the module had one as it registered. A number never changes.
     * @type {number | undefined}
     */
    num: number | undefined;
    get exports(): any;
}
export {};
