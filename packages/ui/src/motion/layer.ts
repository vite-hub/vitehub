import { rekaDragAttribute, rekaHandleSelector } from "./effects/divider.ts";
import { isMotionOff, optOut } from "./opt-out.ts";
import { onReducedMotionChange, prefersReducedMotion } from "./reduced-motion.ts";
import { claimMotionLayer, defineOwnEffect, handOffMotionEffects, listMotionEffects, motionEffectRegistrations, motionStateAttributes, onMotionEffectsChange, otherMotionLayer, panelAttribute, panelSync, tooltipWrapper } from "./registry.ts";
import type { MotionEffect, MotionPress, MotionRoot, MotionStateAttribute } from "./registry.ts";

export type { MotionRoot } from "./registry.ts";

export { isMotionOff } from "./opt-out.ts";

type PressItem = { element: HTMLElement; press: MotionPress; leave?: () => void; splitter?: true };
const roots = new Map<MotionRoot, { installs: number; watchers: Map<MotionEffect, () => void> }>();
let observer: MutationObserver | undefined;
const presses = new Map<number | "key", PressItem[]>();
let splitterPointer: { event: PointerEvent; path: EventTarget[] } | undefined;
let stopWatching: Array<() => void> = [];
const pressedBy = Symbol.for("vite-hub.motion.effect-presses");
const eventPresses = (event: Event): Map<Element, Set<string>> => {
  const claimed = Reflect.get(event, pressedBy) as Map<Element, Set<string>> | undefined;
  if (claimed) return claimed;
  const effects = new Map<Element, Set<string>>();
  Reflect.set(event, pressedBy, effects);
  return effects;
};

const unreadable = new Set<string>();
let cachedEnterEffects: MotionEffect[] = [];
let cachedEnterSelector = "";
let enterCacheDirty = true;

function matches(element: Element, selector: string): boolean {
  if (unreadable.has(selector)) return false;
  try {
    return element.matches(selector);
  }
  catch {
    unreadable.add(selector);
    enterCacheDirty = true;
    return false;
  }
}

function hasDirectTooltipChild(element: Element): boolean {
  for (let child = element.firstElementChild; child; child = child.nextElementSibling) {
    if (child.getAttribute("role") === "tooltip") return true;
  }
  return false;
}

function syncEnterCache(effects: readonly MotionEffect[]): { effects: MotionEffect[]; selector: string } {
  if (enterCacheDirty) {
    cachedEnterEffects = effects.filter(effect => Boolean(effect.enter) && !unreadable.has(effect.selector));
    cachedEnterSelector = cachedEnterEffects.map(effect => effect.selector).join(", ");
    enterCacheDirty = false;
  }
  return { effects: cachedEnterEffects, selector: cachedEnterSelector };
}

function validateEnterSelectors(effects: readonly MotionEffect[]): { effects: MotionEffect[]; selector: string } {
  const probe = document.documentElement;
  for (const effect of effects) {
    if (effect.enter && !unreadable.has(effect.selector)) matches(probe, effect.selector);
  }
  enterCacheDirty = true;
  return syncEnterCache(effects);
}

function syncPanel(effects: readonly MotionEffect[], target?: HTMLElement): void {
  for (const effect of effects) {
    if (effect.name !== "panel") continue;
    // SAFETY: the built-in panel effect attaches its internal sync handler under `panelSync`.
    const sync = Reflect.get(effect, panelSync) as ((element?: HTMLElement) => void) | undefined;
    sync?.(target);
  }
}

function covered(element: Element): boolean {
  let node: Element = element;
  for (;;) {
    for (const root of roots.keys()) if (root instanceof Element && root.contains(node)) return true;
    const root = node.getRootNode();
    if ((root instanceof Document || root instanceof ShadowRoot) && roots.has(root)) return true;
    if (!(root instanceof ShadowRoot)) return false;
    node = root.host;
  }
}

function find(path: EventTarget[], selector: string): HTMLElement | undefined {
  let lastOff = -1;
  path.forEach((node, index) => {
    if (node instanceof Element && node.matches(optOut)) lastOff = index;
  });
  const index = path.findIndex(node => node instanceof HTMLElement && matches(node, selector));
  return index === -1 || index <= lastOff || !covered(path[index] as HTMLElement) ? undefined : path[index] as HTMLElement;
}

function begin(id: number | "key", event: PointerEvent | KeyboardEvent, path: EventTarget[]): void {
  end(id, true);
  const claimed = eventPresses(event);
  const started: PressItem[] = [];
  for (const { effect, isReduced } of motionEffectRegistrations()) {
    if (!effect.press || isReduced()) continue;
    const element = find(path, effect.selector);
    if (!element || (id === "key" && element !== path[0])) continue;
    const previous = claimed.get(element);
    if (previous?.has(effect.name)) continue;
    const press = effect.press(element, event);
    if (!press) continue;
    if (previous) previous.add(effect.name);
    else claimed.set(element, new Set([effect.name]));
    const item: PressItem = { element, press };
    if (id !== "key" && !press.move) {
      item.leave = () => endItem(id, item, true);
      element.addEventListener("pointerleave", item.leave, { once: true });
    }
    started.push(item);
  }
  if (!started.length) return;
  presses.set(id, started);
  if (started.some(item => item.press.move)) document.addEventListener("pointermove", onPointerMove, { capture: true, passive: true });
}

function finishItem(item: PressItem, cancelled: boolean): void {
  if (item.leave) item.element.removeEventListener("pointerleave", item.leave);
  if (cancelled && item.press.cancel) item.press.cancel();
  else item.press.release();
}

function end(id: number | "key", cancelled = false): void {
  const items = presses.get(id);
  if (!items) return;
  presses.delete(id);
  for (const item of items) finishItem(item, cancelled);
  stopPointerMoveIfIdle();
}

function endItem(id: number | "key", item: PressItem, cancelled = false): void {
  const items = presses.get(id);
  const index = items?.indexOf(item) ?? -1;
  if (!items || index === -1) return;
  items.splice(index, 1);
  if (!items.length) presses.delete(id);
  finishItem(item, cancelled);
  stopPointerMoveIfIdle();
}

function stopPointerMoveIfIdle(): void {
  if (![...presses.values()].some(list => list.some(item => item.press.move))) {
    document.removeEventListener("pointermove", onPointerMove, { capture: true });
  }
}

function onPointerDown(event: PointerEvent): void {
  if (event.button !== 0) return;
  const path = event.composedPath();
  if (event.isPrimary) splitterPointer = { event, path };
  begin(event.pointerId, event, path);
}

function onPointerUp(event: PointerEvent): void {
  if (splitterPointer?.event.pointerId === event.pointerId) splitterPointer = undefined;
  end(event.pointerId, event.type === "pointercancel");
}

function onPointerMove(event: PointerEvent): void {
  for (const { press } of presses.get(event.pointerId) ?? []) press.move?.(event);
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.repeat || (event.key !== " " && event.key !== "Enter")) return;
  const path = event.composedPath();
  if (event.key === " " && path[0] instanceof Element && path[0].matches("a[href], [role=link]")) return;
  begin("key", event, path);
}

function onKeyUp(event: KeyboardEvent): void {
  if (event.key === " " || event.key === "Enter") end("key");
}

function collectContent(records: MutationRecord[], effects: MotionEffect[]): void {
  const watching = effects.filter(effect => effect.content);
  if (!watching.length) return;
  const changes = new Map<HTMLElement | SVGElement, { added: Node[]; removed: Node[]; texts: Map<Node, string | null>; matched: MotionEffect[] }>();
  const rejected = new Set<Element>();
  for (const record of records) {
    if (record.type === "attributes") continue;
    const element = record.type === "characterData" ? record.target.parentElement : record.target;
    if (!(element instanceof HTMLElement || element instanceof SVGElement)) continue;
    let change = changes.get(element);
    if (!change) {
      if (rejected.has(element)) continue;
      if (!element.isConnected || isMotionOff(element)) {
        rejected.add(element);
        continue;
      }
      let matched: MotionEffect[] | undefined;
      for (const effect of watching) {
        if (matches(element, effect.selector)) (matched ??= []).push(effect);
      }
      if (!matched) {
        rejected.add(element);
        continue;
      }
      change = { added: [], removed: [], texts: new Map(), matched };
      changes.set(element, change);
    }
    if (record.type === "characterData") {
      if (!change.texts.has(record.target)) change.texts.set(record.target, record.oldValue);
      continue;
    }
    for (const node of record.addedNodes) change.added.push(node);
    for (const node of record.removedNodes) change.removed.push(node);
  }
  for (const [element, change] of changes) {
    if (!element.isConnected || isMotionOff(element)) continue;
    const addedSet = change.removed.length ? new Set(change.added) : undefined;
    const removedSet = change.added.length ? new Set(change.removed) : undefined;
    const added = removedSet ? change.added.filter(node => !removedSet.has(node)) : change.added;
    const removed = addedSet ? change.removed.filter(node => !addedSet.has(node)) : change.removed;
    const texts = change.texts;
    let oldText: string | undefined;
    let replacedAll = false;
    if (removed.length) {
      const keptAdded = new Set(added);
      replacedAll = true;
      for (let child = element.firstChild; child; child = child.nextSibling) {
        if (!keptAdded.has(child)) {
          replacedAll = false;
          break;
        }
      }
    }
    if (replacedAll) oldText = removed.map(node => node.textContent ?? "").join("");
    else if (texts.size === 1 && element.childNodes.length === 1 && texts.has(element.firstChild!)) oldText = texts.get(element.firstChild!) ?? "";
    for (const effect of change.matched) effect.content!(element, { added, removed, oldText });
  }
}

function onSplitterDrag(handle: HTMLElement): void {
  if (!splitterPointer || !handle.matches(rekaHandleSelector)) return;
  const registration = motionEffectRegistrations().find(({ effect }) => effect.name === "divider");
  if (!registration || registration.isReduced()) return;
  const { event, path } = splitterPointer;
  const items = presses.get(event.pointerId) ?? [];
  const current = items.find(item => item.splitter && item.element === handle);
  if (handle.getAttribute(rekaDragAttribute) !== "pointer") {
    if (current) endItem(event.pointerId, current);
    return;
  }
  if (current || !path.includes(handle.getRootNode()) || !covered(handle) || isMotionOff(handle)) return;
  const press = registration.effect.press?.(handle, event);
  if (!press) return;
  items.push({ element: handle, press, splitter: true });
  presses.set(event.pointerId, items);
  document.addEventListener("pointermove", onPointerMove, { capture: true, passive: true });
}

function dispatchEnter(element: HTMLElement, enterEffects: readonly MotionEffect[]): void {
  if (isMotionOff(element)) return;
  if (enterEffects.length === 1) {
    enterEffects[0]!.enter!(element);
    return;
  }
  for (const effect of enterEffects) {
    if (matches(element, effect.selector)) effect.enter!(element);
  }
}

function dispatchEnterFound(found: Iterable<HTMLElement>, enterEffects: readonly MotionEffect[]): void {
  if (enterEffects.length === 1) {
    const only = enterEffects[0]!;
    for (const element of found) if (!isMotionOff(element)) only.enter!(element);
    return;
  }
  for (const effect of enterEffects) {
    for (const element of found) {
      if (matches(element, effect.selector) && !isMotionOff(element)) effect.enter!(element);
    }
  }
}

function queryEnterBatch(target: HTMLElement, added: readonly HTMLElement[], enterEffects: MotionEffect[], enterSelector: string, effects: readonly MotionEffect[]): { effects: MotionEffect[]; selector: string } {
  if (isMotionOff(target)) return { effects: enterEffects, selector: enterSelector };
  let found: NodeListOf<HTMLElement>;
  try {
    found = target.querySelectorAll<HTMLElement>(enterSelector);
  }
  catch {
    const validated = validateEnterSelectors(effects);
    enterEffects = validated.effects;
    enterSelector = validated.selector;
    if (!enterSelector) return validated;
    found = target.querySelectorAll<HTMLElement>(enterSelector);
  }
  if (!found.length) return { effects: enterEffects, selector: enterSelector };
  const addedSet = new Set<Element>(added);
  if (addedSet.size === target.childElementCount && added.every(node => node.parentElement === target)) {
    dispatchEnterFound(found, enterEffects);
    return { effects: enterEffects, selector: enterSelector };
  }
  const matched: HTMLElement[] = [];
  for (const element of found) {
    for (let current: Element | null = element; current && current !== target; current = current.parentElement) {
      if (addedSet.has(current)) {
        matched.push(element);
        break;
      }
    }
  }
  if (matched.length) dispatchEnterFound(matched, enterEffects);
  return { effects: enterEffects, selector: enterSelector };
}

function onMutations(batch: MutationRecord[]): void {
  const records = [...new Set(batch)];
  const effects = listMotionEffects();
  const dispatched = new Map<HTMLElement, Map<MotionStateAttribute, Set<string | null>>>();
  let { effects: enterEffects, selector: enterSelector } = syncEnterCache(effects);
  let hadRemovals = false;
  const addedByTarget = new Map<HTMLElement, HTMLElement[]>();
  const directAdded: HTMLElement[] = [];
  collectContent(records, effects);
  for (const record of records) {
    if (record.type === "characterData") continue;
    if (record.type === "attributes") {
      const element = record.target;
      if (!(element instanceof HTMLElement)) continue;
      if (record.attributeName === rekaDragAttribute) {
        onSplitterDrag(element);
        continue;
      }
      if (record.attributeName === panelAttribute) {
        syncPanel(effects, element);
        continue;
      }
      const attribute = record.attributeName as MotionStateAttribute;
      const value = element.getAttribute(attribute);
      if (value === record.oldValue) continue;
      let attributes = dispatched.get(element);
      if (!attributes) dispatched.set(element, attributes = new Map());
      let oldValues = attributes.get(attribute);
      if (!oldValues) attributes.set(attribute, oldValues = new Set());
      if (oldValues.has(record.oldValue)) continue;
      oldValues.add(record.oldValue);
      for (const effect of effects) {
        if (!effect.state) continue;
        const matched = matches(element, effect.selector) || (tooltipWrapper in effect && hasDirectTooltipChild(element));
        if (matched && !isMotionOff(element)) {
          effect.state(element, { attribute, oldValue: record.oldValue, value });
        }
      }
      continue;
    }
    if (record.removedNodes.length) hadRemovals = true;
    if (!enterSelector || !record.addedNodes.length) continue;
    const target = record.target;
    if (target instanceof HTMLElement && target.isConnected) {
      let bucket = addedByTarget.get(target);
      for (const node of record.addedNodes) {
        if (node instanceof HTMLElement && node.isConnected) {
          if (!bucket) addedByTarget.set(target, bucket = []);
          bucket.push(node);
        }
      }
      continue;
    }
    for (const node of record.addedNodes) {
      if (node instanceof HTMLElement && node.isConnected) directAdded.push(node);
    }
  }
  const checkNode = (node: HTMLElement): boolean => {
    if (!enterSelector) return false;
    let selfMatches = false;
    try {
      selfMatches = node.matches(enterSelector);
    }
    catch {
      ({ effects: enterEffects, selector: enterSelector } = validateEnterSelectors(effects));
      if (!enterSelector) return false;
      selfMatches = node.matches(enterSelector);
    }
    if (selfMatches) dispatchEnter(node, enterEffects);
    if (node.childElementCount === 0 || isMotionOff(node)) return true;
    let found: NodeListOf<HTMLElement>;
    try {
      found = node.querySelectorAll<HTMLElement>(enterSelector);
    }
    catch {
      ({ effects: enterEffects, selector: enterSelector } = validateEnterSelectors(effects));
      if (!enterSelector) return false;
      found = node.querySelectorAll<HTMLElement>(enterSelector);
    }
    if (found.length) dispatchEnterFound(found, enterEffects);
    return true;
  };
  for (const [target, added] of addedByTarget) {
    if (!enterSelector) break;
    if (added.length >= 4 && target.childElementCount <= added.length * 2) {
      ({ effects: enterEffects, selector: enterSelector } = queryEnterBatch(target, added, enterEffects, enterSelector, effects));
      continue;
    }
    for (const node of new Set(added)) if (node.parentElement === target && !checkNode(node)) break;
  }
  for (const node of directAdded) if (!checkNode(node)) break;
  if (hadRemovals) syncPanel(effects);
}

function observe(root: MotionRoot, observer: MutationObserver): void {
  const effects = listMotionEffects();
  const content = effects.some(effect => effect.content);
  const extraAttributes: string[] = [];
  if (effects.some(effect => effect.name === "divider")) extraAttributes.push(rekaDragAttribute);
  if (effects.some(effect => effect.name === "panel")) extraAttributes.push(panelAttribute);
  observer.observe(root, {
    attributes: true,
    attributeFilter: [...motionStateAttributes, ...extraAttributes],
    attributeOldValue: true,
    childList: content || effects.some(effect => effect.enter || effect.name === "panel"),
    characterData: content,
    characterDataOldValue: content,
    subtree: true,
  });
}

function syncWatchers(root: MotionRoot, watchers: Map<MotionEffect, () => void>): void {
  const effects = listMotionEffects();
  for (const [effect, stop] of watchers) {
    if (effects.includes(effect)) continue;
    stop();
    watchers.delete(effect);
  }
  for (const effect of effects) {
    if (effect.watch && !watchers.has(effect)) watchers.set(effect, effect.watch(root));
  }
}

function cancelPresses(): void {
  splitterPointer = undefined;
  for (const id of presses.keys()) end(id, true);
}

function startDocument(): void {
  const listeners = new AbortController();
  const options = { capture: true, passive: true, signal: listeners.signal };
  document.addEventListener("pointerdown", onPointerDown, options);
  document.addEventListener("pointerup", onPointerUp, options);
  document.addEventListener("pointercancel", onPointerUp, options);
  document.addEventListener("keydown", onKeyDown, options);
  document.addEventListener("keyup", onKeyUp, options);
  stopWatching = [
    () => {
      listeners.abort();
      cancelPresses();
    },
    onReducedMotionChange((reduced) => {
      if (reduced) cancelPresses();
    }),
  ];
}

/** What `installMotion` of `@vite-hub/ui/motion/core` runs. */
export interface InstallMotionOptions {
  /**
   * The effects that the install runs, such as `[pressEffect, appearEffect]`. Only these effects go in the bundle.
   * Effects are shared by every install that uses the same copy of the module: an effect that one install adds also
   * runs in the others.
   */
  effects: readonly MotionEffect[];
}

/**
 * Starts the motion layer in `root`, the document, a shadow root, or an element and everything in it, with the effects
 * in `options.effects`. The other built-in effects stay out of the bundle. It listens once on the document and reads the composed path, so a press also reaches
 * the shadow roots inside an installed root. Pass a shadow root to also watch the state attributes inside it: an
 * observer does not see into a shadow root. A surface that installs only its own host and shadow roots, such as the
 * page pill, does not move the elements of the page around it.
 *
 * It is safe to call more than once. Returns a function that stops this install. The layer stops when every install
 * has stopped. On the server it does nothing. `installMotion(root?)` of `@vite-hub/ui/motion` is this function with
 * every built-in effect.
 *
 * When another copy of the module installed first, this install and these effects go to that copy, the shared layer,
 * so an element that both copies cover moves once.
 */
export function installMotion(root: MotionRoot, options: InstallMotionOptions): () => void {
  if (typeof document === "undefined") return () => {};
  const shared = otherMotionLayer();
  if (shared) {
    handOffMotionEffects(shared);
    return shared.install(root, options.effects, prefersReducedMotion);
  }
  claimMotionLayer(sharedLayer);
  return installOwn(root, options.effects);
}

const sharedLayer = {
  define: defineOwnEffect,
  install: installOwn,
};

function installOwn(root: MotionRoot, effects: readonly MotionEffect[], isReduced = prefersReducedMotion): () => void {
  enterCacheDirty = true;
  const defined = new Set(listMotionEffects().map(effect => effect.name));
  for (const effect of effects) if (!defined.has(effect.name)) defineOwnEffect(effect, isReduced);
  if (!observer) {
    startDocument();
    const active = new MutationObserver((records, source) => onMutations(records.concat(source.takeRecords())));
    observer = active;
    stopWatching.push(onMotionEffectsChange(() => {
      enterCacheDirty = true;
      for (const [root, { watchers }] of roots) {
        observe(root, active);
        syncWatchers(root, watchers);
      }
    }));
  }
  const entry = roots.get(root);
  if (entry) entry.installs++;
  else {
    const watchers = new Map<MotionEffect, () => void>();
    observe(root, observer);
    roots.set(root, { installs: 1, watchers });
    syncWatchers(root, watchers);
  }
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    const current = roots.get(root);
    if (!current || --current.installs > 0) return;
    roots.delete(root);
    const active = observer!;
    const pending = active.takeRecords();
    active.disconnect();
    for (const stop of current.watchers.values()) stop();
    if (roots.size) {
      for (const root of roots.keys()) observe(root, active);
      if (pending.length) queueMicrotask(() => {
        if (observer !== active) return;
        const remaining = [...roots.keys()];
        onMutations(pending.filter(record => remaining.some(root => root.contains(record.target))));
      });
      return;
    }
    observer = undefined;
    for (const stop of stopWatching) stop();
    stopWatching = [];
  };
}
