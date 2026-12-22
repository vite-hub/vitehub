// src/foundation/lists/listbox.ts
import {
  createListboxEngine,
  isGroup,
  isSeparator,
  toListItem
} from "./listbox-engine.js";
import { foldText, leadingSpaces } from "../text/match.js";
import {
  flattenData,
  highlightable,
  highlightedValue,
  highlightFromCode,
  itemKey,
  revealInList,
  toListItem as toListItem2
} from "./listbox-engine.js";
function textMatchesNeedle(text, needle, mode) {
  const haystack = foldText(text);
  return mode === "startsWith" ? haystack.startsWith(needle, leadingSpaces(haystack)) : haystack.includes(needle);
}
function textMatches(text, query, mode) {
  const needle = foldText(query.trim());
  return !needle || textMatchesNeedle(text, needle, mode);
}
function itemMatchesNeedle(item, needle, mode) {
  if (textMatchesNeedle(item.label, needle, mode)) {
    return true;
  }
  const keywords = item.keywords;
  if (keywords) {
    for (let index = 0; index < keywords.length; index++) {
      if (textMatchesNeedle(keywords[index], needle, mode)) {
        return true;
      }
    }
  }
  return false;
}
function itemScore(item, query, filter) {
  if (filter === false || filter === void 0 || !query.trim()) {
    return 1;
  }
  if (typeof filter === "function") {
    const result = filter(item, query);
    return typeof result === "number" ? Math.max(0, result) : result ? 1 : 0;
  }
  const needle = foldText(query.trim());
  return !needle || itemMatchesNeedle(item, needle, filter) ? 1 : 0;
}
function itemMatches(item, query, filter) {
  return itemScore(item, query, filter) > 0;
}
function filterData(data, query, filter, { rank = false } = {}) {
  if (filter === false || filter === void 0) {
    return data;
  }
  const trimmed = query.trim();
  if (!trimmed) {
    return data;
  }
  if (rank) {
    return rankData(data, query, trimmed, filter);
  }
  const needle = typeof filter === "function" ? "" : foldText(trimmed);
  if (typeof filter !== "function" && !needle) {
    return data;
  }
  const matchesEntry = (entry) => {
    if (typeof filter === "function") {
      const result2 = filter(toListItem(entry), query);
      return typeof result2 === "number" ? result2 > 0 : !!result2;
    }
    return typeof entry === "string" ? textMatchesNeedle(entry, needle, filter) : itemMatchesNeedle(entry, needle, filter);
  };
  const result = [];
  let separator;
  const keep = (entry) => {
    if (separator && result.length) {
      result.push(separator);
    }
    separator = void 0;
    result.push(entry);
  };
  for (let index = 0; index < data.length; index++) {
    const entry = data[index];
    if (isSeparator(entry)) {
      separator = entry;
      continue;
    }
    if (isGroup(entry)) {
      const items = [];
      for (let childIndex = 0; childIndex < entry.items.length; childIndex++) {
        const child = entry.items[childIndex];
        if (matchesEntry(child)) {
          items.push(child);
        }
      }
      if (items.length) {
        keep({ ...entry, items });
      }
      continue;
    }
    if (matchesEntry(entry)) {
      keep(entry);
    }
  }
  return result;
}
var byScore = (a, b) => b.score - a.score;
function rankData(data, query, trimmed, filter) {
  const needle = typeof filter === "function" ? "" : foldText(trimmed);
  const scoreEntry = (entry) => {
    if (typeof filter === "function") {
      const result2 = filter(toListItem(entry), query);
      return typeof result2 === "number" ? Math.max(0, result2) : result2 ? 1 : 0;
    }
    if (!needle) {
      return 1;
    }
    return (typeof entry === "string" ? textMatchesNeedle(entry, needle, filter) : itemMatchesNeedle(entry, needle, filter)) ? 1 : 0;
  };
  const ranked = [];
  let ordered = true;
  let previousScore = Infinity;
  let separator;
  const keep = (entry, score) => {
    if (score > previousScore) {
      ordered = false;
    }
    previousScore = score;
    ranked.push({
      entry,
      score,
      separator: ranked.length ? separator : void 0
    });
    separator = void 0;
  };
  for (let index = 0; index < data.length; index++) {
    const entry = data[index];
    if (isSeparator(entry)) {
      separator = entry;
      continue;
    }
    if (isGroup(entry)) {
      const items = [];
      let groupOrdered = true;
      let groupPrevious = Infinity;
      for (let childIndex = 0; childIndex < entry.items.length; childIndex++) {
        const child = entry.items[childIndex];
        const score2 = scoreEntry(child);
        if (score2 > 0) {
          if (score2 > groupPrevious) {
            groupOrdered = false;
          }
          groupPrevious = score2;
          items.push({ entry: child, score: score2 });
        }
      }
      if (!items.length) {
        continue;
      }
      if (!groupOrdered) {
        items.sort(byScore);
      }
      const entries = [];
      for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
        entries.push(items[itemIndex].entry);
      }
      keep({ ...entry, items: entries }, items[0].score);
      continue;
    }
    const score = scoreEntry(entry);
    if (score > 0) {
      keep(entry, score);
    }
  }
  if (!ordered) {
    ranked.sort(byScore);
    const result2 = [];
    for (let index = 0; index < ranked.length; index++) {
      result2.push(ranked[index].entry);
    }
    return result2;
  }
  const result = [];
  for (let index = 0; index < ranked.length; index++) {
    const item = ranked[index];
    if (item.separator) {
      result.push(item.separator);
    }
    result.push(item.entry);
  }
  return result;
}
var filtering = { data: filterData, matches: itemMatches };
function createFilteredListbox(config) {
  return createListboxEngine(config, filtering);
}
function filterAttribute(modes, fallback) {
  return (attribute) => {
    if (attribute === null) {
      return void 0;
    }
    if (attribute === "false") {
      return false;
    }
    return modes.includes(attribute) ? attribute : fallback;
  };
}
export {
  createFilteredListbox,
  filterAttribute,
  filterData,
  flattenData,
  highlightFromCode,
  highlightable,
  highlightedValue,
  itemKey,
  itemMatches,
  revealInList,
  textMatches,
  toListItem2 as toListItem
};
