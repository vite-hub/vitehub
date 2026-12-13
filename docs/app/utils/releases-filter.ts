import type { ReleaseCounts, ReleaseRecord } from "#vitehub-releases";

export interface ReleasesFilterState {
  primitives: string[];
  breakingOnly: boolean;
}

export interface FilteredRelease {
  release: ReleaseRecord;
  example: ReleaseRecord["example"];
  upgrade: ReleaseRecord["upgrade"];
  breaking: ReleaseRecord["breaking"];
  sections: ReleaseRecord["sections"];
  counts: ReleaseCounts;
  totalVisible: number;
}

type QueryInput = Record<string, string | null | undefined | Array<string | null | undefined>>;

export function parseReleasesQuery(query: QueryInput, availablePrimitives: readonly string[]): ReleasesFilterState {
  const validSet = new Set(availablePrimitives);
  const rawFor = query.for;
  const tokens = (Array.isArray(rawFor) ? rawFor : [rawFor])
    .flatMap(value => (typeof value === "string" ? value.split(",") : []))
    .map(token => token.trim().toLowerCase())
    .filter(token => validSet.has(token));

  const primitives = [...new Set(tokens)];
  const rawBreaking = Array.isArray(query.breaking) ? query.breaking[0] : query.breaking;
  const breakingOnly = rawBreaking === "1" || rawBreaking === "true" || rawBreaking === "";
  return { primitives, breakingOnly };
}

export function buildReleasesQuery(state: ReleasesFilterState): Record<string, string> {
  const query: Record<string, string> = {};
  if (state.primitives.length) {
    query.for = state.primitives.join(",");
  }
  if (state.breakingOnly) {
    query.breaking = "1";
  }
  return query;
}

export function filterRelease(release: ReleaseRecord, state: ReleasesFilterState): FilteredRelease {
  const selected = state.primitives.length ? new Set(state.primitives) : null;
  const breaking = selected
    ? release.breaking.filter(item => selected.has(item.primitive))
    : release.breaking;

  const filterSection = (entries: ReleaseRecord["sections"]["enhancements"]) => {
    if (state.breakingOnly) return [];
    if (!selected) return entries;
    return entries.filter(entry => entry.scope !== null && selected.has(entry.scope));
  };

  const sections = {
    enhancements: filterSection(release.sections.enhancements),
    fixes: filterSection(release.sections.fixes),
    performance: filterSection(release.sections.performance),
    refactors: filterSection(release.sections.refactors),
  };

  const counts: ReleaseCounts = {
    breaking: breaking.length,
    enhancements: sections.enhancements.length,
    fixes: sections.fixes.length,
    performance: sections.performance.length,
    refactors: sections.refactors.length,
  };

  const totalVisible = counts.breaking + counts.enhancements + counts.fixes + counts.performance + counts.refactors;
  const example = !state.breakingOnly && release.example && (!selected || selected.has(release.example.primitive))
    ? release.example
    : undefined;
  const upgrade = breaking.length ? release.upgrade : undefined;
  return { release, example, upgrade, breaking, sections, counts, totalVisible };
}

const dateFormatter = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

export function formatReleaseDate(isoDate: string): string {
  const parsed = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return isoDate;
  return dateFormatter.format(parsed);
}
