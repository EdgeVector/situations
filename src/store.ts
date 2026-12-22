/**
 * Reads and writes for one project. A page read is one `/app/v6/read` request that
 * carries two reads: every item under the project hash, and the project
 * settings record. Each change writes one record against the revision it read.
 */
import type { ReadItem } from "@lastdb/app-sdk";

import { FsituationsError, type NodeClient } from "./client.ts";
import { recordsOf, type StoredRecord } from "./native-records.ts";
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
  rows: Map<string, StoredRecord>;
  repoAreas: Record<string, string[]>;
  projectRow: StoredRecord | null;
};

const PAGE_LIMIT = 1000;
const MAX_PAGES = 50;

const text = (value: unknown): string => (typeof value === "string" ? value : "");

function toItem(row: StoredRecord): Item {
  const f = row.record;
  const level = text(f[F.level]);
  return {
    project: text(f[F.project]) || (row.key.hash ?? ""),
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

function parseRepoAreas(row: StoredRecord | null): Record<string, string[]> {
  if (!row) return {};
  const raw = text(row.record[F.repoAreas]);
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
  const rows: StoredRecord[] = [];
  let projectRow: StoredRecord | null = null;
  let cursor: string | undefined;
  for (let page = 0; ; page++) {
    if (page >= MAX_PAGES) throw new Error("The project page read did not finish.");
    const reads: ReadItem[] = [{ kind: "range", schema: ITEM, range: { kind: "all", hash: project }, limit: PAGE_LIMIT, ...(cursor ? { cursor } : {}) }];
    if (page === 0) reads.push({ kind: "key", schema: PROJECT, key: { hash: project }, limit: 2 });
    const { results } = await node.read({ reads });
    const items = recordsOf(results[0]);
    rows.push(...items.records);
    if (page === 0) {
      const settings = recordsOf(results[1]);
      if (settings.next_cursor !== null || settings.records.length > 1) throw new Error("LastDB returned more than one project record.");
      projectRow = settings.records[0] ?? null;
    }
    if (items.next_cursor === null) break;
    cursor = items.next_cursor;
  }
  const byslug = new Map<string, StoredRecord>();
  for (const row of rows) byslug.set(row.key.range ?? "", row);
  return {
    project,
    items: rows.map(toItem),
    rows: byslug,
    repoAreas: parseRepoAreas(projectRow),
    projectRow,
  };
}

export async function createItem(node: NodeClient, item: Item, current: StoredRecord | null): Promise<void> {
  if (current) {
    throw new FsituationsError({
      code: "exists",
      message: `Item "${item.slug}" already exists in project "${item.project}".`,
      hint: "Use `situations edit` to change it.",
    });
  }
  await node.write({ op: "create", schema: ITEM, key: { hash: item.project, range: item.slug }, record: itemFields(item) });
}

export type ItemEdit = Partial<Pick<Item, "title" | "level" | "areas" | "owner" | "detail" | "review_by">> & { updated_at: string };

export async function editItem(node: NodeClient, current: StoredRecord, edit: ItemEdit): Promise<void> {
  const set: Record<string, unknown> = { [F.updatedAt]: edit.updated_at };
  if (edit.title !== undefined) set[F.title] = edit.title;
  if (edit.level !== undefined) set[F.level] = edit.level;
  if (edit.areas !== undefined) set[F.areas] = edit.areas;
  if (edit.owner !== undefined) set[F.owner] = edit.owner;
  if (edit.detail !== undefined) set[F.detail] = edit.detail;
  if (edit.review_by !== undefined) set[F.reviewBy] = edit.review_by;
  await node.update({ schema: ITEM, current, set });
}

export async function deleteItem(node: NodeClient, project: string, slug: string, current: StoredRecord): Promise<void> {
  await node.write({ op: "delete", schema: ITEM, key: { hash: project, range: slug }, revision: current.revision });
}

export async function writeRepoAreas(
  node: NodeClient,
  project: string,
  repoAreas: Record<string, string[]>,
  current: StoredRecord | null,
  now: string,
): Promise<void> {
  const sorted = Object.fromEntries(Object.entries(repoAreas).sort(([a], [b]) => a.localeCompare(b)));
  const set = { [F.repoAreas]: JSON.stringify(sorted), [F.projectUpdatedAt]: now };
  if (current) {
    await node.update({ schema: PROJECT, current, set });
  } else {
    await node.write({ op: "create", schema: PROJECT, key: { hash: project }, record: { [F.project]: project, ...set } });
  }
}
