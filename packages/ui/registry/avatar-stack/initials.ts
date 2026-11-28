export function initials(name: string): string {
  const words = name.replace(/@.*/, "").trim().split(/[\s._-]+/).filter(Boolean);
  const first = words[0] ?? "";
  const second = words.length > 1 ? (words.at(-1) ?? "") : first.slice(1);
  return (first.slice(0, 1) + second.slice(0, 1)).toUpperCase() || "?";
}
