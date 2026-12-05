export function parse(output, exitCode) {
  const count = (pattern) => {
    const match = output.match(pattern)
    return match ? Number(match[1].replaceAll(/[.,]/g, "")) : undefined
  }
  const violations = [...output.matchAll(/^Error: (?:Invariant|Action property|Temporal property) (\S+) is violated/gm)].map(match => match[1])
  const holds = output.includes("Model checking completed. No error has been found.")
  const changed = [...new Set([...output.matchAll(/^Warning: The variable (\S+) was changed while it is specified as UNCHANGED/gm)].map(match => match[1]))]
  const result = changed.length
    ? `failed: ${changed.join(", ")} changed while specified as UNCHANGED`
    : holds && exitCode === 0
      ? "holds"
      : violations.length ? `violated: ${violations.join(", ")}` : `failed (exit ${exitCode})`
  return {
    result,
    changed,
    states: count(/^([\d.,]+) states generated/m),
    distinct: count(/states generated, ([\d.,]+) distinct states found/m),
    depth: count(/^The depth of the complete state graph search is (\d+)/m),
  }
}
