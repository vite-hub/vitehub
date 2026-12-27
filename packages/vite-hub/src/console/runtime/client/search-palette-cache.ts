import type { ConsoleDocumentOverview } from "./documents";
import type { ConsoleNavigation } from "./sections";
import type { ConsoleContributedSection, ConsoleDocumentCollection } from "../definitions";
import type { ConsoleSectionDetails, ConsoleSectionId } from "../sections";

export const consoleSearchPaletteCacheTtlMs = 30_000;

export interface ConsoleDefinitionSearchItem {
  details: ConsoleSectionDetails;
  file: string;
  name: string;
  section: ConsoleSectionId;
  source: string;
}

export interface ConsoleKVSearchItem {
  key: string;
  store: string;
}

export interface ConsoleDocumentSearchSection {
  collections: ConsoleDocumentCollection[];
  details: ConsoleContributedSection;
  overview?: ConsoleDocumentOverview;
}

export interface ConsoleSearchPaletteCacheEntry {
  definitionItems: ConsoleDefinitionSearchItem[];
  discoveredAgentNames: string[];
  discoveredHistoricalAgentNames: string[];
  documentSections: ConsoleDocumentSearchSection[];
  fetchedAt: number;
  kvItems: ConsoleKVSearchItem[];
  kvSearchTruncated: boolean;
  navigation: ConsoleNavigation;
  sections: ConsoleSectionId[];
}

const maxPaletteCacheEntries = 16;
const paletteCache = new Map<string, ConsoleSearchPaletteCacheEntry>();

export function readConsoleSearchPaletteCache(key: string): ConsoleSearchPaletteCacheEntry | undefined {
  const entry = paletteCache.get(key);
  if (!entry) return undefined;
  paletteCache.delete(key);
  paletteCache.set(key, entry);
  return entry;
}

export function writeConsoleSearchPaletteCache(key: string, entry: ConsoleSearchPaletteCacheEntry): void {
  paletteCache.delete(key);
  paletteCache.set(key, entry);
  while (paletteCache.size > maxPaletteCacheEntries) {
    const oldest = paletteCache.keys().next().value;
    if (oldest === undefined) break;
    paletteCache.delete(oldest);
  }
}

export function deleteConsoleSearchPaletteCache(key: string): void {
  paletteCache.delete(key);
}

export function clearConsoleSearchPaletteCache(): void {
  paletteCache.clear();
}
