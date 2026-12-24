import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { featureIds, featureSupport, impliedFeatures } from "@vite-hub/internal/features";
import type { FeatureId } from "@vite-hub/internal/features";
import { describe, expect, it } from "vitest";

import {
  renderSupportMatrixMarkdownTable,
  supportLevel,
  supportMatrixCatalogHosts,
  supportMatrixGroups,
  supportMatrixGroupsForRows,
  supportMatrixHosts,
} from "../app/data/support-matrix";

const catalogGroups = ["server-primitives", "application-features"] as const;
const rowFeatures: Record<string, FeatureId> = { "rate-limit": "rateLimit", sandbox: "sandbox", "web-push": "webPush" };
const supportPage = resolve(import.meta.dirname, "../content/docs/hosts/support-matrix.md");

function catalogRows() {
  return supportMatrixGroups
    .filter((group) => catalogGroups.some((anchor) => anchor === group.anchor))
    .flatMap((group) => group.rows);
}

function generatedTable(page: string, anchor: string): string | undefined {
  const start = `<!-- support-matrix:${anchor}:start -->\n`;
  const end = `\n<!-- support-matrix:${anchor}:end -->`;
  const from = page.indexOf(start);
  const to = page.indexOf(end);
  return from === -1 || to === -1 ? undefined : page.slice(from + start.length, to);
}

describe("support matrix and feature catalog", () => {
  it("shows only queued Webhooks support on the Webhooks landing page", () => {
    const page = readFileSync(resolve(import.meta.dirname, "../content/docs/webhooks/index.md"), "utf8");
    const scope = /^::support-matrix\{scope="(webhooks)"\}$/m.exec(page)?.[1];
    expect(scope).toBe("webhooks");
    const rows = supportMatrixGroupsForRows(undefined, scope === "webhooks" ? scope : undefined).flatMap((group) => group.rows);
    expect(rows.map((row) => row.id)).toEqual(["webhooks"]);
    expect(rows[0]?.values).toMatchObject({
      local: { status: "local", display: "Dev Queue + SQLite" },
      node: { status: "package", display: "Local Queue + SQLite or libSQL" },
      cloudflare: { status: "package", display: "Cloudflare Queues + D1" },
      vercel: { status: "package", display: "Vercel Queues + libSQL" },
      netlify: { status: "none" },
      deno: { status: "none" },
    });
    expect(rows[0]?.description).toContain("Postgres is not supported");
  });

  it("limits the Forms host matrix without changing the full catalog", () => {
    const forms = readFileSync(resolve(import.meta.dirname, "../content/docs/forms/index.md"), "utf8");
    const rows = /^::support-matrix\{rows="([^"]+)"\}$/m.exec(forms)?.[1];
    const selected = supportMatrixGroupsForRows(rows).flatMap((group) => group.rows);
    expect(selected.map((row) => row.id)).toEqual(["database", "email"]);
    expect(supportMatrixGroupsForRows()).toBe(supportMatrixGroups);
  });

  it("shows only Observability on the Logs landing and all rows on the standalone page", () => {
    const logsPage = readFileSync(
      resolve(import.meta.dirname, "../content/docs/logs/index.md"),
      "utf8",
    );
    const rows = /^::support-matrix\{rows="([^"]+)"\}$/m.exec(logsPage)?.[1];
    const groups = supportMatrixGroupsForRows(rows);
    expect(groups.flatMap((group) => group.rows.map((row) => row.id))).toEqual(["observability"]);
    expect(groups).toHaveLength(1);
    expect(readFileSync(supportPage, "utf8")).toMatch(/^::support-matrix\r?$/m);
    expect(supportMatrixGroupsForRows()).toEqual(supportMatrixGroups);
  });

  it("scopes the Content landing to the Content row", () => {
    const landing = readFileSync(
      resolve(import.meta.dirname, "../content/docs/content/index.md"),
      "utf8",
    );
    const rows = /^::support-matrix\{rows="([^"]+)"\}$/m.exec(landing)?.[1];
    const selected = supportMatrixGroupsForRows(rows).flatMap((group) => group.rows);
    expect(selected.map((row) => row.id)).toEqual(["content"]);
  });

  it("scopes the Agents landing to the Agent row", () => {
    const landing = readFileSync(resolve(import.meta.dirname, "../content/docs/agents/index.md"), "utf8");
    const rows = /^::support-matrix\{rows="([^"]+)"\}$/m.exec(landing)?.[1];
    expect(rows).toBe("agent");
    const selected = supportMatrixGroupsForRows(rows).flatMap((group) => group.rows);
    expect(selected.map((row) => row.id)).toEqual(["agent"]);
  });

  it("shows only Sync's supported host and driver combinations on its landing", () => {
    const rows = supportMatrixGroupsForRows(undefined, "sync").flatMap((group) => group.rows);
    expect(rows.map((row) => row.id)).toEqual(["sync"]);
    const values = rows[0]!.values;
    expect(values.deno.status).toBe("none");
    expect(values.cloudflare.display).toBe("D1");
    expect(values.node.display).toBe("SQLite / libSQL");
    for (const host of ["vercel", "netlify"] as const) {
      expect(values[host].status).toBe("package");
      expect(values[host].display).toBe("libSQL / D1 HTTP");
    }
  });

  it("filters rows within the Sync matrix without selecting general rows", () => {
    expect(supportMatrixGroupsForRows("sync, gateways", "sync").flatMap((group) => group.rows.map((row) => row.id))).toEqual(["sync"]);
    expect(supportMatrixGroupsForRows("gateways", "sync")).toEqual([]);
  });

  it("scopes the Gateways landing to Gateway support on every host", () => {
    const landing = readFileSync(resolve(import.meta.dirname, "../content/docs/gateways/index.md"), "utf8");
    const rows = /^::support-matrix\{rows="([^"]+)"\}$/m.exec(landing)?.[1];
    expect(rows).toBe("gateways");
    const selected = supportMatrixGroupsForRows(rows).flatMap((group) => group.rows);
    expect(selected.map((row) => row.id)).toEqual(["gateways"]);
    for (const { id } of supportMatrixHosts) {
      expect(selected[0]?.values[id]).toMatchObject({ status: "available", display: "HTTP" });
    }
    expect(selected[0]?.values.cloudflare.detail).toContain("Worker binding credentials");
    expect(supportMatrixGroupsForRows()).toBe(supportMatrixGroups);
  });

  it.each(["gateways, kv,queue", "gateways kv queue"])(
    "scopes the matrix to multiple rows: %s",
    (rows) => {
      const selected = supportMatrixGroupsForRows(rows).flatMap((group) => group.rows);
      expect(selected.map((row) => row.id).sort()).toEqual(["gateways", "kv", "queue"]);
    },
  );

  it("has one row for every catalog feature", () => {
    const ids = catalogRows().map((row) => rowFeatures[row.id] ?? row.id);
    expect(ids.sort()).toEqual([...featureIds].sort());
  });

  it("reads every catalog cell from the feature catalog", () => {
    for (const row of catalogRows()) {
      expect("values" in row, row.id).toBe(true);
      if (!("values" in row)) continue;
      const id = rowFeatures[row.id] ?? (row.id as FeatureId);
      for (const [column, host] of Object.entries(supportMatrixCatalogHosts)) {
        const support = featureSupport(id, host, "node");
        const cell = row.values[column as keyof typeof supportMatrixCatalogHosts];
        const requirements = impliedFeatures([id])
          .map((dependency) => featureSupport(dependency, host, "node"))
          .filter((dependency) => dependency.level !== "native");
        if (requirements.length && support.level !== "unsupported") {
          expect(cell.detail, `${id}:${host}`).toContain(support.detail);
          for (const requirement of requirements) {
            expect(cell.detail, `${id}:${host}`).toContain(requirement.detail);
          }
          continue;
        }
        expect(cell.status, `${id}:${host}`).toBe(supportLevel(support));
        expect(cell.detail, `${id}:${host}`).toBe(support.detail);
        expect(cell.display, `${id}:${host}`).toBe(support.level === "unsupported" ? "—" : support.display);
      }
    }
  });

  it.each(["comments", "connections"])("qualifies %s with its hosted Database requirement", (id) => {
    const row = catalogRows().find((entry) => entry.id === id)!;
    expect("values" in row).toBe(true);
    if (!("values" in row)) return;
    for (const host of ["vercel", "netlify", "deno", "aws-lambda"] as const) {
      const cell = row.values[host];
      expect(cell.status, `${id}:${host}`).toBe("package");
      expect(cell.display, `${id}:${host}`).toContain("libSQL");
      expect(cell.detail, `${id}:${host}`).toContain("database.connection");
    }
    for (const host of ["local", "cloudflare", "node"] as const) {
      expect(row.values[host].status, `${id}:${host}`).toBe("available");
    }
  });

  it("supports Console without a Database prerequisite", () => {
    const row = catalogRows().find((entry) => entry.id === "console")!;
    expect("values" in row).toBe(true);
    if (!("values" in row)) return;
    for (const host of ["local", "cloudflare", "vercel", "netlify", "deno", "aws-lambda", "node"] as const) {
      const cell = row.values[host];
      expect(cell.status, host).toBe("available");
      expect(cell.display, host).toBe("Nitro");
      expect(cell.detail, host).not.toContain("database.connection");
    }
  });

  it("keeps the Markdown tables of the support page generated from the matrix", () => {
    let page = readFileSync(supportPage, "utf8");
    if (process.env.VITEHUB_UPDATE_SUPPORT_MATRIX === "1") {
      for (const anchor of catalogGroups) {
        const table = generatedTable(page, anchor);
        if (table !== undefined) page = page.replace(table, renderSupportMatrixMarkdownTable(anchor));
      }
      writeFileSync(supportPage, page);
    }
    for (const anchor of catalogGroups) {
      expect(generatedTable(page, anchor), `${anchor}: run this test with VITEHUB_UPDATE_SUPPORT_MATRIX=1 to write the table.`)
        .toBe(renderSupportMatrixMarkdownTable(anchor));
    }
  });
});
