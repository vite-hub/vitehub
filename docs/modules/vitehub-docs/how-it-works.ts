import type { ComarkPlugin, ElementNode, Node } from "comark";

const isElement = (node: Node): node is ElementNode => Array.isArray(node) && typeof node[0] === "string";
const tagOf = (node: Node) => (isElement(node) ? node[0] : undefined);

export function howItWorks(): ComarkPlugin {
  return {
    name: "how-it-works",
    post(state) {
      for (const node of state.tree.nodes) {
        if (!isElement(node) || node[0] !== "how-it-works") continue;
        const steps: { text: Node[]; code: Node[]; record: Node[] }[] = [];
        for (const child of node.slice(2) as Node[]) {
          if (tagOf(child) === "h3") steps.push({ text: [], code: [], record: [] });
          const step = steps.at(-1);
          if (!step) continue;
          if (tagOf(child) === "pre" && !step.code.length) step.code.push(child);
          else (step.code.length ? step.record : step.text).push(child);
        }
        node.splice(2, Infinity, ...steps.map(({ text, code, record }): Node => ["li", {},
          ["div", { class: "vh-how-text" }, ...text],
          ["div", { class: "vh-how-code" }, ...code],
          ["div", { class: "vh-how-record" }, ...record],
        ]));
      }
    },
  };
}
