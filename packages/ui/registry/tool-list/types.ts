export interface ToolListTool {
  name: string;
  label?: string;
  description?: string;
  icon?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
  mcp?: { server: string; name: string };
}

export interface ToolListProps {
  tools: readonly ToolListTool[];
  calls?: Readonly<Record<string, number>>;
}

export interface ToolListEmits {
  select: [{ tool: ToolListTool }];
}

export interface ToolListSlots {
  icon?: (props: { tool: ToolListTool; icon: string }) => unknown;
  chevron?: () => unknown;
}

export interface ToolListSchemaProps {
  label: string;
  schema?: unknown;
}
