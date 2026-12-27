import { entries } from "./entries.ts";
import type { FrameworkName } from "./entries.ts";

export async function render(framework: FrameworkName, example: string): Promise<string> {
  return (await entries[framework]()).render(example);
}
