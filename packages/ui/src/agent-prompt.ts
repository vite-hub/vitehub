export interface AgentPromptInput {
  task: string;
  docs: string;
}

export const agentPromptMaxLength = 320;
export const agentPromptDocsBase = "https://vitehub.dev/docs/";
const docsBase = new URL(agentPromptDocsBase);

const notImperative = new Set([
  "a", "all", "an", "can", "could", "each", "every", "he", "i", "if", "it", "its", "my", "our", "she", "should",
  "that", "the", "these", "they", "this", "those", "to", "we", "when", "will", "would", "you", "your",
]);

const secretPatterns = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:gh[oprsu]_|github_pat_|glpat-|xox[abepr]-)[A-Za-z0-9_-]{16,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\b(?:sk|pk|rk)[-_](?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{16,}/,
  /\b[A-Z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD)[A-Z0-9_]*=\S{8,}/,
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i,
];

function hasSecret(text: string): boolean {
  if (secretPatterns.some(pattern => pattern.test(text))) return true;
  return (text.match(/[A-Za-z0-9+=]{24,}/g) ?? []).some(run => /\d/.test(run) && /[A-Za-z]/.test(run));
}

export function agentPrompt({ task, docs }: AgentPromptInput): string {
  return `${task} Follow ${docs}`;
}

export function agentPromptProblems(text: string): string[] {
  const problems: string[] = [];
  const prompt = text.trim();
  if (!prompt) return ["The prompt is empty."];
  if (prompt.length > agentPromptMaxLength) problems.push(`The prompt has ${prompt.length} characters. Keep it at ${agentPromptMaxLength} or fewer.`);

  const urls = prompt.match(/https?:\/\/\S+/gi) ?? [];
  if (urls.length !== 1) problems.push(`The prompt has ${urls.length} URLs. Give exactly one docs link.`);
  const url = urls.at(-1);
  if (url) {
    if (!prompt.endsWith(url)) problems.push("Put the docs link last, with nothing after it.");
    const parsed = URL.parse(url);
    if (!parsed || parsed.origin !== docsBase.origin || parsed.username || parsed.password || !parsed.pathname.startsWith(docsBase.pathname) || parsed.pathname === docsBase.pathname) {
      problems.push(`Link a page under ${agentPromptDocsBase}, not ${url}.`);
    } else if (parsed.href.split("#", 1)[0]?.includes("?")) {
      problems.push("Link the docs page without a query string.");
    }
  }

  const words = urls.reduce((rest, link) => rest.replace(link, "LINK"), prompt).replace(/`[^`]*`/g, "CODE");
  const sentences = words.split(/(?<=[.!?])\s+/).filter(Boolean);
  if (sentences.length > 2) problems.push(`The prompt has ${sentences.length} sentences. Keep it to 1 or 2.`);

  const first = /^[A-Za-z]+/.exec(prompt)?.[0] ?? "";
  if (!/^[A-Z][a-z]*$/.test(first) || notImperative.has(first.toLowerCase()) || /.{3,}ing$/.test(first)) {
    problems.push(`Start with a verb that tells the agent what to do, not "${prompt.split(/\s/)[0]}".`);
  }

  if (prompt.includes("\u2014")) problems.push("Remove the em dash.");
  if (/\bplease\b/i.test(prompt)) problems.push("Remove \"please\".");
  const withoutLinks = urls.reduce((rest, link) => rest.replace(link, ""), prompt);
  if (hasSecret(withoutLinks)) problems.push("Remove the value that looks like a secret. Tell the agent where to read it.");
  return problems;
}
