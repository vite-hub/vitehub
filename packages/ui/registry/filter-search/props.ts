import type { ChoicesInputSource } from "../../src/headless/choices-input.ts";
import type { FilterSearchOptions } from "./types.ts";

export interface FilterSearchProps extends FilterSearchOptions {
  choices: ChoicesInputSource;
}
