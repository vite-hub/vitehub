import { build } from "esbuild"

export async function bundleWithoutPeers(contents: string, peers: readonly string[]) {
  const result = await build({
    bundle: true,
    format: "esm",
    platform: "node",
    stdin: { contents },
    write: false,
    plugins: [{
      name: "isolate-optional-peers",
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, ({ path }) => peers.includes(path) ? undefined : { path, external: true })
      },
    }],
  })
  return result.outputFiles[0]!.text
}
