function urlOptionLength(args: readonly string[], index: number): number {
  if (args[index]?.startsWith("--url=")) return 1
  const value = args[index + 1]
  return args[index] === "--url" && value !== undefined && !value.startsWith("-") ? 2 : 0
}

export function skipRoutingUrls(args: readonly string[], start = 0): number {
  let index = start
  for (let length = urlOptionLength(args, index); length; length = urlOptionLength(args, index)) index += length
  return index
}

export function resolveViteHubCliArgs(rawArgs: readonly string[]) {
  const urls: string[] = []
  let team: string | undefined
  let index = 0
  while (index < rawArgs.length) {
    const urlLength = urlOptionLength(rawArgs, index)
    if (urlLength) {
      urls.push(...rawArgs.slice(index, index + urlLength))
      index += urlLength
      continue
    }
    const arg = rawArgs[index]!
    if (arg !== "--team" && !arg.startsWith("--team=")) break
    index++
    team = (arg === "--team" ? rawArgs[index++] : arg.slice("--team=".length)) ?? ""
    if (!team || team.startsWith("-")) return { args: [], cliArgs: [], commandArgs: [], commandRoutedArgs: 0, routedArgs: 0, team }
  }

  const namespace = rawArgs[index]
  if (namespace === undefined) return { args: urls, cliArgs: urls, commandArgs: [], commandRoutedArgs: 0, routedArgs: 0, team }
  const tail = rawArgs.slice(index + 1)
  const featureIndex = skipRoutingUrls(tail)
  const feature = tail[featureIndex]
  const commandArgs = [...urls, ...tail]
  const args = feature === undefined ? [namespace] : [namespace, feature, ...urls, ...tail.slice(0, featureIndex), ...tail.slice(featureIndex + 1)]
  return { args, cliArgs: [...urls, ...rawArgs.slice(index)], commandArgs, commandRoutedArgs: urls.length, routedArgs: feature === undefined ? 0 : urls.length + featureIndex, team }
}
