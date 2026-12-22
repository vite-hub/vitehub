declare function holdRoot(el: HTMLElement): () => boolean;
declare function fieldOf(el: Element): Element | null;
/** Keeps the fields around `el` from reaching the controls inside it, but those `lets` passes. */
declare function closeToFields(el: HTMLElement, lets?: (control: Element) => boolean): () => void;
/** Runs `find` when an element inside the field `root` closes to it or opens again. */
declare function onFieldClosed(root: HTMLElement, find: () => void): () => void;
export { closeToFields, fieldOf, holdRoot, onFieldClosed };
