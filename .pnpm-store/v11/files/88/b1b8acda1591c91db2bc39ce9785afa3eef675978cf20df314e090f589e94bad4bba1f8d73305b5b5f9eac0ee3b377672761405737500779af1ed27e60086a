// src/foundation/text/fuzzy.ts
import { normalize } from "./typeahead.js";
import { matchVersion, startsWord } from "./match.js";
var coverage = (needle, haystack) => 0.09 * needle.length / haystack.length;
function wordStartIndex(haystack, needle, from) {
  for (let index = from; index !== -1; index = haystack.indexOf(needle, index + 1)) {
    if (startsWord(haystack, index)) {
      return index;
    }
  }
  return -1;
}
function subsequenceScore(haystack, needle) {
  let position = 0;
  let previous = -2;
  let bonus = 0;
  let letters = 0;
  for (let index = 0; index < needle.length; index++) {
    const code = needle.charCodeAt(index);
    if (code === 32) {
      continue;
    }
    const char = code >= 55296 && code <= 56319 && index + 1 < needle.length ? needle.slice(index, ++index + 1) : needle[index];
    const found = haystack.indexOf(char, position);
    if (found === -1) {
      return 0;
    }
    letters++;
    if (startsWord(haystack, found)) {
      bonus += 1;
    }
    if (found === previous + 1) {
      bonus += 1;
    }
    previous = found;
    position = found + 1;
  }
  if (!letters) {
    return 0;
  }
  return 0.1 + 0.4 * bonus / (2 * letters);
}
function scoreFolded(haystack, needle) {
  if (haystack === needle) {
    return 1;
  }
  const index = haystack.indexOf(needle);
  if (index === 0) {
    return 0.9 + coverage(needle, haystack);
  }
  if (index > 0) {
    return (wordStartIndex(haystack, needle, index) !== -1 ? 0.75 : 0.6) + coverage(needle, haystack);
  }
  return subsequenceScore(haystack, needle);
}
var cachedQuery;
var cachedVersion = -1;
var cachedNeedle = "";
function normalizedQuery(query) {
  const version = matchVersion();
  if (query !== cachedQuery || version !== cachedVersion) {
    cachedQuery = query;
    cachedVersion = version;
    cachedNeedle = normalize(query);
  }
  return cachedNeedle;
}
function fuzzyScore(text, query) {
  const needle = normalizedQuery(query);
  return needle ? scoreFolded(normalize(text), needle) : 1;
}
function fuzzyFilter(item, query) {
  const needle = normalizedQuery(query);
  if (!needle) {
    return 1;
  }
  let best = scoreFolded(normalize(item.label), needle);
  const keywords = item.keywords;
  if (keywords) {
    for (let index = 0; index < keywords.length; index++) {
      const score = scoreFolded(normalize(keywords[index]), needle) * 0.95;
      if (score > best) {
        best = score;
      }
    }
  }
  return best;
}
export {
  fuzzyFilter,
  fuzzyScore
};
