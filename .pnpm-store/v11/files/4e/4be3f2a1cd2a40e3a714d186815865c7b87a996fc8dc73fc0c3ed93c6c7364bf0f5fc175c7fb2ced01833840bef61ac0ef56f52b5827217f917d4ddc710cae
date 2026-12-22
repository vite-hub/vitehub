'use strict';

var fs = require('fs');
var path = require('path');
var require$$4 = require('crypto');

function _interopNamespaceDefault(e) {
    var n = Object.create(null);
    if (e) {
        Object.keys(e).forEach(function (k) {
            if (k !== 'default') {
                var d = Object.getOwnPropertyDescriptor(e, k);
                Object.defineProperty(n, k, d.get ? d : {
                    enumerable: true,
                    get: function () { return e[k]; }
                });
            }
        });
    }
    n.default = e;
    return Object.freeze(n);
}

var fs__namespace = /*#__PURE__*/_interopNamespaceDefault(fs);
var path__namespace = /*#__PURE__*/_interopNamespaceDefault(path);

const MANIFEST_VERSION = 3;
const SVELTE_KIT_DIR = '.svelte-kit';
const NODE_MODULES_DIR = 'node_modules';
const CACHE_DIR_NAME = '.svelte-check';
function toPosixPath(value) {
    return value.replace(/\\/g, '/');
}
function toRelativePosix(baseDir, targetPath) {
    return toPosixPath(path__namespace.relative(baseDir, targetPath) || '.');
}
function getCacheDir(workspacePath, { useNodeModules = true } = {}) {
    const svelteKitDir = path__namespace.join(workspacePath, SVELTE_KIT_DIR);
    if (fs__namespace.existsSync(svelteKitDir) && fs__namespace.statSync(svelteKitDir).isDirectory()) {
        return path__namespace.join(svelteKitDir, CACHE_DIR_NAME);
    }
    if (useNodeModules) {
        const nodeModulesDir = path__namespace.join(workspacePath, NODE_MODULES_DIR);
        if (fs__namespace.existsSync(nodeModulesDir) && fs__namespace.statSync(nodeModulesDir).isDirectory()) {
            return path__namespace.join(nodeModulesDir, CACHE_DIR_NAME);
        }
    }
    return path__namespace.join(workspacePath, CACHE_DIR_NAME);
}
/** All cache locations are ignored even if .svelte-kit or node_modules is created during a watch session. */
function isInCacheDir(workspacePath, filePath) {
    return [
        path__namespace.join(workspacePath, CACHE_DIR_NAME),
        path__namespace.join(workspacePath, SVELTE_KIT_DIR, CACHE_DIR_NAME),
        path__namespace.join(workspacePath, NODE_MODULES_DIR, CACHE_DIR_NAME)
    ].some((directory) => filePath === directory || filePath.startsWith(directory + path__namespace.sep));
}
function loadManifest(manifestPath, workspacePath) {
    if (!fs__namespace.existsSync(manifestPath)) {
        return { version: MANIFEST_VERSION, entries: {} };
    }
    try {
        const data = JSON.parse(fs__namespace.readFileSync(manifestPath, 'utf-8'));
        if (data.version !== MANIFEST_VERSION) {
            return { version: MANIFEST_VERSION, entries: {} };
        }
        // Resolve relative paths to absolute
        const resolvedEntries = {};
        for (const [relKey, entry] of Object.entries(data.entries)) {
            const absKey = toPosixPath(path__namespace.resolve(workspacePath, relKey));
            resolvedEntries[absKey] = {
                ...entry,
                sourcePath: toPosixPath(path__namespace.resolve(workspacePath, entry.sourcePath)),
                outPath: toPosixPath(path__namespace.resolve(workspacePath, entry.outPath)),
                dtsPath: entry.dtsPath
                    ? toPosixPath(path__namespace.resolve(workspacePath, entry.dtsPath))
                    : undefined
            };
        }
        const diagnosticContexts = {};
        if (data.diagnosticContexts && typeof data.diagnosticContexts === 'object') {
            for (const [key, entries] of Object.entries(data.diagnosticContexts)) {
                if (!entries || typeof entries !== 'object' || Array.isArray(entries))
                    continue;
                const valid = {};
                for (const [file, entry] of Object.entries(entries)) {
                    if (entry &&
                        typeof entry.fingerprint === 'string' &&
                        Array.isArray(entry.diagnostics) &&
                        entry.diagnostics.every((diagnostic) => diagnostic &&
                            typeof diagnostic.message === 'string' &&
                            diagnostic.range?.start &&
                            diagnostic.range?.end &&
                            (diagnostic.source === 'svelte' || diagnostic.source === 'css'))) {
                        valid[file] = entry;
                    }
                }
                diagnosticContexts[key] = valid;
            }
        }
        return { ...data, version: data.version, entries: resolvedEntries, diagnosticContexts };
    }
    catch {
        return { version: MANIFEST_VERSION, entries: {} };
    }
}
/**
 * Persists the incremental build manifest to disk.
 * Converts all absolute paths to relative paths before writing to ensure
 * the manifest remains portable across different machines/environments.
 *
 * @param manifestPath - Path where the manifest.json should be written
 * @param manifest - The manifest data with absolute paths
 * @param workspacePath - Workspace root for computing relative paths
 */
function writeManifest(manifestPath, manifest, workspacePath) {
    // Convert absolute paths to relative for storage
    const relativeEntries = {};
    for (const [absKey, entry] of Object.entries(manifest.entries)) {
        const relKey = toRelativePosix(workspacePath, absKey);
        relativeEntries[relKey] = {
            ...entry,
            sourcePath: toRelativePosix(workspacePath, entry.sourcePath),
            outPath: toRelativePosix(workspacePath, entry.outPath),
            dtsPath: entry.dtsPath ? toRelativePosix(workspacePath, entry.dtsPath) : undefined
        };
    }
    const data = {
        ...manifest,
        version: MANIFEST_VERSION,
        entries: relativeEntries
    };
    fs__namespace.writeFileSync(manifestPath, JSON.stringify(data, null, 2), 'utf-8');
}

const SCRIPT_EXTENSIONS = ['.js', '.cjs', '.mjs', '.ts', '.mts', '.cts'];
const IMPORT_EXTENSIONS = [...SCRIPT_EXTENSIONS, '.json'];
const CONFIG_NAMES = [
    ...SCRIPT_EXTENSIONS.flatMap((ext) => [`svelte.config${ext}`, `vite.config${ext}`]),
    'package.json',
    'package-lock.json',
    'pnpm-lock.yaml',
    'yarn.lock',
    'bun.lock'
];
function readFile(file) {
    try {
        return fs__namespace.readFileSync(file, 'utf8');
    }
    catch {
        return undefined;
    }
}
function findOwnPackageJson() {
    // The helper can be bundled into dist/src or run from src. Find its own package
    // instead of importing package.json at runtime from a build-layout-dependent path.
    for (let dir = __dirname;; dir = path__namespace.dirname(dir)) {
        const pkg = path__namespace.join(dir, 'package.json');
        try {
            const content = readFile(pkg);
            if (content && JSON.parse(content).name === 'svelte-check') {
                return pkg;
            }
        }
        catch {
            // Keep walking toward the package root.
        }
        if (path__namespace.dirname(dir) === dir)
            return undefined;
    }
}
/**
 * The existing incremental manifest, with diagnostic-only entries kept separate from generated
 * files: in particular, a source file must never become an entry's deletable `outPath`.
 */
function createDiagnosticsCache(workspacePath, backend = 'ts7') {
    const manifestPath = path__namespace.join(getCacheDir(workspacePath, { useNodeModules: backend === 'ts7' }), 'manifest.json');
    const manifest = loadManifest(manifestPath, workspacePath);
    const contexts = (manifest.diagnosticContexts ??= {});
    const ownPackageJson = findOwnPackageJson();
    const dirty = new Set();
    const contextKeys = new Map();
    const initialContextKeys = new Map();
    const blockedContexts = new Set();
    const sourceSnapshots = new Map();
    const relative = (file) => path__namespace.relative(workspacePath, file).replace(/\\/g, '/');
    const hash = (text) => require$$4.createHash('sha256').update(text).digest('hex');
    const fingerprint = (file) => {
        const content = readFile(file);
        return content !== undefined ? hash(content) : undefined;
    };
    const clone = (diagnostics) => JSON.parse(JSON.stringify(diagnostics));
    const contextKey = (file, context) => {
        // Legacy SvelteCheck resolves the config closest to the file, TS7 uses the project's config.
        const directory = backend === 'legacy' ? path__namespace.dirname(file) : context.configDirectory;
        const identity = JSON.stringify([
            context.project,
            directory,
            context.configPath,
            [...context.diagnosticSources].filter((source) => source !== 'js').sort(),
            Object.entries(context.compilerWarnings ?? {}).sort(([a], [b]) => a.localeCompare(b))
        ]);
        if (blockedContexts.has(identity))
            return undefined;
        const cached = contextKeys.get(identity);
        if (cached)
            return cached;
        const inputs = new Set([context.project]);
        if (context.configPath)
            inputs.add(context.configPath);
        if (ownPackageJson)
            inputs.add(ownPackageJson);
        // Invalidate after checker/compiler upgrades, not just application source changes.
        for (const name of ['svelte-language-server/package.json', 'svelte/package.json']) {
            try {
                inputs.add(require.resolve(name, { paths: [directory, __dirname] }));
            }
            catch {
                // A missing optional package is also represented by the lock/package files.
            }
        }
        // Include missing candidate paths, too: adding/removing a config must invalidate.
        for (let dir = directory;; dir = path__namespace.dirname(dir)) {
            for (const name of CONFIG_NAMES)
                inputs.add(path__namespace.join(dir, name));
            if (path__namespace.dirname(dir) === dir)
                break;
        }
        // Configs often import local preprocessor/compiler settings. Track those modules too.
        const pending = [...inputs].filter((input) => input === context.configPath || /(?:svelte|vite)\.config\./.test(input));
        const scanned = new Set();
        for (const input of pending) {
            if (scanned.has(input))
                continue;
            scanned.add(input);
            const imports = (readFile(input) ?? '').matchAll(/(?:\bfrom\s*|\brequire\s*\(\s*|\bimport\s*(?:\(\s*)?)['"](\.[^'"]+)['"]/g);
            for (const match of imports) {
                const base = path__namespace.resolve(path__namespace.dirname(input), match[1]);
                for (const candidate of [
                    base,
                    ...IMPORT_EXTENSIONS.map((ext) => base + ext),
                    ...IMPORT_EXTENSIONS.map((ext) => path__namespace.join(base, 'index' + ext))
                ]) {
                    inputs.add(candidate);
                    if (fs__namespace.existsSync(candidate) && fs__namespace.statSync(candidate).isFile()) {
                        pending.push(candidate);
                    }
                }
            }
        }
        const key = hash(JSON.stringify([
            'svelte-check-diagnostics-v1',
            backend,
            identity,
            [...inputs].sort().map((input) => [input, hash(readFile(input) ?? '<missing>')])
        ]));
        const initial = initialContextKeys.get(identity);
        if (initial && initial !== key) {
            // The language server retains loaded Svelte configs/documents within a watch
            // session. Don't label results made with an old config using a new config hash.
            // A fresh CLI instance can safely cache the newly loaded configuration again.
            blockedContexts.add(identity);
            return undefined;
        }
        initialContextKeys.set(identity, key);
        contextKeys.set(identity, key);
        return key;
    };
    // Remove deleted files even when no plugin needs to run this time.
    const prune = () => {
        for (const [key, entries] of Object.entries(contexts)) {
            for (const file of Object.keys(entries)) {
                if (!fs__namespace.existsSync(path__namespace.resolve(workspacePath, file))) {
                    delete entries[file];
                    dirty.add(key);
                }
            }
        }
    };
    prune();
    return {
        beginRun() {
            contextKeys.clear();
            sourceSnapshots.clear();
            prune();
        },
        get(file, context) {
            const key = contextKey(file, context);
            if (!key)
                return undefined;
            const rel = relative(file);
            const value = fingerprint(file);
            sourceSnapshots.set(`${key}:${rel}`, value);
            const entry = contexts[key]?.[rel];
            return entry && entry.fingerprint === value && Array.isArray(entry.diagnostics)
                ? clone(entry.diagnostics)
                : undefined;
        },
        set(file, context, diagnostics) {
            const key = contextKey(file, context);
            if (!key)
                return;
            const rel = relative(file);
            // Preprocessing did not complete, so the filtered Svelte/CSS result is incomplete.
            // Retry on the next run instead of turning a dropped error into a cached success.
            if (diagnostics.some((d) => d.source?.startsWith('svelte('))) {
                if (contexts[key]?.[rel]) {
                    delete contexts[key][rel];
                    dirty.add(key);
                }
                return;
            }
            const value = fingerprint(file);
            // Diagnostics describe the source observed at lookup, not whatever happens to be
            // on disk after an asynchronous preprocessor completes. Missing lookups are unsafe.
            if (!value || sourceSnapshots.get(`${key}:${rel}`) !== value)
                return;
            (contexts[key] ??= {})[rel] = {
                fingerprint: value,
                // Never persist JS/TypeScript diagnostics, even if a caller passes mixed output.
                diagnostics: clone(diagnostics.filter((d) => d.source === 'svelte' || d.source === 'css'))
            };
            dirty.add(key);
        },
        flush() {
            if (!dirty.size)
                return;
            try {
                // Reload before writing: legacy transforms may have updated the same manifest.
                const current = loadManifest(manifestPath, workspacePath);
                current.diagnosticContexts ??= {};
                for (const key of dirty)
                    current.diagnosticContexts[key] = contexts[key];
                fs__namespace.mkdirSync(path__namespace.dirname(manifestPath), { recursive: true });
                writeManifest(manifestPath, current, workspacePath);
                dirty.clear();
            }
            catch {
                // An unwritable optional cache must not change the check result.
            }
        }
    };
}

exports.MANIFEST_VERSION = MANIFEST_VERSION;
exports.createDiagnosticsCache = createDiagnosticsCache;
exports.getCacheDir = getCacheDir;
exports.isInCacheDir = isInCacheDir;
exports.loadManifest = loadManifest;
exports.writeManifest = writeManifest;
