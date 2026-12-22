import { $ as isolatedDeclaration, C as BindingTsconfigRawOptions, H as NapiResolveOptions, I as IsolatedDeclarationsOptions, K as ResolveResult, L as IsolatedDeclarationsResult, P as BindingViteTransformPluginConfig, Q as getNativeMemoryStats, S as BindingTsconfigCompilerOptions, _ as BindingPatchResponse, d as BindingHmrUpdate, et as isolatedDeclarationSync, g as BindingNativeMemoryStats, h as BindingModuleInfo, i as parseSync$1, k as BindingViteManifestPluginConfig, n as ParserOptions$1, nt as resetNativeMemoryStats, o as BindingBundleAnalyzerPluginConfig, q as ResolverFactory, r as parse$1, s as BindingBundleState, t as ParseResult$1, tt as moduleRunnerTransform, y as BindingRebuildStrategy } from "./shared/parse-CYci8h60.mjs";
import { $t as RolldownOutput, Gt as OutputOptions, R as BuiltinPlugin, l as InputOptions, p as WatcherOptions, ut as NormalizedOutputOptions } from "./shared/define-config-B7OhCYvl.mjs";
import { a as MinifyOptions$1, c as minifySync$1, i as transformSync$1, l as TsconfigCache$1, n as TransformResult$1, o as MinifyResult$1, r as transform$1, s as minify$1, t as TransformOptions$1, u as resolveTsconfig } from "./shared/transform-B_TA3OOo.mjs";
import { a as viteDynamicImportVarsPlugin, c as viteLoadFallbackPlugin, d as viteReporterPlugin, f as viteResolvePlugin, i as viteBuildImportAnalysisPlugin, l as viteModulePreloadPolyfillPlugin, n as isolatedDeclarationPlugin, o as viteImportGlobPlugin, p as viteWebWorkerPostPlugin, r as oxcRuntimePlugin, s as viteJsonPlugin, u as viteReactRefreshWrapperPlugin } from "./shared/constructors-Udjfn_-3.mjs";
type DevOnHmrUpdates = (result: Error | {
  update: BindingHmrUpdate;
  changedFiles: string[];
}) => void | Promise<void>;
interface DevOutputInfo {
  /**
   * The HMR generation the output is rendered at. The output code does not
   * carry it, so that an edit and its undo give the same bytes. A page that
   * loads this output starts at this generation: pass it to the runtime's
   * `setOutputGeneration` before the first update arrives.
   */
  hmrGeneration: number;
}
type DevOnOutput = (result: Error | RolldownOutput, info?: DevOutputInfo) => void | Promise<void>;
type DevOnAdditionalAssets = (output: RolldownOutput) => void | Promise<void>;
/**
 * Watch options supported by the dev engine.
 * The dev watcher uses debounced events by default (`watcher.useDebounce: true`).
 */
interface DevWatchOptions extends Pick<WatcherOptions, "skipWrite" | "watcher" | "include" | "exclude"> {
  /**
   * If `false`, no file system watcher is started, so file changes are never
   * picked up and no rebuild or HMR update is triggered on their own.
   * @default true
   */
  enabled?: boolean;
}
interface DevOptions {
  /**
   * Called with each HMR update. When it returns a promise, a rebuild that
   * follows a `Changed` update in the same task waits until the promise
   * settles. Such a rebuild runs with `rebuildStrategy: 'always'`, and also
   * with `'never'` in the task that recovers from a failed rebuild (see
   * {@link rebuildStrategy}). The promise must not wait for the engine's own
   * build (`ensureCurrentBuildFinish`, `ensureLatestBuildOutput`): that build
   * waits for the promise, so it and every later task would wait until
   * `close()`. A rejection of the promise is reported as an unhandled
   * rejection, and a throw as an uncaught exception.
   */
  onHmrUpdates?: DevOnHmrUpdates;
  onOutput?: DevOnOutput;
  /**
   * Called with assets emitted while generating an HMR patch or compiling a
   * lazy entry (e.g. an image newly imported by the changed/lazy module).
   *
   * These never go through {@link onOutput}, so a consumer that serves built
   * files (e.g. Vite's bundled dev server) must register this to receive them
   * and write them to its in-memory file store before the client requests them.
   */
  onAdditionalAssets?: DevOnAdditionalAssets;
  /**
   * Strategy for triggering rebuilds after HMR updates.
   * - `'always'`: Always trigger a rebuild after HMR updates. After an update
   *   that clients pull code for, the rebuild first waits until no patch or
   *   lazy request came for 50 ms (at most 500 ms), so those requests are
   *   served before the build. That rebuild starts at least 50 ms later, also
   *   when no client is connected.
   * - `'never'`: Never trigger rebuild after HMR updates. The server no longer
   *   decides full reloads, so there is no `'auto'` upgrade anymore; pull fresh
   *   bundle output explicitly (e.g. `ensureLatestBuildOutput`) when needed.
   * @default 'never'
   */
  rebuildStrategy?: "always" | "never";
  /** File watching options. */
  watch?: DevWatchOptions;
  /**
   * Whether the `hotUpdate` plugin hook is called. `experimental.devMode.hotUpdate` also turns it on.
   * @default false
   */
  hotUpdate?: boolean;
}
/**
 * The part of the binding engine the module graph reads from.
 *
 * Typed structurally instead of as `BindingDevEngine`: a public constructor
 * parameter type is emitted into the public dts, and naming the binding class
 * there would pull the whole binding type chain into the public surface.
 */
interface ModuleGraphSource {
  getModuleInfo(moduleId: string): BindingModuleInfo | null;
  getModuleIds(): Array<string>;
}
/** Read-only view over the engine's module graph, kept current across rebuilds. */
declare class DevEngineModuleGraph {
  #private;
  constructor(inner: ModuleGraphSource);
  /**
   * Get additional information about the module in question.
   *
   * @returns Module information for that module. `null` if the module could not be found.
   */
  getModuleInfo(moduleId: string): BindingModuleInfo | null;
  /**
   * Get all module ids in the current module graph.
   *
   * @returns An array of module ids.
   */
  getModuleIds(): string[];
}
export declare class DevEngine {
  #private;
  readonly moduleGraph: DevEngineModuleGraph;
  static create(inputOptions: InputOptions, outputOptions?: OutputOptions, devOptions?: DevOptions): Promise<DevEngine>;
  private constructor();
  run(): Promise<void>;
  ensureCurrentBuildFinish(): Promise<void>;
  getBundleState(): Promise<BindingBundleState>;
  ensureLatestBuildOutput(): Promise<void>;
  triggerFullBuild(): void;
  /**
   * Answer a client's pull: an HMR update, a lazy `import()` or a dynamic
   * `import()` in a pulled module.
   *
   * @param query - The query string of the client's request,
   * `s=<epoch>&g=<gen>&u=<set>&l=<set>&e=<set>&f=<set>&n=<nonce>`. Each set is
   * `b` and a base64url bitset, or `d` and base64url gap varints. `l` names the
   * targets of lazy `import()` calls: a route that is not in the module graph
   * yet is compiled first. The payload passes `n` back to the runtime, which
   * uses it to know which pull a payload answers and when to release it
   * (`onPayloadReleased`). So pass `n` through unchanged. Other keys are
   * ignored. A query longer than the runtime's `maxQueryLength` reaches the dev
   * server first as the body of `POST <haveUrl()>`, and the request then
   * carries only `t=<token>&n=<nonce>`. The dev server stores the body, which
   * holds the same `n`, and passes the stored query here, not the token. A
   * query with no `g` is read as of the generation of the last output.
   * @returns The payload, or `{ type: 'Reload' }` when the client must reload
   * (it belongs to another engine, its generation is too old to catch up, or
   * the query is bad). With `sourcemap: true` or `'hidden'`, `sourcemap` is the
   * map as JSON and `code` has no `sourceMappingURL` comment; the caller serves
   * the map. With `'inline'`, `code` ends with an inline map.
   * @throws The plugin's own error when a lazy route does not compile, since
   * that compile runs the full plugin pipeline
   */
  renderPatch(query: string): Promise<BindingPatchResponse>;
  close(): Promise<void>;
}
export declare const dev: typeof DevEngine.create;
/**
 * This is an experimental API. Its behavior may change in the future.
 *
 * - Calling this API will only execute the `scan/build` stage of rolldown.
 * - `scan` will clean up all resources automatically, but if you want to ensure timely cleanup, you need to wait for the returned promise to resolve.
 *
 * @example To ensure cleanup of resources, use the returned promise to wait for the scan to complete.
 * ```ts
 * import { scan } from 'rolldown/api/experimental';
 *
 * const cleanupPromise = await scan(...);
 * await cleanupPromise;
 * // Now all resources have been cleaned up.
 * ```
 */
export declare const scan: (rawInputOptions: InputOptions, rawOutputOptions?: {}) => Promise<Promise<void>>;
type ViteAliasPluginConfig = {
  entries: {
    find: string | RegExp;
    replacement: string;
  }[];
};
export declare function viteAliasPlugin(config: ViteAliasPluginConfig): BuiltinPlugin;
/**
 * A plugin that analyzes bundle composition and generates detailed reports.
 *
 * The plugin outputs a file containing detailed information about:
 * - All chunks and their relationships
 * - Modules bundled in each chunk
 * - Import dependencies between chunks
 * - Reachable modules from each entry point
 *
 * @example
 * ```js
 * import { bundleAnalyzerPlugin } from 'rolldown/experimental';
 *
 * export default {
 *   plugins: [
 *     bundleAnalyzerPlugin()
 *   ]
 * }
 * ```
 *
 * @example
 * **Custom filename**
 * ```js
 * import { bundleAnalyzerPlugin } from 'rolldown/experimental';
 *
 * export default {
 *   plugins: [
 *     bundleAnalyzerPlugin({
 *       fileName: 'bundle-analysis.json'
 *     })
 *   ]
 * }
 * ```
 *
 * @example
 * **LLM-friendly markdown output**
 * ```js
 * import { bundleAnalyzerPlugin } from 'rolldown/experimental';
 *
 * export default {
 *   plugins: [
 *     bundleAnalyzerPlugin({
 *       format: 'md'
 *     })
 *   ]
 * }
 * ```
 */
export declare function bundleAnalyzerPlugin(config?: BindingBundleAnalyzerPluginConfig): BuiltinPlugin;
type TransformPattern = string | RegExp | readonly (RegExp | string)[];
type TransformPluginConfig = Omit<BindingViteTransformPluginConfig, "include" | "exclude" | "jsxRefreshInclude" | "jsxRefreshExclude" | "yarnPnp"> & {
  include?: TransformPattern;
  exclude?: TransformPattern;
  jsxRefreshInclude?: TransformPattern;
  jsxRefreshExclude?: TransformPattern;
};
export declare function viteTransformPlugin(config: TransformPluginConfig): BuiltinPlugin;
type ViteManifestPluginConfig = Omit<BindingViteManifestPluginConfig, "isLegacy"> & {
  isOutputOptionsForLegacyChunks?: (outputOptions: NormalizedOutputOptions) => boolean;
};
export declare function viteManifestPlugin(config: ViteManifestPluginConfig): BuiltinPlugin;
/**
 * In-memory file system for browser builds.
 *
 * This is a re-export of the {@link https://github.com/streamich/memfs | memfs} package used by the WASI runtime.
 * It allows you to read and write files to a virtual filesystem when using rolldown in browser environments.
 *
 * - `fs`: A Node.js-compatible filesystem API (`IFs` from memfs)
 * - `volume`: The underlying `Volume` instance that stores the filesystem state
 *
 * Returns `undefined` in Node.js builds (only available in browser builds via `@rolldown/browser`).
 *
 * @example
 * ```typescript
 * import { memfs } from 'rolldown/experimental';
 *
 * // Write files to virtual filesystem before bundling
 * memfs?.volume.fromJSON({
 *   '/src/index.js': 'export const foo = 42;',
 *   '/package.json': '{"name": "my-app"}'
 * });
 *
 * // Read files from the virtual filesystem
 * const content = memfs?.fs.readFileSync('/src/index.js', 'utf8');
 * ```
 *
 * @see {@link https://github.com/streamich/memfs} for more information on the memfs API.
 */
export declare const memfs: {
  fs: any;
  volume: any;
} | undefined;
/** @deprecated Use from `rolldown/utils` instead. */
export declare const parse: typeof parse$1;
/** @deprecated Use from `rolldown/utils` instead. */
export declare const parseSync: typeof parseSync$1;
/** @deprecated Use from `rolldown/utils` instead. */
export type ParseResult = ParseResult$1;
/** @deprecated Use from `rolldown/utils` instead. */
export type ParserOptions = ParserOptions$1;
/** @deprecated Use from `rolldown/utils` instead. */
export declare const minify: typeof minify$1;
/** @deprecated Use from `rolldown/utils` instead. */
export declare const minifySync: typeof minifySync$1;
/** @deprecated Use from `rolldown/utils` instead. */
export type MinifyOptions = MinifyOptions$1;
/** @deprecated Use from `rolldown/utils` instead. */
export type MinifyResult = MinifyResult$1;
/** @deprecated Use from `rolldown/utils` instead. */
export declare const transform: typeof transform$1;
/** @deprecated Use from `rolldown/utils` instead. */
export declare const transformSync: typeof transformSync$1;
/** @deprecated Use from `rolldown/utils` instead. */
export type TransformOptions = TransformOptions$1;
/** @deprecated Use from `rolldown/utils` instead. */
export type TransformResult = TransformResult$1;
/** @deprecated Use from `rolldown/utils` instead. */
export declare const TsconfigCache: typeof TsconfigCache$1;
/** @deprecated Use from `rolldown/utils` instead. */
export type TsconfigRawOptions = BindingTsconfigRawOptions;
/** @deprecated Use from `rolldown/utils` instead. */
export type TsconfigCompilerOptions = BindingTsconfigCompilerOptions;
export { type BindingHmrUpdate, type BindingNativeMemoryStats, type BindingPatchResponse, BindingRebuildStrategy, type DevOptions, type DevOutputInfo, type DevWatchOptions, type IsolatedDeclarationsOptions, type IsolatedDeclarationsResult, type NapiResolveOptions as ResolveOptions, type ResolveResult, ResolverFactory, viteDynamicImportVarsPlugin as dynamicImportVarsPlugin, viteDynamicImportVarsPlugin, getNativeMemoryStats, viteImportGlobPlugin as importGlobPlugin, viteImportGlobPlugin, isolatedDeclaration, isolatedDeclarationPlugin, isolatedDeclarationSync, moduleRunnerTransform, oxcRuntimePlugin, resetNativeMemoryStats, resolveTsconfig, viteBuildImportAnalysisPlugin, viteJsonPlugin, viteLoadFallbackPlugin, viteModulePreloadPolyfillPlugin, viteReactRefreshWrapperPlugin, viteReporterPlugin, viteResolvePlugin, viteWebWorkerPostPlugin };