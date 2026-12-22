import { i as __toESM, t as require_binding } from "./shared/binding-CxpXjeYW.mjs";
import { l as PluginDriver, r as transformToRollupOutput, t as createBundlerOptions } from "./shared/create-bundler-option-BpnDeInM.mjs";
import { i as unwrapBindingResult, r as normalizeBindingResult } from "./shared/error-CU4ae_tH.mjs";
import { r as BuiltinPlugin, t as normalizedStringOrRegex } from "./shared/normalize-string-or-regex-ClLhFsrk.mjs";
import { a as validateOption } from "./shared/validator-BW00Ztnk.mjs";
import { a as minify$1, i as transformSync$1, n as resolveTsconfig, o as minifySync$1, r as transform$1, t as TsconfigCache$1 } from "./shared/resolve-tsconfig-ClMJKDQF.mjs";
import { a as viteDynamicImportVarsPlugin, c as viteLoadFallbackPlugin, d as viteReporterPlugin, f as viteResolvePlugin, i as viteBuildImportAnalysisPlugin, l as viteModulePreloadPolyfillPlugin, n as isolatedDeclarationPlugin, o as viteImportGlobPlugin, p as viteWebWorkerPostPlugin, r as oxcRuntimePlugin, s as viteJsonPlugin, u as viteReactRefreshWrapperPlugin } from "./shared/constructors-DDOIJoIv.mjs";
import { n as parseSync$1, t as parse$1 } from "./shared/parse-B6JnsUAN.mjs";
// src/api/dev/dev-engine.ts
var import_binding = /* @__PURE__ */ __toESM(require_binding(), 1);
/** Read-only view over the engine's module graph, kept current across rebuilds. */
var DevEngineModuleGraph = class {
	#inner;
	constructor(inner) {
		this.#inner = inner;
	}
	/**
	* Get additional information about the module in question.
	*
	* @returns Module information for that module. `null` if the module could not be found.
	*/
	getModuleInfo(moduleId) {
		return this.#inner.getModuleInfo(moduleId) ?? null;
	}
	/**
	* Get all module ids in the current module graph.
	*
	* @returns An array of module ids.
	*/
	getModuleIds() {
		return this.#inner.getModuleIds();
	}
};
var DevEngine = class DevEngine {
	#inner;
	#cachedBuildFinishPromise = null;
	#asyncRuntimeReleased = false;
	moduleGraph;
	static async create(inputOptions, outputOptions = {}, devOptions = {}) {
		inputOptions = await PluginDriver.callOptionsHook(inputOptions);
		const bundlerOptions = await createBundlerOptions(inputOptions, outputOptions, false);
		const userOnHmrUpdates = devOptions.onHmrUpdates;
		const bindingOnHmrUpdates = userOnHmrUpdates ? function(rawResult) {
			const result = normalizeBindingResult(rawResult);
			let handled;
			if (result instanceof Error) handled = userOnHmrUpdates(result);
			else {
				const [update, changedFiles] = result;
				handled = userOnHmrUpdates({
					update,
					changedFiles
				});
			}
			if (!handled) return;
			return Promise.resolve(handled).catch((error) => {
				Promise.reject(error);
			});
		} : void 0;
		const userOnOutput = devOptions.onOutput;
		const bindingOnOutput = userOnOutput ? function(rawResult, hmrGeneration) {
			const result = normalizeBindingResult(rawResult);
			if (result instanceof Error) {
				userOnOutput(result);
				return;
			}
			(0, import_binding.trackOutputExternalMemory)(result.chunks, result.assets);
			userOnOutput(transformToRollupOutput(result), hmrGeneration == null ? void 0 : { hmrGeneration });
		} : void 0;
		const userOnAdditionalAssets = devOptions.onAdditionalAssets;
		const bindingDevOptions = {
			onHmrUpdates: bindingOnHmrUpdates,
			onOutput: bindingOnOutput,
			onAdditionalAssets: userOnAdditionalAssets ? function(output) {
				(0, import_binding.trackOutputExternalMemory)(output.chunks, output.assets);
				userOnAdditionalAssets(transformToRollupOutput(output));
			} : void 0,
			rebuildStrategy: devOptions.rebuildStrategy ? devOptions.rebuildStrategy === "always" ? import_binding.BindingRebuildStrategy.Always : import_binding.BindingRebuildStrategy.Never : void 0,
			watch: devOptions.watch && {
				enabled: devOptions.watch.enabled,
				skipWrite: devOptions.watch.skipWrite,
				watcher: devOptions.watch.watcher,
				include: normalizedStringOrRegex(devOptions.watch.include),
				exclude: normalizedStringOrRegex(devOptions.watch.exclude)
			},
			hotUpdate: devOptions.hotUpdate
		};
		const inner = new import_binding.BindingDevEngine(bundlerOptions, bindingDevOptions);
		(0, import_binding.startAsyncRuntime)();
		return new DevEngine(inner);
	}
	constructor(inner) {
		this.#inner = inner;
		this.moduleGraph = new DevEngineModuleGraph(inner);
	}
	async run() {
		await this.#inner.run();
	}
	async ensureCurrentBuildFinish() {
		if (this.#cachedBuildFinishPromise) return this.#cachedBuildFinishPromise;
		const promise = this.#inner.ensureCurrentBuildFinish().then(() => {
			this.#cachedBuildFinishPromise = null;
		});
		this.#cachedBuildFinishPromise = promise;
		return promise;
	}
	async getBundleState() {
		return this.#inner.getBundleState();
	}
	async ensureLatestBuildOutput() {
		unwrapBindingResult(await this.#inner.ensureLatestBuildOutput());
	}
	triggerFullBuild() {
		this.#inner.triggerFullBuild();
	}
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
	async renderPatch(query) {
		return unwrapBindingResult(await this.#inner.renderPatch(query));
	}
	async close() {
		const shouldRelease = !this.#asyncRuntimeReleased;
		this.#asyncRuntimeReleased = true;
		try {
			await this.#inner.close();
		} finally {
			if (shouldRelease) (0, import_binding.shutdownAsyncRuntime)();
		}
	}
};
// src/api/dev/index.ts
const dev = (...args) => DevEngine.create(...args);
// src/api/experimental.ts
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
const scan = async (rawInputOptions, rawOutputOptions = {}) => {
	validateOption("input", rawInputOptions);
	validateOption("output", rawOutputOptions);
	const inputOptions = await PluginDriver.callOptionsHook(rawInputOptions);
	const bundlerOptions = await createBundlerOptions(inputOptions, rawOutputOptions, false);
	const bundler = new import_binding.BindingBundler();
	(0, import_binding.startAsyncRuntime)();
	let cleanedUp = false;
	async function cleanup() {
		if (cleanedUp) return;
		cleanedUp = true;
		try {
			await bundler.close();
		} finally {
			(0, import_binding.shutdownAsyncRuntime)();
		}
	}
	let cleanupPromise = Promise.resolve();
	try {
		const result = await bundler.scan(bundlerOptions);
		unwrapBindingResult(result);
	} catch (err) {
		await cleanup();
		throw err;
	} finally {
		cleanupPromise = cleanup();
	}
	return cleanupPromise;
};
// src/builtin-plugin/alias-plugin.ts
function viteAliasPlugin(config) {
	return new BuiltinPlugin("builtin:vite-alias", config);
}
// src/builtin-plugin/bundle-analyzer-plugin.ts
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
function bundleAnalyzerPlugin(config) {
	return new BuiltinPlugin("builtin:bundle-analyzer", config);
}
// src/builtin-plugin/transform-plugin.ts
function viteTransformPlugin(config) {
	return new BuiltinPlugin("builtin:vite-transform", {
		...config,
		include: normalizedStringOrRegex(config.include),
		exclude: normalizedStringOrRegex(config.exclude),
		jsxRefreshInclude: normalizedStringOrRegex(config.jsxRefreshInclude),
		jsxRefreshExclude: normalizedStringOrRegex(config.jsxRefreshExclude),
		yarnPnp: typeof process === "object" && !!process.versions?.pnp
	});
}
// src/builtin-plugin/vite-manifest-plugin.ts
function viteManifestPlugin(config) {
	return new BuiltinPlugin("builtin:vite-manifest", config);
}
// src/experimental-index.ts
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
const memfs = void 0;
/** @deprecated Use from `rolldown/utils` instead. */
const parse = parse$1;
/** @deprecated Use from `rolldown/utils` instead. */
const parseSync = parseSync$1;
/** @deprecated Use from `rolldown/utils` instead. */
const minify = minify$1;
/** @deprecated Use from `rolldown/utils` instead. */
const minifySync = minifySync$1;
/** @deprecated Use from `rolldown/utils` instead. */
const transform = transform$1;
/** @deprecated Use from `rolldown/utils` instead. */
const transformSync = transformSync$1;
/** @deprecated Use from `rolldown/utils` instead. */
const TsconfigCache = TsconfigCache$1;
var BindingRebuildStrategy = import_binding.BindingRebuildStrategy;
var ResolverFactory = import_binding.ResolverFactory;
var getNativeMemoryStats = import_binding.getNativeMemoryStats;
var isolatedDeclaration = import_binding.isolatedDeclaration;
var isolatedDeclarationSync = import_binding.isolatedDeclarationSync;
var moduleRunnerTransform = import_binding.moduleRunnerTransform;
var resetNativeMemoryStats = import_binding.resetNativeMemoryStats;
export { BindingRebuildStrategy, DevEngine, ResolverFactory, TsconfigCache, bundleAnalyzerPlugin, dev, viteDynamicImportVarsPlugin as dynamicImportVarsPlugin, viteDynamicImportVarsPlugin, getNativeMemoryStats, viteImportGlobPlugin as importGlobPlugin, viteImportGlobPlugin, isolatedDeclaration, isolatedDeclarationPlugin, isolatedDeclarationSync, memfs, minify, minifySync, moduleRunnerTransform, oxcRuntimePlugin, parse, parseSync, resetNativeMemoryStats, resolveTsconfig, scan, transform, transformSync, viteAliasPlugin, viteBuildImportAnalysisPlugin, viteJsonPlugin, viteLoadFallbackPlugin, viteManifestPlugin, viteModulePreloadPolyfillPlugin, viteReactRefreshWrapperPlugin, viteReporterPlugin, viteResolvePlugin, viteTransformPlugin, viteWebWorkerPostPlugin };
