type ConfigSource = 'svelte' | 'vite';
interface SvelteConfig {
    compilerOptions?: Record<string, unknown>;
    preprocess?: unknown;
    extensions?: string[];
    /** NOTE: SvelteKit 3 has all at its config merged into the top level and this entry is deprecated so this may not exist anymore at some point */
    kit?: unknown;
    vitePlugin?: unknown;
    [key: string]: unknown;
}
interface LoadedConfig {
    config: SvelteConfig;
    configFilePath: string;
    configSource: ConfigSource;
}
interface FailedConfig {
    error: unknown;
    configFilePath: string;
    configSource: ConfigSource;
}
type LoadConfigResult = LoadedConfig | FailedConfig | undefined;
/**
 * Loads the Svelte configuration by searching for `vite.config` and `svelte.config` files.
 *
 * If `dirOrFile` is a file path, that config file is loaded directly.
 *
 * If `dirOrFile` is a directory and `traverse` is true, it starts from the provided directory and traverses up the directory tree until it finds a config or reaches the root.
 * Else it only checks the provided directory.
 *
 * `vite.config` with either vite-plugin-svelte or the SvelteKit plugin providing options is preferred over `svelte.config`.
 *
 * The results are cached to optimize subsequent calls.
 *
 * `version` is for reloading a config that may have changed on disk (pass something derived from
 * the contents of the config files): the result cache is bypassed, and a `svelte.config` is evaluated
 * again unless it was already imported with that version. ES modules are imported with the version in
 * the URL, CommonJS modules are removed from `require.cache` first. Every version of an ES module
 * stays in memory (Node has no way to unload it), and files a config imports are not evaluated again.
 * `vite.config`s are bundled again by Vite on every load anyway.
 */
export declare function loadConfig(dirOrFile: string, { traverse, clearCache, version }?: {
    traverse?: boolean;
    clearCache?: boolean;
    version?: string;
}): Promise<LoadConfigResult>;
export {};
