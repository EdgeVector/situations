/**
 * Reads and writes for one project. A page read is one `/v1/read` request that
 * carries two reads: every item under the project hash, and the project
 * settings record. Each change writes one record against the revision it read.
 */
import { FsituationsError, type NodeClient } from "./client.ts";
import { keyedRead, readPage, readResults, type QueryRow } from "./native-records.ts";
import { F, ITEM, PROJECT } from "./schemas.ts";

export const LEVELS = ["p0", "p1", "note"] as const;
export type Level = (typeof LEVELS)[number];

export type Item = {
  project: string;
  slug: string;
  title: string;
  level: Level;
  areas: string[];
  owner: string;
  detail: string;
  review_by: string;
  created_at: string;
  updated_at: string;
};

export type Page = {
  project: string;
  items: Item[];
  /** Raw rows by slug, kept as write preimages. */
  rows: Map<string, QueryRow>;
  repoAreas: Record<string, string[]>;
  projectRow: QueryRow | null;
};

const PAGE_LIMIT = 1000;
const MAX_PAGES = 50;

const text = (value: unknown): string => (typeof value === "string" ? value : "");

function toItem(row: QueryRow): Item {
  const f = row.fields;
  const level = text(f[F.level]);
  return {
    project: text(f[F.project]) || row.key.hash,
    slug: text(f[F.slug]) || (row.key.range ?? ""),
    title: text(f[F.title]),
    level: (LEVELS as readonly string[]).includes(level) ? (level as Level) : "note",
    areas: Array.isArray(f[F.areas]) ? (f[F.areas] as unknown[]).filter((a): a is string => typeof a === "string") : [],
    owner: text(f[F.owner]),
    detail: text(f[F.detail]),
    review_by: text(f[F.reviewBy]),
    created_at: text(f[F.createdAt]),
    updated_at: text(f[F.updatedAt]),
  };
}

export function itemFields(item: Item): Record<string, unknown> {
  return {
    [F.project]: item.project,
    [F.slug]: item.slug,
    [F.title]: item.title,
    [F.level]: item.level,
    [F.areas]: item.areas,
    [F.owner]: item.owner,
    [F.detail]: item.detail,
    [F.reviewBy]: item.review_by,
    [F.createdAt]: item.created_at,
    [F.updatedAt]: item.updated_at,
  };
}

function parseRepoAreas(row: QueryRow | null): Record<string, string[]> {
  if (!row) return {};
  const raw = text(row.fields[F.repoAreas]);
  if (!raw) return {};
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new FsituationsError({ code: "bad_project_settings", message: "The project repo -> areas map is not valid JSON." });
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string[]> = {};
  for (const [repo, areas] of Object.entries(value as Record<string, unknown>)) {
    if (Array.isArray(areas)) out[repo] = areas.filter((a): a is string => typeof a === "string");
  }
  return out;
}

/** The whole project page: one request for the first page of items and the settings record. */
export async function readPageOf(node: NodeClient, project: string): Promise<Page> {
  const itemFilter = { HashKey: project };
  const projectFilter = { HashRangeKey: { hash: project, range: null } };
  const rows: QueryRow[] = [];
  let projectRow: QueryRow | null = null;
  let cursor: unknown = undefined;
  for (let page = 0; ; page++) {
    if (page >= MAX_PAGES) throw new Error("The project page read did not finish.");
    const reads = [keyedRead(ITEM, itemFilter, PAGE_LIMIT, cursor)];
    if (page === 0) reads.push(keyedRead(PROJECT, projectFilter, 2));
    const reply = await node.rawCall("POST", "/v1/read", { reads });
    if (reply.status !== 200) throw node.mapError(reply.status, reply.body, "/v1/read");
    const results = readResults(reply.body, reads.length);
    const items = readPage(results[0], itemFilter);
    rows.push(...items.rows);
    if (page === 0) {
      const settings = readPage(results[1], projectFilter);
      if (settings.hasMore || settings.rows.length > 1) throw new Error("LastDB returned more than one project record.");
      projectRow = settings.rows[0] ?? null;
    }
    if (!items.hasMore) break;
    if (typeof items.cursor !== "string" || !items.cursor) throw new Error("The item read lacks a continuation cursor.");
    cursor = items.cursor;
  }
  const byslug = new Map<string, QueryRow>();
  for (const row of rows) byslug.set(row.key.range ?? "", row);
  return {
    project,
    items: rows.map(toItem),
    rows: byslug,
    repoAreas: parseRepoAreas(projectRow),
    projectRow,
  };
}

export async function createItem(node: NodeClient, item: Item, current: QueryRow | null): Promise<void> {
  if (current) {
    throw new FsituationsError({
      code: "exists",
      message: `Item "${item.slug}" already exists in project "${item.project}".`,
      hint: "Use `situations edit` to change it.",
    });
  }
  await node.mutateBatch([
    { mutationType: "create", schemaHash: ITEM, keyHash: item.project, keyRange: item.slug, fields: itemFields(item), preimage: null },
  ]);
}

export async function replaceItem(node: NodeClient, item: Item, current: QueryRow): Promise<void> {
  await node.mutateBatch([
    { mutationType: "update", schemaHash: ITEM, keyHash: item.project, keyRange: item.slug, fields: itemFields(item), preimage: current },
  ]);
}

export async function deleteItem(node: NodeClient, project: string, slug: string, current: QueryRow): Promise<void> {
  await node.mutateBatch([
    { mutationType: "delete", schemaHash: ITEM, keyHash: project, keyRange: slug, fields: {}, preimage: current },
  ]);
}

export async function writeRepoAreas(
  node: NodeClient,
  project: string,
  repoAreas: Record<string, string[]>,
  current: QueryRow | null,
  now: string,
): Promise<void> {
  const sorted = Object.fromEntries(Object.entries(repoAreas).sort(([a], [b]) => a.localeCompare(b)));
  await node.mutateBatch([
    {
      mutationType: current ? "update" : "create",
      schemaHash: PROJECT,
      keyHash: project,
      fields: { [F.project]: project, [F.repoAreas]: JSON.stringify(sorted), [F.projectUpdatedAt]: now },
      preimage: current,
    },
  ]);
}
