<script lang="ts">
  import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "../../table/svelte/index.ts";

  const rows = [
    { branch: "main", status: "Live", age: "3m" },
    { branch: "feat/registry", status: "Building", age: "10m" },
  ];
</script>

<div data-slot="example-table" style="max-width: 32rem">
  <Table>
    <TableCaption>The last deploys.</TableCaption>
    <TableHeader>
      <TableRow>
        <TableHead>Branch</TableHead>
        <TableHead>Status</TableHead>
        <TableHead>Age</TableHead>
      </TableRow>
    </TableHeader>
    <TableBody>
      {#each rows as row (row.branch)}
        <TableRow>
          <TableHead scope="row">{row.branch}</TableHead>
          <TableCell>{row.status}</TableCell>
          <TableCell>{row.age}</TableCell>
        </TableRow>
      {/each}
    </TableBody>
  </Table>
</div>
