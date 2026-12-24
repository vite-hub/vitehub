<script lang="ts">
  import "../../core/vitehub.css";
  import "../tool-list.css";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import type { HTMLAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { ToolListEmits, ToolListProps, ToolListSlots, ToolListTool } from "../types.ts";
  import ToolListSchema from "./ToolListSchema.svelte";

  let { tools, calls, onSelect, icon, chevron, ...rest }: SvelteProps<ToolListProps, ToolListEmits, ToolListSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children" | "onselect"> = $props();

  function countOf(tool: ToolListTool): string | undefined {
    const count = calls?.[tool.name];
    return count ? `${count} call${count === 1 ? "" : "s"}` : undefined;
  }

  function used(tool: ToolListTool): "true" | "false" | undefined {
    if (!calls) return undefined;
    return calls[tool.name] ? "true" : "false";
  }

  function detailed(tool: ToolListTool): boolean {
    return Boolean(tool.description || tool.inputSchema !== undefined || tool.outputSchema !== undefined);
  }

  function select(event: MouseEvent, tool: ToolListTool) {
    event.preventDefault();
    event.stopPropagation();
    onSelect?.({ tool });
  }
</script>

<div {...rest} data-slot="tool-list">
  {#each tools as tool (tool.name)}
    <svelte:element this={detailed(tool) ? "details" : "div"} data-slot={detailed(tool) ? "tool-list-disclosure" : "tool-list-item"} data-used={used(tool)}>
      <svelte:element this={detailed(tool) ? "summary" : "div"} data-slot="tool-list-row">
        {#if icon && tool.icon}<span aria-hidden="true" data-slot="tool-list-icon">{@render icon({ tool, icon: tool.icon })}</span>{/if}
        <code>{tool.name}</code>
        {#if detailed(tool) || tool.label}<small>{tool.label || tool.description || "Tool contract"}</small>{/if}
        {#if calls}
          {#if countOf(tool) && onSelect}
            <button type="button" data-slot="tool-list-count" aria-label={`${countOf(tool)}, show the first call`} title="Show the first call" onclick={(event) => select(event, tool)}>{countOf(tool)}</button>
          {:else}
            <span data-slot="tool-list-count" aria-label={countOf(tool) ?? "Not used"}>{countOf(tool) ?? "—"}</span>
          {/if}
        {/if}
        {#if detailed(tool)}<span aria-hidden="true" data-slot="tool-list-chevron">{#if chevron}{@render chevron()}{:else}<ChevronDown />{/if}</span>{/if}
      </svelte:element>
      {#if detailed(tool)}
        <div data-slot="tool-list-body">
          {#if tool.mcp}<p>MCP tool: <code>{tool.mcp.name}</code> on <code>{tool.mcp.server}</code></p>{/if}
          {#if tool.description}<p>{tool.description}</p>{/if}
          <ToolListSchema label="Input schema" schema={tool.inputSchema} />
          <ToolListSchema label="Output schema" schema={tool.outputSchema} />
        </div>
      {/if}
    </svelte:element>
  {/each}
</div>
