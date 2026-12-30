<script lang="ts">
  import { readSchema } from "../schema.ts";
  import type { ToolListSchemaProps } from "../types.ts";

  let { label, schema }: ToolListSchemaProps = $props();
  const read = $derived(schema === undefined ? undefined : readSchema(schema));
</script>

{#if !read}
  <p data-slot="tool-list-unavailable">{label} not recorded.</p>
{:else}
  <section data-slot="tool-list-schema">
    <strong>{label}</strong>
    {#if read.fields.length}
      <table data-slot="tool-list-properties">
        <thead><tr><th>Field</th><th>Type</th><th>Description</th></tr></thead>
        <tbody>
          {#each read.fields as field (field.name)}
            <tr>
              <td><code>{field.name}</code>{#if field.required}<small>Required</small>{/if}</td>
              <td>{field.type}</td>
              <td>{field.description}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    {/if}
    <details open={!read.fields.length}><summary>JSON schema</summary><pre>{read.text}</pre></details>
  </section>
{/if}
