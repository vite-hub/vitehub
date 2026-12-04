export function writeAgentEvalUsage(stdout: { write: (chunk: string) => unknown }): void {
  stdout.write([
    "Usage: vitehub agent eval [path] [--watch] [--threshold <score>] [--test-timeout <ms>] [--output <path>] [--hide-table] [--no-cache]",
    "",
    "Runs discovered ViteHub Agent Evals with ViteHub defaults.",
    "",
    "Arguments:",
    "  path         Optional eval file path filter.",
    "",
    "Options:",
    "  --watch              Run Evalite in watch mode.",
    "  --threshold <score>  Fail when the score is below the threshold.",
    "  --test-timeout <ms>  Time that one Eval case may take. Default: 30000.",
    "  --output <path>      Write Evalite JSON results to a file.",
    "  --hide-table         Hide Evalite's detailed table output.",
    "  --no-cache           Disable Evalite model output caching.",
    "  -h, --help           Show this help.",
    "",
  ].join("\n"))
}
