import "../../core/vitehub.css";
import "../tool-list.css";
import { ChevronDown } from "lucide-react";
import { memo, useMemo } from "react";
import type { HTMLAttributes, MouseEvent } from "react";
import { renderSlot } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import { readSchema } from "../schema.ts";
import type { ToolListEmits, ToolListProps as ToolListContract, ToolListSchemaProps, ToolListSlots, ToolListTool } from "../types.ts";

export type ToolListProps = ReactProps<ToolListContract, ToolListEmits, ToolListSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children" | "onSelect">;

const ToolListSchema = memo(function ToolListSchema({ label, schema }: ToolListSchemaProps) {
  const parsed = useMemo(() => (schema === undefined ? undefined : readSchema(schema)), [schema]);
  if (!parsed) return <p data-slot="tool-list-unavailable">{`${label} not recorded.`}</p>;
  const { fields } = parsed;
  return (
    <section data-slot="tool-list-schema">
      <strong>{label}</strong>
      {fields.length > 0 && (
        <table data-slot="tool-list-properties">
          <thead><tr><th>Field</th><th>Type</th><th>Description</th></tr></thead>
          <tbody>
            {fields.map((field) => (
              <tr key={field.name}>
                <td><code>{field.name}</code>{field.required && <small>Required</small>}</td>
                <td>{field.type}</td>
                <td>{field.description}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <details open={!fields.length}><summary>JSON schema</summary><pre>{parsed.text}</pre></details>
    </section>
  );
});

export function ToolList({ tools, calls, onSelect, icon, chevron, ...rest }: ToolListProps) {
  function select(event: MouseEvent, tool: ToolListTool) {
    event.preventDefault();
    event.stopPropagation();
    onSelect?.({ tool });
  }

  return (
    <div {...rest} data-slot="tool-list">
      {tools.map((tool) => {
        const detailed = Boolean(tool.description || tool.inputSchema !== undefined || tool.outputSchema !== undefined);
        const count = calls?.[tool.name];
        const countText = count ? `${count} call${count === 1 ? "" : "s"}` : undefined;
        const Item = detailed ? "details" : "div";
        const Row = detailed ? "summary" : "div";
        return (
          <Item key={tool.name} data-slot={detailed ? "tool-list-disclosure" : "tool-list-item"} data-used={calls ? (count ? "true" : "false") : undefined}>
            <Row data-slot="tool-list-row">
              {icon !== undefined && tool.icon && <span aria-hidden="true" data-slot="tool-list-icon">{renderSlot(icon, { tool, icon: tool.icon })}</span>}
              <code>{tool.name}</code>
              {(detailed || tool.label) && <small>{tool.label || tool.description || "Tool contract"}</small>}
              {calls && (countText && onSelect
                ? <button type="button" data-slot="tool-list-count" aria-label={`${countText}, show the first call`} title="Show the first call" onClick={(event) => select(event, tool)}>{countText}</button>
                : <span data-slot="tool-list-count" aria-label={countText ?? "Not used"}>{countText ?? "—"}</span>)}
              {detailed && <span aria-hidden="true" data-slot="tool-list-chevron">{chevron ?? <ChevronDown />}</span>}
            </Row>
            {detailed && (
              <div data-slot="tool-list-body">
                {tool.mcp && <p>MCP tool: <code>{tool.mcp.name}</code> on <code>{tool.mcp.server}</code></p>}
                {tool.description && <p>{tool.description}</p>}
                <ToolListSchema label="Input schema" schema={tool.inputSchema} />
                <ToolListSchema label="Output schema" schema={tool.outputSchema} />
              </div>
            )}
          </Item>
        );
      })}
    </div>
  );
}
