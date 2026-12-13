declare module "#vitehub-releases" {
  export interface ReleaseBreakingEntry {
    primitive: string;
    summary: string;
    action: "codemod" | "manual" | "none";
    codemod?: string;
    docs?: string;
  }

  export interface ReleaseChangelogEntry {
    scope: string | null;
    text: string;
    pr: number | null;
    raw: string;
  }

  export interface ReleaseCounts {
    enhancements: number;
    fixes: number;
    performance: number;
    refactors: number;
    breaking: number;
  }

  export interface ReleaseRecord {
    file: string;
    version: string;
    date: string;
    title: string;
    highlights: string[];
    example?: { demo?: "etag" | null; primitive: string; result: string; language: "ts" | "sh"; code: string };
    upgrade?: string;
    pullRequest?: number;
    breaking: ReleaseBreakingEntry[];
    sections: {
      enhancements: ReleaseChangelogEntry[];
      fixes: ReleaseChangelogEntry[];
      performance: ReleaseChangelogEntry[];
      refactors: ReleaseChangelogEntry[];
    };
    counts: ReleaseCounts;
    primitives: string[];
  }

  const releases: readonly ReleaseRecord[];
  export default releases;
}
