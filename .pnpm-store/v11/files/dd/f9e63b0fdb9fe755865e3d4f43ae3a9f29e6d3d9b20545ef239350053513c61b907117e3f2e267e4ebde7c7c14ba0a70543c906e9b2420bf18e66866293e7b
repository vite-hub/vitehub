import { i as __toESM, r as __exportAll, t as require_binding } from "./binding-CxpXjeYW.mjs";
import { t as aggregateBindingErrorsIntoJsError } from "./error-CU4ae_tH.mjs";
import { l as PluginDriver, t as createBundlerOptions } from "./create-bundler-option-BpnDeInM.mjs";
import { t as arraify } from "./misc-Dz208wMN.mjs";
// src/api/watch/watch-emitter.ts
var WatcherEmitter = class {
	listeners = /* @__PURE__ */ new Map();
	on(event, listener) {
		const listeners = this.listeners.get(event);
		if (listeners) listeners.push(listener);
		else this.listeners.set(event, [listener]);
		return this;
	}
	off(event, listener) {
		const listeners = this.listeners.get(event);
		if (listeners) {
			const index = listeners.indexOf(listener);
			if (index !== -1) listeners.splice(index, 1);
		}
		return this;
	}
	clear(event) {
		this.listeners.delete(event);
	}
	/** Async emit — sequential dispatch so side effects from earlier handlers
	*  (e.g. `event.result.close()` triggering `closeBundle`) are visible to later handlers. */
	async emit(event, ...args) {
		const handlers = this.listeners.get(event);
		if (handlers?.length) for (const h of handlers) await h(...args);
	}
	async close() {}
};
// src/api/watch/watcher.ts
var import_binding = /* @__PURE__ */ __toESM(require_binding(), 1);
function toError(err) {
	try {
		if (err instanceof Error) return err;
		return new Error(String(err));
	} catch {
		try {
			return new Error(Object.prototype.toString.call(err));
		} catch {
			return /* @__PURE__ */ new Error(`[unprintable ${typeof err}]`);
		}
	}
}
async function emitWatcherEvent(emitter, event) {
	try {
		await emitter.emit("event", event);
	} catch (err) {
		console.error("watcher on_event listener error:", err);
	}
}
async function emitSetupErrorEvents(emitter, errors, isClosed) {
	for (const error of errors) {
		if (isClosed()) return;
		await emitWatcherEvent(emitter, {
			code: "ERROR",
			error,
			result: { close: async () => {} }
		});
	}
}
async function emitSetupErrors(emitter, errors, isClosed) {
	if (isClosed()) return;
	await emitWatcherEvent(emitter, { code: "START" });
	await emitSetupErrorEvents(emitter, errors, isClosed);
	if (isClosed()) return;
	await emitWatcherEvent(emitter, { code: "END" });
}
function createEventCallback(emitter, initialFailedSlots, isClosed = () => false) {
	let nextFailedSlot = initialFailedSlots ? 0 : -1;
	const flushFailedSlot = async (slot) => {
		if (!initialFailedSlots || slot < 0 || slot >= initialFailedSlots.length) return;
		await emitSetupErrorEvents(emitter, initialFailedSlots[slot], isClosed);
	};
	return async (event) => {
		switch (event.eventKind()) {
			case "event": {
				const code = event.bundleEventKind();
				if (code === "BUNDLE_END") {
					const { duration, output, result } = event.bundleEndData();
					const bundleEndEvent = {
						code: "BUNDLE_END",
						duration,
						output: [output],
						result
					};
					if (nextFailedSlot >= 0) {
						await emitWatcherEvent(emitter, bundleEndEvent);
						await flushFailedSlot(nextFailedSlot++);
					} else await emitter.emit("event", bundleEndEvent);
				} else if (code === "ERROR") {
					const data = event.bundleErrorData();
					const errorEvent = {
						code: "ERROR",
						error: aggregateBindingErrorsIntoJsError(data.error),
						result: data.result
					};
					if (nextFailedSlot >= 0) {
						await emitWatcherEvent(emitter, errorEvent);
						await flushFailedSlot(nextFailedSlot++);
					} else await emitter.emit("event", errorEvent);
				} else if (code === "START") {
					if (nextFailedSlot === 0) {
						await emitWatcherEvent(emitter, { code: "START" });
						await flushFailedSlot(nextFailedSlot++);
					} else await emitter.emit("event", { code: "START" });
				} else if (code === "END") {
					if (initialFailedSlots && nextFailedSlot >= 0) {
						while (nextFailedSlot < initialFailedSlots.length) await flushFailedSlot(nextFailedSlot++);
						nextFailedSlot = -1;
						if (isClosed()) return;
					}
					await emitter.emit("event", { code: "END" });
				} else await emitter.emit("event", { code });
				break;
			}
			case "change": {
				const { path, kind } = event.watchChangeData();
				await emitter.emit("change", path, { event: kind });
				break;
			}
			case "restart":
				await emitter.emit("restart");
				break;
			case "close": await emitter.emit("close");
		}
	};
}
var Watcher = class {
	closed;
	inner;
	emitter;
	constructor(emitter, inner) {
		this.closed = false;
		this.inner = inner;
		this.emitter = emitter;
		(0, import_binding.startAsyncRuntime)();
		emitter.close = () => this.close();
		process.nextTick(() => this.run());
	}
	async close() {
		if (this.closed) return;
		this.closed = true;
		try {
			await this.inner.close();
		} finally {
			(0, import_binding.shutdownAsyncRuntime)();
		}
	}
	async run() {
		await this.inner.run();
		this.inner.waitForClose();
	}
};
async function createWatcher(emitter, input) {
	let closed = false;
	emitter.close = async () => {
		if (closed) return;
		closed = true;
		await emitter.emit("close");
	};
	const failedSlots = [[]];
	try {
		const options = arraify(input);
		const settled = await Promise.allSettled(options.map((option) => arraify(option.output || {}).map(async (output) => {
			const inputOptions = await PluginDriver.callOptionsHook(option, true);
			return createBundlerOptions(inputOptions, output, true);
		})).flat());
		if (closed) return;
		const validOptions = [];
		let hasFailedTasks = false;
		for (const result of settled) if (result.status === "fulfilled") {
			validOptions.push(result.value);
			failedSlots.push([]);
		} else {
			hasFailedTasks = true;
			failedSlots[failedSlots.length - 1].push(toError(result.reason));
		}
		if (validOptions.length === 0 && hasFailedTasks) {
			const errors = failedSlots[0];
			process.nextTick(() => {
				emitSetupErrors(emitter, errors, () => closed);
			});
			return;
		}
		let watcher;
		const callback = createEventCallback(emitter, hasFailedTasks ? failedSlots : void 0, () => watcher?.closed ?? closed);
		watcher = new Watcher(emitter, new import_binding.BindingWatcher(validOptions, callback));
	} catch (err) {
		if (closed) return;
		const errors = [...failedSlots.flat(), toError(err)];
		process.nextTick(() => {
			emitSetupErrors(emitter, errors, () => closed);
		});
	}
}
// src/api/watch/index.ts
var watch_exports = /* @__PURE__ */ __exportAll({ watch: () => watch });
/**
* The API compatible with Rollup's `watch` function.
*
* This function will rebuild the bundle when it detects that the individual modules have changed on disk.
*
* Note that when using this function, it is your responsibility to call `event.result.close()` in response to the `BUNDLE_END` event to avoid resource leaks.
*
* @param input The watch options object or the list of them.
* @returns A watcher object.
*
* @example
* ```js
* import { watch } from 'rolldown';
*
* const watcher = watch({ /* ... *\/ });
* watcher.on('event', (event) => {
*   if (event.code === 'BUNDLE_END') {
*     console.log(event.duration);
*     event.result.close();
*   }
* });
*
* // Stop watching
* watcher.close();
* ```
*
* @experimental
* @category Programmatic APIs
*/
function watch(input) {
	const emitter = new WatcherEmitter();
	createWatcher(emitter, input);
	return emitter;
}
export { watch_exports as n, watch as t };
