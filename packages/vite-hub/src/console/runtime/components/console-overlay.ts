import { cloneVNode, Comment, Fragment, mergeProps, type VNode } from "vue";

type VNodeHook = (vnode: VNode) => void;

const elementNode = 1;

/**
 * One entry of a Console menu: an action, a link (`to` with `target`), a checkbox, a label, a separator, or a submenu
 * (`children`). `slot` names the `<slot>-leading` and `<slot>-trailing` slots that draw the entry, and other fields go
 * with the item to those slots.
 */
export interface ConsoleMenuItem {
  type?: "label" | "separator" | "checkbox";
  label?: string;
  description?: string;
  icon?: string;
  color?: string;
  active?: boolean;
  checked?: boolean;
  disabled?: boolean;
  kbds?: string[];
  to?: string;
  target?: string;
  slot?: string;
  class?: string;
  children?: ConsoleMenuItem[] | ConsoleMenuItem[][];
  onSelect?: (event: Event) => void;
  onUpdateChecked?: (checked: boolean) => void;
  [field: string]: unknown;
}

function firstNode(nodes: unknown): VNode | undefined {
  if (!Array.isArray(nodes)) return undefined;
  for (const node of nodes as VNode[]) {
    if (node.type === Comment) continue;
    if (node.type === Fragment) {
      const inner = firstNode(node.children);
      if (inner) return inner;
      continue;
    }
    return node;
  }
  return undefined;
}

function firstElementHook(hook: unknown): VNodeHook | undefined {
  if (typeof hook !== "function") return undefined;
  const call = hook as VNodeHook;
  return (vnode) => {
    let element = vnode.el;
    while (element && element.nodeType !== elementNode) element = element.nextSibling;
    call({ ...vnode, el: element });
  };
}

/**
 * The first node of a slot as the trigger of a ui-sdk overlay, from the props of the trigger part's `render` slot.
 * `attrs` of the overlay component go to the node too. ui-sdk finds the trigger through the element of its vnode, and a
 * component with a fragment root, such as Nuxt UI's `UTooltip`, has a text anchor there, so the vnode hooks get the
 * first element after the anchor.
 */
export function overlayTrigger(nodes: unknown, trigger: Record<string, unknown>, attrs: Record<string, unknown>): VNode | null {
  const node = firstNode(nodes);
  if (!node) return null;
  const { "data-slot": _slot, onVnodeMounted, onVnodeUpdated, onVnodeUnmounted, ...rest } = trigger;
  return cloneVNode(
    node,
    {
      ...mergeProps(rest, attrs),
      onVnodeMounted: firstElementHook(onVnodeMounted),
      onVnodeUpdated: firstElementHook(onVnodeUpdated),
      onVnodeUnmounted: firstElementHook(onVnodeUnmounted),
    },
    true,
  );
}
