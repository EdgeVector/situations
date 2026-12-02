// Privacy-safe situations posture+notices publisher.
//
// publish-status writes the slim publication records. The installer places
// their three schemas from lastdb-app.json.
//
// Salient payload only (no full phases_json, no preflight bodies beyond summary):
//   - Active posture: slug, severity, status, summary, blocked_actions
//   - Recent notices: kind, at, title, summary, systems

import { FsituationsError, type NodeClient } from "./client.ts";
import type { Config } from "./config.ts";
import {
  filterNotices,
  hasNoticeSchema,
  listNotices,
  type Notice,
} from "./notice.ts";
import {
  activeSituations,
  listActiveSituationsIndexed,
  type Situation,
} from "./record.ts";
import { commitOps } from "./index-entry.ts";
import { fieldValueBytes } from "./field-value-size.ts";

/** Key of snapshot page 0. Later pages are `posture-latest/page-0001` and up. */
export const SNAPSHOT_SLUG = "posture-latest";
/** Most items of each list on one snapshot page. A page of large items holds fewer. */
const SNAPSHOT_PAGE_ITEMS = 8;
/**
 * Most field value bytes on one snapshot page. A format 7 or later home refuses
 * a record above 64 KiB (`record_value::MAX_RECORD_BYTES`), and that cap counts
 * the field names, one stamp per field, and the schema identity map too. This
 * budget leaves 16 KiB for them.
 */
const SNAPSHOT_PAGE_MAX_BYTES = 48 * 1024;

type FieldMap = Record<string, string>;
type SchemaKey = "snapshot" | "posture" | "notice";

export interface PublishStatusOptions {
  now?: Date;
  noticeSince?: string;
  noticeLimit?: number;
  dryRun?: boolean;
  /** Explicit inputs for the privacy-safe publication preview. */
  situations?: Situation[];
  notices?: Notice[];
  /** When omitted, uses loadCtx-style node + cfg for live reads/writes. */
  node?: NodeClient;
  cfg?: Config;
}

interface PosturePublication {
  capturedAt: string;
  /** The snapshot pages, page 0 (`posture-latest`) first. */
  snapshots: FieldMap[];
  posture: FieldMap[];
  notices: FieldMap[];
}

export interface PublishStatusResult extends PosturePublication {
  schemaHashes: Record<SchemaKey, string>;
  written: {
    snapshots: number;
    posture: number;
    notices: number;
  };
  dryRun: boolean;
}

export function buildPosturePublication(options: {
  situations: Situation[];
  notices: Notice[];
  now?: Date;
  noticeSince?: string;
  noticeLimit?: number;
}): PosturePublication {
  const now = options.now ?? new Date();
  const capturedAt = now.toISOString();
  const noticeLimit = positiveInt(options.noticeLimit, 50);
  const active = activeSituations(options.situations, now);
  const recent = filterNotices(options.notices, {
    since: options.noticeSince ?? "24h",
    at: now,
  }).slice(0, noticeLimit);

  const posture = active.map((s) => postureFields(s, capturedAt));
  const notices = recent.map((n) => noticeFields(n, capturedAt));
  const snapshots = snapshotPages(capturedAt, posture, notices);

  return { capturedAt, snapshots, posture, notices };
}

/** The key of one snapshot page. */
export function snapshotPageSlug(page: number): string {
  return page === 0 ? SNAPSHOT_SLUG : `${SNAPSHOT_SLUG}/page-${String(page).padStart(4, "0")}`;
}

/**
 * Split one snapshot into pages of the same schema. One record with both full
 * lists grows with every situation and notice: the 64-situation, 64-notice CI
 * seed is a 157,727-byte record, and a format 7 or later home refuses a record
 * above 64 KiB.
 *
 * Page n holds items [n*size, (n+1)*size) of each list. Every page repeats the
 * capture time, the two total counts, and the schema identity map. `size` is
 * the largest value up to SNAPSHOT_PAGE_ITEMS for which every page fits
 * SNAPSHOT_PAGE_MAX_BYTES, so the record size does not depend on how many
 * situations are active.
 *
 * A reader reads page 0 by key. When page 0 holds both full lists, it is the
 * only page. Otherwise `size` is the longer list on page 0, the page count is
 * ceil(max(posture_count, notice_count) / size), and the reader reads the other
 * pages by key in one batch. A page from an earlier, larger snapshot stays on
 * the node with an older captured_at; no reader asks for it.
 */
function snapshotPages(capturedAt: string, posture: FieldMap[], notices: FieldMap[]): FieldMap[] {
  const longest = Math.max(posture.length, notices.length);
  for (let size = SNAPSHOT_PAGE_ITEMS; size >= 1; size--) {
    const pages = Array.from({ length: Math.max(1, Math.ceil(longest / size)) }, (_, page) => ({
      slug: snapshotPageSlug(page),
      captured_at: capturedAt,
      posture_count: String(posture.length),
      notice_count: String(notices.length),
      posture_json: JSON.stringify(posture.slice(page * size, (page + 1) * size)),
      notices_json: JSON.stringify(notices.slice(page * size, (page + 1) * size)),
      schema_hashes_json: "",
    }));
    if (pages.every((fields) => pageBytes(fields) <= SNAPSHOT_PAGE_MAX_BYTES)) return pages;
  }
  throw new FsituationsError({
    code: "snapshot_page_full",
    message: `One posture and one notice summary do not fit one ${SNAPSHOT_PAGE_MAX_BYTES}-byte snapshot page.`,
    hint: "Shorten the longest situation or notice summary, then publish again. No record was written.",
  });
}

/** The field value bytes of one page as the node measures them. */
function pageBytes(fields: FieldMap): number {
  return Object.values(fields).reduce((total, value) => total + fieldValueBytes(value), 0);
}

function setSchemaHashes(publication: PosturePublication, schemaHashes: Record<SchemaKey, string>): void {
  const encoded = JSON.stringify(schemaHashes);
  for (const page of publication.snapshots) page.schema_hashes_json = encoded;
}

export async function publishPostureStatus(
  options: PublishStatusOptions = {},
): Promise<PublishStatusResult> {
  const now = options.now ?? new Date();
  const node = options.node;
  const cfg = options.cfg;

  let situations = options.situations;
  let notices = options.notices;

  if (situations === undefined || notices === undefined) {
    if (!node || !cfg) {
      throw new FsituationsError({
        code: "publish_missing_source",
        message: "publish-status needs situations config (or injected situations/notices).",
        hint: "Pass a node and the app config, or inject the situations and notices.",
      });
    }
    // The publication keeps only active situations and the notices of one
    // window, so read exactly those: the active set, and the day partitions
    // that can hold a notice inside the window. Neither read walks full history.
    situations = situations ?? (await listActiveSituationsIndexed(node, cfg, now));
    notices =
      notices ??
      (hasNoticeSchema(cfg)
        ? await listNotices(node, cfg, { since: options.noticeSince ?? "24h" })
        : []);
  }

  const publication = buildPosturePublication({
    situations,
    notices,
    now,
    noticeSince: options.noticeSince,
    noticeLimit: options.noticeLimit,
  });

  if (options.dryRun || !node) {
    const schemaHashes = placeholderSchemaHashes();
    setSchemaHashes(publication, schemaHashes);
    return {
      ...publication,
      schemaHashes,
      dryRun: true,
      written: { snapshots: 0, posture: 0, notices: 0 },
    };
  }

  if(!cfg) throw new FsituationsError({code:"publish_missing_config",message:"A real publication requires its saved app config."});
  const schemaHashes=Object.fromEntries((["snapshot","posture","notice"] as const).map((key)=>{
    const address=cfg.schemaHashes[`admin_${key}`];
    if(!address) throw new FsituationsError({code:"publication_schema_missing",message:"The app config does not name the publication schemas."});
    return[key,address];
  })) as Record<SchemaKey,string>;
  setSchemaHashes(publication, schemaHashes);

  // Page 0 goes last: when commitOps splits a large publication, the later
  // pages are written before page 0 names the new capture.
  const [first,...later]=publication.snapshots;
  const records=[
    ...publication.posture.map((fields)=>({schemaHash:schemaHashes.posture,keyHash:requiredField(fields,"slug"),fields})),
    ...publication.notices.map((fields)=>({schemaHash:schemaHashes.notice,keyHash:requiredField(fields,"slug"),fields})),
    ...[...later,first!].map((fields)=>({schemaHash:schemaHashes.snapshot,keyHash:requiredField(fields,"slug"),fields})),
  ];
  // The client reads destination preimages in batches before conditional writes.
  const writes=records.map(({schemaHash,keyHash,fields})=>({schemaHash,keyHash,fields,mutationType:"update" as const}));
  await commitOps(node,writes);

  return {
    ...publication,
    schemaHashes,
    dryRun: false,
    written: {
      snapshots: publication.snapshots.length,
      posture: publication.posture.length,
      notices: publication.notices.length,
    },
  };
}

export function postureFields(s: Situation, capturedAt: string): FieldMap {
  return {
    slug: s.slug,
    severity: s.severity,
    status: s.status,
    summary: s.summary ?? "",
    blocked_actions: JSON.stringify(s.blocked_actions ?? []),
    updated_at: capturedAt,
  };
}

export function noticeFields(n: Notice, capturedAt: string): FieldMap {
  return {
    slug: n.slug,
    kind: n.kind,
    at: n.at,
    title: n.title,
    summary: n.summary ?? "",
    systems: (n.scope_systems ?? []).join(","),
    updated_at: capturedAt,
  };
}

function placeholderSchemaHashes(): Record<SchemaKey, string> {
  return {
    snapshot: "dry-run-SituationAdminSnapshot",
    posture: "dry-run-SituationAdminPosture",
    notice: "dry-run-SituationAdminNotice",
  };
}

function positiveInt(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isInteger(value) || value < 1) return fallback;
  return value;
}

function requiredField(fields: FieldMap, key: string): string {
  const value = fields[key];
  if (value === undefined) throw new Error(`missing required field ${key}`);
  return value;
}
