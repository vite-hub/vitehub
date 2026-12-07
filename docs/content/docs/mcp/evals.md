---
title: MCP tool-use evals
description: Send fixed prompts to a model with the live tools of an MCP server, and score which tools it calls.
navigation.title: Evals
navigation.order: 8
icon: i-lucide-clipboard-check
---

An MCP eval connects to a running MCP server, gives its live tool list to a model, and sends fixed prompts. It then scores the tool calls and the final text. Use it to find tool names, descriptions, and results that make a model pick the wrong tool, skip a tool, or read too much.

The eval works with any MCP server over HTTP, not only a ViteHub server. Use the final endpoint URL: the eval does not follow redirects.

## Write the cases

Write one case on each line of an ndjson file:

```json [evals/cases.ndjson]
{"id":"queue-get-started","kind":"bad","origin":{"type":"issue","url":"https://github.com/acme/docs/issues/12"},"prompt":"How do I start with the Queue primitive?","expect":{"calls":[{"tool":"get-page","args":{"path":"~queue"}}],"finalTextMust":["/docs/queue"]}}
{"id":"say-hello","kind":"control","origin":{"type":"synthetic"},"prompt":"Say hello.","expect":{"maxCalls":0}}
```

| Field | Use |
| --- | --- |
| `id` | A unique name. `--case` uses it. |
| `kind` | `bad` for a known failure, `guard` for behavior that must stay, `control` for a prompt that needs no tool. |
| `origin` | An object that tells where the case comes from, such as an issue URL. |
| `prompt` | The user message. |
| `expect` | The checks. All of them must pass. |
| `maxSteps` | Optional. The model steps for this case. The default is 8. |
| `notes` | Optional. Text for people. |

`expect` takes these checks:

- `calls`: tools that the model must call. `args` is partial: each key must match. A key can be a dotted path, such as `filter.section`. A value is an exact value, a substring that starts with `~`, or a regular expression that starts with `re:`.
- `notCalls`: tools that the model must not call.
- `maxCalls`: the most tool calls in the sample.
- `finalTextMust` and `finalTextMustNot`: text that the final answer must or must not contain. Plain text and `~` text match without case. `re:` text is a regular expression.

You can also give the cases as an array, or as a URL.

## Run the eval

Write a script that names the server and the models:

```ts [evals/mcp.ts] fragment
import { anthropic } from '@ai-sdk/anthropic'
import { runMcpEval } from 'vite-hub/mcp/eval'

await runMcpEval({
  server: { url: 'https://docs.example.com/mcp' },
  cases: new URL('./cases.ndjson', import.meta.url),
  models: {
    haiku: anthropic('claude-haiku-4-5'),
    sonnet: anthropic('claude-sonnet-4-6'),
  },
})
```

Install the peers: `ai`, `@ai-sdk/mcp`, and a provider such as `@ai-sdk/anthropic`. Then run the script:

```bash [Terminal]
node evals/mcp.ts --model sonnet
```

The eval reads `tools/list` and the server instructions from the live server. It does not copy a description or a schema. The server instructions go after `system` in the system prompt.

The model sees all tools. The eval runs only tools with `readOnlyHint: true`. For a different tool, the model gets `not executed: tool is not read-only`, and the eval records the call.

| Flag | Use |
| --- | --- |
| `--model <key>` | The model to use. The default is the first key of `models`. |
| `--case <id>` | Run only this case. You can give it more than one time. |
| `--samples <n>` | Run each case `n` times. |
| `--dry-run` | Check the cases against the live tool list. Make no model call. It needs no cases. With `--out`, write `size.json` and `summary.md`. |
| `--max-tokens <n>` | Stop before the next model step or sample when the run used more than `n` tokens. |
| `--out <dir>` | The output folder. The default is `.data/mcp-eval/<time>`. |
| `--baseline <file>` | Compare with the `run.json` or the `size.json` of an earlier run. See [Compare with a baseline](#compare-with-a-baseline). |
| `--traces` | Also write the result text of each executed call to `results.jsonl`. The text can hold private data, so keep the folder out of Git. |

The eval prints its output with [readerly](https://github.com/words-with-agents/readerly), which finds who reads it: a person at a terminal, a coding agent, CI, or a pipe. The output has a verdict line with the counts, one row for each error and warning, and `next:` lines with the command to run next. In GitHub Actions text mode, eval diagnostics also appear as annotations. Invalid Readerly flags exit with code `2` before the eval starts. The readerly flags change the output:

| Flag | Use |
| --- | --- |
| `--format <format>` | `text`, `agent`, `json`, or `jsonl`. `json` prints one document with the status, diagnostics, and available run information. `jsonl` streams records and ends with a `result` record, even when the run fails. |
| `--full` | Show all rows, with no character budget. |
| `--max-chars <n>` | The character budget of the `agent` format. |
| `--no-color`, `--quiet`, `--verbose` | Turn off color, hide the sample lines, or explain how the output was chosen. |

## Read the result

Without `--samples`, each case runs 2 samples, and a 3rd sample when the first two do not agree. A sample with an error does not count in the pass rate, but its completed steps still count toward the token budget. A case fails when its pass rate is 0.5 or less. The script exits with code `1` when a case fails, has only errors, or does not finish within the token budget.

The output folder has five files:

- `results.jsonl`: one line for each sample, with each tool call, its arguments, the size of its result in characters, the checks, the final text, and the token usage with cache tokens. An executed call also has `ms`, the time the server took to answer, and `isError`. Each sample has `ms`, from the prompt to the final text, and `mcpMs`, the time in which at least one call waited for the server.
- `tools.json`: the raw `tools/list` result.
- `size.json`: the characters the model reads, in total and for each tool: the server instructions, and the name, description, and input schema of each tool. Output schemas and annotations do not count, because the model does not get them. `budget` holds [is-mcp-ok](https://ismcpok.dev)'s Claude token budget for the raw `tools/list` and instructions, as `mcpBudget()` returns it: the characters for each token (`ratio`), `instructions`, `total` for the tool entries, and the tokens of each tool. These match `npx is-mcp-ok` on the same input; they are not measured model usage. A `size.json` from an older version has no `budget`. The file holds no tool result.
- `run.json`: the run in one small file, to commit as the baseline.
- `summary.md`: the commit, the model, the tool count, the surface hash, the pass rate of each case, totals for each kind, the tokens, tool calls, and time, and the tool list size.

`readMcpEvalRun(dir)` reads `run.json` and `results.jsonl` back from an output folder, for a report of your own. Older runs do not have `ms` or `mcpMs`.

The summary flags each tool result of more than 50,000 characters. Claude Code moves a result of that size to a file, so the model does not read it in full.

## Compare with a baseline

`run.json` holds what the next run compares with:

```json [evals/baseline.json]
{
  "version": 1,
  "server": "https://docs.example.com/mcp",
  "surface": "3f9c…",
  "model": "sonnet",
  "modelId": "claude-sonnet-4-6",
  "commit": "a1b2c3d",
  "date": "2026-11-25T12:00:00.000Z",
  "cases": [
    { "id": "queue-get-started", "kind": "bad", "hash": "8e1d…", "samples": 2, "passed": 2, "passRate": 1, "status": "pass" }
  ],
  "usage": { "input": 412000, "output": 3100, "cacheRead": 0 },
  "toolCalls": 21,
  "fixedTokens": 9800,
  "size": { "version": 1, "surface": "3f9c…", "chars": 18400, "instructionsChars": 600, "tools": { "search-docs": 9100, "get-page": 8700 } }
}
```

- `surface` is the sha256 of the `tools` of `tools/list` and the server instructions. It changes when a tool name, description, schema, or annotation changes.
- `hash` is the sha256 of the case's `id`, `kind`, `prompt`, `expect`, and `maxSteps`. `origin` and `notes` do not count.
- `samples` counts the samples without an error, and `passed` counts the samples that passed.
- `fixedTokens` is the smallest input token count reported for the first model step of a sample. It is absent when no first step reports a count.

Copy `run.json` from a full run, without `--case`, to the file you commit. Then give that file to `--baseline`.

In a model run, `summary.md` adds a `Baseline` and a `Delta` column next to `Pass rate`. The delta is in points. The summary only compares cases with the same ID and case hash. For a new or edited case, it shows `n/a` in both columns. An unchanged case is a regression when it passed every baseline sample and its pass rate is now 0.5 or less. The summary warns when the model key or ID differs. Compare runs of the same model. The baseline does not change the exit code of a model run.

With a baseline, `summary.md` and the dry run show the change in characters of the total and of each tool. When the baseline has a `budget` with the same `ratio`, they also show the change in is-mcp-ok's Claude tokens, from `mcpBudgetDiff()`.

In a dry run with a `run.json` baseline, the eval compares the live surface and the cases with the baseline, with no model call. It reports differences alongside case validation errors. It exits with code `1` when the surface is different, when a case was added, removed, or changed, or when validation fails. It exits with code `0` when both match and validation passes.

### Score the efficiency

A pass rate does not say how much a server costs. Give `runMcpEval` budgets, and `summary.md` adds a score from 0 to 100 for each case and for the run. Here the budgets are what a perfect server would cost:

```ts [evals/mcp.ts] fragment
await runMcpEval({
  server: { url: 'https://docs.example.com/mcp' },
  cases: new URL('./cases.ndjson', import.meta.url),
  models: { sonnet: anthropic('claude-sonnet-4-6') },
  budgets: {
    toolListTokens: 4000,
    resultTokens: 800,
    answerTokens: 400,
    mcpMsPerCall: 500,
    idealCalls: { 'queue-retries': 1, 'plan-limits': 2 },
  },
})
```

| Budget | Meaning |
| --- | --- |
| `idealCalls` | The calls a perfect server would need for each case ID. Only these cases are scored. A control has no entry, so it has no score. |
| `toolListTokens` | The tokens of the tool list, which every model step reads. |
| `resultTokens` | The tokens of one tool result, which every later step reads again. |
| `answerTokens` | The tokens of the final answer. |
| `mcpMsPerCall` | The milliseconds of MCP time that one call may take. |

A sample with an error, or that fails any check other than `maxCalls`, scores 0. A passing sample scores up to 40 points for calls, 40 for tokens, and 20 for MCP time. Each part is the share of its budget that the sample kept: `(ideal + 1) / (calls + 1)` for calls, the token budget `(ideal + 1) * toolListTokens + ideal * resultTokens + answerTokens` over the tokens used, and `mcpMsPerCall * (ideal + 1)` over `mcpMs + mcpMsPerCall`. A sample that beats a budget does not gain more than the maximum. `maxCalls` does not fail a scored sample, because the calls part already charges each call over the ideal. The score of a case is the mean of its samples, and the score of the run is the mean of the scored cases.

`idealCalls` is in the budgets and not in the case, so a change to it does not change the case hash and does not make a baseline stale.

The score is not saved in `run.json`. It is computed from the samples, so a changed budget rescores an old run. To score a saved run, read it and call `scoreMcpEvalRun`:

```ts [evals/score.ts] fragment
import { readMcpEvalRun, scoreMcpEvalRun } from 'vite-hub/mcp/eval'

const { samples } = await readMcpEvalRun('.data/mcp-eval/latest')
const { score, lost, cases } = scoreMcpEvalRun(samples, budgets)
```

`lost` holds the points lost to `answer`, `calls`, `tokens`, and `time`. `cases` and `samples` hold the same for each case and each sample. If no case was scored, `score` is `undefined` and the summary shows `n/a`. A passing, scored sample needs `mcpMs`, so `scoreMcpEvalRun` throws for a run saved before the runner timed samples.

With `--baseline`, put the baseline's `results.jsonl` next to the selected baseline file to compare scores. For older runs without a results hash, keep the original `run.json` alongside the samples. If the samples are missing, do not match the baseline, or cannot be scored, the eval still runs without a baseline score. Each case delta requires a matching case ID and hash. The run delta also requires the same set of scored cases on both sides.

### Run it in CI

A model run costs tokens, so run it on your machine and commit the result:

```bash [Terminal]
node evals/mcp.ts --model sonnet --out .data/mcp-eval/latest
cp .data/mcp-eval/latest/run.json evals/baseline.json
```

On each pull request, CI runs the dry run. It uses no tokens and needs no API key:

```bash [Terminal]
node evals/mcp.ts --dry-run --baseline evals/baseline.json
```

When the dry run fails, the tools or the cases changed. Run the eval with a model again and commit the new `baseline.json`.

### Track the tool list size

The tool list goes into every model turn, so each character costs tokens on every step. To see what a pull request adds, run the dry run with `--out` against the server of the base branch and of the pull request, and give the base `size.json` to `--baseline`. Here the script reads `server.url` from `MCP_URL`:

```bash [Terminal]
MCP_URL=http://localhost:3000/mcp node evals/mcp.ts --dry-run --out .data/size-base
MCP_URL=http://localhost:3001/mcp node evals/mcp.ts --dry-run --out .data/size-pr --baseline .data/size-base/size.json
```

`.data/size-pr/summary.md` has the change of each tool, to post as a pull request comment. A `size.json` baseline does not make the dry run fail: the size is exact, so every change shows, and you decide whether it is worth its tokens.

## Check the tool list

Use `check` to add your own rules for the tool list. It gets the raw `tools/list` result and returns findings:

```ts [evals/mcp.ts] fragment
await runMcpEval({
  // ...
  check: ({ tools }) => tools
    .filter(tool => !tool.annotations?.readOnlyHint && !tool.description?.includes('delete'))
    .map(tool => ({ tool: tool.name, message: 'Say what the tool changes.' })),
})
```

The summary and the dry run show the findings. Findings do not change the exit code.

The eval also runs [is-mcp-ok](https://ismcpok.dev) on the raw `tools/list` and the server's initialization result. Its findings come after yours, worst first: each has a code such as `MCP0003`, a short message, a fix, and a tool name when applicable. They are in the dry run, in `summary.md`, and in `report.findings`, with `code`, `severity`, and `fix` set. Like your own findings, they do not change the exit code.

A dry run fails with exit code `1` when a case names a tool that is not in the list, or an argument key that the tool's input schema rules out.

## Limits

- `@ai-sdk/mcp` adds `additionalProperties: false` to each input schema before the model sees it. Claude Code and other clients send the schema as the server lists it. A model can act differently on the two schemas.
- The eval connects over HTTP only.
- The eval does not run tools that change data, so it cannot score what happens after such a call.
