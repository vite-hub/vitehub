interface Rewrite { line: string; words: Set<string> }

/**
 * A match can miss at most k words, so it must contain one of the k + 1 rarest.
 * Check those candidates with the exact overlap ratio. Scan all lines if that costs less.
 */
export function rewriteMatcher(lines: Iterable<string>, words: (line: string) => Set<string> | undefined, minimumSimilarity: number, include?: (line: string) => boolean) {
  const rewrites: Rewrite[] = [];
  const byWord = new Map<string, Rewrite[]>();
  for (const line of lines) {
    if (include && !include(line)) continue;
    const tokens = words(line);
    if (!tokens) continue;
    const rewrite = { line, words: tokens };
    rewrites.push(rewrite);
    for (const word of tokens) {
      const bucket = byWord.get(word);
      if (bucket) bucket.push(rewrite);
      else byWord.set(word, [rewrite]);
    }
  }
  if (!rewrites.length) return () => false;
  return (line: string) => {
    const tokens = words(line);
    if (!tokens) return false;
    const required = Math.ceil(tokens.size * minimumSimilarity);
    const buckets = [...tokens].map(word => byWord.get(word) ?? []).sort((a, b) => a.length - b.length);
    const rarest = buckets.slice(0, tokens.size - required + 1);
    const matches = (rewrite: Rewrite) => rewrite.line !== line && similar(tokens, rewrite.words, minimumSimilarity);
    if (rarest.reduce((total, bucket) => total + bucket.length, 0) >= rewrites.length) return rewrites.some(matches);
    return rarest.some(bucket => bucket.some(matches));
  };
}

function similar(a: Set<string>, b: Set<string>, minimumSimilarity: number) {
  let shared = 0;
  for (const word of a) if (b.has(word)) shared++;
  return shared / (a.size + b.size - shared) >= minimumSimilarity;
}
