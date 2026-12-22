import { isMainThread } from "node:worker_threads";
import { i as __toESM, t as require_binding } from "./shared/binding-CxpXjeYW.mjs";
import { t as onExit } from "./shared/signal-exit-8PdWDsY6.mjs";
import { h as VERSION } from "./shared/logs-YVgfvY5x.mjs";
import { t as rolldown } from "./shared/rolldown-B338efnl.mjs";
import { t as watch } from "./shared/watch-CzU3ImqQ.mjs";
import { n as RolldownMagicString } from "./shared/create-bundler-option-BpnDeInM.mjs";
import { t as defineConfig } from "./shared/define-config-BQBrxnNZ.mjs";
// src/setup.ts
var import_binding = /* @__PURE__ */ __toESM(require_binding(), 1);
if (isMainThread) {
	const subscriberGuard = (0, import_binding.initTraceSubscriber)();
	if (subscriberGuard) onExit(() => {
		subscriberGuard.close();
	});
}
// src/constants/index.ts
/**
* Runtime helper module ID
*/
const RUNTIME_MODULE_ID = "\0rolldown/runtime.js";
// src/api/build.ts
/**
* The API similar to esbuild's `build` function.
*
* @example
* ```js
* import { build } from 'rolldown';
*
* const result = await build({
*   input: 'src/main.js',
*   output: {
*     file: 'bundle.js',
*   },
* });
* console.log(result);
* ```
*
* @experimental
* @category Programmatic APIs
*/
async function build(options) {
	if (Array.isArray(options)) return Promise.all(options.map((opts) => build(opts)));
	else {
		const { output, write = true, ...inputOptions } = options;
		if (inputOptions.watch) console.warn("`watch` option is ignored because `build()` does not support watch mode. Please use the `watch()` API instead.");
		const build = await rolldown(inputOptions);
		try {
			if (write) return await build.write(output);
			else return await build.generate(output);
		} finally {
			await build.close();
		}
	}
}
export { RUNTIME_MODULE_ID, RolldownMagicString, VERSION, build, defineConfig, rolldown, watch };
