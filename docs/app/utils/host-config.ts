export const pickerHosts = ["node", "cloudflare", "vercel", "netlify", "deno"] as const;
export type PickerHost = (typeof pickerHosts)[number];

export type HostOption = {
  value: string;
  comment?: string;
};

export type HostConfig = {
  options: Record<string, HostOption>;
  remove?: readonly string[];
  imports?: readonly string[];
};

export type HostConfigs = Partial<Record<PickerHost, HostConfig>>;

const hostPattern = /(\bhost:\s*)'([\w-]+)'/;

function isPickerHost(value: string): value is PickerHost {
  return (pickerHosts as readonly string[]).includes(value);
}

export function configHost(code: string): PickerHost | undefined {
  const host = code.match(hostPattern)?.[2];
  return host && isPickerHost(host) ? host : undefined;
}

function valueEnd(lines: string[], start: number, column: number): number {
  let depth = 0;
  for (let index = start; index < lines.length; index++) {
    const line = lines[index]!;
    let quote = "";
    for (let char = index === start ? column : 0; char < line.length; char++) {
      const value = line[char]!;
      if (quote) {
        if (value === "\\") char++;
        else if (value === quote) quote = "";
      } else if (value === "'" || value === "\"" || value === "`") quote = value;
      else if (value === "/" && line[char + 1] === "/") break;
      else if ("{[(".includes(value)) depth++;
      else if ("}])".includes(value)) depth--;
    }
    if (depth <= 0) return index;
  }
  throw new Error(`The value on line ${start + 1} does not close.`);
}

function findOption(lines: string[], name: string) {
  const pattern = new RegExp(`^(\\s*)${name}: `);
  const start = lines.findIndex((line) => pattern.test(line));
  if (start === -1) throw new Error(`The config has no \`${name}\` option on its own line.`);
  const indent = lines[start]!.match(pattern)![1]!;
  const end = valueEnd(lines, start, indent.length + name.length + 2);
  let first = start;
  while (first > 0 && /^\s*\/\//.test(lines[first - 1]!)) first--;
  return { end, first, indent, start };
}

function setOption(lines: string[], name: string, option: HostOption): string[] {
  const { end, first, indent, start } = findOption(lines, name);
  const value = option.value.split("\n").map((line, index) => (index === 0 ? `${indent}${name}: ${line}` : `${indent}${line}`));
  value[value.length - 1] += ",";
  const comment = option.comment === undefined ? lines.slice(first, start) : [`${indent}// ${option.comment}`];
  return [...lines.slice(0, first), ...comment, ...value, ...lines.slice(end + 1)];
}

function removeOption(lines: string[], name: string): string[] {
  const { end, first } = findOption(lines, name);
  return [...lines.slice(0, first), ...lines.slice(end + 1)];
}

function setImports(lines: string[], wanted: readonly string[], known: ReadonlySet<string>): string[] {
  const kept = lines.filter((line) => !known.has(line) || wanted.includes(line));
  const missing = wanted.filter((line) => !kept.includes(line));
  const last = kept.findLastIndex((line) => line.startsWith("import "));
  return [...kept.slice(0, last + 1), ...missing, ...kept.slice(last + 1)];
}

export function rewriteHostConfig(code: string, configs: HostConfigs, host: PickerHost): string | undefined {
  const config = configs[host];
  if (!config) return undefined;
  if (!hostPattern.test(code)) throw new Error("The config has no `host: '<host>'` line.");
  let lines = code.replace(hostPattern, `$1'${host}'`).split("\n");
  for (const [name, option] of Object.entries(config.options)) lines = setOption(lines, name, option);
  for (const name of config.remove ?? []) lines = removeOption(lines, name);
  const known = new Set(Object.values(configs).flatMap((entry) => entry.imports ?? []));
  return setImports(lines, config.imports ?? [], known).join("\n");
}

export function changedLines(before: string, after: string): Set<number> {
  const left = before.split("\n");
  const right = after.split("\n");
  const lengths = Array.from({ length: left.length + 1 }, () => Array.from({ length: right.length + 1 }, () => 0));
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      lengths[i]![j] = left[i] === right[j] ? lengths[i + 1]![j + 1]! + 1 : Math.max(lengths[i + 1]![j]!, lengths[i]![j + 1]!);
    }
  }
  const changed = new Set<number>();
  let i = 0;
  let j = 0;
  while (j < right.length) {
    if (i < left.length && left[i] === right[j]) {
      i++;
      j++;
    } else if (i < left.length && lengths[i + 1]![j]! >= lengths[i]![j + 1]!) i++;
    else changed.add(j++);
  }
  return changed;
}
