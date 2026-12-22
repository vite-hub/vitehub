/**
 * A module id, or the raw id, the import attributes and the phase it is built from.
 *
 * @category Plugin APIs
 * @since 1.3.0
 */
type UniqueModuleId = string | {
  rawId: string;
  attributes?: Record<string, string>;
  phase?: "evaluation" | "source";
};
/**
 * Builds the module id of `rawId` imported with `attributes`, in the source phase if `phase` is
 * `'source'`. Without attributes and the source phase it is `rawId` itself.
 *
 * @example
 * ```js
 * stringifyModuleId('/src/a.json', { type: 'json' });
 * // → '/src/a.json?attributes=%7B%22type%22%3A%22json%22%7D'
 * stringifyModuleId('/src/a.wasm', undefined, 'source');
 * // → '/src/a.wasm?phase=source'
 * ```
 *
 * @category Utilities
 * @since 1.3.0
 */
declare function stringifyModuleId(rawId: string, attributes?: Record<string, string>, phase?: "evaluation" | "source"): string;
/**
 * Splits a module id into the raw id, the import attributes and the phase it was built from.
 *
 * Only an id in the exact format that Rolldown uses is split. Any other id, e.g.
 * `virtual?attributes=foo`, is returned as the raw id with no attributes. See
 * [Module ids](https://rolldown.rs/in-depth/import-attributes#module-ids) for the format.
 *
 * @example
 * ```js
 * parseModuleId('/src/a.json?attributes=%7B%22type%22%3A%22json%22%7D');
 * // → { rawId: '/src/a.json', attributes: { type: 'json' }, phase: 'evaluation' }
 * parseModuleId('/src/a.wasm?phase=source');
 * // → { rawId: '/src/a.wasm', attributes: {}, phase: 'source' }
 * parseModuleId('/src/a.js?raw');
 * // → { rawId: '/src/a.js?raw', attributes: {}, phase: 'evaluation' }
 * ```
 *
 * @category Utilities
 * @since 1.3.0
 */
declare function parseModuleId(id: string): {
  rawId: string;
  attributes: Record<string, string>;
  phase: "evaluation" | "source";
};
export { parseModuleId as n, stringifyModuleId as r, UniqueModuleId as t };