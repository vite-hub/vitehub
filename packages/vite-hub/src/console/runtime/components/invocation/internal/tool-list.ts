import { ToolList, type ToolListTool } from "@vite-hub/ui";
import { getCurrentInstance, h } from "vue";

export function renderToolList(tools: readonly ToolListTool[], calls: Readonly<Record<string, number>>, selectTool: (name: string) => void) {
  const Icon = getCurrentInstance()?.appContext.components.UIcon;
  return h(
    ToolList,
    { calls, onSelect: ({ tool }: { tool: ToolListTool }) => selectTool(tool.name), tools },
    Icon ? { icon: ({ icon }: { icon: string }) => h(Icon, { name: icon }) } : {},
  );
}
