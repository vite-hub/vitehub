import "../../core/vitehub.css";
import "../table.css";
import type { HTMLAttributes, TdHTMLAttributes, ThHTMLAttributes } from "react";
import type { NoEmits } from "../../core/contract.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { TableBodySlots, TableCaptionSlots, TableCellSlots, TableEmptyProps as TableEmptyContract, TableEmptySlots, TableFooterSlots, TableHeadSlots, TableHeaderSlots, TableRowSlots, TableSlots } from "../types.ts";

export type TableProps = ReactProps<NoEmits, NoEmits, TableSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;
export type TableHeaderProps = ReactProps<NoEmits, NoEmits, TableHeaderSlots> & Omit<HTMLAttributes<HTMLTableSectionElement>, "children">;
export type TableBodyProps = ReactProps<NoEmits, NoEmits, TableBodySlots> & Omit<HTMLAttributes<HTMLTableSectionElement>, "children">;
export type TableFooterProps = ReactProps<NoEmits, NoEmits, TableFooterSlots> & Omit<HTMLAttributes<HTMLTableSectionElement>, "children">;
export type TableRowProps = ReactProps<NoEmits, NoEmits, TableRowSlots> & Omit<HTMLAttributes<HTMLTableRowElement>, "children">;
export type TableHeadProps = ReactProps<NoEmits, NoEmits, TableHeadSlots> & Omit<ThHTMLAttributes<HTMLTableCellElement>, "children">;
export type TableCellProps = ReactProps<NoEmits, NoEmits, TableCellSlots> & Omit<TdHTMLAttributes<HTMLTableCellElement>, "children">;
export type TableCaptionProps = ReactProps<NoEmits, NoEmits, TableCaptionSlots> & Omit<HTMLAttributes<HTMLTableCaptionElement>, "children">;
export type TableEmptyProps = ReactProps<TableEmptyContract, NoEmits, TableEmptySlots> & Omit<HTMLAttributes<HTMLTableRowElement>, "children">;

export function Table({ children, ...rest }: TableProps) {
  return (
    <div {...rest} data-slot="table-container">
      <table data-slot="table">{children}</table>
    </div>
  );
}

export function TableHeader(props: TableHeaderProps) {
  return <thead {...props} data-slot="table-header" />;
}

export function TableBody(props: TableBodyProps) {
  return <tbody {...props} data-slot="table-body" />;
}

export function TableFooter(props: TableFooterProps) {
  return <tfoot {...props} data-slot="table-footer" />;
}

export function TableRow(props: TableRowProps) {
  return <tr {...props} data-slot="table-row" />;
}

export function TableHead({ scope = "col", ...props }: TableHeadProps) {
  return <th {...props} data-slot="table-head" scope={scope} />;
}

export function TableCell(props: TableCellProps) {
  return <td {...props} data-slot="table-cell" />;
}

export function TableCaption(props: TableCaptionProps) {
  return <caption {...props} data-slot="table-caption" />;
}

export function TableEmpty({ colspan = 1, label = "No results.", children, ...rest }: TableEmptyProps) {
  return (
    <tr {...rest} data-slot="table-empty">
      <td colSpan={colspan}>{children ?? label}</td>
    </tr>
  );
}
