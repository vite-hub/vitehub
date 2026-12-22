import { a as RolldownLog } from "./logging-D0ofgIMY.mjs";
import { B as MinifyOptions$1, J as SourceMap, V as MinifyResult$1, X as TsconfigCache$1, c as BindingEnhancedTransformOptions, l as BindingEnhancedTransformResult, w as BindingTsconfigResult } from "./parse-CYci8h60.mjs";
/**
 * Cache for tsconfig resolution to avoid redundant file system operations.
 *
 * The cache stores resolved tsconfig configurations keyed by their file paths.
 * When transforming multiple files in the same project, tsconfig lookups are
 * deduplicated, improving performance.
 * Pass a tsconfig path to use that configuration for every lookup. When the
 * path is omitted, the nearest tsconfig is discovered automatically.
 *
 * @category Utilities
 * @experimental
 * @since 1.0.0-rc.4
 */
declare class TsconfigCache extends TsconfigCache$1 {
  constructor(pathToTsconfig?: string);
}
/** @hidden This is only expected to be used by Vite */
declare function resolveTsconfig(filename: string, cache?: TsconfigCache | null): BindingTsconfigResult | null;
/**
 * Options for minification.
 *
 * @category Utilities
 */
interface MinifyOptions extends MinifyOptions$1 {
  inputMap?: SourceMap;
}
/**
 * The result of minification.
 *
 * @category Utilities
 */
interface MinifyResult extends MinifyResult$1 {}
/**
 * Minify asynchronously.
 *
 * Note: This function can be slower than {@linkcode minifySync} due to the overhead of spawning a thread.
 *
 * @category Utilities
 * @experimental
 * @since 1.0.0-rc.4
 */
declare function minify(filename: string, sourceText: string, options?: MinifyOptions | null): Promise<MinifyResult>;
/**
 * Minify synchronously.
 *
 * @category Utilities
 * @experimental
 * @since 1.0.0-rc.4
 */
declare function minifySync(filename: string, sourceText: string, options?: MinifyOptions | null): MinifyResult;
/**
 * Options for transforming a code.
 *
 * @category Utilities
 */
interface TransformOptions extends BindingEnhancedTransformOptions {}
/**
 * Result of transforming a code.
 *
 * @category Utilities
 */
type TransformResult = Omit<BindingEnhancedTransformResult, "errors" | "warnings"> & {
  errors: Error[];
  warnings: RolldownLog[];
};
/**
 * Transpile a JavaScript or TypeScript into a target ECMAScript version, asynchronously.
 *
 * Note: This function can be slower than `transformSync` due to the overhead of spawning a thread.
 *
 * @param filename The name of the file being transformed. If this is a
 * relative path, consider setting the {@linkcode TransformOptions#cwd} option.
 * @param sourceText The source code to transform.
 * @param options The transform options including tsconfig and inputMap. See {@linkcode TransformOptions} for more information.
 * @param cache Optional tsconfig cache for reusing resolved tsconfig across multiple transforms.
 * Used when `options.tsconfig` is `true` or a path. For a path, construct the
 * cache with the same path.
 *
 * @returns a promise that resolves to an object containing the transformed code,
 * source maps, and any errors that occurred during parsing or transformation.
 *
 * @category Utilities
 * @experimental
 * @since 1.0.0-rc.4
 */
declare function transform(filename: string, sourceText: string, options?: TransformOptions | null, cache?: TsconfigCache | null): Promise<TransformResult>;
/**
 * Transpile a JavaScript or TypeScript into a target ECMAScript version.
 *
 * @param filename The name of the file being transformed. If this is a
 * relative path, consider setting the {@linkcode TransformOptions#cwd} option.
 * @param sourceText The source code to transform.
 * @param options The transform options including tsconfig and inputMap. See {@linkcode TransformOptions} for more information.
 * @param cache Optional tsconfig cache for reusing resolved tsconfig across multiple transforms.
 * Used when `options.tsconfig` is `true` or a path. For a path, construct the
 * cache with the same path.
 *
 * @returns an object containing the transformed code, source maps, and any errors
 * that occurred during parsing or transformation.
 *
 * @category Utilities
 * @experimental
 * @since 1.0.0-rc.4
 */
declare function transformSync(filename: string, sourceText: string, options?: TransformOptions | null, cache?: TsconfigCache | null): TransformResult;
export { MinifyOptions as a, minifySync as c, transformSync as i, TsconfigCache as l, TransformResult as n, MinifyResult as o, transform as r, minify as s, TransformOptions as t, resolveTsconfig as u };