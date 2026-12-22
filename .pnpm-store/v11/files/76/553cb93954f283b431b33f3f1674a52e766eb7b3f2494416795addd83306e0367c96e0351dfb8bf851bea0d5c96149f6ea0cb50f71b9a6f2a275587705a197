import { i as __toESM, t as require_binding } from "./binding-CxpXjeYW.mjs";
import { a as logFailedValidation, c as logMissingCodeSplittingGroupDebugName, d as logPersistentCacheUnsavableMeta, f as logPluginError, h as VERSION, i as logCycleLoading, l as logModuleSideEffectsWriteAfterBuildEnd, n as error, o as logInputHookInOutputPlugin, r as logBuiltinPluginVersionMismatch, s as logInvalidLogPosition, t as augmentCodeLocation } from "./logs-YVgfvY5x.mjs";
import { a as bindingifyManifestPlugin, i as bindingifyBuiltInPlugin, n as bindingifyInject, o as getBuiltinPluginVersion, s as isBuiltinPlugin, t as normalizedStringOrRegex } from "./normalize-string-or-regex-ClLhFsrk.mjs";
import { a as noop, c as unsupported, i as isPromiseLike, n as discardResult, o as unimplemented, r as isPathFragment, s as unreachable, t as arraify } from "./misc-Dz208wMN.mjs";
import { t as logger } from "./logger-o5lJnNN9.mjs";
import { a as normalizeUniqueModuleId, c as bindingifySourcemap$1, i as unwrapBindingResult, o as parseModuleId, s as stringifyModuleId, t as aggregateBindingErrorsIntoJsError } from "./error-CU4ae_tH.mjs";
import { parseAst } from "../parse-ast-index.mjs";
import path from "node:path";
import * as filter from "@rolldown/pluginutils";
import fsp from "node:fs/promises";
// src/log/logging.ts
const LOG_LEVEL_SILENT = "silent";
const LOG_LEVEL_WARN = "warn";
const LOG_LEVEL_INFO = "info";
const LOG_LEVEL_DEBUG = "debug";
const logLevelPriority = {
	[LOG_LEVEL_DEBUG]: 0,
	[LOG_LEVEL_INFO]: 1,
	[LOG_LEVEL_WARN]: 2,
	[LOG_LEVEL_SILENT]: 3
};
// src/log/log-handler.ts
const normalizeLog = (log) => typeof log === "string" ? { message: log } : typeof log === "function" ? normalizeLog(log()) : log;
function getLogHandler(level, code, logger, pluginName, logLevel) {
	if (logLevelPriority[level] < logLevelPriority[logLevel]) return noop;
	return (log, pos) => {
		if (pos != null) logger(LOG_LEVEL_WARN, logInvalidLogPosition(pluginName));
		log = normalizeLog(log);
		if (log.code && !log.pluginCode) log.pluginCode = log.code;
		log.code = code;
		log.plugin = pluginName;
		logger(level, log);
	};
}
// src/log/logger.ts
function getLogger(plugins, onLog, logLevel, watchMode) {
	const minimalPriority = logLevelPriority[logLevel];
	const logger = (level, log, skipped = /* @__PURE__ */ new Set()) => {
		if (logLevelPriority[level] < minimalPriority) return;
		for (const plugin of getSortedPlugins("onLog", plugins)) {
			if (skipped.has(plugin)) continue;
			const { onLog: pluginOnLog } = plugin;
			if (pluginOnLog) {
				const getLogHandler = (level) => {
					if (logLevelPriority[level] < minimalPriority) return () => {};
					return (log) => logger(level, normalizeLog(log), new Set(skipped).add(plugin));
				};
				if (("handler" in pluginOnLog ? pluginOnLog.handler : pluginOnLog).call({
					debug: getLogHandler("debug"),
					error: (log) => error(normalizeLog(log)),
					info: getLogHandler("info"),
					meta: {
						rollupVersion: "4.23.0",
						rolldownVersion: VERSION,
						watchMode
					},
					warn: getLogHandler("warn"),
					pluginName: plugin.name || "unknown"
				}, level, log) === false) return;
			}
		}
		onLog(level, log);
	};
	return logger;
}
const getOnLog = (config, logLevel, printLog = defaultPrintLog) => {
	const { onwarn, onLog } = config;
	const defaultOnLog = getDefaultOnLog(printLog, onwarn);
	if (onLog) {
		const minimalPriority = logLevelPriority[logLevel];
		return (level, log) => onLog(level, addLogToString(log), (level, handledLog) => {
			if (level === "error") return error(normalizeLog(handledLog));
			if (logLevelPriority[level] >= minimalPriority) defaultOnLog(level, normalizeLog(handledLog));
		});
	}
	return defaultOnLog;
};
const getDefaultOnLog = (printLog, onwarn) => onwarn ? (level, log) => {
	if (level === "warn") onwarn(addLogToString(log), (warning) => printLog(LOG_LEVEL_WARN, normalizeLog(warning)));
	else printLog(level, log);
} : printLog;
const addLogToString = (log) => {
	Object.defineProperty(log, "toString", {
		value: () => getExtendedLogMessage(log),
		writable: true
	});
	return log;
};
const defaultPrintLog = (level, log) => {
	let message = getExtendedLogMessage(log);
	if (log.url) message += `\n${log.url}`;
	switch (level) {
		case LOG_LEVEL_WARN: return console.warn(message);
		case LOG_LEVEL_DEBUG: return console.debug(message);
		default: return console.info(message);
	}
};
const getExtendedLogMessage = (log) => {
	let prefix = "";
	if (log.plugin) prefix += `(${log.plugin} plugin) `;
	if (log.loc) prefix += `${relativeId(log.loc.file)} (${log.loc.line}:${log.loc.column}) `;
	return prefix + log.message;
};
function relativeId(id) {
	if (!path.isAbsolute(id)) return id;
	return path.relative(path.resolve(), id);
}
// src/utils/normalize-hook.ts
function normalizeHook(hook) {
	if (typeof hook === "function" || typeof hook === "string") return {
		handler: hook,
		options: {},
		meta: {}
	};
	if (typeof hook === "object" && hook !== null) {
		const { handler, order, ...rest } = hook;
		const { cache, ...options } = rest;
		return {
			handler,
			options,
			meta: {
				order,
				cache
			}
		};
	}
	unreachable("Invalid hook type");
}
// src/constants/plugin.ts
const ENUMERATED_INPUT_PLUGIN_HOOK_NAMES = [
	"options",
	"buildStart",
	"resolveId",
	"load",
	"transform",
	"moduleParsed",
	"buildEnd",
	"onLog",
	"resolveDynamicImport",
	"closeBundle",
	"closeWatcher",
	"watchChange"
];
const ENUMERATED_OUTPUT_PLUGIN_HOOK_NAMES = [
	"augmentChunkHash",
	"outputOptions",
	"renderChunk",
	"renderStart",
	"renderError",
	"writeBundle",
	"generateBundle",
	"resolveFileUrl"
];
const ENUMERATED_PLUGIN_HOOK_NAMES = [
	...ENUMERATED_INPUT_PLUGIN_HOOK_NAMES,
	...ENUMERATED_OUTPUT_PLUGIN_HOOK_NAMES,
	"footer",
	"banner",
	"intro",
	"outro"
];
ENUMERATED_PLUGIN_HOOK_NAMES[0], ENUMERATED_PLUGIN_HOOK_NAMES[0], ENUMERATED_PLUGIN_HOOK_NAMES[1], ENUMERATED_PLUGIN_HOOK_NAMES[1], ENUMERATED_PLUGIN_HOOK_NAMES[2], ENUMERATED_PLUGIN_HOOK_NAMES[2], ENUMERATED_PLUGIN_HOOK_NAMES[3], ENUMERATED_PLUGIN_HOOK_NAMES[3], ENUMERATED_PLUGIN_HOOK_NAMES[4], ENUMERATED_PLUGIN_HOOK_NAMES[4], ENUMERATED_PLUGIN_HOOK_NAMES[5], ENUMERATED_PLUGIN_HOOK_NAMES[5], ENUMERATED_PLUGIN_HOOK_NAMES[6], ENUMERATED_PLUGIN_HOOK_NAMES[6], ENUMERATED_PLUGIN_HOOK_NAMES[7], ENUMERATED_PLUGIN_HOOK_NAMES[7], ENUMERATED_PLUGIN_HOOK_NAMES[8], ENUMERATED_PLUGIN_HOOK_NAMES[8], ENUMERATED_PLUGIN_HOOK_NAMES[9], ENUMERATED_PLUGIN_HOOK_NAMES[9], ENUMERATED_PLUGIN_HOOK_NAMES[10], ENUMERATED_PLUGIN_HOOK_NAMES[10], ENUMERATED_PLUGIN_HOOK_NAMES[11], ENUMERATED_PLUGIN_HOOK_NAMES[11], ENUMERATED_PLUGIN_HOOK_NAMES[12], ENUMERATED_PLUGIN_HOOK_NAMES[12], ENUMERATED_PLUGIN_HOOK_NAMES[13], ENUMERATED_PLUGIN_HOOK_NAMES[13], ENUMERATED_PLUGIN_HOOK_NAMES[14], ENUMERATED_PLUGIN_HOOK_NAMES[14], ENUMERATED_PLUGIN_HOOK_NAMES[15], ENUMERATED_PLUGIN_HOOK_NAMES[15], ENUMERATED_PLUGIN_HOOK_NAMES[16], ENUMERATED_PLUGIN_HOOK_NAMES[16], ENUMERATED_PLUGIN_HOOK_NAMES[17], ENUMERATED_PLUGIN_HOOK_NAMES[17], ENUMERATED_PLUGIN_HOOK_NAMES[18], ENUMERATED_PLUGIN_HOOK_NAMES[18], ENUMERATED_PLUGIN_HOOK_NAMES[19], ENUMERATED_PLUGIN_HOOK_NAMES[19], ENUMERATED_PLUGIN_HOOK_NAMES[20], ENUMERATED_PLUGIN_HOOK_NAMES[20], ENUMERATED_PLUGIN_HOOK_NAMES[21], ENUMERATED_PLUGIN_HOOK_NAMES[21], ENUMERATED_PLUGIN_HOOK_NAMES[22], ENUMERATED_PLUGIN_HOOK_NAMES[22], ENUMERATED_PLUGIN_HOOK_NAMES[23], ENUMERATED_PLUGIN_HOOK_NAMES[23];
// src/plugin/internal-hooks.ts
/**
* Names of the hidden hooks, alongside {@linkcode InternalFunctionPluginHooks}.
* Kept separate from `ENUMERATED_INPUT_PLUGIN_HOOK_NAMES` so the names stay out
* of the published `.d.ts` (that list's type is reachable from public types).
*/
const INTERNAL_PLUGIN_HOOK_NAMES = ["hotUpdate"];
// src/utils/async-flatten.ts
async function asyncFlatten(array) {
	do
		array = (await Promise.all(array)).flat(1e400);
	while (array.some((v) => v?.then));
	return array;
}
// src/utils/normalize-plugin-option.ts
const normalizePluginOption = async (plugins) => (await asyncFlatten([plugins])).filter(Boolean);
function checkOutputPluginOption(plugins, onLog) {
	for (const plugin of plugins) for (const hook of [...ENUMERATED_INPUT_PLUGIN_HOOK_NAMES, ...INTERNAL_PLUGIN_HOOK_NAMES]) if (hook in plugin) {
		delete plugin[hook];
		onLog(LOG_LEVEL_WARN, logInputHookInOutputPlugin(plugin.name, hook));
	}
	return plugins;
}
function normalizePlugins(plugins, anonymousPrefix) {
	for (const [index, plugin] of plugins.entries()) {
		if (isBuiltinPlugin(plugin)) continue;
		const objectPlugin = plugin;
		const version = getBuiltinPluginVersion(plugin);
		if (version !== void 0) error(logBuiltinPluginVersionMismatch(objectPlugin.name, version));
		if (!objectPlugin.name) objectPlugin.name = `${anonymousPrefix}${index + 1}`;
	}
	return plugins;
}
const ANONYMOUS_PLUGIN_PREFIX = "at position ";
const ANONYMOUS_OUTPUT_PLUGIN_PREFIX = "at output position ";
// src/plugin/minimal-plugin-context.ts
function createPluginContextSharedParts(onLog, logLevel, pluginName, watchMode) {
	return {
		debug: getLogHandler(LOG_LEVEL_DEBUG, "PLUGIN_LOG", onLog, pluginName, logLevel),
		info: getLogHandler(LOG_LEVEL_INFO, "PLUGIN_LOG", onLog, pluginName, logLevel),
		warn: getLogHandler(LOG_LEVEL_WARN, "PLUGIN_WARNING", onLog, pluginName, logLevel),
		meta: {
			rollupVersion: "4.23.0",
			rolldownVersion: VERSION,
			watchMode
		}
	};
}
var MinimalPluginContextImpl = class {
	pluginName;
	hookName;
	info;
	warn;
	debug;
	meta;
	constructor(pluginName, shared, hookName) {
		this.pluginName = pluginName;
		this.hookName = hookName;
		this.debug = shared.debug;
		this.info = shared.info;
		this.warn = shared.warn;
		this.meta = shared.meta;
	}
	error(e) {
		return error(logPluginError(normalizeLog(e), this.pluginName, { hook: this.hookName }));
	}
};
// src/plugin/plugin-driver.ts
var PluginDriver = class {
	static async callOptionsHook(inputOptions, watchMode = false) {
		const logLevel = inputOptions.logLevel || "info";
		const plugins = getSortedPlugins("options", getObjectPlugins(await normalizePluginOption(inputOptions.plugins)));
		const logger = getLogger(plugins, getOnLog(inputOptions, logLevel), logLevel, watchMode);
		for (const plugin of plugins) {
			const name = plugin.name || "unknown";
			const options = plugin.options;
			if (options) {
				const { handler } = normalizeHook(options);
				const result = await handler.call(new MinimalPluginContextImpl(name, createPluginContextSharedParts(logger, logLevel, name, watchMode), "onLog"), inputOptions);
				if (result) inputOptions = result;
			}
		}
		return inputOptions;
	}
	static callOutputOptionsHook(rawPlugins, outputOptions, onLog, logLevel, watchMode) {
		const sortedPlugins = getSortedPlugins("outputOptions", getObjectPlugins(rawPlugins));
		for (const plugin of sortedPlugins) {
			const name = plugin.name || "unknown";
			const options = plugin.outputOptions;
			if (options) {
				const { handler } = normalizeHook(options);
				const result = handler.call(new MinimalPluginContextImpl(name, createPluginContextSharedParts(onLog, logLevel, name, watchMode)), outputOptions);
				if (result) outputOptions = result;
			}
		}
		return outputOptions;
	}
};
function getObjectPlugins(plugins) {
	return plugins.filter((plugin) => {
		if (!plugin) return;
		if (isBuiltinPlugin(plugin)) return;
		return plugin;
	});
}
function getSortedPlugins(hookName, plugins) {
	const pre = [];
	const normal = [];
	const post = [];
	for (const plugin of plugins) {
		const hook = plugin[hookName];
		if (hook) {
			if (typeof hook === "object") {
				if (hook.order === "pre") {
					pre.push(plugin);
					continue;
				}
				if (hook.order === "post") {
					post.push(plugin);
					continue;
				}
			}
			normal.push(plugin);
		}
	}
	return [
		...pre,
		...normal,
		...post
	];
}
// src/types/plain-object-like.ts
var import_binding = /* @__PURE__ */ __toESM(require_binding(), 1);
const LAZY_FIELDS_KEY = Symbol("__lazy_fields__");
/**
* Base class for classes that use `@lazyProp` decorated properties.
*
* **Design Pattern in Rolldown:**
* This is a common pattern in Rolldown due to its three-layer architecture:
* TypeScript API → NAPI Bindings → Rust Core
*
* **Why we use getters:**
* For performance - to lazily fetch data from Rust bindings only when needed,
* rather than eagerly fetching all data during object construction.
*
* **The problem:**
* Getters defined on class prototypes are non-enumerable by default, which breaks:
* - Object spread operators ({...obj})
* - Object.keys() and similar methods
* - Standard JavaScript object semantics
*
* **The solution:**
* This base class automatically converts `@lazyProp` decorated getters into
* own enumerable getters on each instance during construction.
*
* **Result:**
* Objects get both lazy-loading performance benefits AND plain JavaScript object behavior.
*
* @example
* ```typescript
* class MyClass extends PlainObjectLike {
*   @lazyProp
*   get myProp() {
*     return fetchFromRustBinding();
*   }
* }
* ```
*/
var PlainObjectLike = class {
	constructor() {
		setupLazyProperties(this);
	}
};
/**
* Set up lazy properties as own getters on an instance.
* This is called automatically by the `PlainObjectLike` base class constructor.
*
* @param instance - The instance to set up lazy properties on
* @internal
*/
function setupLazyProperties(instance) {
	const lazyFields = instance.constructor[LAZY_FIELDS_KEY];
	if (!lazyFields) return;
	for (const [propertyKey, originalGetter] of lazyFields.entries()) {
		let cachedValue;
		let hasValue = false;
		Object.defineProperty(instance, propertyKey, {
			get() {
				if (!hasValue) {
					cachedValue = originalGetter.call(this);
					hasValue = true;
				}
				return cachedValue;
			},
			enumerable: true,
			configurable: true
		});
	}
}
/**
* Get all lazy field names from a class instance.
*
* @param instance - Instance to inspect
* @returns Set of lazy property names
*/
function getLazyFields(instance) {
	const lazyFields = instance.constructor[LAZY_FIELDS_KEY];
	return lazyFields ? new Set(lazyFields.keys()) : /* @__PURE__ */ new Set();
}
// src/decorators/lazy.ts
/**
* Decorator that marks a getter as lazy-evaluated and cached.
*
* **What "lazy" means here:**
* 1. Data is lazily fetched from Rust bindings only when the property is accessed (not eagerly on construction)
* 2. Once fetched, the data is cached for subsequent accesses (performance optimization)
* 3. Despite being a getter, it behaves like a plain object property (enumerable, appears in Object.keys())
*
* **Important**: Properties decorated with `@lazyProp` are defined as own enumerable
* properties on each instance (not on the prototype). This ensures they:
* - Appear in Object.keys() and Object.getOwnPropertyNames()
* - Are included in object spreads ({...obj})
* - Are enumerable in for...in loops
*
* Classes using this decorator must extend `PlainObjectLike` base class.
*
* @example
* ```typescript
* class MyClass extends PlainObjectLike {
*   @lazyProp
*   get expensiveValue() {
*     return someExpensiveComputation();
*   }
* }
* ```
*/
function lazyProp(target, propertyKey, descriptor) {
	if (!target.constructor[LAZY_FIELDS_KEY]) target.constructor[LAZY_FIELDS_KEY] = /* @__PURE__ */ new Map();
	const originalGetter = descriptor.get;
	target.constructor[LAZY_FIELDS_KEY].set(propertyKey, originalGetter);
	return {
		enumerable: false,
		configurable: true
	};
}
// src/utils/asset-source.ts
function transformAssetSource(bindingAssetSource) {
	return bindingAssetSource.inner;
}
function bindingAssetSource(source) {
	return { inner: source };
}
// \0@oxc-project+runtime@0.163.0/helpers/esm/decorate.js
function __decorate(decorators, target, key, desc) {
	var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
	if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
	else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
	return c > 3 && r && Object.defineProperty(target, key, r), r;
}
// src/types/output-asset-impl.ts
var OutputAssetImpl = class extends PlainObjectLike {
	bindingAsset;
	type = "asset";
	constructor(bindingAsset) {
		super();
		this.bindingAsset = bindingAsset;
	}
	get fileName() {
		return this.bindingAsset.getFileName();
	}
	get immutable() {
		return this.bindingAsset.getImmutable();
	}
	get originalFileName() {
		return this.bindingAsset.getOriginalFileName() || null;
	}
	get originalFileNames() {
		return this.bindingAsset.getOriginalFileNames();
	}
	get name() {
		return this.bindingAsset.getName() ?? void 0;
	}
	get names() {
		return this.bindingAsset.getNames();
	}
	get source() {
		return transformAssetSource(this.bindingAsset.getSource());
	}
	getContentByteLength() {
		return this.bindingAsset.getContentByteLength();
	}
};
__decorate([lazyProp], OutputAssetImpl.prototype, "fileName", null);
__decorate([lazyProp], OutputAssetImpl.prototype, "immutable", null);
__decorate([lazyProp], OutputAssetImpl.prototype, "originalFileName", null);
__decorate([lazyProp], OutputAssetImpl.prototype, "originalFileNames", null);
__decorate([lazyProp], OutputAssetImpl.prototype, "name", null);
__decorate([lazyProp], OutputAssetImpl.prototype, "names", null);
__decorate([lazyProp], OutputAssetImpl.prototype, "source", null);
// src/utils/transform-rendered-module.ts
function transformToRenderedModule(bindingRenderedModule) {
	return {
		get code() {
			return bindingRenderedModule.code;
		},
		get renderedLength() {
			return bindingRenderedModule.renderedLength;
		},
		get renderedExports() {
			return bindingRenderedModule.renderedExports;
		}
	};
}
// src/utils/transform-rendered-chunk.ts
var RenderedChunkImpl = class extends PlainObjectLike {
	type = "chunk";
	#chunk;
	constructor(chunk) {
		super();
		this.#chunk = chunk;
	}
	get name() {
		return this.#chunk.name;
	}
	get isEntry() {
		return this.#chunk.isEntry;
	}
	get isDynamicEntry() {
		return this.#chunk.isDynamicEntry;
	}
	get facadeModuleId() {
		return this.#chunk.facadeModuleId;
	}
	get moduleIds() {
		return this.#chunk.moduleIds;
	}
	get exports() {
		return this.#chunk.exports;
	}
	get fileName() {
		return this.#chunk.fileName;
	}
	get imports() {
		return this.#chunk.imports;
	}
	get dynamicImports() {
		return this.#chunk.dynamicImports;
	}
	get modules() {
		return transformChunkModules(this.#chunk.modules);
	}
};
__decorate([lazyProp], RenderedChunkImpl.prototype, "name", null);
__decorate([lazyProp], RenderedChunkImpl.prototype, "isEntry", null);
__decorate([lazyProp], RenderedChunkImpl.prototype, "isDynamicEntry", null);
__decorate([lazyProp], RenderedChunkImpl.prototype, "facadeModuleId", null);
__decorate([lazyProp], RenderedChunkImpl.prototype, "moduleIds", null);
__decorate([lazyProp], RenderedChunkImpl.prototype, "exports", null);
__decorate([lazyProp], RenderedChunkImpl.prototype, "fileName", null);
__decorate([lazyProp], RenderedChunkImpl.prototype, "imports", null);
__decorate([lazyProp], RenderedChunkImpl.prototype, "dynamicImports", null);
__decorate([lazyProp], RenderedChunkImpl.prototype, "modules", null);
function transformRenderedChunk(chunk) {
	return new RenderedChunkImpl(chunk);
}
function transformChunkModules(modules) {
	const result = {};
	for (let i = 0; i < modules.values.length; i++) {
		let key = modules.keys[i];
		result[key] = transformToRenderedModule(modules.values[i]);
	}
	return result;
}
// src/types/output-chunk-impl.ts
var OutputChunkImpl = class extends PlainObjectLike {
	bindingChunk;
	type = "chunk";
	constructor(bindingChunk) {
		super();
		this.bindingChunk = bindingChunk;
	}
	get fileName() {
		return this.bindingChunk.getFileName();
	}
	get immutable() {
		return this.bindingChunk.getImmutable();
	}
	get name() {
		return this.bindingChunk.getName();
	}
	get exports() {
		return this.bindingChunk.getExports();
	}
	get isEntry() {
		return this.bindingChunk.getIsEntry();
	}
	get facadeModuleId() {
		return this.bindingChunk.getFacadeModuleId() || null;
	}
	get isDynamicEntry() {
		return this.bindingChunk.getIsDynamicEntry();
	}
	get sourcemapFileName() {
		return this.bindingChunk.getSourcemapFileName() || null;
	}
	get preliminaryFileName() {
		return this.bindingChunk.getPreliminaryFileName();
	}
	get code() {
		return this.bindingChunk.getCode();
	}
	getContentByteLength() {
		return this.bindingChunk.getContentByteLength();
	}
	get modules() {
		return transformChunkModules(this.bindingChunk.getModules());
	}
	get imports() {
		return this.bindingChunk.getImports();
	}
	get dynamicImports() {
		return this.bindingChunk.getDynamicImports();
	}
	get moduleIds() {
		return this.bindingChunk.getModuleIds();
	}
	get map() {
		const mapString = this.bindingChunk.getMap();
		return mapString ? transformToRollupSourceMap(mapString) : null;
	}
};
__decorate([lazyProp], OutputChunkImpl.prototype, "fileName", null);
__decorate([lazyProp], OutputChunkImpl.prototype, "immutable", null);
__decorate([lazyProp], OutputChunkImpl.prototype, "name", null);
__decorate([lazyProp], OutputChunkImpl.prototype, "exports", null);
__decorate([lazyProp], OutputChunkImpl.prototype, "isEntry", null);
__decorate([lazyProp], OutputChunkImpl.prototype, "facadeModuleId", null);
__decorate([lazyProp], OutputChunkImpl.prototype, "isDynamicEntry", null);
__decorate([lazyProp], OutputChunkImpl.prototype, "sourcemapFileName", null);
__decorate([lazyProp], OutputChunkImpl.prototype, "preliminaryFileName", null);
__decorate([lazyProp], OutputChunkImpl.prototype, "code", null);
__decorate([lazyProp], OutputChunkImpl.prototype, "modules", null);
__decorate([lazyProp], OutputChunkImpl.prototype, "imports", null);
__decorate([lazyProp], OutputChunkImpl.prototype, "dynamicImports", null);
__decorate([lazyProp], OutputChunkImpl.prototype, "moduleIds", null);
__decorate([lazyProp], OutputChunkImpl.prototype, "map", null);
// src/utils/transform-to-rollup-output.ts
function transformToRollupSourceMap(map) {
	const obj = {
		...JSON.parse(map),
		toString() {
			return JSON.stringify(obj);
		},
		toUrl() {
			const json = obj.toString();
			let base64;
			if (typeof Buffer === "function") base64 = Buffer.from(json, "utf-8").toString("base64");
			else {
				const bytes = new TextEncoder().encode(json);
				base64 = "";
				for (let i = 0; i < bytes.length; i += 32766) base64 += btoa(String.fromCharCode(...bytes.subarray(i, i + 32766)));
			}
			return `data:application/json;charset=utf-8;base64,${base64}`;
		}
	};
	Object.defineProperty(obj, "x_google_ignoreList", {
		get: () => obj.ignoreList,
		set: (value) => {
			obj.ignoreList = value;
		}
	});
	return obj;
}
function transformToRollupOutputChunk(bindingChunk) {
	return new OutputChunkImpl(bindingChunk);
}
function transformToMutableRollupOutputChunk(bindingChunk, changed, codeCache) {
	const fileName = bindingChunk.getFileName();
	const chunk = {
		type: "chunk",
		get code() {
			if (!codeCache) return bindingChunk.getCode();
			const identity = bindingChunk.getCodeIdentity();
			const hit = codeCache.get(fileName);
			if (hit && hit.identity === identity) return hit.code;
			const code = bindingChunk.getCode();
			codeCache.set(fileName, {
				identity,
				holder: bindingChunk,
				code
			});
			return code;
		},
		get immutable() {
			return bindingChunk.getImmutable();
		},
		fileName,
		get name() {
			return bindingChunk.getName();
		},
		get modules() {
			return transformChunkModules(bindingChunk.getModules());
		},
		get imports() {
			return bindingChunk.getImports();
		},
		get dynamicImports() {
			return bindingChunk.getDynamicImports();
		},
		get exports() {
			return bindingChunk.getExports();
		},
		get isEntry() {
			return bindingChunk.getIsEntry();
		},
		get facadeModuleId() {
			return bindingChunk.getFacadeModuleId() || null;
		},
		get isDynamicEntry() {
			return bindingChunk.getIsDynamicEntry();
		},
		get moduleIds() {
			return bindingChunk.getModuleIds();
		},
		get map() {
			const map = bindingChunk.getMap();
			return map ? transformToRollupSourceMap(map) : null;
		},
		get sourcemapFileName() {
			return bindingChunk.getSourcemapFileName() || null;
		},
		get preliminaryFileName() {
			return bindingChunk.getPreliminaryFileName();
		}
	};
	const cache = {};
	let assigned;
	return new Proxy(chunk, {
		get(target, p) {
			if (p in cache) return cache[p];
			const value = target[p];
			cache[p] = value;
			return value;
		},
		set(_target, p, newValue) {
			if (p === "fileName" && newValue !== (cache.fileName ?? fileName)) {
				if (newValue === fileName && !assigned?.has("immutable")) delete cache.immutable;
				else cache.immutable = false;
			}
			cache[p] = newValue;
			if (!assigned) {
				const names = /* @__PURE__ */ new Set();
				assigned = names;
				changed.updated.set(fileName, () => collectChunkChange(bindingChunk, chunk, cache, names));
			}
			assigned.add(p);
			return true;
		},
		has(target, p) {
			if (p in cache) return true;
			return p in target;
		}
	});
}
/**
* Of the chunk properties that `update_output_chunk` in Rust applies, the ones a plugin changed,
* or `undefined` when it changed none.
*
* Leaving an unread `map` out avoids serializing it in Rust, parsing it here, and parsing it again
* in Rust. A chunk with no change is not sent at all, so Rust keeps the same chunk data and
* `outputCodeCache` keeps its code. This matters for Vite's `vite:css-post`: when a build has a
* pure CSS chunk, it assigns `chunk.imports` of every chunk, mostly to the same file names.
*/
function collectChunkChange(bindingChunk, original, cache, assigned) {
	const change = {
		filename: "fileName" in cache ? cache.fileName : original.fileName,
		isEntry: "isEntry" in cache ? cache.isEntry : original.isEntry
	};
	let isChanged = change.filename !== original.fileName || change.isEntry !== original.isEntry;
	if (assigned.has("immutable") && cache.immutable !== (change.filename === original.fileName && original.immutable)) {
		change.immutable = cache.immutable;
		isChanged = true;
	}
	if (assigned.has("code")) {
		if (typeof cache.code !== "string") throw invalidChunkProperty(original.fileName, "code", "a string", cache.code);
		change.code = cache.code;
		isChanged = true;
	}
	if ("map" in cache) {
		change.map = cache.map == null ? null : bindingifySourcemap$1(cache.map);
		isChanged = true;
	}
	if ("imports" in cache && !isSameStrings(cache.imports, bindingChunk.getImports())) {
		if (!Array.isArray(cache.imports)) throw invalidChunkProperty(original.fileName, "imports", "an array", cache.imports);
		change.imports = cache.imports;
		isChanged = true;
	}
	if ("dynamicImports" in cache && !isSameStrings(cache.dynamicImports, bindingChunk.getDynamicImports())) {
		if (!Array.isArray(cache.dynamicImports)) throw invalidChunkProperty(original.fileName, "dynamicImports", "an array", cache.dynamicImports);
		change.dynamicImports = cache.dynamicImports;
		isChanged = true;
	}
	return isChanged ? change : void 0;
}
function invalidChunkProperty(fileName, property, expected, value) {
	return /* @__PURE__ */ new TypeError(`The \`${property}\` property of chunk "${fileName}" must be ${expected}. Received ${value === null ? "null" : typeof value}.`);
}
function isSameStrings(value, original) {
	if (!Array.isArray(value) || value.length !== original.length) return false;
	for (let i = 0; i < original.length; i++) if (value[i] !== original[i]) return false;
	return true;
}
function transformToRollupOutputAsset(bindingAsset) {
	return new OutputAssetImpl(bindingAsset);
}
function transformToMutableRollupOutputAsset(bindingAsset, changed) {
	const fileName = bindingAsset.getFileName();
	const asset = {
		type: "asset",
		get immutable() {
			return bindingAsset.getImmutable();
		},
		fileName,
		get originalFileName() {
			return bindingAsset.getOriginalFileName() || null;
		},
		get originalFileNames() {
			return bindingAsset.getOriginalFileNames();
		},
		get source() {
			return transformAssetSource(bindingAsset.getSource());
		},
		get name() {
			return bindingAsset.getName() ?? void 0;
		},
		get names() {
			return bindingAsset.getNames();
		}
	};
	const cache = {};
	let immutableAssigned = false;
	return new Proxy(asset, {
		get(target, p) {
			if (p in cache) return cache[p];
			const value = target[p];
			cache[p] = value;
			return value;
		},
		set(_target, p, newValue) {
			if (p === "immutable") immutableAssigned = true;
			if (p === "fileName" && newValue !== (cache.fileName ?? fileName)) {
				if (newValue === fileName && !immutableAssigned) delete cache.immutable;
				else cache.immutable = false;
			}
			cache[p] = newValue;
			if (p !== "immutable" || changed.updated.has(fileName) || newValue !== asset.immutable) changed.updated.set(fileName, immutableAssigned);
			return true;
		}
	});
}
function transformToRollupOutput(output) {
	const { chunks, assets } = output;
	const transformed = { output: [...chunks.map((chunk) => transformToRollupOutputChunk(chunk)), ...assets.map((asset) => transformToRollupOutputAsset(asset))] };
	if (output.mangleCache !== void 0) transformed.mangleCache = output.mangleCache;
	return transformed;
}
function transformToMutableRollupOutput(output, changed, codeCache) {
	const { chunks, assets } = output;
	return { output: [...chunks.map((chunk) => transformToMutableRollupOutputChunk(chunk, changed, codeCache)), ...assets.map((asset) => transformToMutableRollupOutputAsset(asset, changed))] };
}
function transformToOutputBundle(context, output, changed, codeCache) {
	const bundle = Object.fromEntries(transformToMutableRollupOutput(output, changed, codeCache).output.map((item) => [item.fileName, item]));
	return new Proxy(bundle, {
		set(_target, _p, _newValue, _receiver) {
			const originalStackTraceLimit = Error.stackTraceLimit;
			Error.stackTraceLimit = 2;
			const message = "This plugin assigns to bundle variable. This is discouraged by Rollup and is not supported by Rolldown. This will be ignored. https://rollupjs.org/plugin-development/#generatebundle:~:text=DANGER,this.emitFile.";
			const stack = (/* @__PURE__ */ new Error(message)).stack ?? message;
			Error.stackTraceLimit = originalStackTraceLimit;
			context.warn({
				message: stack,
				code: "UNSUPPORTED_BUNDLE_ASSIGNMENT"
			});
			return true;
		},
		deleteProperty(target, property) {
			if (typeof property === "string") changed.deleted.add(property);
			delete target[property];
			return true;
		}
	});
}
function collectChangedBundle(changed, bundle) {
	const changes = {};
	for (const key in bundle) {
		const update = changed.updated.get(key);
		if (changed.deleted.has(key) || update === void 0) continue;
		const item = bundle[key];
		if (item.type === "asset") changes[key] = {
			filename: item.fileName,
			immutable: update === true ? item.immutable : void 0,
			originalFileNames: item.originalFileNames,
			source: bindingAssetSource(item.source),
			names: item.names
		};
		else if (typeof update === "function") {
			const change = update();
			if (change) changes[key] = change;
		}
	}
	return {
		changes,
		deleted: changed.deleted
	};
}
// src/options/normalized-input-options.ts
var NormalizedInputOptionsImpl = class extends PlainObjectLike {
	onLog;
	inputPlugins;
	inner;
	constructor(inner, onLog, inputPlugins) {
		super();
		this.onLog = onLog;
		this.inputPlugins = inputPlugins;
		this.inner = inner;
		for (const key of getLazyFields(this)) Reflect.get(this, key);
		this.inner = null;
	}
	get shimMissingExports() {
		return this.inner.shimMissingExports;
	}
	get input() {
		return this.inner.input;
	}
	get cwd() {
		return this.inner.cwd;
	}
	get platform() {
		return this.inner.platform;
	}
	get context() {
		return this.inner.context;
	}
	get plugins() {
		return this.inputPlugins;
	}
};
__decorate([lazyProp], NormalizedInputOptionsImpl.prototype, "shimMissingExports", null);
__decorate([lazyProp], NormalizedInputOptionsImpl.prototype, "input", null);
__decorate([lazyProp], NormalizedInputOptionsImpl.prototype, "cwd", null);
__decorate([lazyProp], NormalizedInputOptionsImpl.prototype, "platform", null);
__decorate([lazyProp], NormalizedInputOptionsImpl.prototype, "context", null);
// src/options/normalized-output-options.ts
var NormalizedOutputOptionsImpl = class extends PlainObjectLike {
	inner;
	outputOptions;
	normalizedOutputPlugins;
	constructor(inner, outputOptions, normalizedOutputPlugins) {
		super();
		this.inner = inner;
		this.outputOptions = outputOptions;
		this.normalizedOutputPlugins = normalizedOutputPlugins;
		for (const key of getLazyFields(this)) Reflect.get(this, key);
		this.inner = null;
	}
	get dir() {
		return this.inner.dir ?? void 0;
	}
	get charset() {
		return this.inner.charset;
	}
	get entryFileNames() {
		return this.inner.entryFilenames || this.outputOptions.entryFileNames;
	}
	get chunkFileNames() {
		return this.inner.chunkFilenames || this.outputOptions.chunkFileNames;
	}
	get assetFileNames() {
		return this.inner.assetFilenames || this.outputOptions.assetFileNames;
	}
	get format() {
		return this.inner.format;
	}
	get exports() {
		return this.inner.exports;
	}
	get sourcemap() {
		return this.inner.sourcemap;
	}
	get sourcemapFileNames() {
		return this.inner.sourcemapFilenames || this.outputOptions.sourcemapFileNames;
	}
	get sourcemapBaseUrl() {
		return this.inner.sourcemapBaseUrl ?? void 0;
	}
	get shimMissingExports() {
		return this.inner.shimMissingExports;
	}
	get name() {
		return this.inner.name ?? void 0;
	}
	get file() {
		return this.inner.file ?? void 0;
	}
	get codeSplitting() {
		return this.inner.codeSplitting;
	}
	/**
	* @deprecated Use `codeSplitting` instead.
	*/
	get inlineDynamicImports() {
		return !this.inner.codeSplitting;
	}
	get dynamicImportInCjs() {
		return this.inner.dynamicImportInCjs;
	}
	get externalLiveBindings() {
		return this.inner.externalLiveBindings;
	}
	get banner() {
		return normalizeAddon(this.outputOptions.banner);
	}
	get footer() {
		return normalizeAddon(this.outputOptions.footer);
	}
	get postBanner() {
		return normalizeAddon(this.outputOptions.postBanner);
	}
	get postFooter() {
		return normalizeAddon(this.outputOptions.postFooter);
	}
	get intro() {
		return normalizeAddon(this.outputOptions.intro);
	}
	get outro() {
		return normalizeAddon(this.outputOptions.outro);
	}
	get esModule() {
		return this.inner.esModule;
	}
	get extend() {
		return this.inner.extend;
	}
	get globals() {
		return this.inner.globals || this.outputOptions.globals;
	}
	get paths() {
		return this.outputOptions.paths;
	}
	get hashCharacters() {
		return this.inner.hashCharacters;
	}
	get sourcemapDebugIds() {
		return this.inner.sourcemapDebugIds;
	}
	get sourcemapExcludeSources() {
		return this.inner.sourcemapExcludeSources;
	}
	get sourcemapIgnoreList() {
		return this.outputOptions.sourcemapIgnoreList;
	}
	get sourcemapPathTransform() {
		return this.outputOptions.sourcemapPathTransform;
	}
	get minify() {
		let ret = this.inner.minify;
		if (typeof ret === "object" && ret !== null) {
			delete ret["codegen"];
			delete ret["module"];
			delete ret["sourcemap"];
		}
		return ret;
	}
	get legalComments() {
		return this.inner.legalComments;
	}
	get comments() {
		const c = this.inner.comments;
		return {
			legal: c.legal ?? true,
			annotation: c.annotation ?? true,
			jsdoc: c.jsdoc ?? true
		};
	}
	get polyfillRequire() {
		return this.inner.polyfillRequire;
	}
	get plugins() {
		return this.normalizedOutputPlugins;
	}
	get preserveModules() {
		return this.inner.preserveModules;
	}
	get preserveModulesRoot() {
		return this.inner.preserveModulesRoot;
	}
	get virtualDirname() {
		return this.inner.virtualDirname;
	}
	get topLevelVar() {
		return this.inner.topLevelVar ?? false;
	}
	get minifyInternalExports() {
		return this.inner.minifyInternalExports ?? false;
	}
};
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "dir", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "charset", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "entryFileNames", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "chunkFileNames", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "assetFileNames", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "format", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "exports", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "sourcemap", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "sourcemapFileNames", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "sourcemapBaseUrl", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "shimMissingExports", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "name", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "file", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "codeSplitting", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "inlineDynamicImports", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "dynamicImportInCjs", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "externalLiveBindings", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "banner", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "footer", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "postBanner", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "postFooter", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "intro", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "outro", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "esModule", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "extend", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "globals", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "paths", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "hashCharacters", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "sourcemapDebugIds", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "sourcemapExcludeSources", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "sourcemapIgnoreList", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "sourcemapPathTransform", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "minify", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "legalComments", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "comments", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "polyfillRequire", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "plugins", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "preserveModules", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "preserveModulesRoot", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "virtualDirname", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "topLevelVar", null);
__decorate([lazyProp], NormalizedOutputOptionsImpl.prototype, "minifyInternalExports", null);
function normalizeAddon(value) {
	if (typeof value === "function") return value;
	return () => value || "";
}
// src/utils/transform-module-info.ts
function transformModuleInfo(info, option, access, callOption, warnWriteAfterBuildEnd) {
	const id = info.id;
	return {
		get ast() {
			return unsupported("ModuleInfo#ast");
		},
		get code() {
			return info.code;
		},
		id,
		importers: info.importers,
		dynamicImporters: info.dynamicImporters,
		importedIds: info.importedIds,
		dynamicallyImportedIds: info.dynamicallyImportedIds,
		exports: info.exports,
		isEntry: info.isEntry,
		inputFormat: info.inputFormat,
		meta: option.meta,
		get moduleSideEffects() {
			return access.getModuleSideEffects(id, callOption);
		},
		set moduleSideEffects(value) {
			if (access.setModuleSideEffects(id, value, callOption)) warnWriteAfterBuildEnd(id);
		}
	};
}
// src/plugin/savable-meta.ts
/**
* The entries that the persistent cache saves for the `meta` of a hook result: one entry for each
* top-level key. `undefined` when the cache cannot save `meta`.
*
* Only a plain object, or an object without a prototype, is supported as `meta`, with the same
* rules as for an object inside a value otherwise: no getter or setter, no property that is not
* enumerable or has a symbol key, and it can be extended. The module copies `meta` with
* `Object.assign`, so another object could give a copy that differs from what the cache saved,
* for example a getter that returns another value on each read.
*
* Each value is saved as JSON, so it must be the same after it is written as JSON and read back.
* A string, a boolean, `null`, a finite number, an array and a plain object are. Everything that
* JSON changes or drops is not: a function, a symbol, a `BigInt`, `NaN`, `Infinity`, `-0`, a
* `Map`, a `Set`, a `Date`, an instance of a class, an object without a prototype, `undefined`
* inside a value (an item, a hole, or the value of a property), a property with a symbol key, a
* property that is not enumerable, a getter or a setter, an object that is frozen, sealed or
* cannot be extended, and an object that is used two times or contains itself. A top-level key
* that is not well-formed UTF-16 cannot be saved either.
*
* `undefined` under a top-level key gets an entry without JSON text. The copy writes `undefined`
* over an older value of the key, so a reuse must do the same.
*/
function toSavableMetaEntries(meta) {
	try {
		const keys = Array.isArray(meta) ? void 0 : keysOfPlain(meta, true);
		if (keys === void 0) return;
		const seen = /* @__PURE__ */ new Set([meta]);
		const entries = [];
		for (const key of keys) {
			if (!key.isWellFormed()) return;
			const value = meta[key];
			if (value === void 0) entries.push({ key });
			else if (isSavable(value, seen)) entries.push({
				key,
				json: JSON.stringify(value)
			});
			else return;
		}
		return entries;
	} catch {
		return;
	}
}
/** The `meta` that `toSavableMetaEntries` saved, as the object of a hook result. */
function metaFromEntriesJson(text) {
	return Object.fromEntries(JSON.parse(text).map((entry) => [entry[0], entry[1]]));
}
/**
* Whether `value` is the same after it is written as JSON and read back, as the values under the
* top-level keys of a saved `meta` must be. The persistent cache also saves the logs of plugins
* this way.
*/
function isSavableAsJson(value) {
	try {
		return isSavable(value, /* @__PURE__ */ new Set());
	} catch {
		return false;
	}
}
/**
* The keys of `value`, or `undefined` when `value` is not a plain object or a plain array: it
* has another prototype, a property with a symbol key, a property that is not enumerable, a
* getter or a setter, or it cannot be extended. JSON keeps none of these: a getter becomes the
* value that it returned once, and a frozen or sealed object becomes a normal one.
*
* With `allowNoPrototype`, an object without a prototype counts as plain too.
*/
function keysOfPlain(value, allowNoPrototype = false) {
	const isArray = Array.isArray(value);
	const prototype = Object.getPrototypeOf(value);
	if (prototype !== (isArray ? Array.prototype : Object.prototype) && !(allowNoPrototype && !isArray && prototype === null)) return;
	if (!Object.isExtensible(value)) return;
	const keys = Object.keys(value);
	if (Reflect.ownKeys(value).length !== keys.length + (isArray ? 1 : 0)) return;
	for (const key of keys) if (!("value" in Object.getOwnPropertyDescriptor(value, key))) return;
	return keys;
}
/**
* `seen` holds every object of the `meta` that was visited before `value`. JSON writes an
* object that is used two times as two objects, and it cannot write an object that contains
* itself.
*/
function isSavable(value, seen) {
	switch (typeof value) {
		case "string":
		case "boolean": return true;
		case "number": return Number.isFinite(value) && !Object.is(value, -0);
		case "object": break;
		default: return false;
	}
	if (value === null) return true;
	if (seen.has(value)) return false;
	seen.add(value);
	const keys = keysOfPlain(value);
	if (keys === void 0) return false;
	if (Array.isArray(value)) {
		if (keys.length !== value.length) return false;
		for (let i = 0; i < value.length; i++) if (!isSavable(value[i], seen)) return false;
		return true;
	}
	for (const key of keys) if (!isSavable(value[key], seen)) return false;
	return true;
}
// src/plugin/plugin-context-data.ts
/**
* Returns `next`, or the first receipt after it that no map in `maps` uses. The counter wraps at
* 2^32 so the receipt stays a valid `u32`. After a wrap, receipts that are still in use are
* skipped.
*/
function freeReceipt(next, ...maps) {
	let receipt = next;
	while (maps.some((map) => map.has(receipt))) receipt = receipt + 1 >>> 0;
	return receipt;
}
var PluginContextData = class {
	onLog;
	outputOptions;
	normalizedInputPlugins;
	normalizedOutputPlugins;
	moduleOptionMap = /* @__PURE__ */ new Map();
	/** The module options that each module started with. See `createModuleOptions`. */
	resolvedModuleOptionMap = /* @__PURE__ */ new Map();
	/**
	* The `meta` of each JS resolution: a `resolveId` or `resolveDynamicImport` object result, or a
	* `this.load` call. See `saveResolutionOptions`.
	*/
	resolutionOptionsMap = /* @__PURE__ */ new Map();
	/**
	* The resolutions saved before the last partial scan started. The next partial scan drops them.
	* See `resetModuleOptions`.
	*/
	olderResolutionOptionsMap = /* @__PURE__ */ new Map();
	nextResolutionOptionsReceipt = 0;
	outputCodeCache = /* @__PURE__ */ new Map();
	resolveOptionsMap = /* @__PURE__ */ new Map();
	/** The next `this.resolve` receipt. See `saveResolveOptions`. */
	nextResolveOptionsReceipt = 0;
	loadModulePromiseMap = /* @__PURE__ */ new Map();
	loadModuleWithDependenciesPromiseMap = /* @__PURE__ */ new Map();
	renderedChunkMeta = null;
	normalizedInputOptions = null;
	normalizedOutputOptions = null;
	/** `experimental.importAttributes` */
	importAttributes = false;
	/**
	* `treeshake.moduleSideEffects` when it is a function. The `moduleSideEffects` getter and setter
	* pass it to Rust, which calls it only when the value needs it.
	*/
	moduleSideEffectsOption = void 0;
	/** `experimental.cache` is set. */
	persistentCache = false;
	/** The `PERSISTENT_CACHE_UNSAVABLE_META` warnings already printed, by plugin and hook. */
	warnedCacheLogs = /* @__PURE__ */ new Set();
	constructor(onLog, outputOptions, normalizedInputPlugins, normalizedOutputPlugins) {
		this.onLog = onLog;
		this.outputOptions = outputOptions;
		this.normalizedInputPlugins = normalizedInputPlugins;
		this.normalizedOutputPlugins = normalizedOutputPlugins;
	}
	/**
	* The module id of `rawId` imported with `attributes`, as JS keys it. Without
	* `experimental.importAttributes`, it has no attributes.
	*/
	toModuleId(rawId, attributes, phase = "evaluation") {
		return stringifyModuleId(rawId, this.importAttributes ? attributes : void 0, phase);
	}
	/**
	* Without `experimental.importAttributes`, plugins see no attributes, so the module options of
	* an external are keyed by its id without attributes, even though its module id has the
	* attributes. The source phase marker stays: a source module is a different module.
	*/
	moduleOptionKey(id) {
		if (this.importAttributes) return id;
		const { rawId, phase } = parseModuleId(id);
		return stringifyModuleId(rawId, void 0, phase);
	}
	/** Merges the `meta` of a `load` or `transform` result into the `meta` of the module. */
	updateModuleMeta(id, meta) {
		const key = this.moduleOptionKey(id);
		const existing = this.moduleOptionMap.get(key);
		if (existing) Object.assign(existing.meta, meta);
		else this.moduleOptionMap.set(key, { meta: { ...meta } });
	}
	/**
	* Saves the options of one resolution and returns its receipt. The receipt goes to Rust with the
	* resolution. Only the resolution that creates a module sets the module's start options, as in
	* Rollup: Rust calls `createModuleOptions` with the receipt of that resolution.
	*/
	saveResolutionOptions(options) {
		const receipt = freeReceipt(this.nextResolutionOptionsReceipt, this.resolutionOptionsMap, this.olderResolutionOptionsMap);
		this.nextResolutionOptionsReceipt = receipt + 1 >>> 0;
		this.resolutionOptionsMap.set(receipt, options);
		return receipt;
	}
	takeResolutionOptions(receipt) {
		if (receipt == null) return void 0;
		for (const map of [this.resolutionOptionsMap, this.olderResolutionOptionsMap]) {
			const options = map.get(receipt);
			if (options) {
				map.delete(receipt);
				return options;
			}
		}
	}
	/**
	* Rust created the module `id` from the resolution with `receipt`, and its `load` hook has not
	* run yet. The module starts with the options of that resolution, and a partial scan resets the
	* module to them (`resetModuleOptions`). See internal-docs/cache/implementation.md.
	*
	* With the persistent cache, `savedMeta` is the `meta` of a reused resolution, which has no
	* receipt. `savedOwnMeta` is the `meta` that the skipped `load` and `transform` hooks of a
	* module that reuses its saved result returned. It is merged as those hooks would merge it.
	* See internal-docs/persistent-cache/implementation.md.
	*/
	createModuleOptions(id, receipt, savedMeta, savedOwnMeta) {
		const key = this.moduleOptionKey(id);
		const start = savedMeta != null ? metaFromEntriesJson(savedMeta) : this.takeResolutionOptions(receipt)?.meta;
		const meta = { ...start };
		this.resolvedModuleOptionMap.set(key, { meta: { ...start } });
		if (savedOwnMeta != null) Object.assign(meta, metaFromEntriesJson(savedOwnMeta));
		this.moduleOptionMap.set(key, { meta });
	}
	/**
	* The entries that the persistent cache saves for the `meta` of a hook result, or `undefined`
	* when it saves none. A `meta` that cannot be saved gives the module task of the hook call no
	* saved result, and a warning.
	*/
	metaToSave(context, pluginName, hookName, meta) {
		if (!this.persistentCache || meta == null || typeof meta === "object" && Reflect.ownKeys(meta).length === 0 || !context.isCacheRecording()) return;
		const entries = typeof meta === "object" ? toSavableMetaEntries(meta) : void 0;
		if (entries === void 0) {
			context.markNotCacheable(`hook \`${hookName}\` of plugin \`${pluginName}\` returned \`meta\` that cannot be saved`);
			const warnedKey = `${pluginName}\0${hookName}`;
			if (!this.warnedCacheLogs.has(warnedKey)) {
				this.warnedCacheLogs.add(warnedKey);
				this.onLog(LOG_LEVEL_WARN, logPersistentCacheUnsavableMeta(pluginName, hookName, context.cacheModuleId() ?? ""));
			}
			return;
		}
		return entries.length > 0 ? entries : void 0;
	}
	getModuleOption(id) {
		id = this.moduleOptionKey(id);
		const option = this.moduleOptionMap.get(id);
		if (!option) {
			const raw = { meta: {} };
			this.moduleOptionMap.set(id, raw);
			return raw;
		}
		return option;
	}
	warnWriteAfterBuildEnd(moduleId, pluginName) {
		const log = logModuleSideEffectsWriteAfterBuildEnd(moduleId);
		this.onLog(LOG_LEVEL_WARN, pluginName === void 0 ? log : {
			...log,
			plugin: pluginName
		});
	}
	/**
	* The persistent cache saves no result for the module task of the hook call that `context`
	* belongs to. Rust ignores the call when the cache does not record that hook call.
	*/
	markNotCacheable(context, reason) {
		if (this.persistentCache) context.markNotCacheable(reason());
	}
	getModuleInfo(id, context, warnWriteAfterBuildEnd) {
		const bindingInfo = context.getModuleInfo(id);
		if (!bindingInfo) return null;
		const option = this.getModuleOption(id);
		const info = transformModuleInfo(bindingInfo, option, context, this.moduleSideEffectsOption, warnWriteAfterBuildEnd);
		if (this.persistentCache && context.isCacheRecording()) {
			let meta = option.meta;
			Object.defineProperty(info, "meta", {
				enumerable: true,
				get() {
					context.markNotCacheable(`\`meta\` of \`${id}\` was used through \`this.getModuleInfo\``);
					return meta;
				},
				set(value) {
					meta = value;
				}
			});
		}
		return info;
	}
	getModuleIds(context) {
		return context.getModuleIds().values();
	}
	/**
	* Saves the options of one `this.resolve` call and returns its receipt. The receipt goes to Rust
	* as `BindingPluginContextResolveOptions.custom` (`Option<u32>`), and `bindingifyResolveId`
	* gets it back and looks the options up when a `resolveId` hook runs. Calls can overlap, so a
	* receipt must stay unique while its call is in flight. The map size cannot be the receipt: it
	* shrinks when an earlier call finishes, and the next call would get a live receipt.
	*/
	saveResolveOptions(options) {
		const receipt = freeReceipt(this.nextResolveOptionsReceipt, this.resolveOptionsMap);
		this.nextResolveOptionsReceipt = receipt + 1 >>> 0;
		this.resolveOptionsMap.set(receipt, options);
		return receipt;
	}
	getSavedResolveOptions(receipt) {
		return this.resolveOptionsMap.get(receipt);
	}
	removeSavedResolveOptions(receipt) {
		this.resolveOptionsMap.delete(receipt);
	}
	setRenderChunkMeta(meta) {
		this.renderedChunkMeta = meta;
	}
	getRenderChunkMeta() {
		return this.renderedChunkMeta;
	}
	getInputOptions(opts) {
		this.normalizedInputOptions ??= new NormalizedInputOptionsImpl(opts, this.onLog, this.normalizedInputPlugins);
		return this.normalizedInputOptions;
	}
	getOutputOptions(opts) {
		this.normalizedOutputOptions ??= new NormalizedOutputOptionsImpl(opts, this.outputOptions, this.normalizedOutputPlugins);
		return this.normalizedOutputOptions;
	}
	/**
	* `null` clears the options of all modules (a full scan). Otherwise the given modules go back to
	* the options they started with, because their importers do not resolve them again.
	*
	* A partial scan also drops the resolutions saved before the last partial scan started. The
	* module that a resolution creates takes its options in the same scan, so these resolutions
	* created no module: `this.resolve` probes of Rust plugins, and imports of a module that
	* already exists. Without this, an HMR-only session would keep them until the next build ends.
	* The ones saved since then stay, so a module that this scan creates still finds its options.
	*
	* Each call also drops the `this.load` promises. A promise of an earlier scan, such as an HMR
	* update, would give the module info of that scan: the old code, or no code while this scan
	* fetches the module again.
	*/
	resetModuleOptions(ids) {
		this.loadModulePromiseMap.clear();
		this.loadModuleWithDependenciesPromiseMap.clear();
		if (!ids) {
			this.moduleOptionMap.clear();
			this.resolvedModuleOptionMap.clear();
			this.resolutionOptionsMap.clear();
			this.olderResolutionOptionsMap.clear();
			return;
		}
		this.olderResolutionOptionsMap = this.resolutionOptionsMap;
		this.resolutionOptionsMap = /* @__PURE__ */ new Map();
		for (const id of ids) {
			const key = this.moduleOptionKey(id);
			const resolved = this.resolvedModuleOptionMap.get(key);
			if (resolved) this.moduleOptionMap.set(key, { meta: { ...resolved.meta } });
			else this.moduleOptionMap.delete(key);
		}
	}
	clear() {
		this.renderedChunkMeta = null;
		this.loadModulePromiseMap.clear();
		this.loadModuleWithDependenciesPromiseMap.clear();
		this.outputCodeCache.clear();
		this.resolutionOptionsMap.clear();
		this.olderResolutionOptionsMap.clear();
	}
};
// src/binding-magic-string.ts
Object.defineProperty(import_binding.BindingMagicString.prototype, "isRolldownMagicString", {
	value: true,
	writable: false,
	configurable: false
});
function assertString(content, msg) {
	if (typeof content !== "string") throw new TypeError(msg);
}
const nativeAppend = import_binding.BindingMagicString.prototype.append;
const nativePrepend = import_binding.BindingMagicString.prototype.prepend;
const nativeAppendLeft = import_binding.BindingMagicString.prototype.appendLeft;
const nativeAppendRight = import_binding.BindingMagicString.prototype.appendRight;
const nativePrependLeft = import_binding.BindingMagicString.prototype.prependLeft;
const nativePrependRight = import_binding.BindingMagicString.prototype.prependRight;
const nativeOverwrite = import_binding.BindingMagicString.prototype.overwrite;
const nativeUpdate = import_binding.BindingMagicString.prototype.update;
import_binding.BindingMagicString.prototype.append = function(content) {
	assertString(content, "outro content must be a string");
	return nativeAppend.call(this, content);
};
import_binding.BindingMagicString.prototype.prepend = function(content) {
	assertString(content, "outro content must be a string");
	return nativePrepend.call(this, content);
};
import_binding.BindingMagicString.prototype.appendLeft = function(index, content) {
	assertString(content, "inserted content must be a string");
	return nativeAppendLeft.call(this, index, content);
};
import_binding.BindingMagicString.prototype.appendRight = function(index, content) {
	assertString(content, "inserted content must be a string");
	return nativeAppendRight.call(this, index, content);
};
import_binding.BindingMagicString.prototype.prependLeft = function(index, content) {
	assertString(content, "inserted content must be a string");
	return nativePrependLeft.call(this, index, content);
};
import_binding.BindingMagicString.prototype.prependRight = function(index, content) {
	assertString(content, "inserted content must be a string");
	return nativePrependRight.call(this, index, content);
};
import_binding.BindingMagicString.prototype.overwrite = function(start, end, content, options) {
	assertString(content, "replacement content must be a string");
	return nativeOverwrite.call(this, start, end, content, options);
};
import_binding.BindingMagicString.prototype.update = function(start, end, content, options) {
	assertString(content, "replacement content must be a string");
	return nativeUpdate.call(this, start, end, content, options);
};
const nativeReplace = import_binding.BindingMagicString.prototype.replace;
const nativeReplaceAll = import_binding.BindingMagicString.prototype.replaceAll;
function writeWithZeroOffset(s, write) {
	const offset = s.offset;
	s.offset = 0;
	try {
		write();
	} finally {
		s.offset = offset;
	}
}
function getRegexReplacement(match, original, replacement) {
	return match.groups === void 0 ? replacement(match[0], ...match.slice(1), match.index ?? 0, original) : replacement(match[0], ...match.slice(1), match.index ?? 0, original, match.groups);
}
function replaceRegexWithFunction(s, searchValue, replacement) {
	const original = s.original;
	const replaceMatch = (match) => {
		const index = match.index;
		if (index === void 0) return;
		const content = getRegexReplacement(match, original, replacement);
		if (content === match[0]) return;
		if (match[0].length === 0) writeWithZeroOffset(s, () => nativeAppendRight.call(s, index, content));
		else writeWithZeroOffset(s, () => nativeOverwrite.call(s, index, index + match[0].length, content));
	};
	if (searchValue.global) {
		searchValue.lastIndex = 0;
		for (const match of original.matchAll(searchValue)) replaceMatch(match);
	} else {
		const match = original.match(searchValue);
		if (match) replaceMatch(match);
	}
}
function replaceStringWithFunction(s, searchValue, replacement, replaceAll) {
	const original = s.original;
	if (searchValue === "") {
		const last = replaceAll ? original.length : 0;
		for (let index = 0; index <= last; index++) {
			const content = replacement("", index, original);
			if (content !== "") writeWithZeroOffset(s, () => nativeAppendRight.call(s, index, content));
		}
		return;
	}
	for (let index = original.indexOf(searchValue); index !== -1; index = original.indexOf(searchValue, index + searchValue.length)) {
		const content = replacement(searchValue, index, original);
		if (content !== searchValue) writeWithZeroOffset(s, () => nativeOverwrite.call(s, index, index + searchValue.length, content));
		if (!replaceAll) return;
	}
}
import_binding.BindingMagicString.prototype.replace = function(searchValue, replacement) {
	if (typeof replacement === "function") {
		if (typeof searchValue === "string") replaceStringWithFunction(this, searchValue, replacement, false);
		else replaceRegexWithFunction(this, searchValue, replacement);
		return this;
	}
	if (typeof searchValue === "string") return nativeReplace.call(this, searchValue, replacement);
	if (searchValue.global) searchValue.lastIndex = 0;
	const lastMatchEnd = this.replaceRegex(searchValue, replacement);
	if (searchValue.global) searchValue.lastIndex = 0;
	else if (searchValue.sticky) searchValue.lastIndex = lastMatchEnd === -1 ? 0 : lastMatchEnd;
	return this;
};
import_binding.BindingMagicString.prototype.replaceAll = function(searchValue, replacement) {
	if (typeof replacement === "function") {
		if (typeof searchValue === "string") {
			replaceStringWithFunction(this, searchValue, replacement, true);
			return this;
		}
		if (!searchValue.global) throw new TypeError("MagicString.prototype.replaceAll called with a non-global RegExp argument");
		replaceRegexWithFunction(this, searchValue, replacement);
		return this;
	}
	if (typeof searchValue === "string") return nativeReplaceAll.call(this, searchValue, replacement);
	if (!searchValue.global) throw new TypeError("MagicString.prototype.replaceAll called with a non-global RegExp argument");
	searchValue.lastIndex = 0;
	this.replaceRegex(searchValue, replacement);
	searchValue.lastIndex = 0;
	return this;
};
/**
* A native MagicString implementation powered by Rust.
*
* @experimental
*/
const RolldownMagicString = import_binding.BindingMagicString;
// src/utils/transform-sourcemap.ts
/**
* Copies the fields that Rolldown reads from a hook's sourcemap object into a new plain
* object. The glue then writes `sources` on the copy, so it does not change the plugin's
* object. A spread does not work for the map object from the native MagicString's
* `generateMap()`: its fields are getters on the prototype, and a write to them throws.
*/
function copySourcemapObject(map) {
	return {
		file: map.file,
		mappings: map.mappings,
		names: map.names,
		sources: map.sources,
		sourcesContent: map.sourcesContent,
		sourceRoot: map.sourceRoot,
		version: map.version,
		ignoreList: map.ignoreList,
		x_google_ignoreList: map.x_google_ignoreList,
		debugId: map.debugId
	};
}
/**
* Parses a `transform` hook sourcemap for the binding, without changing the plugin's object.
*
* The Rust side names the module's own source and fills its content, see
* `crates/rolldown_plugin/src/utils/normalize_transform_sourcemap.rs`. A map without `sources`
* gets one unnamed source here, so that mappings that refer to source 0 decode in the binding.
*/
function prepareTransformHookSourcemap(rawMap) {
	if (!rawMap) return;
	const map = typeof rawMap === "object" ? rawMap : JSON.parse(rawMap);
	return map.sources?.length ? map : {
		...copySourcemapObject(map),
		sources: [null]
	};
}
// ../../node_modules/.pnpm/remeda@2.62.4/node_modules/remeda/dist/partition.js
function partition(dataOrPredicate, predicate) {
	return typeof dataOrPredicate === "function" ? dataLast(dataOrPredicate) : partitionImplementation(dataOrPredicate, predicate);
}
const dataLast = (predicate) => (data) => partitionImplementation(data, predicate);
const partitionImplementation = (data, predicate) => {
	const ret = [[], []];
	data.forEach((item, index) => {
		if (predicate(item, index, data)) ret[0].push(item);
		else ret[1].push(item);
	});
	return ret;
};
// src/plugin/bindingify-hook-filter.ts
function generalHookFilterMatcherToFilterExprs(matcher, stringKind) {
	if (typeof matcher === "string" || matcher instanceof RegExp) return [filter.include(generateAtomMatcher(stringKind, matcher))];
	if (Array.isArray(matcher)) return matcher.map((m) => filter.include(generateAtomMatcher(stringKind, m)));
	let ret = [];
	if (matcher.exclude) ret.push(...arraify(matcher.exclude).map((m) => filter.exclude(generateAtomMatcher(stringKind, m))));
	if (matcher.include) ret.push(...arraify(matcher.include).map((m) => filter.include(generateAtomMatcher(stringKind, m))));
	return ret;
}
function generateAtomMatcher(kind, matcher) {
	return kind === "code" ? filter.code(matcher) : filter.id(matcher);
}
function transformFilterMatcherToFilterExprs(filterOption) {
	if (!filterOption) return;
	if (Array.isArray(filterOption)) return filterOption;
	const { id, code, moduleType } = filterOption;
	let ret = [];
	let idIncludes = [];
	let idExcludes = [];
	let codeIncludes = [];
	let codeExcludes = [];
	if (id) [idIncludes, idExcludes] = partition(generalHookFilterMatcherToFilterExprs(id, "id") ?? [], (m) => m.kind === "include");
	if (code) [codeIncludes, codeExcludes] = partition(generalHookFilterMatcherToFilterExprs(code, "code") ?? [], (m) => m.kind === "include");
	ret.push(...idExcludes);
	ret.push(...codeExcludes);
	let andExprList = [];
	if (moduleType) {
		let moduleTypes = Array.isArray(moduleType) ? moduleType : moduleType.include ?? [];
		andExprList.push(filter.or(...moduleTypes.map((m) => filter.moduleType(m))));
	}
	if (idIncludes.length) andExprList.push(filter.or(...idIncludes.map((item) => item.expr)));
	if (codeIncludes.length) andExprList.push(filter.or(...codeIncludes.map((item) => item.expr)));
	if (andExprList.length) ret.push(filter.include(filter.and(...andExprList)));
	return ret;
}
function bindingifyGeneralHookFilter(stringKind, pattern) {
	let filterExprs = generalHookFilterMatcherToFilterExprs(pattern, stringKind);
	let ret = [];
	if (filterExprs) ret = filterExprs.map(bindingifyFilterExpr);
	return ret.length > 0 ? { value: ret } : void 0;
}
function bindingifyFilterExpr(expr) {
	let list = [];
	bindingifyFilterExprImpl(expr, list);
	return list;
}
function containsImporterId(expr) {
	switch (expr.kind) {
		case "and":
		case "or": return expr.args.some(containsImporterId);
		case "not":
		case "include":
		case "exclude": return containsImporterId(expr.expr);
		case "importerId": return true;
		default: return false;
	}
}
function assertNoImporterId(filterExprs, hookName) {
	if (filterExprs?.some(containsImporterId)) throw new Error(`The \`importerId\` filter can only be used with the \`resolveId\` hook, but it was used with the \`${hookName}\` hook.`);
}
function containsStringId(expr) {
	switch (expr.kind) {
		case "and":
		case "or": return expr.args.some(containsStringId);
		case "not":
		case "include":
		case "exclude": return containsStringId(expr.expr);
		case "id": return typeof expr.pattern === "string";
		default: return false;
	}
}
function assertNoStringId(filterExprs, hookName) {
	if (filterExprs?.some(containsStringId)) throw new Error(`A string \`id\` filter is not supported for the \`${hookName}\` hook, because its \`id\` is the import specifier rather than a resolved path. Use a RegExp instead.`);
}
function bindingifyFilterExprImpl(expr, list) {
	switch (expr.kind) {
		case "and": {
			let args = expr.args;
			for (let i = args.length - 1; i >= 0; i--) bindingifyFilterExprImpl(args[i], list);
			list.push({
				kind: "And",
				payload: args.length
			});
			break;
		}
		case "or": {
			let args = expr.args;
			for (let i = args.length - 1; i >= 0; i--) bindingifyFilterExprImpl(args[i], list);
			list.push({
				kind: "Or",
				payload: args.length
			});
			break;
		}
		case "not":
			bindingifyFilterExprImpl(expr.expr, list);
			list.push({ kind: "Not" });
			break;
		case "id":
			list.push({
				kind: "Id",
				payload: expr.pattern
			});
			if (expr.params.cleanUrl) list.push({ kind: "CleanUrl" });
			break;
		case "importerId":
			list.push({
				kind: "ImporterId",
				payload: expr.pattern
			});
			if (expr.params.cleanUrl) list.push({ kind: "CleanUrl" });
			break;
		case "moduleType":
			list.push({
				kind: "ModuleType",
				payload: expr.pattern
			});
			break;
		case "code":
			list.push({
				kind: "Code",
				payload: expr.pattern
			});
			break;
		case "include":
			bindingifyFilterExprImpl(expr.expr, list);
			list.push({ kind: "Include" });
			break;
		case "exclude":
			bindingifyFilterExprImpl(expr.expr, list);
			list.push({ kind: "Exclude" });
			break;
		case "query":
			list.push({
				kind: "QueryKey",
				payload: expr.key
			});
			list.push({
				kind: "QueryValue",
				payload: expr.pattern
			});
			break;
		default: throw new Error(`Unknown filter expression: ${expr}`);
	}
}
function bindingifyResolveIdFilter(filterOption) {
	if (!filterOption) return;
	const filterExprs = Array.isArray(filterOption) ? filterOption : filterOption.id ? generalHookFilterMatcherToFilterExprs(filterOption.id, "id") : void 0;
	assertNoStringId(filterExprs, "resolveId");
	if (!filterExprs) return;
	const value = filterExprs.map(bindingifyFilterExpr);
	return value.length > 0 ? { value } : void 0;
}
function bindingifyLoadFilter(filterOption) {
	if (!filterOption) return;
	if (Array.isArray(filterOption)) {
		assertNoImporterId(filterOption, "load");
		return { value: filterOption.map(bindingifyFilterExpr) };
	}
	return filterOption.id ? bindingifyGeneralHookFilter("id", filterOption.id) : void 0;
}
function bindingifyTransformFilter(filterOption) {
	if (!filterOption) return;
	let filterExprs = transformFilterMatcherToFilterExprs(filterOption);
	assertNoImporterId(filterExprs, "transform");
	let ret = [];
	if (filterExprs) ret = filterExprs.map(bindingifyFilterExpr);
	return { value: ret.length > 0 ? ret : void 0 };
}
function bindingifyRenderChunkFilter(filterOption) {
	if (!filterOption) return;
	if (Array.isArray(filterOption)) {
		assertNoImporterId(filterOption, "renderChunk");
		return { value: filterOption.map(bindingifyFilterExpr) };
	}
	return filterOption.code ? bindingifyGeneralHookFilter("code", filterOption.code) : void 0;
}
// src/plugin/bindingify-plugin-hook-meta.ts
function bindingifyPluginHookMeta(options) {
	return {
		order: bindingPluginOrder(options.order),
		cache: options.cache
	};
}
function bindingPluginOrder(order) {
	switch (order) {
		case "post": return import_binding.BindingPluginOrder.Post;
		case "pre": return import_binding.BindingPluginOrder.Pre;
		case null:
		case void 0: return;
		default: throw new Error(`Unknown plugin order: ${order}`);
	}
}
function bindingifyHook(hook, build) {
	if (!hook) return {};
	const normalized = normalizeHook(hook);
	return {
		...build(normalized),
		meta: bindingifyPluginHookMeta(normalized.meta)
	};
}
// src/plugin/fs.ts
const fsModule = {
	appendFile: fsp.appendFile,
	copyFile: fsp.copyFile,
	mkdir: fsp.mkdir,
	mkdtemp: fsp.mkdtemp,
	readdir: fsp.readdir,
	readFile: fsp.readFile,
	realpath: fsp.realpath,
	rename: fsp.rename,
	rmdir: fsp.rmdir,
	stat: fsp.stat,
	lstat: fsp.lstat,
	unlink: fsp.unlink,
	writeFile: fsp.writeFile
};
// src/plugin/plugin-context.ts
var PluginContextImpl = class extends MinimalPluginContextImpl {
	context;
	currentLoadingModule;
	fs = fsModule;
	getModuleInfo;
	onLog;
	outputOptions;
	data;
	constructor(args, context, currentLoadingModule) {
		let onLog = args.onLog;
		let shared = args.contextSharedParts;
		if (args.pluginContextData.persistentCache) {
			onLog = recordLogs(onLog, context);
			shared = createPluginContextSharedParts(onLog, args.logLevel, args.plugin.name, args.watchMode);
		}
		super(args.plugin.name, shared);
		this.context = context;
		this.currentLoadingModule = currentLoadingModule;
		this.outputOptions = args.outputOptions;
		this.data = args.pluginContextData;
		this.onLog = onLog;
		this.getModuleInfo = (id) => this.data.getModuleInfo(id, this.nativeContext, (moduleId) => this.data.warnWriteAfterBuildEnd(moduleId, this.pluginName));
	}
	/** @internal The native context of this hook call. */
	get nativeContext() {
		return this.context;
	}
	async load(options) {
		this.data.markNotCacheable(this.nativeContext, () => `plugin \`${this.pluginName}\` called \`this.load\``);
		const { rawId, attributes, phase } = normalizeUniqueModuleId(options.id);
		const id = this.data.toModuleId(rawId, attributes, phase);
		if (id === this.currentLoadingModule) this.onLog(LOG_LEVEL_WARN, logCycleLoading(this.pluginName, this.currentLoadingModule));
		const resolveDependencies = options.resolveDependencies === true;
		const moduleInfo = this.data.getModuleInfo(id, this.nativeContext, (moduleId) => this.data.warnWriteAfterBuildEnd(moduleId, this.pluginName));
		if (moduleInfo !== null && moduleInfo.code !== null && !resolveDependencies) return moduleInfo;
		const loadPromiseMap = resolveDependencies ? this.data.loadModuleWithDependenciesPromiseMap : this.data.loadModulePromiseMap;
		let loadPromise = loadPromiseMap.get(id);
		if (!loadPromise) {
			const moduleOptionsReceipt = this.data.saveResolutionOptions({ meta: options.meta || {} });
			loadPromise = this.nativeContext.load(rawId, attributes, options.moduleSideEffects ?? void 0, resolveDependencies, {
				packageJsonPath: options.packageJsonPath ?? void 0,
				moduleOptionsReceipt,
				sourcePhase: phase === "source"
			}).catch(() => {
				loadPromiseMap.delete(id);
			});
			loadPromiseMap.set(id, loadPromise);
		}
		await loadPromise;
		return this.data.getModuleInfo(id, this.nativeContext, (moduleId) => this.data.warnWriteAfterBuildEnd(moduleId, this.pluginName));
	}
	async resolve(source, importer, options) {
		if (typeof importer === "object" && importer !== null) importer = stringifyModuleId(importer.rawId, importer.attributes, importer.phase);
		let receipt = void 0;
		if (options != null) receipt = this.data.saveResolveOptions(options);
		const vitePluginCustom = Object.entries(options?.custom ?? {}).reduce((acc, [key, value]) => {
			if (key.startsWith("vite:")) (acc ??= {})[key] = value;
			return acc;
		}, void 0);
		let res;
		try {
			res = await this.nativeContext.resolve(source, importer, {
				importKind: options?.kind,
				custom: receipt,
				isEntry: options?.isEntry,
				skipSelf: options?.skipSelf,
				vitePluginCustom,
				attributes: options?.attributes
			});
		} finally {
			if (receipt != null) this.data.removeSavedResolveOptions(receipt);
		}
		if (res == null) return null;
		const { moduleOptionsReceipt, ...resolved } = res;
		const own = this.data.takeResolutionOptions(moduleOptionsReceipt);
		return {
			...resolved,
			external: res.external === "relative" ? unreachable(`The PluginContext resolve result external couldn't be 'relative'`) : res.external,
			meta: own?.meta ?? {},
			moduleSideEffects: res.moduleSideEffects ?? null,
			packageJsonPath: res.packageJsonPath
		};
	}
	emitFile = (file) => {
		if (file.type === "prebuilt-chunk") {
			if (typeof file.code !== "string") return error(logFailedValidation(`Emitted prebuilt chunks need to have a valid string code, received "${file.code}".`));
			if (typeof file.fileName !== "string" || isPathFragment(file.fileName)) return error(logFailedValidation(`The "fileName" property of emitted prebuilt chunks must be strings that are neither absolute nor relative paths, received "${file.fileName}".`));
			return this.nativeContext.emitPrebuiltChunk({
				fileName: file.fileName,
				immutable: file.immutable,
				name: file.name,
				code: file.code,
				exports: file.exports,
				map: bindingifySourcemap$1(file.map),
				sourcemapFileName: file.sourcemapFileName,
				facadeModuleId: file.facadeModuleId,
				isEntry: file.isEntry,
				isDynamicEntry: file.isDynamicEntry
			});
		}
		const validatedName = file.fileName || file.name;
		if (typeof validatedName === "string" && isPathFragment(validatedName)) return error(logFailedValidation(`The "fileName" or "name" properties of emitted chunks and assets must be strings that are neither absolute nor relative paths, received "${validatedName}".`));
		if (file.type === "chunk") return this.nativeContext.emitChunk({
			preserveEntrySignatures: bindingifyPreserveEntrySignatures(file.preserveSignature),
			...file
		});
		const fnSanitizedFileName = file.fileName || typeof this.outputOptions.sanitizeFileName !== "function" ? void 0 : this.outputOptions.sanitizeFileName(file.name || "asset");
		const filename = file.fileName ? void 0 : this.getAssetFileNames(file);
		return this.nativeContext.emitFile({
			...file,
			originalFileName: file.originalFileName || void 0,
			source: bindingAssetSource(file.source)
		}, filename, fnSanitizedFileName);
	};
	getAssetFileNames(file) {
		if (typeof this.outputOptions.assetFileNames === "function") return this.outputOptions.assetFileNames({
			type: "asset",
			name: file.name,
			names: file.name ? [file.name] : [],
			originalFileName: file.originalFileName,
			originalFileNames: file.originalFileName ? [file.originalFileName] : [],
			source: file.source
		});
	}
	getFileName(referenceId) {
		return this.nativeContext.getFileName(referenceId);
	}
	getModuleIds() {
		return this.data.getModuleIds(this.nativeContext);
	}
	addWatchFile(id) {
		this.nativeContext.addWatchFile(id);
	}
	markNotCacheable(reason) {
		this.data.markNotCacheable(this.nativeContext, () => typeof reason === "string" ? reason : `plugin \`${this.pluginName}\` called \`this.markNotCacheable\``);
	}
	parse(input, options) {
		return parseAst(input, options);
	}
};
/**
* Also gives each log to the persistent cache, which sends it to `onLog` again when it reuses
* the result of this hook call.
*/
function recordLogs(onLog, context) {
	return (level, log) => {
		if (isSavableAsJson(log)) context.recordLog(bindingifyLogLevel(level), JSON.stringify(log));
		else context.markNotCacheable(`a log of a plugin changes when it is saved as JSON`);
		onLog(level, log);
	};
}
function createPluginContext(args, ctx) {
	return new PluginContextImpl(args, ctx);
}
// src/plugin/load-plugin-context.ts
var LoadPluginContextImpl = class extends PluginContextImpl {
	inner;
	constructor(args, inner, moduleId) {
		super(args, args.pluginContextData.persistentCache ? inner.inner() : void 0, moduleId);
		this.inner = inner;
	}
	/** Created when a method first needs it, as most hook calls never do. */
	get nativeContext() {
		return this.context ??= this.inner.inner();
	}
	addWatchFile(id) {
		this.inner.addWatchFile(id);
	}
};
// src/plugin/transform-plugin-context.ts
var TransformPluginContextImpl = class extends PluginContextImpl {
	inner;
	moduleId;
	moduleSource;
	constructor(args, inner, moduleId, moduleSource) {
		super(args, args.pluginContextData.persistentCache ? inner.inner() : void 0, moduleId);
		this.inner = inner;
		this.moduleId = moduleId;
		this.moduleSource = moduleSource;
		this.debug = withModule(this.debug, moduleSource, moduleId);
		this.warn = withModule(this.warn, moduleSource, moduleId);
		this.info = withModule(this.info, moduleSource, moduleId);
	}
	/** Created when a method first needs it, as most hook calls never do. */
	get nativeContext() {
		return this.context ??= this.inner.inner();
	}
	error(e, pos) {
		if (typeof e === "string") e = { message: e };
		if (pos != null) augmentCodeLocation(e, pos, this.moduleSource, this.moduleId);
		e.id = this.moduleId;
		e.hook = "transform";
		return error(logPluginError(normalizeLog(e), this.pluginName));
	}
	getCombinedSourcemap() {
		return JSON.parse(this.inner.getCombinedSourcemap());
	}
	addWatchFile(id) {
		this.inner.addWatchFile(id);
	}
	sendMagicString(s) {
		return this.inner.sendMagicString(s);
	}
};
/** A log function of a transform hook call, which adds the module and the position. */
function withModule(handler, moduleSource, moduleId) {
	return (log, pos) => {
		log = normalizeLog(log);
		if (pos != null) augmentCodeLocation(log, pos, moduleSource, moduleId);
		log.id = moduleId;
		log.hook = "transform";
		handler(log);
	};
}
// src/plugin/bindingify-build-hooks.ts
function bindingifyBuildStart(args) {
	return bindingifyHook(args.plugin.buildStart, ({ handler }) => ({ plugin: (ctx, opts) => {
		const context = createPluginContext(args, ctx);
		const load = context.load.bind(context);
		let inBuildStart = true;
		context.load = (options) => {
			if (inBuildStart) return Promise.reject(/* @__PURE__ */ new Error("`this.load` is not supported in the `buildStart` hook."));
			return load(options);
		};
		try {
			const result = discardResult(handler.call(context, args.pluginContextData.getInputOptions(opts)));
			if (isPromiseLike(result)) return Promise.resolve(result).finally(() => {
				inBuildStart = false;
			});
			inBuildStart = false;
		} catch (error) {
			inBuildStart = false;
			throw error;
		}
	} }));
}
function bindingifyBuildEnd(args) {
	return bindingifyHook(args.plugin.buildEnd, ({ handler }) => ({ plugin: (ctx, err) => {
		return discardResult(handler.call(createPluginContext(args, ctx), err ? aggregateBindingErrorsIntoJsError(err) : void 0));
	} }));
}
function bindingifyResolveId(args) {
	return bindingifyHook(args.plugin.resolveId, ({ handler, options }) => ({
		plugin: (ctx, specifier, importer, extraOptions) => {
			const contextResolveOptions = extraOptions.custom != null ? args.pluginContextData.getSavedResolveOptions(extraOptions.custom) : void 0;
			const options = extraOptions;
			options.custom = contextResolveOptions?.custom;
			options.attributes ??= {};
			options.importerRawId ??= importer ?? void 0;
			options.importerAttributes ??= {};
			if (extraOptions.importerSourcePhase) {
				delete extraOptions.importerSourcePhase;
				options.importerPhase = "source";
			} else options.importerPhase = "evaluation";
			const ret = handler.call(createPluginContext(args, ctx), specifier, importer ?? void 0, options);
			if (isPromiseLike(ret)) return Promise.resolve(ret).then((ret) => bindingifyResolveIdResult(args, ret, ctx, specifier));
			return bindingifyResolveIdResult(args, ret, ctx, specifier);
		},
		filter: bindingifyResolveIdFilter(options.filter)
	}));
}
function bindingifyResolveIdResult(args, ret, ctx, specifier) {
	if (ret == null) return;
	if (ret === false) return {
		id: specifier,
		external: true,
		normalizeExternalId: true
	};
	if (typeof ret === "string") return {
		id: ret,
		normalizeExternalId: false
	};
	return {
		id: ret.id,
		external: ret.external,
		normalizeExternalId: false,
		moduleSideEffects: ret.moduleSideEffects ?? void 0,
		packageJsonPath: ret.packageJsonPath,
		attributes: ret.attributes,
		moduleOptionsReceipt: args.pluginContextData.saveResolutionOptions({ meta: ret.meta || {} }),
		metaEntries: args.pluginContextData.metaToSave(ctx, args.plugin.name, "resolveId", ret.meta)
	};
}
function bindingifyResolveDynamicImport(args) {
	return bindingifyHook(args.plugin.resolveDynamicImport, ({ handler }) => ({ plugin: (ctx, specifier, importer, extraOptions) => {
		const attributes = extraOptions.attributes ?? {};
		const ret = handler.call(createPluginContext(args, ctx), specifier, importer ?? void 0, {
			attributes,
			importerRawId: extraOptions.importerRawId ?? importer ?? void 0,
			importerAttributes: extraOptions.importerAttributes ?? {},
			importerPhase: extraOptions.importerSourcePhase ? "source" : "evaluation"
		});
		if (isPromiseLike(ret)) return Promise.resolve(ret).then((ret) => bindingifyResolveDynamicImportResult(args, ret, ctx, specifier));
		return bindingifyResolveDynamicImportResult(args, ret, ctx, specifier);
	} }));
}
function bindingifyResolveDynamicImportResult(args, ret, ctx, specifier) {
	if (ret == null) return;
	if (ret === false) return {
		id: specifier,
		external: true
	};
	if (typeof ret === "string") return { id: ret };
	const result = {
		id: ret.id,
		external: ret.external,
		packageJsonPath: ret.packageJsonPath,
		attributes: ret.attributes,
		moduleOptionsReceipt: args.pluginContextData.saveResolutionOptions({ meta: ret.meta || {} }),
		metaEntries: args.pluginContextData.metaToSave(ctx, args.plugin.name, "resolveDynamicImport", ret.meta)
	};
	if (ret.moduleSideEffects !== null) result.moduleSideEffects = ret.moduleSideEffects;
	return result;
}
/**
* The `meta` argument of the `transform` hook. `magicString` and `ast` are own, non-enumerable
* getters that close over this call, so a copy made from the property descriptors of `meta`, as
* Vite makes, still has them. A literal with the binding's keys, in the same order as a spread
* copy, keeps a fixed object shape. `satisfies` makes a key added to the binding a type error.
* `phase` takes the place of the binding's `sourcePhase`.
*/
function createTransformHookMeta(bindingMeta, id, code) {
	const meta = {
		moduleType: bindingMeta.moduleType,
		rawId: bindingMeta.rawId ?? id,
		attributes: bindingMeta.attributes ?? {},
		phase: bindingMeta.sourcePhase ? "source" : "evaluation"
	};
	let magicString;
	let ast;
	Object.defineProperty(meta, "magicString", { get: () => magicString ??= new RolldownMagicString(code) });
	Object.defineProperty(meta, "ast", { get: () => ast ??= parseTransformAst(code, meta.moduleType) });
	return meta;
}
function parseTransformAst(code, moduleType) {
	let lang = "js";
	switch (moduleType) {
		case "js":
		case "jsx":
		case "ts":
		case "tsx": lang = moduleType;
	}
	return parseAst(code, {
		astType: moduleType.includes("ts") ? "ts" : "js",
		lang
	});
}
function bindingifyTransform(args) {
	return bindingifyHook(args.plugin.transform, ({ handler, options }) => ({
		plugin: (ctx, code, id, bindingMeta) => {
			const meta = createTransformHookMeta(bindingMeta, id, code);
			const transformCtx = new TransformPluginContextImpl(args, ctx, id, code);
			const ret = handler.call(transformCtx, code, id, meta);
			if (isPromiseLike(ret)) return Promise.resolve(ret).then((ret) => bindingifyTransformResult(args, ret, ctx, transformCtx, id));
			return bindingifyTransformResult(args, ret, ctx, transformCtx, id);
		},
		filter: bindingifyTransformFilter(options.filter)
	}));
}
function bindingifyTransformResult(args, ret, ctx, pluginContext, id) {
	if (ret == null) return;
	if (typeof ret === "string") return { code: ret };
	recordModuleMeta(args, pluginContext, "transform", ret.meta);
	args.pluginContextData.updateModuleMeta(id, ret.meta ?? {});
	let normalizedCode = void 0;
	let map = ret.map;
	if (typeof ret.code === "string") normalizedCode = ret.code;
	else if (ret.code instanceof RolldownMagicString) {
		let magicString = ret.code;
		normalizedCode = magicString.toString();
		if (ret.map === void 0) map = ctx.sendMagicString(magicString) ?? void 0;
	}
	return {
		code: normalizedCode,
		map: bindingifySourcemap$1(prepareTransformHookSourcemap(map)) ?? (ret.map === null ? null : void 0),
		moduleSideEffects: ret.moduleSideEffects ?? void 0,
		declaredModuleSize: ret.declaredModuleSize,
		moduleType: ret.moduleType
	};
}
function bindingifyLoad(args) {
	return bindingifyHook(args.plugin.load, ({ handler, options }) => ({
		plugin: (ctx, id, bindingExtraOptions) => {
			const extraOptions = bindingExtraOptions ? {
				rawId: bindingExtraOptions.rawId,
				attributes: bindingExtraOptions.attributes,
				phase: bindingExtraOptions.sourcePhase ? "source" : "evaluation"
			} : {
				rawId: id,
				attributes: {},
				phase: "evaluation"
			};
			const loadCtx = new LoadPluginContextImpl(args, ctx, id);
			const ret = handler.call(loadCtx, id, extraOptions);
			if (isPromiseLike(ret)) return Promise.resolve(ret).then((ret) => bindingifyLoadResult(args, ret, loadCtx, id, extraOptions.rawId));
			return bindingifyLoadResult(args, ret, loadCtx, id, extraOptions.rawId);
		},
		filter: bindingifyLoadFilter(options.filter)
	}));
}
function bindingifyLoadResult(args, ret, pluginContext, id, rawId) {
	if (ret == null) return;
	if (typeof ret === "string") return { code: ret };
	recordModuleMeta(args, pluginContext, "load", ret.meta);
	args.pluginContextData.updateModuleMeta(id, ret.meta || {});
	let map = preProcessSourceMap(ret, rawId);
	return {
		code: ret.code,
		map: bindingifySourcemap$1(map),
		moduleType: ret.moduleType,
		moduleSideEffects: ret.moduleSideEffects ?? void 0,
		declaredModuleSize: ret.declaredModuleSize
	};
}
/**
* `meta` lives only on the JavaScript side, so the persistent cache saves it with the result of
* the module.
*/
function recordModuleMeta(args, pluginContext, hookName, meta) {
	if (!args.pluginContextData.persistentCache || meta == null) return;
	const context = pluginContext.nativeContext;
	const entries = args.pluginContextData.metaToSave(context, args.plugin.name, hookName, meta);
	if (entries) context.recordModuleMeta(entries);
}
function preProcessSourceMap(ret, id) {
	if (!ret.map) return;
	let map = typeof ret.map === "object" ? copySourcemapObject(ret.map) : JSON.parse(ret.map);
	if (map.sources?.length && map.sources[0] !== "") {
		const directory = path.dirname(id) || ".";
		const sourceRoot = map.sourceRoot || ".";
		map.sources = map.sources.map((source) => source == null ? null : path.resolve(directory, sourceRoot, source));
	}
	return map;
}
function bindingifyModuleParsed(args) {
	return bindingifyHook(args.plugin.moduleParsed, ({ handler }) => ({ plugin: (ctx, moduleInfo) => {
		const pluginContext = createPluginContext(args, ctx);
		return discardResult(handler.call(pluginContext, transformModuleInfo(moduleInfo, args.pluginContextData.getModuleOption(moduleInfo.id), ctx, args.pluginContextData.moduleSideEffectsOption, (moduleId) => args.pluginContextData.warnWriteAfterBuildEnd(moduleId, pluginContext.pluginName))));
	} }));
}
// src/plugin/bindingify-output-hooks.ts
function bindingifyRenderStart(args) {
	return bindingifyHook(args.plugin.renderStart, ({ handler }) => ({ plugin: (ctx, opts) => {
		return discardResult(handler.call(createPluginContext(args, ctx), args.pluginContextData.getOutputOptions(opts), args.pluginContextData.getInputOptions(opts)));
	} }));
}
function generateSourcemap(magicString, outputOptions) {
	if (!outputOptions.sourcemap) return;
	const generatedMap = magicString.generateMap({ hires: magicString.hires ?? "boundary" });
	return bindingifySourcemap$1({
		file: generatedMap.file,
		mappings: generatedMap.mappings,
		names: generatedMap.names,
		sources: generatedMap.sources,
		sourcesContent: generatedMap.sourcesContent.map((s) => s ?? null)
	});
}
function bindingifyRenderChunk(args) {
	return bindingifyHook(args.plugin.renderChunk, ({ handler, options }) => ({
		plugin: (ctx, code, chunk, opts, meta) => {
			if (args.pluginContextData.getRenderChunkMeta() == null) args.pluginContextData.setRenderChunkMeta({ chunks: Object.fromEntries(Object.entries(meta.chunks).map(([key, value]) => [key, transformRenderedChunk(value)])) });
			const renderChunkMeta = { chunks: args.pluginContextData.getRenderChunkMeta().chunks };
			let magicStringInstance;
			Object.defineProperty(renderChunkMeta, "magicString", {
				get() {
					if (magicStringInstance) return magicStringInstance;
					magicStringInstance = new RolldownMagicString(code);
					return magicStringInstance;
				},
				configurable: true
			});
			const outputOptions = args.pluginContextData.getOutputOptions(opts);
			const ret = handler.call(createPluginContext(args, ctx), code, transformRenderedChunk(chunk), outputOptions, renderChunkMeta);
			if (isPromiseLike(ret)) return Promise.resolve(ret).then((ret) => bindingifyRenderChunkResult(ret, outputOptions));
			return bindingifyRenderChunkResult(ret, outputOptions);
		},
		filter: bindingifyRenderChunkFilter(options.filter)
	}));
}
function bindingifyRenderChunkResult(ret, outputOptions) {
	if (ret == null) return;
	if (ret instanceof RolldownMagicString) return {
		code: ret.toString(),
		map: generateSourcemap(ret, outputOptions)
	};
	if (typeof ret === "string") return { code: ret };
	if (ret.code instanceof RolldownMagicString) {
		const magicString = ret.code;
		const normalizedCode = magicString.toString();
		if (ret.map === null) return {
			code: normalizedCode,
			map: null
		};
		if (ret.map === void 0) return {
			code: normalizedCode,
			map: generateSourcemap(magicString, outputOptions)
		};
		return {
			code: normalizedCode,
			map: bindingifySourcemap$1(ret.map)
		};
	}
	if (ret.map === null) return {
		code: ret.code,
		map: null
	};
	return {
		code: ret.code,
		map: bindingifySourcemap$1(ret.map)
	};
}
function bindingifyAugmentChunkHash(args) {
	return bindingifyHook(args.plugin.augmentChunkHash, ({ handler }) => ({ plugin: (ctx, chunk) => {
		return handler.call(createPluginContext(args, ctx), transformRenderedChunk(chunk));
	} }));
}
function bindingifyResolveFileUrl(args) {
	return bindingifyHook(args.plugin.resolveFileUrl, ({ handler }) => ({ plugin: (ctx, resolveFileUrlArgs) => {
		return handler.call(createPluginContext(args, ctx), resolveFileUrlArgs);
	} }));
}
function bindingifyRenderError(args) {
	return bindingifyHook(args.plugin.renderError, ({ handler }) => ({ plugin: (ctx, err) => {
		return discardResult(handler.call(createPluginContext(args, ctx), aggregateBindingErrorsIntoJsError(err)));
	} }));
}
function createOutputBundle(args, ctx, bundle) {
	const changed = {
		updated: /* @__PURE__ */ new Map(),
		deleted: /* @__PURE__ */ new Set()
	};
	const context = createPluginContext(args, ctx);
	return {
		changed,
		context,
		output: transformToOutputBundle(context, unwrapBindingResult(bundle), changed, args.pluginContextData.outputCodeCache)
	};
}
function bindingifyGenerateBundle(args) {
	return bindingifyHook(args.plugin.generateBundle, ({ handler }) => ({ plugin: (ctx, bundle, isWrite, opts) => {
		const { changed, context, output } = createOutputBundle(args, ctx, bundle);
		const result = handler.call(context, args.pluginContextData.getOutputOptions(opts), output, isWrite);
		if (isPromiseLike(result)) return Promise.resolve(result).then(() => collectChangedBundle(changed, output));
		return collectChangedBundle(changed, output);
	} }));
}
function bindingifyWriteBundle(args) {
	return bindingifyHook(args.plugin.writeBundle, ({ handler }) => ({ plugin: (ctx, bundle, opts) => {
		const { changed, context, output } = createOutputBundle(args, ctx, bundle);
		const result = handler.call(context, args.pluginContextData.getOutputOptions(opts), output);
		if (isPromiseLike(result)) return Promise.resolve(result).then(() => collectChangedBundle(changed, output));
		return collectChangedBundle(changed, output);
	} }));
}
function bindingifyCloseBundle(args) {
	return bindingifyHook(args.plugin.closeBundle, ({ handler }) => ({ plugin: (ctx, err) => {
		return discardResult(handler.call(createPluginContext(args, ctx), err ? aggregateBindingErrorsIntoJsError(err) : void 0));
	} }));
}
function bindingifyAddonHook(args, name) {
	return bindingifyHook(args.plugin[name], ({ handler }) => ({ plugin: (ctx, chunk) => {
		if (typeof handler === "string") return handler;
		return handler.call(createPluginContext(args, ctx), transformRenderedChunk(chunk));
	} }));
}
// src/plugin/bindingify-watch-hooks.ts
function bindingifyHotUpdate(args) {
	return bindingifyHook(args.plugin.hotUpdate, ({ handler }) => ({ plugin: (ctx, hookArgs) => {
		const result = handler.call(createPluginContext(args, ctx), {
			type: hookArgs.kind,
			file: hookArgs.file,
			modules: hookArgs.modules
		});
		if (isPromiseLike(result)) return Promise.resolve(result).then((result) => result ?? void 0);
		return result ?? void 0;
	} }));
}
function bindingifyWatchChange(args) {
	return bindingifyHook(args.plugin.watchChange, ({ handler }) => ({ plugin: (ctx, id, event) => {
		return discardResult(handler.call(createPluginContext(args, ctx), id, { event }));
	} }));
}
function bindingifyCloseWatcher(args) {
	return bindingifyHook(args.plugin.closeWatcher, ({ handler }) => ({ plugin: (ctx) => {
		return discardResult(handler.call(createPluginContext(args, ctx)));
	} }));
}
// src/plugin/generated/hook-usage.ts
var HookUsage = class {
	bitflag = BigInt(0);
	constructor() {}
	union(kind) {
		this.bitflag |= BigInt(kind);
	}
	inner() {
		return Number(this.bitflag);
	}
};
function extractHookUsage(plugin) {
	let hookUsage = new HookUsage();
	if (plugin.buildStart) hookUsage.union(1);
	if (plugin.resolveId) hookUsage.union(2);
	if (plugin.resolveDynamicImport) hookUsage.union(4);
	if (plugin.load) hookUsage.union(8);
	if (plugin.transform) hookUsage.union(16);
	if (plugin.moduleParsed) hookUsage.union(32);
	if (plugin.buildEnd) hookUsage.union(64);
	if (plugin.renderStart) hookUsage.union(128);
	if (plugin.renderError) hookUsage.union(256);
	if (plugin.renderChunk) hookUsage.union(512);
	if (plugin.augmentChunkHash) hookUsage.union(1024);
	if (plugin.generateBundle) hookUsage.union(2048);
	if (plugin.writeBundle) hookUsage.union(4096);
	if (plugin.closeBundle) hookUsage.union(8192);
	if (plugin.watchChange) hookUsage.union(16384);
	if (plugin.closeWatcher) hookUsage.union(32768);
	if (plugin.banner) hookUsage.union(65536);
	if (plugin.footer) hookUsage.union(131072);
	if (plugin.intro) hookUsage.union(262144);
	if (plugin.outro) hookUsage.union(524288);
	if (plugin.resolveFileUrl) hookUsage.union(1048576);
	if (plugin.hotUpdate) hookUsage.union(2097152);
	return hookUsage;
}
// src/utils/plugin-timings.ts
/**
* Measure what plugin hooks cost, from inside the JavaScript callback.
*
* Internal to Rolldown. Nothing here is on a public entry point, and the measurement is not
* offered as an API — the only consumer is the core, which pulls it while the build closes.
*
* The bundler core can only bracket *dispatch* and *completion*. For a hook it invokes
* concurrently those two points are separated mostly by the queue the call waited in on
* JavaScript's single thread, and the queue is deepest behind whichever callback is doing
* the most work — so the hook blocking the thread dilutes its own credit while cheap hooks
* collect credit for waiting. Ranking from those numbers reliably puts the *cheapest* hook
* first.
*
* The missing quantity is when the callback began running, and that is known here. Starting
* the clock inside the callback removes the dispatch queue by construction.
*
* ## `maxInFlight` decides whether a total means anything
*
* Entry-to-exit spans may be summed only if they never overlap. A synchronous callback
* cannot overlap: it holds the thread until it returns. An `async` one can — it may suspend
* at an `await` and let another call of the same hook begin, and then both spans cover the
* same wall clock and the sum counts it twice.
*
* Overlap also changes what the span is measuring. A hook that awaits the bundler (say
* `this.resolve`) spends most of its span waiting for Rust, so the number describes the
* bundler rather than the plugin. Observed on a real build: one `resolveId` accumulated
* ~47,000s of span inside a 44s module-loading window.
*
* So overlap is measured rather than assumed, per hook: `overlapMs` is the wall time
* double counted in `ms` because two or more calls were in flight together. A hook is
* reported with a number when that is a negligible share of its span, and named without one
* when it is not.
*
* The test is deliberately a tolerance rather than "did this ever happen". A peak in-flight
* count of 2 can mean one incidental overlap in twenty thousand calls, and discarding a
* twelve-second measurement over that both throws away good data and makes the report
* depend on scheduling luck — the same hook would appear in one run and vanish in the next.
*
* This keeps the rule the core followed — never present a number that cannot be defended —
* while narrowing "cannot measure" from a property of the *call site* to a property of the
* *callback*, which is where it actually lives. A hook dispatched concurrently but whose
* body barely overlaps is measured to within the tolerance.
*
* A measured row is still wall time for that callback rather than CPU: a hook that awaits
* I/O without overlapping another call of itself is charged for the wait. Excluding the
* dispatch queue is what this buys; it does not distinguish running from awaiting.
*/
/**
* How much of a hook's span may be double counted before its total stops being reportable,
* as a fraction of that span.
*/
const OVERLAP_TOLERANCE = .01;
/**
* One recorder per build, keyed on the object that identifies it.
*
* Counters cannot be module-global. A plugin is free to run a nested `rolldown()` build of
* its own, which finishes first; shared counters would let it flush the outer build's
* half-accumulated totals and report a window belonging to neither.
*/
const recorders = /* @__PURE__ */ new WeakMap();
/** The recorder for one build, created on first use. */
function pluginTimingsRecorderFor(key) {
	let recorder = recorders.get(key);
	if (recorder === void 0) {
		recorder = {
			costs: /* @__PURE__ */ new Map(),
			warnedMissingGroupLabels: /* @__PURE__ */ new Set(),
			busyMs: 0,
			inFlight: 0,
			busyStart: 0
		};
		recorders.set(key, recorder);
	}
	return recorder;
}
function costFor(recorder, owner, hookName) {
	let byHook = recorder.costs.get(owner.key);
	if (byHook === void 0) {
		byHook = /* @__PURE__ */ new Map();
		recorder.costs.set(owner.key, byHook);
	}
	let cost = byHook.get(hookName);
	if (cost === void 0) {
		cost = {
			owner: owner.name,
			kind: owner.kind,
			hookName,
			calls: 0,
			ms: 0,
			maxMs: 0,
			inFlight: 0,
			maxInFlight: 0,
			overlapMs: 0,
			lastChange: 0
		};
		byHook.set(hookName, cost);
	}
	return cost;
}
/**
* Fold the interval since the last in-flight change into `overlapMs`, then move the mark.
* Call immediately before every increment and decrement of `cost.inFlight`.
*/
function markInFlightChange(cost, at) {
	if (cost.inFlight > 1) cost.overlapMs += (cost.inFlight - 1) * (at - cost.lastChange);
	cost.lastChange = at;
}
/**
* Close out one call. A module-level function rather than a closure per invocation: hooks
* run hundreds of thousands of times in a large build, and the synchronous path would
* otherwise allocate one closure per call only to invoke it immediately.
*/
function settle(recorder, cost, started) {
	const ended = performance.now();
	markInFlightChange(cost, ended);
	cost.inFlight -= 1;
	const span = ended - started;
	cost.ms += span;
	if (span > cost.maxMs) cost.maxMs = span;
	recorder.inFlight -= 1;
	if (recorder.inFlight === 0) recorder.busyMs += ended - recorder.busyStart;
}
/**
* Wrap one callback so its execution time is recorded.
*
* Returns the callback untouched when there is no recorder and no `onError`, so a build that is
* not measuring pays nothing beyond one branch at setup.
*
* `onError` handles what the callback throws or rejects with, after the call is settled. Doing
* it here rather than in a second wrapper gives an asynchronous callback one promise instead of
* two. A synchronous result stays synchronous.
*/
function measureHookCost(recorder, owner, hookName, handler, onError = rethrow) {
	if (recorder === void 0) {
		if (onError === rethrow) return handler;
		return function(...args) {
			try {
				const result = handler.apply(this, args);
				if (isPromiseLike(result)) return Promise.resolve(result).catch((error) => onError(error, args));
				return result;
			} catch (error) {
				return onError(error, args);
			}
		};
	}
	const cost = costFor(recorder, owner, hookName);
	return function(...args) {
		const started = performance.now();
		markInFlightChange(cost, started);
		cost.calls += 1;
		cost.inFlight += 1;
		if (cost.inFlight > cost.maxInFlight) cost.maxInFlight = cost.inFlight;
		if (recorder.inFlight === 0) recorder.busyStart = started;
		recorder.inFlight += 1;
		let result;
		try {
			result = handler.apply(this, args);
			if (typeof result?.then === "function") return Promise.resolve(result).then((value) => {
				settle(recorder, cost, started);
				return value;
			}, (error) => {
				settle(recorder, cost, started);
				return onError(error, args);
			});
		} catch (error) {
			settle(recorder, cost, started);
			return onError(error, args);
		}
		settle(recorder, cost, started);
		return result;
	};
}
function rethrow(error) {
	throw error;
}
/**
* The shared owner for callbacks that users configure directly on the output options.
* Code-splitting groups use their group objects as owner keys. Each group then has separate
* timing rows.
*/
const OUTPUT_OPTIONS_OWNER = {
	key: Symbol("output options"),
	name: "output options",
	kind: "outputOption"
};
/** As {@link OUTPUT_OPTIONS_OWNER}, for callbacks configured on the input options. */
const INPUT_OPTIONS_OWNER = {
	key: Symbol("input options"),
	name: "input options",
	kind: "inputOption"
};
/**
* Wrap `value` when the user supplied a function, and leave every other form alone.
*
* Most option callbacks are declared as `string | RegExp | Function | ...`, so this keeps
* the one cast the wrapping needs in a single place.
*/
function measureIfFunction(recorder, owner, hookName, value) {
	if (typeof value !== "function") return value;
	return measureHookCost(recorder, owner, hookName, value);
}
/**
* What the build's callbacks have cost so far, leaving the recorder in place.
*
* Ungated on purpose: whether a build is worth reporting on is decided from the clocks Rust
* holds, so the question is not this side's to ask.
*
* Rust calls this while the build is closing, so what it gets includes `closeBundle`.
*/
function summarizePluginTimings(key) {
	const recorder = recorders.get(key);
	if (recorder === void 0) return {
		busyMs: 0,
		rows: []
	};
	const rows = [];
	for (const byHook of recorder.costs.values()) for (const cost of byHook.values()) {
		if (cost.calls === 0) continue;
		rows.push({
			owner: cost.owner,
			kind: cost.kind,
			hook: cost.hookName,
			calls: cost.calls,
			ms: cost.ms,
			maxMs: cost.maxMs,
			maxInFlight: cost.maxInFlight,
			overlapMs: cost.overlapMs,
			rankable: cost.overlapMs <= cost.ms * OVERLAP_TOLERANCE
		});
	}
	return {
		busyMs: recorder.busyMs,
		rows
	};
}
// src/plugin/bindingify-plugin.ts
function bindingifyPlugin(plugin, options, outputOptions, pluginContextData, normalizedOutputPlugins, onLog, logLevel, watchMode, timings) {
	const args = {
		plugin,
		options,
		outputOptions,
		pluginContextData,
		onLog,
		logLevel,
		watchMode,
		normalizedOutputPlugins,
		contextSharedParts: createPluginContextSharedParts(onLog, logLevel, plugin.name, watchMode)
	};
	const { plugin: buildStart, meta: buildStartMeta } = bindingifyBuildStart(args);
	const { plugin: resolveId, meta: resolveIdMeta, filter: resolveIdFilter } = bindingifyResolveId(args);
	const { plugin: resolveDynamicImport, meta: resolveDynamicImportMeta } = bindingifyResolveDynamicImport(args);
	const { plugin: buildEnd, meta: buildEndMeta } = bindingifyBuildEnd(args);
	const { plugin: transform, meta: transformMeta, filter: transformFilter } = bindingifyTransform(args);
	const { plugin: moduleParsed, meta: moduleParsedMeta } = bindingifyModuleParsed(args);
	const { plugin: load, meta: loadMeta, filter: loadFilter } = bindingifyLoad(args);
	const { plugin: renderChunk, meta: renderChunkMeta, filter: renderChunkFilter } = bindingifyRenderChunk(args);
	const { plugin: augmentChunkHash, meta: augmentChunkHashMeta } = bindingifyAugmentChunkHash(args);
	const { plugin: resolveFileUrl, meta: resolveFileUrlMeta } = bindingifyResolveFileUrl(args);
	const { plugin: renderStart, meta: renderStartMeta } = bindingifyRenderStart(args);
	const { plugin: renderError, meta: renderErrorMeta } = bindingifyRenderError(args);
	const { plugin: generateBundle, meta: generateBundleMeta } = bindingifyGenerateBundle(args);
	const { plugin: writeBundle, meta: writeBundleMeta } = bindingifyWriteBundle(args);
	const { plugin: closeBundle, meta: closeBundleMeta } = bindingifyCloseBundle(args);
	const { plugin: banner, meta: bannerMeta } = bindingifyAddonHook(args, "banner");
	const { plugin: footer, meta: footerMeta } = bindingifyAddonHook(args, "footer");
	const { plugin: intro, meta: introMeta } = bindingifyAddonHook(args, "intro");
	const { plugin: outro, meta: outroMeta } = bindingifyAddonHook(args, "outro");
	const { plugin: watchChange, meta: watchChangeMeta } = bindingifyWatchChange(args);
	const { plugin: hotUpdate, meta: hotUpdateMeta } = bindingifyHotUpdate(args);
	const { plugin: closeWatcher, meta: closeWatcherMeta } = bindingifyCloseWatcher(args);
	let hookUsage = extractHookUsage(plugin).inner();
	const result = {
		name: plugin.name,
		buildStart,
		buildStartMeta,
		resolveId,
		resolveIdMeta,
		resolveIdFilter,
		resolveDynamicImport,
		resolveDynamicImportMeta,
		buildEnd,
		buildEndMeta,
		transform,
		transformMeta,
		transformFilter,
		moduleParsed,
		moduleParsedMeta,
		load,
		loadMeta,
		loadFilter,
		renderChunk,
		renderChunkMeta,
		renderChunkFilter,
		augmentChunkHash,
		augmentChunkHashMeta,
		resolveFileUrl,
		resolveFileUrlMeta,
		renderStart,
		renderStartMeta,
		renderError,
		renderErrorMeta,
		generateBundle,
		generateBundleMeta,
		writeBundle,
		writeBundleMeta,
		closeBundle,
		closeBundleMeta,
		banner,
		bannerMeta,
		footer,
		footerMeta,
		intro,
		introMeta,
		outro,
		outroMeta,
		watchChange,
		watchChangeMeta,
		hotUpdate,
		hotUpdateMeta,
		closeWatcher,
		closeWatcherMeta,
		hookUsage
	};
	return wrapHandlers(result, {
		key: plugin,
		name: result.name,
		kind: "plugin"
	}, timings);
}
function wrapHandlers(plugin, owner, timings) {
	for (const hookName of [
		"buildStart",
		"resolveId",
		"resolveDynamicImport",
		"buildEnd",
		"transform",
		"moduleParsed",
		"load",
		"renderChunk",
		"augmentChunkHash",
		"resolveFileUrl",
		"renderStart",
		"renderError",
		"generateBundle",
		"writeBundle",
		"closeBundle",
		"banner",
		"footer",
		"intro",
		"outro",
		"watchChange",
		"hotUpdate",
		"closeWatcher"
	]) {
		const raw = plugin[hookName];
		if (raw) {
			const onError = (e, args) => error(logPluginError(e, plugin.name, {
				hook: hookName,
				id: hookName === "transform" ? args[2] : void 0
			}));
			plugin[hookName] = measureHookCost(timings, owner, hookName, raw, onError);
		}
	}
	return plugin;
}
// src/utils/normalize-transform-options.ts
/**
* Normalizes transform options by extracting `define`, `inject`, and `dropLabels` separately from OXC transform options.
*
* Prioritizes values from `transform.define`, `transform.inject`, and `transform.dropLabels` over deprecated top-level options.
*/
function normalizeTransformOptions(inputOptions) {
	const transform = inputOptions.transform;
	const define = transform?.define ? Object.entries(transform.define) : void 0;
	const inject = transform?.inject;
	const dropLabels = transform?.dropLabels;
	let oxcTransformOptions;
	if (transform) {
		const { define: _define, inject: _inject, dropLabels: _dropLabels, ...rest } = transform;
		if (Object.keys(rest).length > 0) {
			if (rest.jsx === false) rest.jsx = "disable";
			oxcTransformOptions = rest;
		}
	}
	return {
		define,
		inject,
		dropLabels,
		oxcTransformOptions
	};
}
// src/utils/default-dev-runtime.ts
function getDefaultDevRuntime(host = "localhost", port = 3e3) {
	return "// @ts-check\n\nclass Module {\n  /**\n   * @type {{ exports: any }}\n   */\n  exportsHolder = { exports: null };\n  /**\n   * @type {string}\n   */\n  id;\n  /**\n   * A CommonJS module registers its raw `module.exports`; `requestLazy` builds the `__toESM`\n   * view on top. ESM registers its namespace, used as is.\n   * @type {boolean}\n   */\n  isCommonJs = false;\n  /**\n   * The session number, when the module had one as it registered. A number never changes.\n   * @type {number | undefined}\n   */\n  num = undefined;\n\n  /**\n   * @param {string} id\n   */\n  constructor(id) {\n    this.id = id;\n  }\n\n  get exports() {\n    return this.exportsHolder.exports;\n  }\n}\n\n/**\n * Compiler-emitted module-graph delta — topology (static + dynamic edges).\n * `ids[0, localCount)` are the modules this payload carries; `ids[localCount, …)` are foreign edge targets.\n * `edges[i]` / `dynamicEdges[i]` are the static / dynamic-`import()` out-edges of `ids[i]`.\n * `bindings[i][j]` are the export names `ids[i]` imports through `edges[i][j]`. `bindings` holds\n * only some rows; a missing row, or a missing or `null` entry, means the whole namespace.\n * `dynamicEdges` also holds only some rows; a missing row means no dynamic edges.\n * `nums[i]` is the session number of `ids[i]`, foreign edge targets included. Requests name\n * modules by these numbers.\n * `epoch` tells dev engines apart. Only full-build rows carry it. A payload's rows get the\n * payload's generation from `beginPayload`. The generation of a full-build output comes from\n * `setOutputGeneration`.\n * `entries` lists the rows whose module is an entry.\n * @typedef {{ ids: string[], localCount: number, edges: number[][], bindings?: Record<number, (string[] | null)[]>, dynamicEdges?: Record<number, number[]>, nums?: number[], epoch?: number, entries?: number[] }} ModuleGraphDelta\n */\n\n/**\n * @typedef {Object} DevRuntimeHooks\n * @property {(moduleId: string) => any} createModuleHotContext\n * @property {(moduleId: string) => void} onModuleCacheRemoval\n * @property {(moduleId: string) => void} [onMissingFactory]\n * @property {(reason: string) => void} [onReloadNeeded]\n * @property {() => void} [onCaughtUp]\n * @property {(url: string) => void} [onPayloadReleased] Called at most once for each URL that\n * `pullPatch` imported. A host that keeps something per payload, such as its sourcemap, can drop\n * it then. It is called when the payload ran with this request's nonce, its import settled, and\n * nothing from it is left: no factory it installed is installed (a newer factory replaced it, or\n * `markStale` dropped it), and no module that one of its factories ran is in the module cache. A\n * closure that outlives its module, such as an event handler, is not tracked. A failed import is\n * released when it settles. An import that ran no payload for this nonce (a reload body, or a\n * server that did not get `n`) is never released, because the runtime cannot know what it\n * installed. An error the hook throws is logged, so it cannot stop the payload or the update that\n * released it.\n */\n\n/**\n * One update a client missed, sent at the start of a payload when the server is at a newer\n * generation than the request's `g`. It acts like the push the client did not get. A missing\n * `changedIds` is empty.\n * @typedef {{ gen: number, changedIds?: string[], staleIds: string[] }} HmrMissedUpdate\n */\n\n/**\n * The object `beginPayload` returns. A payload calls these instead of the runtime's own methods,\n * so its rows, factories and catch-up all carry the payload's generation.\n * @typedef {{ catchUp(missed: HmrMissedUpdate[]): void, registerGraph(delta: ModuleGraphDelta): void, registerFactory(id: string, fn: (id: string) => void): void }} PayloadScope\n */\n\n/**\n * A payload that `pullPatch` imports. `uses` counts its installed factories and the modules in the\n * module cache that its factories ran. `loading` is true until its import settled, and `ran` is\n * true once a payload called `beginPayload` with its nonce.\n * @typedef {{ url: string, uses: number, loading: boolean, ran: boolean }} PulledPayload\n */\n\n/**\n * What `ensureRunnable` found. `caught-up`: a payload brought news of updates the client\n * missed, so the caller walks again with `changedIds` added to its changed modules.\n * @typedef {{ type: 'ready' } | { type: 'caught-up', changedIds: string[] } | { type: 'reload', reason: string }} EnsureRunnableResult\n */\n\n/**\n * @param {Uint8Array} bytes\n * @param {number} length\n * @returns {string}\n */\nfunction toBase64Url(bytes, length) {\n  let binary = '';\n  for (let i = 0; i < length; i += 0x2000) {\n    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, Math.min(i + 0x2000, length))));\n  }\n  return btoa(binary).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');\n}\n\n/** The number of set bits of each byte value. */\nconst BIT_COUNTS = Uint8Array.from({ length: 256 }, (_, byte) => {\n  let count = 0;\n  for (let rest = byte; rest; rest >>= 1) count += rest & 1;\n  return count;\n});\n\n/**\n * @param {number} gap\n */\nfunction varintLength(gap) {\n  return gap < 0x80 ? 1 : gap < 0x4000 ? 2 : gap < 0x200000 ? 3 : gap < 0x10000000 ? 4 : 5;\n}\n\n/**\n * A set of module numbers in the request format: the shorter of two forms, each base64url\n * without padding after a one-character prefix (equal length picks `b`). `b` is a bitset: bit\n * `n` is set for number `n`, bytes in little-endian bit order. `d` is the sorted numbers as\n * LEB128 varints of their gaps: the first number, then each number minus the one before it. An\n * empty set is `''`. See internal-docs/hmr/design.md.\n *\n * Both forms come from the bitset, so the numbers need no sort.\n */\nclass NumSet {\n  /**\n   * @param {number} maxNum the highest number that can be added\n   */\n  constructor(maxNum) {\n    this.bits = new Uint8Array((maxNum >> 3) + 1);\n    /** The bytes up to the last nonzero one. */\n    this.length = 0;\n  }\n\n  /**\n   * @param {number | undefined} num\n   */\n  add(num) {\n    // The server treats a module with no number as not executed and not held, which can only\n    // add modules to the payload.\n    if (num === undefined) return;\n    const byte = num >> 3;\n    this.bits[byte] |= 1 << (num & 7);\n    if (byte >= this.length) this.length = byte + 1;\n  }\n\n  /** @returns {string} */\n  encode() {\n    const { bits, length } = this;\n    if (length === 0) return '';\n    let members = 0;\n    for (let byte = 0; byte < length; byte++) members += BIT_COUNTS[bits[byte]];\n    // Each gap takes at least one byte, and base64 grows with the byte count.\n    if (members >= length) return `b${toBase64Url(bits, length)}`;\n    let gapsLength = 0;\n    let previous = 0;\n    for (let byte = 0; byte < length; byte++) {\n      for (let value = bits[byte], bit = 0; value; value >>= 1, bit++) {\n        if (value & 1) {\n          const num = byte * 8 + bit;\n          gapsLength += varintLength(num - previous);\n          previous = num;\n        }\n      }\n    }\n    if (gapsLength >= length) return `b${toBase64Url(bits, length)}`;\n    const gaps = new Uint8Array(gapsLength);\n    let at = 0;\n    previous = 0;\n    for (let byte = 0; byte < length; byte++) {\n      for (let value = bits[byte], bit = 0; value; value >>= 1, bit++) {\n        if (value & 1) {\n          const num = byte * 8 + bit;\n          let gap = num - previous;\n          previous = num;\n          while (gap >= 0x80) {\n            gaps[at++] = (gap & 0x7f) | 0x80;\n            gap >>>= 7;\n          }\n          gaps[at++] = gap;\n        }\n      }\n    }\n    return `d${toBase64Url(gaps, gapsLength)}`;\n  }\n}\n\n/**\n * The last nonce `n` of a pull request. It makes each request URL unique: the browser keeps one\n * module record per URL, and a host keys what it keeps per payload by the URL. It is shared by\n * every runtime in the realm, not kept per runtime: Vite's module runner makes a new runtime on a\n * full reload, while code from before the reload can still pull through the old one.\n */\nlet lastRequestNonce = 0;\n\nexport class MissingFactoryError extends Error {\n  /**\n   * @param {string} id\n   */\n  constructor(id) {\n    super(`No factory registered for module ${id}`);\n    this.id = id;\n  }\n}\n\nexport class DevRuntime {\n  /**\n   * An id the dev client may use in its own messages. The runtime does not use it.\n   * @type {string}\n   */\n  clientId;\n\n  /**\n   * @param {string} [clientId]\n   */\n  constructor(clientId = '') {\n    this.clientId = clientId;\n  }\n\n  /**\n   * Static import edges from `registerGraph` — entries persist across `removeModuleCache`\n   * and change only by replacement from a newer payload (last write wins).\n   * `bindings` is the payload row as sent; `getImportedBindings` resolves a missing entry.\n   * @type {Map<string, { edges: string[], bindings: (string[] | null)[] | undefined }>}\n   */\n  staticImports = new Map();\n  /**\n   * Reverse index over the static imports.\n   * @type {Map<string, Set<string>>}\n   */\n  importers = new Map();\n  /**\n   * Dynamic `import()` edges from `registerGraph`, keyed by importer — mirror of\n   * `staticImports` for the dynamic reverse index.\n   * @type {Map<string, { edges: string[] }>}\n   */\n  dynamicImports = new Map();\n  /**\n   * Reverse index over the dynamic imports.\n   * @type {Map<string, Set<string>>}\n   */\n  dynamicImporters = new Map();\n  /** @type {Set<string>} */\n  entries = new Set();\n  /**\n   * The module cache. Membership means \"this module's side effects ran in this tab\" —\n   * registration is emitted ahead of every module body, and nothing un-registers on\n   * unwind, so a factory that throws mid-body stays registered. A `Map` rather than a\n   * plain object: HMR eviction deletes entries, and a `delete` on an object drops V8\n   * into dictionary mode, taxing every later lookup on the hottest read path.\n   * @type {Map<string, Module>}\n   */\n  moduleCache = new Map();\n  /**\n   * Re-runnable factories from pulled payloads. The initial bundle stays\n   * scope-hoisted and contributes none.\n   * @type {Map<string, (id: string) => void>}\n   */\n  factories = new Map();\n  /**\n   * The ids of `factories` whose module is not in the module cache. A request names only these\n   * factories and those of the update, and there are few of them.\n   * @type {Set<string>}\n   */\n  factoriesNotRun = new Set();\n  /**\n   * The generation of the payload whose row each id has. A late payload (a slow lazy load after\n   * an HMR patch) must not replace a row from a newer one. Full-build rows have no entry.\n   * @type {Map<string, number>}\n   */\n  rowGens = new Map();\n  /**\n   * For each id, the larger of the generation of the installed factory and the floor that\n   * `markStale` set, so a payload rendered before an update cannot install an old factory. It is\n   * kept apart from `rowGens`: a full-build row must not lower this floor.\n   * @type {Map<string, number>}\n   */\n  factoryGens = new Map();\n  /**\n   * The payloads that `pullPatch` is importing, by the nonce of their request. A payload passes\n   * its nonce to `beginPayload`. Two imports can overlap, so \"the payload that started last\" is not\n   * enough to tell them apart.\n   * @type {Map<number, PulledPayload>}\n   */\n  pulledPayloads = new Map();\n  /**\n   * The payload that registered each installed factory, for factories from `pullPatch` imports.\n   * @type {Map<string, PulledPayload>}\n   */\n  factoryPayloads = new Map();\n  /**\n   * The payload whose factory ran each module in the module cache, for factories from `pullPatch`\n   * imports. A module keeps running that code after its factory is replaced or dropped.\n   * @type {Map<string, PulledPayload>}\n   */\n  modulePayloads = new Map();\n  /** The generation of the newest payload that ran. */\n  lastPayloadGen = -1;\n  /**\n   * Session numbers of the modules, from `registerGraph`. A request names modules by them.\n   * @type {Map<string, number>}\n   */\n  nums = new Map();\n  /** The highest number in `nums`. */\n  maxNum = -1;\n  /**\n   * The epoch of the dev engine whose output this page runs. Set by the first full-build rows.\n   * @type {number | undefined}\n   */\n  epoch = undefined;\n  /**\n   * The newest generation up to which this client heard of every update. Every factory it holds\n   * is fresh as of this generation. It starts at the generation of the output the page loaded\n   * (`setOutputGeneration`). A push raises it only to the next generation, and a catch-up to the\n   * server's generation. -1 means the client does not know the generation of its output: then a\n   * request leaves out `g`, and the dev engine uses the generation of its last output.\n   */\n  knownGen = 0;\n  /**\n   * The newest generation a push announced. When it is above `knownGen`, the client missed an\n   * update, and `ensureRunnable` asks the server for the catch-up.\n   */\n  pushedGen = 0;\n  /**\n   * The newest generation whose changes the client walked and applied. A push at or below it\n   * only marks modules stale.\n   */\n  appliedGen = 0;\n  /**\n   * Changed ids from catch-ups that no walk handled yet, each with the generation of the update\n   * that changed it. `ensureRunnable` hands them to its caller.\n   * @type {Map<string, number>}\n   */\n  caughtUpChangedIds = new Map();\n  /**\n   * Modules whose factory `markStale` dropped and that did not run, while a module that ran\n   * reaches them through static imports (`isDroppedDep`). A `require()` inside a function runs\n   * such a module later, and it cannot wait for a request. So the next pull asks for them again\n   * (`refetchDropped` when no update pulls).\n   * @type {Set<string>}\n   */\n  droppedDeps = new Set();\n  /** @type {Promise<void> | undefined} */\n  refetching = undefined;\n  /**\n   * A query longer than this is sent first in a POST body to `haveUrl()`, and the request URL\n   * carries only the token that the server answers. Node's default header limit (16 KiB for the\n   * request line and all headers) answers a longer request with 431, and the other headers need\n   * room too. A client with no such limit sets `Infinity`.\n   * @type {number}\n   */\n  maxQueryLength = 6000;\n  /**\n   * Counts `registerModule` calls. A module that ran while the HMR client waited may import a\n   * module of the update, so the client walks again when the count changed.\n   */\n  registerCount = 0;\n  /**\n   * Set when the server answered a request with a reload. The server cannot serve this client\n   * any more, so nothing requests again.\n   * @type {string | undefined}\n   */\n  reloadReason = undefined;\n  /**\n   * Installed by the dev client at boot. The runtime is a store + executor and makes\n   * no HMR decisions; accepting, disposing, and reloading live behind these hooks.\n   * @type {DevRuntimeHooks | null}\n   */\n  hooks = null;\n\n  /**\n   * The first statement of every payload: `const __rolldown_payload__ =\n   * __rolldown_runtime__.beginPayload(gen, nonce)`. `gen` is the server's generation when it\n   * rendered the payload, and every row, factory and catch-up of the payload is as of `gen`.\n   * `nonce` is the `n` of the request, so the runtime knows which of its pulls the payload\n   * answers. The server leaves it out when the request has no `n`.\n   * @param {number} gen\n   * @param {number} [nonce]\n   * @returns {PayloadScope}\n   */\n  beginPayload(gen, nonce) {\n    // A client with no known generation asked without `g`; this payload answers as of `gen`.\n    if (this.knownGen < 0) this.knownGen = gen;\n    if (gen > this.lastPayloadGen) this.lastPayloadGen = gen;\n    const payload = nonce === undefined ? undefined : this.pulledPayloads.get(nonce);\n    if (payload) payload.ran = true;\n    return {\n      catchUp: (missed) => this.catchUp(gen, missed),\n      registerGraph: (delta) => this.registerGraph(delta, gen),\n      registerFactory: (id, fn) => {\n        this.registerFactory(id, fn, gen, payload);\n      },\n    };\n  }\n\n  /**\n   * Full-build chunks call this with no `gen`. Their code runs right away, so their rows always\n   * replace the old ones. A payload's rows (through `beginPayload`) replace only rows of an\n   * older or the same generation.\n   * @param {ModuleGraphDelta} delta\n   * @param {number} [gen]\n   */\n  registerGraph(delta, gen) {\n    // Gen 0 is a real payload generation, so test for `undefined`, not for a falsy value.\n    const isBuildRows = gen === undefined;\n    if (isBuildRows && this.epoch === undefined && delta.epoch !== undefined) {\n      // The first full-build rows describe the output this page loaded.\n      this.epoch = delta.epoch;\n    }\n    // A number never changes for an id, so a row dropped below as older still gives its number.\n    delta.nums?.forEach((num, i) => {\n      this.nums.set(delta.ids[i], num);\n      if (num > this.maxNum) this.maxNum = num;\n    });\n    for (let i = 0; i < delta.localCount; i++) {\n      const id = delta.ids[i];\n      if (isBuildRows) {\n        this.rowGens.delete(id);\n      } else {\n        if (gen < (this.rowGens.get(id) ?? 0)) continue;\n        this.rowGens.set(id, gen);\n      }\n      const edges = delta.edges[i].map((j) => delta.ids[j]);\n      for (const target of this.staticImports.get(id)?.edges ?? []) {\n        this.importers.get(target)?.delete(id);\n      }\n      for (const target of edges) {\n        let importerSet = this.importers.get(target);\n        if (!importerSet) {\n          importerSet = new Set();\n          this.importers.set(target, importerSet);\n        }\n        importerSet.add(id);\n      }\n      this.staticImports.set(id, { edges, bindings: delta.bindings?.[i] });\n\n      // Dynamic `import()` edges are maintained in a parallel reverse index with the same\n      // last-write-wins bookkeeping; `getImporters` unions the two.\n      const dynamicEdges = (delta.dynamicEdges?.[i] ?? []).map((j) => delta.ids[j]);\n      for (const target of this.dynamicImports.get(id)?.edges ?? []) {\n        this.dynamicImporters.get(target)?.delete(id);\n      }\n      for (const target of dynamicEdges) {\n        let importerSet = this.dynamicImporters.get(target);\n        if (!importerSet) {\n          importerSet = new Set();\n          this.dynamicImporters.set(target, importerSet);\n        }\n        importerSet.add(id);\n      }\n      this.dynamicImports.set(id, { edges: dynamicEdges });\n\n      if (delta.entries?.includes(i)) {\n        this.entries.add(id);\n      } else {\n        this.entries.delete(id);\n      }\n    }\n  }\n\n  /**\n   * Payloads call this through `beginPayload`, which passes the payload's generation and, for a\n   * payload that `pullPatch` imports, the payload.\n   * @param {string} id\n   * @param {(id: string) => void} fn\n   * @param {number} [gen]\n   * @param {PulledPayload} [payload]\n   * @returns {boolean} whether the factory was installed\n   */\n  registerFactory(id, fn, gen = 0, payload = undefined) {\n    if (gen < (this.factoryGens.get(id) ?? 0)) return false;\n    this.factoryGens.set(id, gen);\n    this.factories.set(id, fn);\n    if (!this.moduleCache.has(id)) this.factoriesNotRun.add(id);\n    this.setPayloadOf(this.factoryPayloads, id, payload);\n    return true;\n  }\n\n  /**\n   * Records `payload` for `id` in `payloads` (`factoryPayloads` or `modulePayloads`), or no\n   * payload. The payload recorded before is released when that was its last use.\n   * @internal\n   * @param {Map<string, PulledPayload>} payloads\n   * @param {string} id\n   * @param {PulledPayload | undefined} payload\n   */\n  setPayloadOf(payloads, id, payload) {\n    const previous = payloads.get(id);\n    if (payload) {\n      payload.uses++;\n      payloads.set(id, payload);\n    } else {\n      payloads.delete(id);\n    }\n    if (previous) {\n      previous.uses--;\n      this.releaseIfUnused(previous);\n    }\n  }\n\n  /**\n   * @internal\n   * @param {PulledPayload} payload\n   */\n  releaseIfUnused(payload) {\n    if (!payload.loading && payload.ran && payload.uses === 0) this.releasePayload(payload.url);\n  }\n\n  /**\n   * The release runs inside a payload, a push or an update, so an error from the host's hook is\n   * logged instead of stopping them.\n   * @internal\n   * @param {string} url\n   */\n  releasePayload(url) {\n    try {\n      this.hooks?.onPayloadReleased?.(url);\n    } catch (error) {\n      console.error(error);\n    }\n  }\n\n  /**\n   * @param {string} id\n   * @param {{ exports: any }} [exportsHolder]\n   * @param {boolean | 0 | 1} [isCommonJs]\n   */\n  registerModule(id, exportsHolder = { exports: {} }, isCommonJs = false) {\n    const previous = this.moduleCache.get(id);\n    // A factory runs only for a module that is not in the cache, so a full-build chunk runs\n    // this module again. See internal-docs/hmr/design.md (plain `import()`). Vite's module\n    // runner can register an external again with the same exports, which is harmless.\n    if (previous && previous.exports !== exportsHolder.exports) {\n      console.warn(\n        `[rolldown] Module ${id} ran a second time. Modules that imported it before keep the first instance.`,\n      );\n    }\n    const module = new Module(id);\n    module.num = this.nums.get(id);\n    module.exportsHolder = exportsHolder;\n    module.isCommonJs = !!isCommonJs;\n    this.moduleCache.set(id, module);\n    this.factoriesNotRun.delete(id);\n    this.registerCount++;\n  }\n\n  /**\n   * @param {string} id\n   * @returns {string[]}\n   */\n  getImporters(id) {\n    // Static ∪ dynamic importers — the boundary walk treats both kinds the same (parity\n    // with Vite `node.importers` / webpack `module.parents`). Deduped so a module that\n    // imports `id` both statically and via `import()` appears once.\n    const dynamic = this.dynamicImporters.get(id);\n    if (!dynamic || dynamic.size === 0) {\n      return [...(this.importers.get(id) ?? [])];\n    }\n    return [...new Set([...(this.importers.get(id) ?? []), ...dynamic])];\n  }\n\n  /**\n   * `\"*\"` means the whole namespace, an empty list a side-effect-only import, `undefined` no edge.\n   * @param {string} importer\n   * @param {string} id\n   * @returns {string[] | undefined}\n   */\n  getImportedBindings(importer, id) {\n    const record = this.staticImports.get(importer);\n    const j = record ? record.edges.indexOf(id) : -1;\n    const names = j === -1 ? undefined : (record?.bindings?.[j] ?? ['*']);\n    if (!this.dynamicImports.get(importer)?.edges.includes(id)) {\n      return names;\n    }\n    if (!names) return ['*'];\n    return names.includes('*') ? names : [...names, '*'];\n  }\n\n  /**\n   * @param {string} id\n   */\n  isEntry(id) {\n    return this.entries.has(id);\n  }\n\n  /**\n   * @param {string} id\n   */\n  isExecuted(id) {\n    return this.moduleCache.has(id);\n  }\n\n  /**\n   * @param {string} id\n   */\n  hasFactory(id) {\n    return this.factories.has(id);\n  }\n\n  /**\n   * Module-cache delete only — static imports and factories persist. Removal is what\n   * re-arms a cache-gated factory for `initModule`.\n   * @param {string} id\n   */\n  removeModuleCache(id) {\n    this.moduleCache.delete(id);\n    this.setPayloadOf(this.modulePayloads, id, undefined);\n    if (this.factories.has(id)) this.factoriesNotRun.add(id);\n    // `registerModule` installs a fresh namespace on every run, so a kept memo would hand a\n    // later `import()` the pre-edit exports forever.\n    this.lazyRequests.delete(id);\n    this.hooks?.onModuleCacheRemoval(id);\n  }\n\n  /**\n   * The one re-execution gate: registered → return the live exports; otherwise run the\n   * mapped factory (which registers itself first, then runs the body).\n   * @param {string} id\n   */\n  initModule(id) {\n    if (this.moduleCache.has(id)) {\n      return this.loadExports(id);\n    }\n    const factory = this.factories.get(id);\n    if (!factory) {\n      this.hooks?.onMissingFactory?.(id);\n      throw new MissingFactoryError(id);\n    }\n    // Recorded before the run: the factory registers the module first, and a body that throws\n    // leaves it registered.\n    this.setPayloadOf(this.modulePayloads, id, this.factoryPayloads.get(id));\n    factory(id);\n    return this.loadExports(id);\n  }\n\n  /**\n   * @param {string} id\n   */\n  loadExports(id) {\n    const module = this.moduleCache.get(id);\n    if (module) {\n      return module.exportsHolder.exports;\n    } else {\n      console.warn(`Module ${id} not found`);\n      return {};\n    }\n  }\n\n  /** @type {Map<string, Promise<any>>} */\n  lazyRequests = new Map();\n\n  /**\n   * The entry point for a lazy `import()`. `id` is the module the boundary stands for. When the\n   * client cannot run it yet, it pulls with `id` as a lazy root (`l`): the server compiles the\n   * route on its first visit, then answers like any pull.\n   *\n   * Nothing is registered under the boundary id, deliberately. A cache entry with no factory\n   * behind it reads as \"executed\" to the HMR boundary walk, and `applyUpdate` turns an\n   * updated-but-factory-less module into a full page reload.\n   *\n   * A failed load (a failed request, or a factory still missing after two requests) is not\n   * memoized, so the next `import()` asks again, for example after the user fixed the file. An\n   * error thrown by the module's body is memoized, matching `import()` of a module that threw:\n   * a factory registers its module before running its body, so running `initModule` again would\n   * return half-initialized exports as success.\n   *\n   * A client that missed an update requests first, so it does not run a factory it holds before\n   * the catch-up.\n   *\n   * A CommonJS module resolves to its `__toESM` view, as in a production build. The runtime\n   * decides from the registration: the importer is compiled before the importee is in the\n   * graph. `isNodeMode` is the importer's choice, so the view is built per call, not memoized.\n   *\n   * @param {string} id\n   * @param {boolean | 0 | 1} [isNodeMode]\n   * @returns {Promise<any>}\n   */\n  requestLazy(id, isNodeMode) {\n    let pending = this.lazyRequests.get(id);\n    if (!pending) {\n      // Factories outlive `removeModuleCache`, so an evicted module can be re-run without the\n      // server — and must be, since the memo went with the cache entry. `Promise.resolve` keeps\n      // a synchronous `initModule` throw from escaping the call site.\n      const loaded = Promise.resolve().then(async () => {\n        // A payload can arrive without a module the client dropped while it was on the way.\n        // The second request describes the client as it is now.\n        for (let loads = 0; loads < 2 && this.needsRequest(id); loads++) {\n          this.throwIfReloadNeeded();\n          // Every row set gives a number to the targets of its dynamic edges, so a module that\n          // ran an `import()` of `id` got the number of `id`.\n          if (!this.nums.has(id)) break;\n          await this.pullPatch(new Set(), new Set([id]));\n        }\n        this.throwIfMissing([id]);\n      });\n      const started = loaded.then(() => {\n        try {\n          return this.initModule(id);\n        } finally {\n          this.notifyCaughtUp();\n        }\n      });\n      pending = started;\n      loaded.catch(() => {\n        if (this.lazyRequests.get(id) === started) this.lazyRequests.delete(id);\n        this.notifyCaughtUp();\n      });\n      this.lazyRequests.set(id, pending);\n    }\n\n    return pending.then((exports) =>\n      this.moduleCache.get(id)?.isCommonJs ? this.__toESM(exports, isNodeMode) : exports,\n    );\n  }\n\n  /**\n   * The entry point for a plain (not lazy) `import()` in a factory. Its target is not a static\n   * dep, so the payload that carried the importer did not carry it: the client may have never\n   * run it nor received its factory. Then the client pulls it, with the target as the update\n   * root, and runs it. Like `requestLazy`, it gives up after two pulls and requests a reload, and\n   * a failed pull rejects.\n   * @param {string} id\n   * @returns {Promise<any>}\n   */\n  loadDynamic(id) {\n    if (!this.needsRequest(id)) {\n      try {\n        return Promise.resolve(this.initModule(id));\n      } catch (error) {\n        return Promise.reject(error);\n      }\n    }\n    return this.pullAndInit(id);\n  }\n\n  /**\n   * @internal\n   * @param {string} id\n   */\n  async pullAndInit(id) {\n    const roots = new Set([id]);\n    try {\n      for (let pulls = 0; pulls < 2 && this.needsRequest(id); pulls++) {\n        this.throwIfReloadNeeded();\n        await this.pullPatch(roots);\n      }\n      this.throwIfMissing(roots);\n      return this.initModule(id);\n    } finally {\n      this.notifyCaughtUp();\n    }\n  }\n\n  /**\n   * Whether `id` needs a request before it runs outside an update: something its run reaches is\n   * missing, or the client missed an update, so a factory it holds may be old.\n   * @internal\n   * @param {string} id\n   */\n  needsRequest(id) {\n    return !this.isRunnableHere(id) || this.missedUpdate();\n  }\n\n  /**\n   * @internal\n   * @param {Iterable<string>} roots\n   */\n  throwIfMissing(roots) {\n    const missing = this.findMissing(roots, new Set(), false);\n    if (missing !== undefined) {\n      this.throwIfReloadNeeded();\n      this.hooks?.onMissingFactory?.(missing);\n      throw new MissingFactoryError(missing);\n    }\n  }\n\n  /**\n   * A request outside an update (a lazy load, a dynamic import, a refetch) can bring a\n   * catch-up. Its changes would wait for the next push, and the page would run their old code\n   * until then. So the client is told, and it runs them as an update. Called once the request\n   * settled: after the module ran, or after the request failed, so the update does not race with\n   * the module.\n   * @internal\n   */\n  notifyCaughtUp() {\n    if (this.hasCaughtUpChanges()) this.hooks?.onCaughtUp?.();\n  }\n\n  /**\n   * Whether a catch-up brought changes that no walk handled yet. A catch-up can land after an\n   * update of the same generation became ready but before it applied. That update runs those\n   * changes, so ids at or below `appliedGen` are dropped here.\n   */\n  hasCaughtUpChanges() {\n    for (const [id, gen] of this.caughtUpChangedIds) {\n      if (gen <= this.appliedGen) this.caughtUpChangedIds.delete(id);\n    }\n    return this.caughtUpChangedIds.size > 0;\n  }\n\n  /**\n   * Whether `id` can run without the server: every module its run reaches through static\n   * imports already ran or has a factory. A factory alone is not enough, because a patch\n   * can ship a module without the static imports it never needed (#11028).\n   * @internal\n   * @param {string} id\n   */\n  isRunnableHere(id) {\n    return this.findMissing([id], new Set(), false) === undefined;\n  }\n\n  /**\n   * Whether the update `updateIds` can run: its modules are removed from the module cache and\n   * run again, so they count as not executed.\n   * @param {Set<string>} updateIds\n   */\n  canRun(updateIds) {\n    return this.findMissing(updateIds, updateIds, true) === undefined;\n  }\n\n  /**\n   * The first module that a run of `roots` reaches through static imports and that has no\n   * factory. Modules in `updateIds` count as not executed. With `needsRow`, a module with no\n   * row also counts as missing: its static imports are unknown.\n   * @internal\n   * @param {Iterable<string>} roots\n   * @param {Set<string>} updateIds\n   * @param {boolean} needsRow\n   * @returns {string | undefined}\n   */\n  findMissing(roots, updateIds, needsRow) {\n    const seen = new Set(roots);\n    for (const current of seen) {\n      if (this.moduleCache.has(current) && !updateIds.has(current)) continue;\n      const row = this.staticImports.get(current);\n      if (!this.factories.has(current) || (needsRow && !row)) return current;\n      for (const dep of row?.edges ?? []) seen.add(dep);\n    }\n    return undefined;\n  }\n\n  /**\n   * Sets the generation of the full-build output this page loaded. The output code does not\n   * carry it, so that an edit and its undo give the same bytes, and the server that served the\n   * page tells it (`hmrGeneration` of the dev engine's output). Call it before the first push\n   * arrives.\n   * @param {number} gen\n   */\n  setOutputGeneration(gen) {\n    if (gen > this.knownGen) this.knownGen = gen;\n    if (gen > this.appliedGen) this.appliedGen = gen;\n  }\n\n  /**\n   * Drops the factories of `ids` that are older than the update at `gen`. `gen` becomes a floor,\n   * so a payload rendered before that update cannot install an old copy later. Runs on every\n   * push, also when the update needs nothing here.\n   *\n   * Generations are consecutive: each update and each engine full reload adds 1. So a push that\n   * skips a generation means the client missed an update, for example one pushed before it\n   * connected. Only the server knows what that update changed. So `knownGen` stays, and\n   * `ensureRunnable` requests the catch-up.\n   *\n   * A push that comes before the page ran its output (no full-build rows yet) does not raise\n   * `knownGen` either. The output then runs the code from before the push, so the push counts as\n   * missed, and the caller pulls the catch-up after the output ran (`missedUpdate`).\n   * @param {string[]} ids\n   * @param {number} gen\n   */\n  markStale(ids, gen) {\n    for (const id of ids) {\n      this.markStaleAt(id, gen);\n    }\n    if (gen > this.pushedGen) this.pushedGen = gen;\n    if (this.epoch !== undefined && this.knownGen >= 0 && gen === this.knownGen + 1) {\n      this.knownGen = gen;\n    }\n  }\n\n  /**\n   * Whether a push announced a generation that the client does not know all updates up to. A\n   * client that ran nothing yet has nothing to catch up: a module runner gets pushes before it\n   * loads its entry, and the entry then gives the generation.\n   */\n  missedUpdate() {\n    return this.pushedGen > this.knownGen && this.pushedGen > 0 && this.moduleCache.size > 0;\n  }\n\n  /**\n   * @internal\n   * @param {string} id\n   * @param {number} gen\n   */\n  markStaleAt(id, gen) {\n    if ((this.factoryGens.get(id) ?? 0) < gen) {\n      this.factories.delete(id);\n      this.factoriesNotRun.delete(id);\n      this.factoryGens.set(id, gen);\n      if (this.isDroppedDep(id)) this.droppedDeps.add(id);\n      this.setPayloadOf(this.factoryPayloads, id, undefined);\n    }\n  }\n\n  /**\n   * A module with no factory that did not run, while a module that ran reaches it through static\n   * imports (`hasExecutedAncestor`). A `require()` inside a function can run it later, and it\n   * cannot wait for a request.\n   * @internal\n   * @param {string} id\n   */\n  isDroppedDep(id) {\n    return !this.factories.has(id) && !this.moduleCache.has(id) && this.hasExecutedAncestor(id);\n  }\n\n  /**\n   * Whether a module that ran reaches `id` through static imports, passing only modules that did\n   * not run and hold a factory. Only a factory calls `initModule` on its deps, so a module that\n   * did not run and holds no factory ends the path.\n   * @internal\n   * @param {string} id\n   */\n  hasExecutedAncestor(id) {\n    const seen = new Set([id]);\n    for (const current of seen) {\n      for (const importer of this.importers.get(current) ?? []) {\n        if (this.moduleCache.has(importer)) return true;\n        if (this.factoriesNotRun.has(importer)) seen.add(importer);\n      }\n    }\n    return false;\n  }\n\n  /**\n   * Pulls the dropped factories that no update pull carried (`droppedDeps`). At most one such\n   * pull runs at a time. A failed pull is ignored: the module then reloads the page when it runs,\n   * as before.\n   * @returns {Promise<void>}\n   */\n  refetchDropped() {\n    if (this.refetching || this.droppedDeps.size === 0 || this.reloadReason !== undefined) {\n      return this.refetching ?? Promise.resolve();\n    }\n    const refetching = (async () => {\n      // A second run when the pull settled and modules were added while it ran: a push dropped\n      // them, or they are deps of a module that the pull brought. The modules the pull put back\n      // get a second run only when its payload was newer: a newer push dropped them again while\n      // the payload was on the way.\n      for (let runs = 0; runs < 2; runs++) {\n        const genBefore = this.lastPayloadGen;\n        let failed = false;\n        const putBack = await this.pullPatch(new Set()).then(\n          (putBack) => {\n            this.notifyCaughtUp();\n            return putBack;\n          },\n          () => {\n            failed = true;\n            return 0;\n          },\n        );\n        if (failed || this.droppedDeps.size === 0 || this.reloadReason !== undefined) break;\n        if (this.droppedDeps.size === putBack && this.lastPayloadGen <= genBefore) break;\n      }\n    })().finally(() => {\n      this.refetching = undefined;\n    });\n    this.refetching = refetching;\n    return refetching;\n  }\n\n  /**\n   * Called by a payload rendered at generation `gen`, newer than the request's `g`, through\n   * `beginPayload`. It runs before the payload's rows and factories. Each entry acts like the\n   * push the client missed.\n   * @param {number} gen\n   * @param {HmrMissedUpdate[]} missed\n   */\n  catchUp(gen, missed) {\n    // Compared with `appliedGen`, not `knownGen`: a push may have raised `knownGen` before its\n    // walk ran, and the walk must still see these changes.\n    if (gen <= this.appliedGen) return;\n    for (const entry of missed) {\n      for (const id of entry.staleIds) this.markStaleAt(id, entry.gen);\n      if (entry.gen > this.appliedGen) {\n        for (const id of entry.changedIds ?? []) {\n          // A module that did not run yet runs the code of this payload or newer, so it needs no\n          // walk.\n          if (!this.moduleCache.has(id)) continue;\n          if (entry.gen > (this.caughtUpChangedIds.get(id) ?? 0)) {\n            this.caughtUpChangedIds.set(id, entry.gen);\n          }\n        }\n      }\n    }\n    if (gen > this.knownGen) this.knownGen = gen;\n  }\n\n  /**\n   * Makes sure the update `updateIds` can run, pulling the missing factories from the server\n   * if needed. Call it before anything is removed from the module cache.\n   * @param {Set<string>} updateIds\n   * @returns {Promise<EnsureRunnableResult>}\n   */\n  async ensureRunnable(updateIds) {\n    for (let pulls = 0; ; pulls++) {\n      if (this.reloadReason !== undefined) return { type: 'reload', reason: this.reloadReason };\n      // A catch-up can also come with a lazy load. Its changes join the next update, so the\n      // client can set `appliedGen` to `knownGen` after it applies.\n      if (this.hasCaughtUpChanges()) {\n        const changedIds = [...this.caughtUpChangedIds.keys()];\n        this.caughtUpChangedIds.clear();\n        return { type: 'caught-up', changedIds };\n      }\n      const missing = this.findMissing(updateIds, updateIds, true);\n      // A missed update can change modules that this update runs or that stay, so the client\n      // asks for the catch-up even when it can run the update.\n      const missedUpdate = this.missedUpdate();\n      if (missing === undefined && !missedUpdate) return { type: 'ready' };\n      if (pulls === 2) {\n        const reason =\n          missing === undefined\n            ? `no catch-up for generation ${this.pushedGen} after ${pulls} requests`\n            : `no factory for ${missing} after ${pulls} requests`;\n        return { type: 'reload', reason };\n      }\n      await this.pullPatch(updateIds);\n    }\n  }\n\n  /**\n   * Run by the body that the server sends instead of a payload when it cannot serve this client:\n   * the client runs the output of another dev engine, its generation is too old to catch up, or\n   * the request is bad. Only a reload fixes that. A failed request would only reject the\n   * `import()` that made it.\n   * @param {string} reason\n   */\n  reloadNeeded(reason) {\n    if (this.reloadReason !== undefined) return;\n    this.reloadReason = reason;\n    this.hooks?.onReloadNeeded?.(reason);\n  }\n\n  /** @internal */\n  throwIfReloadNeeded() {\n    if (this.reloadReason !== undefined) {\n      throw new Error(`The page needs a full reload: ${this.reloadReason}`);\n    }\n  }\n\n  /**\n   * What the client holds, as the query of a pull: `s` epoch, `g` known generation, `u` the\n   * update, `l` lazy `import()` targets, `e` executed modules minus the update, `f` held\n   * factories of modules that are not in `e`, `n` a nonce. The server never reads a factory of\n   * a module in `e`: such a module keeps its exports. An empty set is left out, and so is `g`\n   * while the client does not know it.\n   * @param {Set<string>} updateIds\n   * @param {Set<string>} [lazyIds]\n   * @param {number} [nonce]\n   */\n  encodeHave(updateIds, lazyIds = new Set(), nonce = ++lastRequestNonce) {\n    let query = `s=${this.epoch ?? 0}`;\n    if (this.knownGen >= 0) query += `&g=${this.knownGen}`;\n    const update = new NumSet(this.maxNum);\n    for (const id of updateIds) update.add(this.nums.get(id));\n    const lazy = new NumSet(this.maxNum);\n    for (const id of lazyIds) lazy.add(this.nums.get(id));\n    const executed = new NumSet(this.maxNum);\n    for (const module of this.moduleCache.values()) {\n      if (!updateIds.has(module.id)) executed.add(module.num ?? this.nums.get(module.id));\n    }\n    const factories = new NumSet(this.maxNum);\n    for (const id of this.factoriesNotRun) factories.add(this.nums.get(id));\n    for (const id of updateIds) {\n      if (this.factories.has(id)) factories.add(this.nums.get(id));\n    }\n    const sets = [\n      ['u', update.encode()],\n      ['l', lazy.encode()],\n      ['e', executed.encode()],\n      ['f', factories.encode()],\n    ];\n    for (const [key, value] of sets) {\n      if (value) query += `&${key}=${value}`;\n    }\n    return `${query}&n=${nonce}`;\n  }\n\n  /**\n   * The query of the next pull: `encodeHave(updateIds, lazyIds)`, or `t=<token>&n=<nonce>` when\n   * that is longer than `maxQueryLength`. A failed POST rejects, like a failed request.\n   * @param {Set<string>} updateIds\n   * @param {Set<string>} [lazyIds]\n   * @param {number} [nonce]\n   * @returns {Promise<string>}\n   */\n  async requestQuery(updateIds, lazyIds, nonce = ++lastRequestNonce) {\n    const query = this.encodeHave(updateIds, lazyIds, nonce);\n    if (query.length <= this.maxQueryLength) return query;\n    const response = await fetch(this.haveUrl(), {\n      method: 'POST',\n      // Not a CORS-safelisted type, so a page on another origin can only post after a preflight.\n      headers: { 'content-type': 'application/x-rolldown-hmr-have' },\n      body: query,\n    });\n    if (!response.ok) {\n      throw new Error(`The have-set request failed with status ${response.status}`);\n    }\n    const token = await response.text();\n    return `t=${encodeURIComponent(token)}&n=${nonce}`;\n  }\n\n  /**\n   * The URL that stores a long query and answers a token for it. A server with another output\n   * base overrides this method, like `patchUrl`.\n   *\n   * The two do not resolve against the same base. `fetch` resolves a path-absolute URL against\n   * the page: the document base URL, which `<base href>` can change. The URLs that go to\n   * `import()` resolve against the URL of the runtime's own script. So when the page and the\n   * scripts come from different origins, the default POST goes to the page's server. A server\n   * for such pages overrides this method to return an absolute URL on the dev server, for example\n   * `new URL(path, import.meta.url).href` from an ES module, as Vite does.\n   * @returns {string}\n   */\n  haveUrl() {\n    return '/__rolldown_hmr_have';\n  }\n\n  /**\n   * The URL of a patch, for a query from `requestQuery`. The patch is served next to the output\n   * files, so a server with another output base overrides this method.\n   * @param {string} query\n   * @returns {string}\n   */\n  patchUrl(query) {\n    return `/__rolldown_hmr_patch.js?${query}`;\n  }\n\n  /**\n   * Pulls the patch that the update `updateIds` needs. `loadDynamic` passes its target here: a\n   * root the client never ran is carried with its static deps the same way. `requestLazy`\n   * passes its target as a lazy root (`lazyIds`). The dropped factories of `droppedDeps` are\n   * roots too. When the pull settles, with a payload, a reload body or a failure, each dropped\n   * module that still has no factory goes back to `droppedDeps`, and so does each dropped dep\n   * below the dropped modules it brought (`recordDroppedDepsBelow`). See `onPayloadReleased` in\n   * `DevRuntimeHooks` for when the payload is released.\n   * @internal\n   * @param {Set<string>} updateIds\n   * @param {Set<string>} [lazyIds]\n   * @returns {Promise<number>} how many dropped modules went back\n   */\n  async pullPatch(updateIds, lazyIds) {\n    const taken = [...this.droppedDeps];\n    this.droppedDeps.clear();\n    const roots = taken.length > 0 ? new Set([...updateIds, ...taken]) : updateIds;\n    let putBack = 0;\n    /** @type {PulledPayload | undefined} */\n    let payload;\n    let failed = true;\n    const nonce = ++lastRequestNonce;\n    try {\n      const url = this.patchUrl(await this.requestQuery(roots, lazyIds, nonce));\n      payload = { url, uses: 0, loading: true, ran: false };\n      this.pulledPayloads.set(nonce, payload);\n      await this.importPatch(url);\n      failed = false;\n    } finally {\n      for (const id of taken) {\n        if (this.isDroppedDep(id)) {\n          this.droppedDeps.add(id);\n          putBack++;\n        }\n      }\n      this.recordDroppedDepsBelow(taken);\n      if (payload) {\n        this.pulledPayloads.delete(nonce);\n        payload.loading = false;\n        if (payload.ran) this.releaseIfUnused(payload);\n        else if (failed) this.releasePayload(payload.url);\n      }\n    }\n    return putBack;\n  }\n\n  /**\n   * Adds to `droppedDeps` each static dep of `ids` that has no factory and did not run, walking\n   * through deps that did not run and hold a factory. A dep can lose its factory while the pull\n   * that brings its importer is on the way. The request said that the client held the dep, so\n   * the server did not carry it.\n   * @internal\n   * @param {Iterable<string>} ids\n   */\n  recordDroppedDepsBelow(ids) {\n    const walk = new Set([...ids].filter((id) => this.factoriesNotRun.has(id)));\n    for (const id of walk) {\n      for (const dep of this.staticImports.get(id)?.edges ?? []) {\n        if (this.factoriesNotRun.has(dep)) walk.add(dep);\n        else if (this.isDroppedDep(dep)) this.droppedDeps.add(dep);\n      }\n    }\n  }\n\n  /**\n   * @param {string} url\n   * @returns {Promise<unknown>}\n   */\n  importPatch(url) {\n    return import(/* @vite-ignore */ url);\n  }\n\n  /**\n   * @param {string} moduleId\n   */\n  createModuleHotContext(moduleId) {\n    if (this.hooks) {\n      return this.hooks.createModuleHotContext(moduleId);\n    }\n    throw new Error('createModuleHotContext requires installed hooks or an override');\n  }\n\n  /** @internal */\n  // @ts-expect-error The variable will be injected at build time.\n  __toESM = __toESM;\n  /** @internal */\n  // @ts-expect-error The variable will be injected at build time.\n  __toCommonJS = __toCommonJS;\n  /** @internal */\n  // @ts-expect-error The variable will be injected at build time.\n  __exportAll = __exportAll;\n  /** @internal */\n  // @ts-expect-error The variable will be injected at build time.\n  __reExport = __reExport;\n}\n\n// @ts-check\n\n/** @import { DevRuntime } from './runtime-extra-dev-common.js' */\n\n/** @type {typeof DevRuntime} */\n// @ts-expect-error -- there's no way to declare a variable by JSDoc\nvar BaseDevRuntime = DevRuntime;\n\nclass ModuleHotContext {\n  /**\n   * @type {{ deps: [string], fn: (moduleExports: Record<string, any>[]) => void }[]}\n   */\n  acceptCallbacks = [];\n  /**\n   * @param {string} moduleId\n   * @param {InstanceType<BaseDevRuntime>} devRuntime\n   */\n  constructor(moduleId, devRuntime) {\n    this.moduleId = moduleId;\n    this.devRuntime = devRuntime;\n  }\n\n  /**\n   * @overload\n   * @param {(mod: Record<string, any>) => void} cb\n   * @returns {void}\n   */\n  /**\n   * @param {...any} args\n   * @returns {void}\n   */\n  accept(...args) {\n    if (args.length === 1) {\n      const [cb] = /** @type {[(mod: Record<string, any>) => void]} */ (args);\n      const acceptingPath = this.moduleId;\n      this.acceptCallbacks.push({\n        deps: [acceptingPath],\n        fn: cb,\n      });\n    } else if (args.length === 0) {}\n    else {\n      throw new Error('Invalid arguments for `import.meta.hot.accept`');\n    }\n  }\n\n  invalidate() {\n    socket.send(JSON.stringify({\n      type: 'hmr:invalidate',\n      moduleId: this.moduleId,\n    }));\n  }\n}\n\n/** @param {string} reason */\nfunction reload(reason) {\n  console.log(`[hmr]: Full reload required (${reason}), reloading page`);\n  if (typeof location !== 'undefined') {\n    location.reload();\n  } else {\n    console.log('[hmr]: location is undefined, cannot reload page');\n  }\n}\n\nconst RELOAD_GUARD_KEY = '__rolldown_hmr_reload__';\nconst RELOAD_GUARD_MS = 5000;\n\n/**\n * Reloads, unless the page already reloaded for the same reason in the last few seconds. Such a\n * page would only get the same answer again, for example while the full build after an engine\n * full reload keeps failing, and it would reload forever.\n * @param {string} reason\n */\nfunction reloadUnlessRepeated(reason) {\n  const now = Date.now();\n  /** @type {{ reason: string, time: number } | null} */\n  let last = null;\n  try {\n    last = JSON.parse(sessionStorage.getItem(RELOAD_GUARD_KEY) ?? 'null');\n  } catch {}\n  if (last?.reason === reason && now - last.time < RELOAD_GUARD_MS) {\n    console.warn(\n      `[hmr]: Full reload required (${reason}), but the page just reloaded for it. Waiting for the next update.`,\n    );\n    return;\n  }\n  try {\n    sessionStorage.setItem(RELOAD_GUARD_KEY, JSON.stringify({ reason, time: now }));\n  } catch {}\n  reload(reason);\n}\n\n// The client that `dev()` uses when no `implement` is given. It has no boundary walk, so every\n// push reloads the page. It cannot learn the generation of the output it loaded, so its requests\n// leave out `g`, and the engine fills in the generation of its last output.\n// Limits:\n// - It does not handle a closed socket, a reconnect, or a page restored from the back/forward\n//   cache, and it ignores the changes a catch-up brings (`notifyCaughtUp` does nothing here). So\n//   a page that missed pushes while the same engine kept updating can run old code without a\n//   reload. A page of a restarted engine still reloads: its epoch does not match.\n// - A reload gets new code only when the server rebuilds a stale output before it serves the\n//   page (`ensureLatestBuildOutput`).\n// - After it skips a repeated reload, the page waits for the next push. A page whose socket is\n//   closed then keeps its old code until the user reloads it.\n// Hosts that need more use their own client, as Vite does.\nclass DefaultDevRuntime extends BaseDevRuntime {\n  knownGen = -1;\n  /**\n   * @type {Map<string, ModuleHotContext>}\n   */\n  moduleHotContexts = new Map();\n  /**\n   * @override\n   * @param {string} moduleId\n   */\n  createModuleHotContext(moduleId) {\n    const hotContext = new ModuleHotContext(moduleId, this);\n    this.moduleHotContexts.set(moduleId, hotContext);\n    return hotContext;\n  }\n\n  /**\n   * @override\n   * @param {string} reason\n   */\n  reloadNeeded(reason) {\n    const first = this.reloadReason === undefined;\n    super.reloadNeeded(reason);\n    if (first) reloadUnlessRepeated(reason);\n  }\n}\n\nconsole.debug('HMR runtime loaded', '$ADDR');\n// The dev server tells connections apart by this id.\nconst clientId = crypto.randomUUID();\nconst addr = new URL('ws://$ADDR');\naddr.searchParams.set('clientId', clientId);\n\nconst socket = new WebSocket(addr);\n\n/** @type {InstanceType<BaseDevRuntime>} */\nconst runtime = (/** @type {any} */ (globalThis)).__rolldown_runtime__ ??=\n  new DefaultDevRuntime(clientId);\n\n/** @param {MessageEvent} event */\nsocket.onmessage = (event) => {\n  const data = JSON.parse(event.data);\n  console.debug('Received message:', data);\n  if (data.type === 'connected') {\n    // Server acknowledged the connection\n    console.debug('[hmr]: Connection established with server');\n  } else if (data.type === 'hmr:update') {\n    // This runtime has no boundary walk, so it cannot apply an update. It marks the modules\n    // stale, so a lazy payload that arrives late cannot install old factories, and then reloads.\n    // A node process cannot reload: its dev server restarts it.\n    runtime.markStale(data.staleIds, data.gen);\n    if (typeof location !== 'undefined') {\n      location.reload();\n    } else {\n      console.debug('[hmr]: Update received, waiting for a restart');\n    }\n  } else if (data.type === 'hmr:reload') {\n    reload('the server sent a reload');\n  }\n};\n".replaceAll("$ADDR", `${host}:${port}`);
}
// src/utils/bindingify-input-options.ts
function bindingifyInputOptions(rawPlugins, inputOptions, outputOptions, pluginContextData, normalizedOutputPlugins, onLog, logLevel, watchMode, timings) {
	const plugins = rawPlugins.map((plugin) => {
		if (isBuiltinPlugin(plugin)) switch (plugin.name) {
			case "builtin:vite-manifest": return bindingifyManifestPlugin(plugin, pluginContextData);
			default: return bindingifyBuiltInPlugin(plugin);
		}
		return bindingifyPlugin(plugin, inputOptions, outputOptions, pluginContextData, normalizedOutputPlugins, onLog, logLevel, watchMode, timings);
	});
	const normalizedTransform = normalizeTransformOptions(inputOptions);
	const treeshake = bindingifyTreeshakeOptions(inputOptions.treeshake, timings);
	pluginContextData.moduleSideEffectsOption = typeof treeshake?.moduleSideEffects === "function" ? treeshake.moduleSideEffects : void 0;
	return {
		input: bindingifyInput(inputOptions.input),
		plugins,
		cwd: inputOptions.cwd ?? process.cwd(),
		external: bindingifyExternal(inputOptions.external, timings),
		resolve: bindingifyResolve(inputOptions.resolve),
		platform: inputOptions.platform,
		shimMissingExports: inputOptions.shimMissingExports,
		logLevel: bindingifyLogLevel(logLevel),
		onLog: (level, log) => {
			if (log.jsLogJson != null) onLog(level, JSON.parse(log.jsLogJson));
			else onLog(level, log);
		},
		treeshake,
		moduleTypes: inputOptions.moduleTypes,
		define: normalizedTransform.define,
		inject: bindingifyInject(normalizedTransform.inject),
		experimental: bindingifyExperimental(inputOptions.experimental, watchMode),
		profilerNames: outputOptions.generatedCode?.profilerNames,
		transform: normalizedTransform.oxcTransformOptions,
		watch: bindingifyWatch(inputOptions.watch),
		dropLabels: normalizedTransform.dropLabels,
		keepNames: outputOptions.keepNames,
		checks: inputOptions.checks,
		pluginTimings: timings ? () => summarizePluginTimings(inputOptions) : void 0,
		makeAbsoluteExternalsRelative: bindingifyMakeAbsoluteExternalsRelative(inputOptions.makeAbsoluteExternalsRelative),
		devtools: inputOptions.devtools,
		invalidateJsSideCache: pluginContextData.clear.bind(pluginContextData),
		resetJsModuleOptions: pluginContextData.resetModuleOptions.bind(pluginContextData),
		createJsModuleOptions: pluginContextData.createModuleOptions.bind(pluginContextData),
		preserveEntrySignatures: bindingifyPreserveEntrySignatures(inputOptions.preserveEntrySignatures),
		optimization: inputOptions.optimization,
		context: inputOptions.context,
		tsconfig: inputOptions.resolve?.tsconfigFilename ?? inputOptions.tsconfig
	};
}
function bindingifyDevMode(devMode) {
	if (devMode) {
		if (typeof devMode === "boolean") return devMode ? { implement: getDefaultDevRuntime() } : void 0;
		const { host, port, ...rest } = devMode;
		return {
			...rest,
			implement: rest.implement ?? getDefaultDevRuntime(host, port)
		};
	}
}
function bindingifyAttachDebugInfo(attachDebugInfo) {
	switch (attachDebugInfo) {
		case void 0: return;
		case "full": return import_binding.BindingAttachDebugInfo.Full;
		case "simple": return import_binding.BindingAttachDebugInfo.Simple;
		case "none": return import_binding.BindingAttachDebugInfo.None;
	}
}
function bindingifyExternal(external, timings) {
	if (external) {
		if (typeof external === "function") {
			const measured = measureHookCost(timings, INPUT_OPTIONS_OWNER, "external", external);
			return (id, importer, isResolved) => {
				if (id.startsWith("\0")) return false;
				return measured(id, importer, isResolved) ?? false;
			};
		}
		return arraify(external);
	}
}
function bindingifyExperimental(experimental, watchMode) {
	let chunkModulesOrder = import_binding.BindingChunkModuleOrderBy.ExecOrder;
	if (experimental?.chunkModulesOrder) switch (experimental.chunkModulesOrder) {
		case "exec-order":
			chunkModulesOrder = import_binding.BindingChunkModuleOrderBy.ExecOrder;
			break;
		case "module-id":
			chunkModulesOrder = import_binding.BindingChunkModuleOrderBy.ModuleId;
			break;
		default: throw new Error(`Unexpected chunkModulesOrder: ${experimental.chunkModulesOrder}`);
	}
	const chunkImportMap = experimental?.chunkImportMap;
	return {
		viteMode: experimental?.viteMode,
		resolveNewUrlToAsset: experimental?.resolveNewUrlToAsset,
		devMode: bindingifyDevMode(experimental?.devMode),
		attachDebugInfo: bindingifyAttachDebugInfo(experimental?.attachDebugInfo),
		chunkModulesOrder,
		chunkImportMap: typeof chunkImportMap === "object" ? {
			...chunkImportMap,
			include: normalizedStringOrRegex(chunkImportMap.include)
		} : chunkImportMap,
		onDemandWrapping: experimental?.onDemandWrapping,
		incrementalBuild: experimental?.incrementalBuild,
		chunkOptimization: experimental?.chunkOptimization,
		lazyBarrel: experimental?.lazyBarrel,
		importAttributes: experimental?.importAttributes,
		importDefer: experimental?.importDefer,
		cache: bindingifyExperimentalCache(experimental?.cache, watchMode),
		wasmSourcePhase: experimental?.wasmSourcePhase
	};
}
function bindingifyExperimentalCache(cache, watchMode) {
	if (cache === void 0 || cache === false) return;
	if (typeof cache !== "object" || cache === null) throw new Error(`Invalid \`experimental.cache\` option: expected \`false\` or an object with a \`dir\` property, but received ${JSON.stringify(cache)}. Rolldown has no default cache directory.`);
	return {
		dir: cache.dir,
		maxAge: cache.maxAge,
		cacheKey: cache.cacheKey,
		buildDependencies: cache.buildDependencies,
		assumeUnchanged: normalizedStringOrRegex(cache.assumeUnchanged),
		assumeCacheableHooks: cache.assumeCacheableHooks,
		watchMode,
		packageVersion: VERSION
	};
}
function bindingifyResolve(resolve) {
	const yarnPnp = typeof process === "object" && !!process.versions?.pnp;
	if (resolve) {
		const { alias, extensionAlias, ...rest } = resolve;
		return {
			alias: alias ? Object.entries(alias).map(([name, replacement]) => ({
				find: name,
				replacements: replacement === false ? [void 0] : arraify(replacement)
			})) : void 0,
			extensionAlias: extensionAlias ? Object.entries(extensionAlias).map(([name, value]) => ({
				target: name,
				replacements: value
			})) : void 0,
			yarnPnp,
			...rest
		};
	} else return { yarnPnp };
}
function bindingifyLogLevel(logLevel) {
	switch (logLevel) {
		case "silent": return import_binding.BindingLogLevel.Silent;
		case "debug": return import_binding.BindingLogLevel.Debug;
		case "warn": return import_binding.BindingLogLevel.Warn;
		case "info": return import_binding.BindingLogLevel.Info;
		default: throw new Error(`Unexpected log level: ${logLevel}`);
	}
}
function bindingifyInput(input) {
	if (input === void 0) return [];
	if (typeof input === "string") return [{ import: input }];
	if (Array.isArray(input)) return input.map((src) => ({ import: src }));
	return Object.entries(input).map(([name, import_path]) => {
		return {
			name,
			import: import_path
		};
	});
}
function bindingifyWatch(watch) {
	if (watch) return {
		buildDelay: watch.buildDelay,
		skipWrite: watch.skipWrite,
		watcher: watch.watcher,
		include: normalizedStringOrRegex(watch.include),
		exclude: normalizedStringOrRegex(watch.exclude),
		onInvalidate: (...args) => watch.onInvalidate?.(...args)
	};
}
function bindingifyTreeshakeOptions(config, timings) {
	if (config === false) return;
	if (config === true || config === void 0) return { moduleSideEffects: true };
	let normalizedConfig = {
		moduleSideEffects: true,
		annotations: config.annotations,
		manualPureFunctions: config.manualPureFunctions,
		unknownGlobalSideEffects: config.unknownGlobalSideEffects,
		invalidImportSideEffects: config.invalidImportSideEffects,
		commonjs: config.commonjs
	};
	switch (config.propertyReadSideEffects) {
		case "always":
			normalizedConfig.propertyReadSideEffects = import_binding.BindingPropertyReadSideEffects.Always;
			break;
		case false: normalizedConfig.propertyReadSideEffects = import_binding.BindingPropertyReadSideEffects.False;
	}
	switch (config.propertyWriteSideEffects) {
		case "always":
			normalizedConfig.propertyWriteSideEffects = import_binding.BindingPropertyWriteSideEffects.Always;
			break;
		case false: normalizedConfig.propertyWriteSideEffects = import_binding.BindingPropertyWriteSideEffects.False;
	}
	if (config.moduleSideEffects === void 0) normalizedConfig.moduleSideEffects = true;
	else if (config.moduleSideEffects === "no-external") normalizedConfig.moduleSideEffects = [{
		external: true,
		sideEffects: false
	}, {
		external: false,
		sideEffects: true
	}];
	else normalizedConfig.moduleSideEffects = measureIfFunction(timings, INPUT_OPTIONS_OWNER, "treeshake.moduleSideEffects", config.moduleSideEffects);
	return normalizedConfig;
}
function bindingifyMakeAbsoluteExternalsRelative(makeAbsoluteExternalsRelative) {
	if (makeAbsoluteExternalsRelative === "ifRelativeSource") return { type: "IfRelativeSource" };
	if (typeof makeAbsoluteExternalsRelative === "boolean") return {
		type: "Bool",
		field0: makeAbsoluteExternalsRelative
	};
}
function bindingifyPreserveEntrySignatures(preserveEntrySignatures) {
	if (preserveEntrySignatures == void 0) return;
	else if (typeof preserveEntrySignatures === "string") return {
		type: "String",
		field0: preserveEntrySignatures
	};
	else return {
		type: "Bool",
		field0: preserveEntrySignatures
	};
}
// src/types/chunking-context.ts
var ChunkingContextImpl = class {
	context;
	pluginContextData;
	moduleInfoCache = /* @__PURE__ */ new Map();
	constructor(context, pluginContextData) {
		this.context = context;
		this.pluginContextData = pluginContextData;
	}
	clearModuleInfoCache() {
		this.moduleInfoCache = void 0;
	}
	getModuleInfo(moduleId) {
		const cached = this.moduleInfoCache?.get(moduleId);
		if (cached) return cached;
		const bindingInfo = this.context.getModuleInfo(moduleId);
		if (bindingInfo) {
			const info = transformModuleInfo(bindingInfo, this.pluginContextData.getModuleOption(moduleId), this.context, this.pluginContextData.moduleSideEffectsOption, (id) => this.pluginContextData.warnWriteAfterBuildEnd(id));
			this.moduleInfoCache?.set(moduleId, info);
			return info;
		}
		return null;
	}
};
// src/utils/bindingify-output-options.ts
function bindingifyOutputOptions(outputOptions, pluginContextData, onLog, timings) {
	const { dir, charset, format, exports, hashCharacters, sourcemap, sourcemapBaseUrl, sourcemapDebugIds, sourcemapFileNames, sourcemapExcludeSources, sourcemapIgnoreList, sourcemapPathTransform, name, assetFileNames, entryFileNames, chunkFileNames, banner, footer, postBanner, postFooter, intro, outro, esModule, globals, paths, generatedCode, file, sanitizeFileName, preserveModules, virtualDirname, legalComments, comments, preserveModulesRoot, manualChunks, topLevelVar, cleanDir, strictExecutionOrder } = outputOptions;
	const codeSplitting = outputOptions.codeSplitting;
	const hasDeprecatedInlineChunks = codeSplitting != null && typeof codeSplitting === "object" && "experimentalInlineCommonChunks" in codeSplitting;
	if (legalComments != null) logger.warn("`legalComments` option is deprecated, please use `comments.legal` instead.");
	const { inlineDynamicImports, advancedChunks } = bindingifyCodeSplitting(codeSplitting, outputOptions.inlineDynamicImports, outputOptions.advancedChunks, manualChunks, pluginContextData, onLog, timings, hasDeprecatedInlineChunks);
	return {
		dir,
		charset,
		file: file == null ? void 0 : file,
		format: bindingifyFormat(format),
		exports,
		hashCharacters,
		sourcemap: bindingifySourcemap(sourcemap),
		sourcemapBaseUrl,
		sourcemapDebugIds,
		sourcemapFileNames: measureIfFunction(timings, OUTPUT_OPTIONS_OWNER, "sourcemapFileNames", sourcemapFileNames),
		sourcemapExcludeSources,
		sourcemapIgnoreList: batchSourcemapIgnoreList(measureIfFunction(timings, OUTPUT_OPTIONS_OWNER, "sourcemapIgnoreList", sourcemapIgnoreList ?? /node_modules/)),
		sourcemapPathTransform: batchSourcemapPathTransform(measureIfFunction(timings, OUTPUT_OPTIONS_OWNER, "sourcemapPathTransform", sourcemapPathTransform)),
		banner: bindingifyAddon(banner, "banner", timings),
		footer: bindingifyAddon(footer, "footer", timings),
		postBanner: bindingifyAddon(postBanner, "postBanner", timings),
		postFooter: bindingifyAddon(postFooter, "postFooter", timings),
		intro: bindingifyAddon(intro, "intro", timings),
		outro: bindingifyAddon(outro, "outro", timings),
		extend: outputOptions.extend,
		globals: measureIfFunction(timings, OUTPUT_OPTIONS_OWNER, "globals", globals),
		paths: measureIfFunction(timings, OUTPUT_OPTIONS_OWNER, "paths", paths),
		generatedCode,
		esModule,
		name,
		assetFileNames: bindingifyAssetFilenames(assetFileNames),
		entryFileNames: measureIfFunction(timings, OUTPUT_OPTIONS_OWNER, "entryFileNames", entryFileNames),
		chunkFileNames: measureIfFunction(timings, OUTPUT_OPTIONS_OWNER, "chunkFileNames", chunkFileNames),
		plugins: [],
		minify: outputOptions.minify,
		externalLiveBindings: outputOptions.externalLiveBindings,
		inlineDynamicImports,
		dynamicImportInCjs: outputOptions.dynamicImportInCjs,
		manualCodeSplitting: advancedChunks,
		polyfillRequire: outputOptions.polyfillRequire,
		sanitizeFileName,
		preserveModules,
		virtualDirname,
		legalComments,
		comments: bindingifyComments(comments),
		preserveModulesRoot,
		topLevelVar,
		minifyInternalExports: outputOptions.minifyInternalExports,
		cleanDir,
		strictExecutionOrder,
		strict: outputOptions.strict
	};
}
function bindingifyAddon(configAddon, name, timings) {
	if (configAddon == null || configAddon === "") return;
	if (typeof configAddon === "function") {
		const measured = measureHookCost(timings, OUTPUT_OPTIONS_OWNER, name, configAddon);
		return async (chunk) => measured(transformRenderedChunk(chunk));
	}
	return configAddon;
}
function bindingifyFormat(format) {
	switch (format) {
		case void 0:
		case "es":
		case "esm":
		case "module": return "es";
		case "cjs":
		case "commonjs": return "cjs";
		case "iife": return "iife";
		case "umd": return "umd";
		default: unimplemented(`output.format: ${format}`);
	}
}
function bindingifySourcemap(sourcemap) {
	switch (sourcemap) {
		case true: return "file";
		case "inline": return "inline";
		case false:
		case void 0: return;
		case "hidden": return "hidden";
		default: throw new Error(`unknown sourcemap: ${sourcemap}`);
	}
}
function bindingifyAssetFilenames(assetFileNames) {
	if (typeof assetFileNames === "function") return (asset) => {
		return assetFileNames({
			name: asset.name,
			names: asset.names,
			originalFileName: asset.originalFileName,
			originalFileNames: asset.originalFileNames,
			source: transformAssetSource(asset.source),
			type: "asset"
		});
	};
	return assetFileNames;
}
function bindingifyComments(comments) {
	if (comments == null) return;
	if (typeof comments === "boolean") return comments;
	return comments;
}
function validateManualChunks(manualChunks) {
	if (typeof manualChunks === "function") return;
	if (Object.prototype.toString.call(manualChunks) === "[object Object]") throw new Error("Invalid value for \"output.manualChunks\": the object form is not supported. Use \"output.codeSplitting.groups\" instead. See https://rolldown.rs/in-depth/manual-code-splitting");
	throw new Error(`Invalid value for "output.manualChunks": expected a function, received ${Array.isArray(manualChunks) ? "array" : typeof manualChunks}.`);
}
function bindingifyCodeSplitting(codeSplitting, inlineDynamicImportsOption, advancedChunks, manualChunks, pluginContextData, onLog, timings, hasDeprecatedInlineChunks) {
	let inlineDynamicImports;
	let effectiveChunksOption;
	let migratedManualChunksGroup;
	let chunksOptionName = "codeSplitting";
	if (codeSplitting === false) {
		if (inlineDynamicImportsOption != null) logger.warn("`inlineDynamicImports` option is ignored because `codeSplitting: false` is set.");
		if (manualChunks != null) throw new Error("Invalid configuration: \"output.manualChunks\" cannot be used when \"output.codeSplitting\" is set to false.");
		if (advancedChunks != null) logger.warn("`advancedChunks` option is ignored because `codeSplitting` is set to `false`.");
		return {
			inlineDynamicImports: true,
			advancedChunks: void 0
		};
	} else if (codeSplitting === true) {
		if (inlineDynamicImportsOption != null) logger.warn("`inlineDynamicImports` option is ignored because `codeSplitting: true` is set.");
	} else if (codeSplitting == null) {
		if (inlineDynamicImportsOption != null) {
			logger.warn("`inlineDynamicImports` option is deprecated, please use `codeSplitting: false` instead.");
			inlineDynamicImports = inlineDynamicImportsOption;
		}
	} else {
		effectiveChunksOption = codeSplitting;
		chunksOptionName = "codeSplitting";
		if (inlineDynamicImportsOption != null) logger.warn("`inlineDynamicImports` option is ignored because the `codeSplitting` option is specified.");
	}
	if (inlineDynamicImports === true && manualChunks != null) throw new Error("Invalid value \"true\" for option \"output.inlineDynamicImports\" - this option is not supported for \"output.manualChunks\".");
	if (effectiveChunksOption == null) {
		if (advancedChunks != null) {
			logger.warn("`advancedChunks` option is deprecated, please use `codeSplitting` instead.");
			effectiveChunksOption = advancedChunks;
			chunksOptionName = "advancedChunks";
		}
	} else if (advancedChunks != null) logger.warn("`advancedChunks` option is ignored because the `codeSplitting` option is specified.");
	if (manualChunks != null && effectiveChunksOption != null) logger.warn("`manualChunks` option is ignored because the `codeSplitting` option is specified.");
	else if (manualChunks != null) {
		validateManualChunks(manualChunks);
		chunksOptionName = "manualChunks";
		migratedManualChunksGroup = { name(moduleId, ctx) {
			return manualChunks(moduleId, { getModuleInfo: (id) => ctx.getModuleInfo(id) });
		} };
		effectiveChunksOption = { groups: [migratedManualChunksGroup] };
	}
	if (inlineDynamicImports === true && effectiveChunksOption != null) {
		logger.warn("`advancedChunks` option is ignored because `inlineDynamicImports: true` disables code splitting.");
		effectiveChunksOption = void 0;
	}
	let advancedChunksResult;
	if (effectiveChunksOption != null) {
		const options = effectiveChunksOption;
		const { groups } = options;
		let inlineChunks = chunksOptionName === "advancedChunks" ? options.experimentalInlineCommonChunks : options.inlineChunks;
		if (hasDeprecatedInlineChunks) {
			if (inlineChunks === void 0) {
				logger.warn("`output.codeSplitting.experimentalInlineCommonChunks` is deprecated. Use `output.codeSplitting.inlineChunks`.");
				inlineChunks = options.experimentalInlineCommonChunks;
			} else logger.warn("`output.codeSplitting.experimentalInlineCommonChunks` is ignored because `output.codeSplitting.inlineChunks` is set.");
		}
		const restOptions = Object.fromEntries(Object.keys(options).filter((key) => key !== "groups" && key !== "inlineChunks" && key !== "experimentalInlineCommonChunks").map((key) => [key, options[key]]));
		let chunkingContext;
		const getChunkingContext = (bindingContext) => chunkingContext ??= new ChunkingContextImpl(bindingContext, pluginContextData);
		advancedChunksResult = {
			...restOptions,
			experimentalInlineCommonChunks: inlineChunks == null ? void 0 : {
				maxSize: inlineChunks.maxSize,
				maxDuplicatedSize: inlineChunks.maxDuplicatedSize,
				exclude: inlineChunks.exclude == null ? void 0 : arraify(inlineChunks.exclude).map((matcher) => typeof matcher === "function" ? batchTest(measureHookCost(timings, OUTPUT_OPTIONS_OWNER, "codeSplitting.inlineChunks.exclude", matcher), "output.codeSplitting.inlineChunks.exclude") : matcher)
			},
			internalInvalidateModuleInfoCache: () => {
				chunkingContext?.clearModuleInfoCache();
				chunkingContext = void 0;
			},
			groups: groups?.map((group, index) => {
				const { debugName, name, test, ...restGroup } = group;
				const timingKey = group === migratedManualChunksGroup ? manualChunks ?? group : group;
				const timingOwner = timings === void 0 ? OUTPUT_OPTIONS_OWNER : {
					...OUTPUT_OPTIONS_OWNER,
					key: timingKey
				};
				const groupName = `${chunksOptionName} groups[${index}]`;
				let testTimingName = `${groupName}.test`;
				let nameTimingName = `${groupName}.name`;
				if (timings !== void 0) {
					if (chunksOptionName === "manualChunks") nameTimingName = "manualChunks";
					else {
						const label = debugName ?? (typeof name === "string" ? name : void 0);
						if (label === void 0) {
							if (typeof name === "function" && !timings.warnedMissingGroupLabels.has(timingKey)) {
								timings.warnedMissingGroupLabels.add(timingKey);
								onLog(LOG_LEVEL_WARN, logMissingCodeSplittingGroupDebugName(`output.${chunksOptionName}.groups[${index}]`));
							}
						} else {
							const labelSuffix = ` ${JSON.stringify(label)}`;
							testTimingName = `${groupName}.test${labelSuffix}`;
							nameTimingName = `${groupName}.name${labelSuffix}`;
						}
					}
				}
				return {
					...restGroup,
					test: typeof test === "function" ? batchTest(measureHookCost(timings, timingOwner, testTimingName, test)) : test,
					name: typeof name === "function" ? batchName(measureHookCost(timings, timingOwner, nameTimingName, name), getChunkingContext) : name
				};
			})
		};
	}
	return {
		inlineDynamicImports,
		advancedChunks: advancedChunksResult
	};
}
/**
* Wraps a per-id `test` in the batched shim that the binding expects.
*
* The loop runs in JS so that a group makes one napi crossing, not one per module.
*
* The result is a `Uint8Array`, which crosses as a buffer instead of one tagged value per id.
*/
function batchTest(test, optionName = "output.codeSplitting.groups[].test") {
	return (ids) => {
		const results = new Uint8Array(ids.length);
		for (let index = 0; index < ids.length; index++) {
			const result = test(ids[index]);
			if (result != null && typeof result !== "boolean") throw new TypeError(`\`${optionName}\` returned ${typeof result} for module "${ids[index]}", but expected a boolean, null or undefined.`);
			results[index] = result === true ? 1 : 0;
		}
		return results;
	};
}
/**
* This is the `name` equivalent of {@linkcode batchTest}. All groups in a chunking pass share
* a context so repeated module queries reuse their JavaScript values.
*/
function batchName(name, getChunkingContext) {
	return (ids, bindingContext) => {
		const context = getChunkingContext(bindingContext);
		const results = [];
		for (let index = 0; index < ids.length; index++) {
			const result = name(ids[index], context);
			if (result != null && typeof result !== "string") throw new TypeError(`\`output.codeSplitting.groups[].name\` returned ${typeof result} for module "${ids[index]}", but expected a string, null or undefined.`);
			results.push(result);
		}
		return results;
	};
}
/**
* Wraps a per-source `sourcemapIgnoreList` in the batched shim that the binding expects.
*
* The loop runs in JS so that a sourcemap makes one napi crossing, not one per source. The old
* Rust loop also awaited each call before it started the next.
*
* The result is a `Uint8Array`, which crosses as a buffer instead of one tagged value per source.
*
* A boolean, string or regular expression passes through. Rust reads those without a call.
*/
function batchSourcemapIgnoreList(ignoreList) {
	if (typeof ignoreList !== "function") return ignoreList;
	return (sources, sourcemapPath) => {
		const results = new Uint8Array(sources.length);
		for (let index = 0; index < sources.length; index++) {
			const result = ignoreList(sources[index], sourcemapPath);
			if (typeof result !== "boolean") throw new TypeError(`\`output.sourcemapIgnoreList\` returned ${typeof result} for source "${sources[index]}", but expected a boolean.`);
			results[index] = result ? 1 : 0;
		}
		return results;
	};
}
/**
* The `sourcemapPathTransform` counterpart of {@linkcode batchSourcemapIgnoreList}.
*
* A path cannot be reduced to a byte, so this batch is still an array of strings. napi reports the
* type of the array, not of the bad element, so the check runs here.
*/
function batchSourcemapPathTransform(pathTransform) {
	if (typeof pathTransform !== "function") return pathTransform;
	return (sources, sourcemapPath) => {
		const results = [];
		for (let index = 0; index < sources.length; index++) {
			const result = pathTransform(sources[index], sourcemapPath);
			if (typeof result !== "string") throw new TypeError(`\`output.sourcemapPathTransform\` returned ${typeof result} for source "${sources[index]}", but expected a string.`);
			results.push(result);
		}
		return results;
	};
}
// src/utils/create-bundler-option.ts
async function createBundlerOptions(inputOptions, outputOptions, watchMode, measureTimings = false) {
	const inputPlugins = await normalizePluginOption(inputOptions.plugins);
	const outputPlugins = await normalizePluginOption(outputOptions.plugins);
	const logLevel = inputOptions.logLevel || "info";
	const onLog = getLogger(getObjectPlugins(inputPlugins), getOnLog(inputOptions, logLevel), logLevel, watchMode);
	outputOptions = PluginDriver.callOutputOptionsHook([...inputPlugins, ...outputPlugins], outputOptions, onLog, logLevel, watchMode);
	const hookOutputPlugins = await normalizePluginOption(outputOptions.plugins);
	const normalizedInputPlugins = normalizePlugins(inputPlugins, ANONYMOUS_PLUGIN_PREFIX);
	const normalizedOutputPlugins = normalizePlugins(hookOutputPlugins, ANONYMOUS_OUTPUT_PLUGIN_PREFIX);
	let plugins = [...normalizedInputPlugins, ...checkOutputPluginOption(normalizedOutputPlugins, onLog)];
	const timings = measureTimings && (inputOptions.checks?.bundlerTimings ?? inputOptions.checks?.pluginTimings ?? true) ? pluginTimingsRecorderFor(inputOptions) : void 0;
	if (timings) outputOptions = {
		...outputOptions,
		assetFileNames: measureIfFunction(timings, OUTPUT_OPTIONS_OWNER, "assetFileNames", outputOptions.assetFileNames),
		sanitizeFileName: measureIfFunction(timings, OUTPUT_OPTIONS_OWNER, "sanitizeFileName", outputOptions.sanitizeFileName)
	};
	if (inputOptions.experimental?.strictExecutionOrder !== void 0) console.warn("`experimental.strictExecutionOrder` has been stabilized and moved to `output.strictExecutionOrder`. Please update your configuration.");
	const pluginContextData = new PluginContextData(onLog, outputOptions, normalizedInputPlugins, normalizedOutputPlugins);
	pluginContextData.importAttributes = inputOptions.experimental?.importAttributes ?? false;
	pluginContextData.persistentCache = !!inputOptions.experimental?.cache;
	return {
		inputOptions: bindingifyInputOptions(plugins, inputOptions, outputOptions, pluginContextData, normalizedOutputPlugins, onLog, logLevel, watchMode, timings),
		outputOptions: bindingifyOutputOptions(outputOptions, pluginContextData, onLog, timings)
	};
}
export { OutputAssetImpl as a, PlainObjectLike as c, OutputChunkImpl as i, PluginDriver as l, RolldownMagicString as n, __decorate as o, transformToRollupOutput as r, lazyProp as s, createBundlerOptions as t };
