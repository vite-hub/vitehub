import { consoleClientErrorDiagnostics } from "../../../console-client-diagnostics.ts"
export interface ConsoleDatabaseCell {
  kind: "bigint" | "boolean" | "bytes" | "date" | "json" | "null" | "number" | "text";
  truncated?: true;
  value: string;
}

export interface ConsoleDatabaseColumn {
  foreignKey?: { column: string; table: string };
  key: string;
  name: string;
  nullable: boolean;
  primary: boolean;
  type: string;
  unique: boolean;
}

export interface ConsoleDatabaseTable {
  columns: ConsoleDatabaseColumn[];
  name: string;
  position: { x: number; y: number };
}

export interface ConsoleDatabaseRelationship {
  from: { column: string; table: string };
  to: { column: string; table: string };
}

export interface ConsoleDatabase {
  database: string;
  databases: string[];
  direction: "asc" | "desc";
  limit: number;
  offset: number;
  relationships: ConsoleDatabaseRelationship[];
  rows: Array<Record<string, ConsoleDatabaseCell>>;
  search: string;
  sort?: string;
  table?: string;
  tables: ConsoleDatabaseTable[];
  total: number;
}

export function consoleDatabaseRequestQuery(input: {
  database?: string;
  direction: "asc" | "desc";
  offset: number;
  search: string;
  sort: string;
  table?: string;
  view: "data" | "schema";
}): Record<string, unknown> {
  if (input.view === "schema") return { database: input.database };
  return {
    database: input.database,
    direction: input.direction,
    limit: 50,
    offset: input.offset,
    search: input.search || undefined,
    sort: input.sort || undefined,
    table: input.table,
  };
}

/** Columns whose values on this page are all numbers. NULL cells do not count either way. */
export function consoleDatabaseNumericColumns(rows: readonly Record<string, ConsoleDatabaseCell>[]): Set<string> {
  const numeric = new Set<string>();
  const other = new Set<string>();
  for (const row of rows) {
    for (const [key, cell] of Object.entries(row)) {
      if (cell.kind === "null") continue;
      (cell.kind === "number" || cell.kind === "bigint" ? numeric : other).add(key);
    }
  }
  return new Set([...numeric].filter((key) => !other.has(key)));
}

const cellKinds = new Set<ConsoleDatabaseCell["kind"]>([
  "bigint",
  "boolean",
  "bytes",
  "date",
  "json",
  "null",
  "number",
  "text",
]);

function record(value: unknown): Record<string, unknown> | undefined {
  return value instanceof Object && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined;
}

function string(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function finiteInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function parseColumn(value: unknown): ConsoleDatabaseColumn | undefined {
  const source = record(value);
  const key = string(source?.key);
  const name = string(source?.name);
  const type = string(source?.type);
  if (!source || !key || !name || !type) return;
  const reference = record(source.foreignKey);
  const table = string(reference?.table);
  const column = string(reference?.column);
  return {
    ...(table && column ? { foreignKey: { column, table } } : {}),
    key,
    name,
    nullable: source.nullable === true,
    primary: source.primary === true,
    type,
    unique: source.unique === true,
  };
}

function parseEndpoint(value: unknown): { column: string; table: string } | undefined {
  const source = record(value);
  const table = string(source?.table);
  const column = string(source?.column);
  return table && column ? { column, table } : undefined;
}

function parseCell(value: unknown): ConsoleDatabaseCell | undefined {
  const source = record(value);
  // SAFETY: The cell kind is checked against the complete ConsoleDatabaseCell kind set before it is returned.
  const kind = string(source?.kind) as ConsoleDatabaseCell["kind"] | undefined;
  const rendered = string(source?.value);
  if (!source || !kind || !cellKinds.has(kind) || rendered === undefined) return;
  return {
    kind,
    ...(source.truncated === true ? { truncated: true } : {}),
    value: rendered,
  };
}

/** The sizes of the schema diagram, in px. A card is a 40px header and one 28px row per column, inside a 1px border. */
export const consoleSchemaLayout = { cardWidth: 264, columnStep: 304, gap: 24, header: 41, origin: 48, row: 28 } as const;

/** The height of a table card in the schema diagram. */
export function consoleSchemaTableHeight(table: Pick<ConsoleDatabaseTable, "columns">): number {
  return consoleSchemaLayout.header + 1 + table.columns.length * consoleSchemaLayout.row;
}

function positionTables(
  tables: Array<Omit<ConsoleDatabaseTable, "position">>,
): ConsoleDatabaseTable[] {
  const { columnStep, gap, origin } = consoleSchemaLayout;
  const columnHeights: number[] = [origin, origin, origin];
  return tables.map((table) => {
    const column = columnHeights.indexOf(Math.min(...columnHeights));
    // SAFETY: columnHeights always contains three entries and indexOf finds one of those entries.
    const position = { x: origin + column * columnStep, y: columnHeights[column]! };
    columnHeights[column] = position.y + consoleSchemaTableHeight(table) + gap;
    return { ...table, position };
  });
}

/** One relationship line of the schema diagram: an SVG path from the foreign key to the column it references. */
export interface ConsoleSchemaLine {
  d: string;
  from: { table: string; x: number; y: number };
  id: string;
  to: { table: string };
}

function roundedPath(points: ReadonlyArray<readonly [number, number]>, radius = 6): string {
  const [first, ...rest] = points;
  if (!first) return "";
  let d = `M ${first[0]} ${first[1]}`;
  rest.forEach((point, index) => {
    const previous = points[index]!;
    const next = rest[index + 1];
    if (!next) {
      d += ` L ${point[0]} ${point[1]}`;
      return;
    }
    const inLength = Math.hypot(point[0] - previous[0], point[1] - previous[1]);
    const outLength = Math.hypot(next[0] - point[0], next[1] - point[1]);
    const r = Math.min(radius, inLength / 2, outLength / 2);
    if (!r) {
      d += ` L ${point[0]} ${point[1]}`;
      return;
    }
    const before = [point[0] - ((point[0] - previous[0]) / inLength) * r, point[1] - ((point[1] - previous[1]) / inLength) * r];
    const after = [point[0] + ((next[0] - point[0]) / outLength) * r, point[1] + ((next[1] - point[1]) / outLength) * r];
    d += ` L ${before[0]} ${before[1]} Q ${point[0]} ${point[1]} ${after[0]} ${after[1]}`;
  });
  return d;
}

/**
 * Routes each relationship with right angles through the gaps between cards, so no line crosses a card. Tables in
 * neighbor columns meet in the gap between them, tables in one column meet in the gap on their left, and tables two
 * columns apart go over the cards. Lines that share a gap get their own lane.
 */
export function consoleSchemaLines(
  tables: readonly ConsoleDatabaseTable[],
  relationships: readonly ConsoleDatabaseRelationship[],
): ConsoleSchemaLine[] {
  if (!relationships.length) return [];
  const { cardWidth, columnStep, header, origin, row } = consoleSchemaLayout;
  const lanes = new Map<number | "top", number>();
  const reserveLane = (key: number | "top", start: number, end: number) => {
    const index = lanes.get(key) ?? 0;
    lanes.set(key, index + 1);
    return () => {
      const intervals = (lanes.get(key) ?? 1) - 1;
      const step = Math.min(6, Math.abs(end - start) / Math.max(1, intervals));
      return start + Math.sign(end - start) * index * step;
    };
  };
  const reserveGutter = (gap: number) => {
    const edge = origin + gap * columnStep;
    const width = gap ? columnStep - cardWidth : origin;
    return reserveLane(gap, edge - width + 8, edge - 8);
  };
  const tablesByName = new Map<string, ConsoleDatabaseTable>();
  for (const table of tables) {
    if (!tablesByName.has(table.name)) tablesByName.set(table.name, table);
  }
  const routes = relationships.flatMap((relationship) => {
    const from = tablesByName.get(relationship.from.table);
    const to = tablesByName.get(relationship.to.table);
    const fromRow = from?.columns.findIndex((column) => column.name === relationship.from.column) ?? -1;
    const toRow = to?.columns.findIndex((column) => column.name === relationship.to.column) ?? -1;
    if (!from || !to || fromRow < 0 || toRow < 0) return [];
    const fromColumn = Math.round((from.position.x - origin) / columnStep);
    const toColumn = Math.round((to.position.x - origin) / columnStep);
    const fromY = from.position.y + header + fromRow * row + row / 2;
    const toY = to.position.y + header + toRow * row + row / 2;
    const right = fromColumn < toColumn;
    const startX = from.position.x + (right ? cardWidth : 0);
    const endX = to.position.x + (fromColumn > toColumn ? cardWidth : 0);
    const nearFrom = reserveGutter(right ? fromColumn + 1 : fromColumn);
    const overCards = Math.abs(fromColumn - toColumn) > 1;
    const nearTo = overCards ? reserveGutter(right ? toColumn : toColumn + 1) : nearFrom;
    const top = overCards ? reserveLane("top", origin - 16, 16) : undefined;
    return [{
      from: { table: from.name, x: startX, y: fromY },
      id: `${relationship.from.table}.${relationship.from.column}-${relationship.to.table}.${relationship.to.column}`,
      nearFrom, nearTo, top, endX, toY,
      to: { table: to.name },
    }];
  });
  return routes.map(({ from, id, to, nearFrom, nearTo, top, endX, toY }) => {
    const fromX = nearFrom();
    const toX = nearTo();
    const topY = top?.();
    const points: Array<readonly [number, number]> = [[from.x, from.y], [fromX, from.y]];
    if (topY !== undefined) points.push([fromX, topY], [toX, topY]);
    points.push([toX, toY], [endX, toY]);
    return { d: roundedPath(points), from, id, to };
  });
}

export function parseConsoleDatabase(value: unknown): ConsoleDatabase {
  const source = record(value);
  const database = string(source?.database);
  const direction =
    source?.direction === "desc" ? "desc" : source?.direction === "asc" ? "asc" : undefined;
  const limit = finiteInteger(source?.limit);
  const offset = finiteInteger(source?.offset);
  const total = finiteInteger(source?.total);
  const search = string(source?.search);
  if (
    !source ||
    !database ||
    !direction ||
    limit === undefined ||
    limit < 1 ||
    offset === undefined ||
    total === undefined ||
    search === undefined ||
    !Array.isArray(source.databases) ||
    !Array.isArray(source.tables) ||
    !Array.isArray(source.relationships) ||
    !Array.isArray(source.rows)
  ) {
    throw consoleClientErrorDiagnostics.VITE_HUB_R0042({ message: "The Console returned an invalid database inspection." });
  }
  const databases = source.databases.filter(
    (name): name is string => typeof name === "string" && Boolean(name),
  );
  const tableEntries = source.tables.flatMap(
    (value): Array<Omit<ConsoleDatabaseTable, "position">> => {
      const table = record(value);
      const name = string(table?.name);
      if (!table || !name || !Array.isArray(table.columns)) return [];
      const columns = table.columns.map(parseColumn).filter((column) => column !== undefined);
      return columns.length ? [{ columns, name }] : [];
    },
  );
  const relationships = source.relationships.flatMap((value): ConsoleDatabaseRelationship[] => {
    const relationship = record(value);
    const from = parseEndpoint(relationship?.from);
    const to = parseEndpoint(relationship?.to);
    return from && to ? [{ from, to }] : [];
  });
  const rows = source.rows.flatMap((value): Array<Record<string, ConsoleDatabaseCell>> => {
    const row = record(value);
    if (!row) return [];
    const cells = Object.entries(row).flatMap(([key, value]) => {
      const parsed = parseCell(value);
      return parsed ? [[key, parsed] as const] : [];
    });
    return cells.length === Object.keys(row).length ? [Object.fromEntries(cells)] : [];
  });
  if (!databases.includes(database)) {
    throw consoleClientErrorDiagnostics.VITE_HUB_R0043({ message: "The Console returned an invalid database inspection." });
  }
  const table = string(source.table);
  if (table && !tableEntries.some((entry) => entry.name === table)) {
    throw consoleClientErrorDiagnostics.VITE_HUB_R0044({ message: "The Console returned an invalid database inspection." });
  }
  const sort = string(source.sort);
  return {
    database,
    databases,
    direction,
    limit,
    offset,
    relationships,
    rows,
    search,
    ...(sort ? { sort } : {}),
    ...(table ? { table } : {}),
    tables: positionTables(tableEntries),
    total,
  };
}

/** One column of a row as the row drawer shows it. `text` is the full value, with JSON indented. */
export interface ConsoleDatabaseRowField {
  column: ConsoleDatabaseColumn;
  null: boolean;
  text: string;
  truncated: boolean;
}

function indentJson(value: string): string {
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    return value;
  }
}

/** The fields of one row in column order. A column that the row does not carry reads as NULL. */
export function consoleDatabaseRowFields(
  table: ConsoleDatabaseTable,
  row: Record<string, ConsoleDatabaseCell>,
): ConsoleDatabaseRowField[] {
  return table.columns.map((column) => {
    const cell = row[column.key];
    if (!cell || cell.kind === "null") return { column, null: true, text: "NULL", truncated: false };
    return {
      column,
      null: false,
      text: cell.kind === "json" && !cell.truncated ? indentJson(cell.value) : cell.value,
      truncated: cell.truncated === true,
    };
  });
}

function cellJson(cell: ConsoleDatabaseCell | undefined): unknown {
  if (!cell || cell.kind === "null") return null;
  if (cell.kind === "boolean") return cell.value === "true";
  if (cell.kind === "number") return Number(cell.value);
  if (cell.kind === "json") return JSON.parse(cell.value);
  return cell.value;
}

/** One row as JSON text, with the column names as keys. Give it only a row with no truncated cell: a cut `json` value does not parse. */
export function consoleDatabaseRowJson(
  table: Pick<ConsoleDatabaseTable, "columns">,
  row: Record<string, ConsoleDatabaseCell>,
): string {
  return JSON.stringify(Object.fromEntries(table.columns.map((column) => [column.name, cellJson(Object.hasOwn(row, column.key) ? row[column.key] : undefined)])), null, 2);
}
