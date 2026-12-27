export function count(name: "mounts" | "parses") {
  if (typeof window === "undefined") return;
  const counts = window as unknown as Record<string, number>;
  counts[name] = (counts[name] ?? 0) + 1;
}

export const counting = [{ name: "counting", pre: () => count("parses") }];
export const again = "A paragraph that stays.\n\n::probe\n::\n";
