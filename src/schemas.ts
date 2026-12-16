/**
 * The two record types. This file is the one source for `lastdb-app.json`:
 * `bun scripts/manifest.ts` writes the manifest from it, and CI checks that the
 * committed manifest matches.
 *
 * - `Item` (HashRange): hash = project, range = item slug. A whole project page
 *   is one range read under one hash.
 * - `Project` (Hash): hash = project. The repo -> areas map for that project.
 */
import type { DatabasesSchema } from "@lastdb/app-sdk";

export const OWNER_APP_ID = "situations";

type FieldType = "string" | { array: "string" };
type Field = { name: string; type: FieldType; description: string };

export type SchemaDefinition = DatabasesSchema;

/** Canonical field names. Code reads and writes records with these names. */
export const F = {
  project: "situation_project_name",
  slug: "situation_item_slug",
  title: "situation_item_title",
  level: "situation_item_level",
  areas: "situation_item_area_names",
  owner: "situation_item_owner_name",
  detail: "situation_item_detail_text",
  reviewBy: "situation_item_review_by_date",
  createdAt: "situation_item_created_at",
  updatedAt: "situation_item_updated_at",
  repoAreas: "situation_project_repo_areas_json",
  projectUpdatedAt: "situation_project_updated_at",
} as const;

const ITEM_FIELDS: Field[] = [
  { name: F.project, type: "string", description: "the project a situation item belongs to" },
  { name: F.slug, type: "string", description: "the short unique name of a situation item within its project" },
  { name: F.title, type: "string", description: "the one-line title of a situation item, as shown in the headline" },
  { name: F.level, type: "string", description: "the level of a situation item: p0, p1, or note" },
  { name: F.areas, type: { array: "string" }, description: "the project areas a situation item applies to, or all" },
  { name: F.owner, type: "string", description: "the person who keeps a situation item true and closes it" },
  { name: F.detail, type: "string", description: "a short paragraph on what is happening, what to do or avoid, and a link" },
  { name: F.reviewBy, type: "string", description: "the UTC date (YYYY-MM-DD) after which a situation item leaves the headline unless renewed" },
  { name: F.createdAt, type: "string", description: "when a situation item was added, as an RFC 3339 UTC time" },
  { name: F.updatedAt, type: "string", description: "when a situation item last changed, as an RFC 3339 UTC time" },
];

const PROJECT_FIELDS: Field[] = [
  { name: F.project, type: "string", description: "the project a situation item belongs to" },
  { name: F.repoAreas, type: "string", description: "a JSON object that maps each owner/name repository to its project area names" },
  { name: F.projectUpdatedAt, type: "string", description: "when the project settings last changed, as an RFC 3339 UTC time" },
];

function schema(
  name: string,
  descriptive: string,
  purpose: string,
  kind: "Hash" | "HashRange",
  fields: Field[],
): SchemaDefinition {
  return {
    name,
    descriptive_name: descriptive,
    purpose_statement: purpose,
    record_keys: {
      primary: kind === "Hash" ? { kind: "hash" } : { kind: "hash_range", range_type: "string" },
    },
    fields: Object.fromEntries(fields.map(({ name, type, description }) => [
      name, { type, description, classifications: ["no_index", "metadata"], version: 1 },
    ])),
  };
}

export const itemSchema = schema(
  "Item",
  "SituationItem_hashrange_v1",
  "One current situation item (a P0, a P1 or a note) per project and slug, read as a whole project page with one range read",
  "HashRange",
  ITEM_FIELDS,
);

export const projectSchema = schema(
  "Project",
  "SituationProject_hash_v1",
  "The settings of one situations project: the map from each repository to its areas",
  "Hash",
  PROJECT_FIELDS,
);

export const SCHEMAS = [itemSchema, projectSchema] as const;
export const ITEM = `${OWNER_APP_ID}/${itemSchema.name}`;
export const PROJECT = `${OWNER_APP_ID}/${projectSchema.name}`;
