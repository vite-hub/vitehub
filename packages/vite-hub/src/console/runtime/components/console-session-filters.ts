interface SessionFilterItem {
  id: string;
  kind: "capability" | "origin" | "triggeredBy";
  label: string;
  value: string;
}

export function sessionFilterGroups(capabilityIds: readonly string[], triggeredByValues: readonly string[]) {
  return [
    {
      id: "capability",
      label: "Used capability",
      items: capabilityIds.map((id): SessionFilterItem => ({ id: `capability:${id}`, kind: "capability", label: capabilityLabel(id), value: id })),
    },
    {
      id: "triggeredBy",
      label: "Triggered by",
      items: triggeredByValues.map((name): SessionFilterItem => ({ id: `triggeredBy:${name}`, kind: "triggeredBy", label: name, value: name })),
    },
    {
      id: "origin",
      label: "Origin",
      items: [
        { id: "origin:native", kind: "origin", label: "Native", value: "native" },
        { id: "origin:otlp", kind: "origin", label: "Ingested", value: "otlp" },
      ] satisfies SessionFilterItem[],
    },
  ].filter((group) => group.items.length);
}

function capabilityLabel(id: string): string {
  const packageSuffix = id.match(/(?:^|_)s([a-z][a-z0-9-]*)$/i)?.[1];
  const source = packageSuffix || id.split(/[/:]/).at(-1) || id;
  return source
    .replace(/^@/, "")
    .replace(/[_-]+/g, " ")
    .replace(/\b(api|github|mcp|ui)\b/gi, value => value.toLowerCase() === "github" ? "GitHub" : value.toUpperCase())
    .replace(/(^|\s)\p{Ll}/gu, value => value.toUpperCase());
}

export function sessionAgentScope(agent: string | undefined, scope: unknown) {
  if (scope === "unnamed") return "";
  return scope === "all" ? undefined : agent || undefined;
}

export function createSessionFilterHandler(
  filters: Record<SessionFilterItem["kind"], { value: string | undefined }>,
  groups: () => ReturnType<typeof sessionFilterGroups>,
  apply: () => Promise<void>,
) {
  function select(kind: SessionFilterItem["kind"], value?: string) {
    if (filters[kind].value === value) return;
    filters[kind].value = value;
    void apply();
  }

  function updateSessionFilters(ids: string[]) {
    const items = groups().flatMap(group => group.items).filter(item => ids.includes(item.id));
    const added = items.find(item => filters[item.kind].value !== item.value);
    if (added) return select(added.kind, added.value);
    for (const kind of ["capability", "triggeredBy", "origin"] as const) {
      if (filters[kind].value && !items.some(item => item.kind === kind)) select(kind);
    }
  }

  return updateSessionFilters;
}
