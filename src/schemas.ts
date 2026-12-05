/**
 * The two record types. This file is the one source for `lastdb-app.json`:
 * `bun scripts/manifest.ts` writes the manifest from it, and CI checks that the
 * committed manifest matches.
 *
 * - `Item` (HashRange): hash = project, range = item slug. A whole project page
 *   is one range read under one hash.
 * - `Project` (Hash): hash = project. The repo -> areas map for that project.
 */
export const OWNER_APP_ID = "situations";

type FieldType = "String" | { Array: "String" };
type Field = { name: string; type: FieldType; description: string };

export type SchemaDefinition = {
  name: string;
  owner_app_id: string;
  descriptive_name: string;
  purpose_statement: string;
  schema_type: "Hash" | "HashRange";
  record_keys: {
    primary: { kind: "hash" } | { kind: "hash_range"; range_type: "String" };
    alternates: Record<string, never>;
  };
  fields: string[];
  field_types: Record<string, FieldType>;
  field_descriptions: Record<string, string>;
  field_versions: Record<string, number>;
  field_classifications: Record<string, string[]>;
  field_data_classifications: Record<string, { sensitivity_level: number; data_domain: string }>;
};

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
  { name: F.project, type: "String", description: "the project a situation item belongs to" },
  { name: F.slug, type: "String", description: "the short unique name of a situation item within its project" },
  { name: F.title, type: "String", description: "the one-line title of a situation item, as shown in the headline" },
  { name: F.level, type: "String", description: "the level of a situation item: p0, p1, or note" },
  { name: F.areas, type: { Array: "String" }, description: "the project areas a situation item applies to, or all" },
  { name: F.owner, type: "String", description: "the person who keeps a situation item true and closes it" },
  { name: F.detail, type: "String", description: "a short paragraph on what is happening, what to do or avoid, and a link" },
  { name: F.reviewBy, type: "String", description: "the UTC date (YYYY-MM-DD) after which a situation item leaves the headline unless renewed" },
  { name: F.createdAt, type: "String", description: "when a situation item was added, as an RFC 3339 UTC time" },
  { name: F.updatedAt, type: "String", description: "when a situation item last changed, as an RFC 3339 UTC time" },
];

const PROJECT_FIELDS: Field[] = [
  { name: F.project, type: "String", description: "the project a situation item belongs to" },
  { name: F.repoAreas, type: "String", description: "a JSON object that maps each owner/name repository to its project area names" },
  { name: F.projectUpdatedAt, type: "String", description: "when the project settings last changed, as an RFC 3339 UTC time" },
];

function schema(
  name: string,
  descriptive: string,
  purpose: string,
  kind: "Hash" | "HashRange",
  fields: Field[],
): SchemaDefinition {
  const by = <T>(value: (field: Field) => T) => Object.fromEntries(fields.map((field) => [field.name, value(field)]));
  return {
    name,
    owner_app_id: OWNER_APP_ID,
    descriptive_name: descriptive,
    purpose_statement: purpose,
    schema_type: kind,
    record_keys: {
      primary: kind === "Hash" ? { kind: "hash" } : { kind: "hash_range", range_type: "String" },
      alternates: {},
    },
    fields: fields.map((field) => field.name),
    field_types: by((field) => field.type),
    field_descriptions: by((field) => field.description),
    field_versions: by(() => 1),
    field_classifications: by(() => ["no_index", "metadata"]),
    field_data_classifications: by(() => ({ sensitivity_level: 0, data_domain: "general" })),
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
