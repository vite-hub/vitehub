/**
 * Batched Better Auth database lookups for the Auth Console.
 * Owns D1-safe chunking (90 parameters per `in` filter) and paginated batch
 * reads for users, providers, and recent sessions. Does not authorize Console
 * callers or apply pagination limits.
 */
import type { DBAdapter } from "better-auth";

export type ConsoleAdapter = Pick<DBAdapter, "findMany" | "findOne" | "count"> & { id?: string };
export type ConsoleRow = Record<string, unknown>;

export interface ConsoleUserSummary {
  id: string;
  name: string;
  email: string;
  image: string | null;
}

const inChunkSize = 90;
const batchRowLimit = 1000;

const string = (value: unknown): string => (typeof value === "string" ? value : "");
function isDate(value: unknown): value is Date {
  if (typeof value !== "object" || value === null) return false;
  try {
    Date.prototype.getTime.call(value);
    return true;
  } catch {
    return false;
  }
}

const date = (value: unknown): string => {
  const parsed = isDate(value)
    ? value
    : new Date(typeof value === "string" || typeof value === "number" ? value : NaN);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : "";
};

export const userSummary = (user: ConsoleRow): ConsoleUserSummary => ({
  id: string(user.id),
  name: string(user.name),
  email: string(user.email),
  image: typeof user.image === "string" ? user.image : null,
});

export function chunks<T>(items: readonly T[]): T[][] {
  const result: T[][] = [];
  for (let start = 0; start < items.length; start += inChunkSize)
    result.push(items.slice(start, start + inChunkSize));
  return result;
}

export async function findManyByIds(
  db: ConsoleAdapter,
  model: string,
  field: string,
  values: readonly string[],
  select?: string[],
): Promise<ConsoleRow[]> {
  const unique = [...new Set(values.filter(Boolean))];
  if (!unique.length) return [];
  const batches = await Promise.all(
    chunks(unique).map((batch) =>
      db.findMany<ConsoleRow>({
        model,
        where: [{ field, operator: "in", value: batch }],
        select,
        limit: batch.length,
      }),
    ),
  );
  return batches.flat();
}

export async function findUserSummaries(
  db: ConsoleAdapter,
  userIds: readonly unknown[],
  knownUsers?: ReadonlyMap<string, ConsoleUserSummary>,
): Promise<Map<string, ConsoleUserSummary>> {
  const ids = userIds.map(string);
  const missing = knownUsers ? ids.filter((id) => id && !knownUsers.has(id)) : ids;
  const rows = missing.length
    ? await findManyByIds(db, "user", "id", missing, ["id", "name", "email", "image"])
    : [];
  const result = new Map(knownUsers);
  for (const row of rows) result.set(string(row.id), userSummary(row));
  return result;
}

export function providersFromAccounts(accounts: readonly ConsoleRow[]): Map<string, Set<string>> {
  const providersByUser = new Map<string, Set<string>>();
  for (const account of accounts) {
    const userId = string(account.userId);
    const set = providersByUser.get(userId) ?? new Set<string>();
    set.add(string(account.providerId));
    providersByUser.set(userId, set);
  }
  return providersByUser;
}

export async function findProvidersByUser(
  db: ConsoleAdapter,
  userIds: readonly string[],
): Promise<Map<string, Set<string>>> {
  const unique = [...new Set(userIds.filter(Boolean))];
  if (!unique.length) return new Map();
  const batches = await Promise.all(
    chunks(unique).map(async (batch) => {
      const all: ConsoleRow[] = [];
      for (let offset = 0; ; offset += batchRowLimit) {
        const rows = await db.findMany<ConsoleRow>({
          model: "account",
          where: [{ field: "userId", operator: "in", value: batch }],
          select: ["userId", "providerId"],
          offset,
          limit: batchRowLimit,
        });
        all.push(...rows);
        if (rows.length < batchRowLimit) break;
      }
      return all;
    }),
  );
  return providersFromAccounts(batches.flat());
}

export async function findLastActiveByUser(
  db: ConsoleAdapter,
  userIds: readonly string[],
): Promise<Map<string, string>> {
  const lastActive = new Map<string, string>();
  const unique = [...new Set(userIds.filter(Boolean))];
  if (!unique.length) return lastActive;
  await Promise.all(
    chunks(unique).map(async (batch) => {
      let remaining = batch;
      while (remaining.length) {
        const rows = await db.findMany<ConsoleRow>({
          model: "session",
          where: [{ field: "userId", operator: "in", value: remaining }],
          select: ["userId", "updatedAt"],
          sortBy: { field: "updatedAt", direction: "desc" },
          limit: batchRowLimit,
        });
        const seen = new Set<string>();
        for (const row of rows) {
          const userId = string(row.userId);
          seen.add(userId);
          const value = date(row.updatedAt);
          if (!value) continue;
          const current = lastActive.get(userId);
          if (!current || value > current) lastActive.set(userId, value);
        }
        if (rows.length < batchRowLimit || seen.size === 0) break;
        remaining = remaining.filter((id) => !seen.has(id));
      }
    }),
  );
  return lastActive;
}
