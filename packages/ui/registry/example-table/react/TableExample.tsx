import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "../../table/react/index.ts";

const rows = [
  { branch: "main", status: "Live", age: "3m" },
  { branch: "feat/registry", status: "Building", age: "10m" },
];

export function TableExample() {
  return (
    <div data-slot="example-table" style={{ maxWidth: "32rem" }}>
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
          {rows.map((row) => (
            <TableRow key={row.branch}>
              <TableHead scope="row">{row.branch}</TableHead>
              <TableCell>{row.status}</TableCell>
              <TableCell>{row.age}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
