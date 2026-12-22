// src/components/command/command-api.ts
import {
  createAutocompleteCore
} from "../../foundation/lists/autocomplete-core.js";
import { commandShortcuts, findCommand, pageItems } from "./command-data.js";
import { initialApple } from "../../foundation/platform/platform.js";
import { noListing } from "../../foundation/lists/listbox-listing.js";
import { announcePending, isPromise } from "../../foundation/kernel/action.js";
import { isComposing, selectEvent } from "../../foundation/kernel/events.js";
import {
  composingInput,
  endComposition
} from "../../foundation/lists/composition.js";
import {
  adoptPlatform,
  bindPartShortcut,
  shortcutOf
} from "../../foundation/shortcuts/shortcut-slot.js";
import { shortcuts } from "../../foundation/shortcuts/shortcuts.js";
import { runsShortcut } from "../../foundation/shortcuts/create-shortcuts.js";
import {
  changeSource,
  createChange
} from "../../foundation/kernel/input-source.js";
import { deriveFromOptions } from "../../foundation/kernel/derive.js";
function initialCommandState(options) {
  return {
    // Inline, so always open.
    open: true,
    value: options.value !== void 0 ? options.value : options.defaultValue ?? null,
    highlighted: null,
    query: options.query ?? options.defaultQuery ?? "",
    composingFrom: null,
    pages: options.pages ?? options.defaultPages ?? [],
    queries: [],
    items: options.items,
    status: options.status ?? "idle",
    pending: [],
    error: null,
    apple: initialApple(),
    mounts: 0,
    settled: false,
    listed: null,
    // Inline, so focus never has to move into the list.
    focusInList: false,
    groupLabels: [],
    fieldName: null,
    listing: noListing
  };
}
function syncCommandState(options) {
  return {
    items: options.items,
    status: options.status ?? "idle",
    ...options.value === void 0 ? {} : { value: options.value },
    ...options.query === void 0 ? {} : { query: options.query },
    ...options.pages === void 0 ? {} : { pages: options.pages }
  };
}
var currentPage = (state) => state.pages.at(-1) ?? null;
function commandApiBody(context) {
  const { id, store, options, element } = context;
  announcePending(context, () => store.get().pending.length > 0);
  const change = createChange(context);
  const itemProps = (key) => context.props("item", key);
  const items = () => pageItems(store.get().items, store.get().pages);
  const indexOf = (key) => key === null ? -1 : core.listbox.entries().findIndex((entry) => entry.key === key);
  function highlight(key, why) {
    if (key === store.get().value) {
      return false;
    }
    if (why) {
      return change("value", key, {
        reason: why.reason,
        event: why.event,
        index: indexOf(key)
      });
    }
    if (options().value === void 0) {
      store.set({ value: key });
    }
    return false;
  }
  let awaiting = null;
  const emptyItems = () => store.get().pages.length ? void 0 : options().emptyItems;
  const core = createAutocompleteCore(context, {
    query: () => store.get().composingFrom ?? store.get().query,
    items,
    emptyItems,
    // Commands are strings, so a filter for them reads every item the engine passes.
    filter: () => options().filter ?? "fuzzy",
    autoHighlight: () => options().autoHighlight === false ? false : "always",
    highlight,
    container: () => element("list"),
    scrollRoot: () => element("root"),
    // A composed page that just changed highlights its best match once its
    // commands mount, for the page change's reason, not for the commands that left.
    settlesMount: () => awaiting !== null
  });
  function setQuery(query, reason, event, composing = false) {
    core.cause(reason, event);
    return change("query", query, { reason, event, composing });
  }
  function search(query, reason, event, composing = false) {
    const changed = setQuery(query, reason, event, composing);
    if (changed && !composing && options().query !== void 0 && options().value !== void 0 && options().filter !== false) {
      core.settleFor(query);
    }
    return changed;
  }
  let pageCause = null;
  function push(page, reason, event) {
    const { pages, query, queries } = store.get();
    pageCause = { reason, event };
    if (!change("pages", [...pages, page], { reason, event })) {
      return false;
    }
    store.set({ queries: [...queries.slice(0, pages.length), query] });
    setQuery("", reason, event);
    return true;
  }
  function pop(reason, event) {
    const { pages, queries } = store.get();
    if (!pages.length) {
      return false;
    }
    pageCause = { reason, event };
    if (!change("pages", pages.slice(0, -1), { reason, event })) {
      return false;
    }
    store.set({ queries: queries.slice(0, pages.length - 1) });
    setQuery(queries[pages.length - 1] ?? "", reason, event);
    return true;
  }
  function run(key, {
    event,
    reason = "item-press"
  }) {
    const props = itemProps(key);
    const data = findCommand(store.get().items, key) ?? findCommand(options().emptyItems, key);
    if (!props && !data) {
      return;
    }
    if (props?.disabled || data?.disabled || store.get().pending.includes(key)) {
      if (event?.type === "click") {
        event.preventDefault();
      }
      return;
    }
    if (store.get().error?.key === key) {
      store.set({ error: null });
    }
    const selection = event && !event.defaultPrevented ? event : selectEvent();
    const source = changeSource("action", event);
    const results = [props?.onSelect?.(selection, { source })];
    const page = props?.page ?? (data?.items ? data.value : void 0);
    if (!selection.defaultPrevented) {
      if (page !== void 0) {
        push(page, reason, event);
      } else {
        results.push(options().onAction?.(key, { event, source }));
      }
    }
    const pending = results.filter(isPromise);
    if (!pending.length) {
      return;
    }
    store.set({ pending: [...store.get().pending, key] });
    const settled = () => store.get().pending.filter((other) => other !== key);
    Promise.all(pending).then(
      () => store.set({ pending: settled() }),
      (failure) => store.set({ pending: settled(), error: { key, reason: failure } })
    );
  }
  function onInputKeyDown(event) {
    if (core.navigate(event)) {
      return;
    }
    const { value, query, pages } = store.get();
    switch (event.key) {
      case "Enter": {
        if ((event.ctrlKey || event.metaKey || event.altKey) && runsShortcut(shortcuts, event)) {
          return;
        }
        if (value === null) {
          if (!isComposing(event)) {
            event.preventDefault();
          }
          return;
        }
        const el = core.listbox.element(value);
        if (el?.matches("a[href]")) {
          el.click();
        } else {
          run(value, { event });
        }
        event.preventDefault();
        return;
      }
      // Escape steps back one thing at a time: the search text, then a page.
      // With neither, it's left to a dialog around the list.
      case "Escape":
        if (!query && !pages.length) {
          return;
        }
        event.preventDefault();
        if (query) {
          search("", "escape-key", event);
        } else {
          pop("escape-key", event);
        }
        return;
      case "Backspace":
        if (!event.target.value && pages.length) {
          event.preventDefault();
          pop("back", event);
        }
    }
  }
  deriveFromOptions(
    context,
    ["highlighted"],
    (synced, state) => "value" in synced && synced.value !== state.highlighted ? { highlighted: synced.value } : void 0
  );
  let previousValue = store.get().value;
  let previousPages = store.get().pages;
  let previousMounts = store.get().mounts;
  store.subscribe(() => {
    const state = store.get();
    if (state.value !== state.highlighted || state.value !== previousValue) {
      previousValue = state.value;
      core.listbox.highlight(state.value);
    }
    if (state.pages !== previousPages) {
      previousPages = state.pages;
      const why = pageCause ?? { reason: "imperative" };
      pageCause = null;
      if (items()) {
        core.settle(true, why);
      } else {
        awaiting = why;
      }
    } else if (awaiting && state.mounts !== previousMounts) {
      const why = awaiting;
      awaiting = null;
      core.settle(true, why);
    }
    previousMounts = state.mounts;
  });
  function bindDataShortcuts(el) {
    let bound;
    let offs = [];
    const sync = () => {
      const { items: items2 } = store.get();
      if (items2 === bound) {
        return;
      }
      bound = items2;
      offs.forEach((off) => off());
      offs = commandShortcuts(items2).map(
        ({ value, shortcut }) => shortcuts.register(
          shortcut,
          (event) => run(value, { event, reason: "shortcut" }),
          { layer: el }
        )
      );
    };
    sync();
    const unsubscribe = store.subscribe(sync);
    return () => {
      unsubscribe();
      offs.forEach((off) => off());
    };
  }
  function bindItemShortcut(el, key, onProps) {
    return bindPartShortcut(
      () => {
        const props = itemProps(key);
        return props?.data || findCommand(store.get().items, key)?.shortcut ? void 0 : props?.shortcut;
      },
      (event) => run(key, { event, reason: "shortcut" }),
      { layer: el },
      onProps
    );
  }
  const api = {
    id,
    getValue: () => store.get().value,
    setValue: (value, {
      reason = "imperative",
      event
    } = {}) => highlight(value, { reason, event }),
    getQuery: () => store.get().query,
    setQuery: (query, {
      reason = "imperative",
      event
    } = {}) => search(query, reason, event),
    getPages: () => store.get().pages,
    setPages(pages, {
      reason = "imperative",
      event
    } = {}) {
      pageCause = { reason, event };
      return change("pages", pages, { reason, event });
    },
    push: (page, {
      reason = "imperative",
      event
    } = {}) => push(page, reason, event),
    pop: ({
      reason = "imperative",
      event
    } = {}) => pop(reason, event),
    run(value) {
      const key = value ?? store.get().value;
      if (key !== null) {
        run(key, {});
      }
    },
    focus: () => element("input")?.focus(),
    // Internal. Used by slots and adapters.
    internal: {
      ...core,
      options,
      itemProps,
      run,
      press: (key, event) => run(key, { event }),
      text: (state) => state.query,
      typed: (el, event) => search(
        el.value,
        "input-change",
        event,
        composingInput(store, event, () => store.get().query)
      ),
      onCompositionEnd: (el, event) => {
        if (el.value === store.get().query) {
          core.cause("input-change", event);
          endComposition(context, store, "query", el.value, event);
        } else {
          search(el.value, "input-change", event);
        }
      },
      onInputKeyDown,
      // Whether a command is on the page shown: outside any page, or on the current one.
      onCurrentPage: (state, page) => page === void 0 || page === currentPage(state),
      // The shortcut of the command an element sits in.
      shortcutOf: (el) => shortcutOf(context, "item", el),
      bindDataShortcuts,
      bindItemShortcut,
      // The client knows its platform now.
      syncPlatform: () => adoptPlatform(store)
    }
  };
  if (store.get().value !== null) {
    core.listbox.highlight(store.get().value);
  }
  core.settle(false, null);
  return api;
}
var commandApi = commandApiBody;
export {
  commandApi,
  currentPage,
  initialCommandState,
  syncCommandState
};
