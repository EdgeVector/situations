/**
 * Record reads and conditional writes in the LastDB contract shapes
 * (`@lastdb/app-sdk`). The SDK sends retryable refusals again and splits a
 * list over its limit; this file only adds the app's own rule for a write
 * whose condition failed: read the live revision and write again.
 */
import { CasConflictError, ConflictError, type KeyInput, type LastDbClient, type ReadItem, type ReadResult,
  type Record as StoredRecord, type WriteItem } from "@lastdb/app-sdk";

type Fields = { [field: string]: unknown };

export type { StoredRecord };

export type BatchMutationOp = {
  /** create: the record must not exist. upsert: create or replace. delete: remove when present. */
  mutationType: "create" | "upsert" | "delete";
  schema: string;
  key: KeyInput;
  fields: Fields;
  /** The record (or its absence) this write was derived from, when already read. */
  preimage?: StoredRecord | null;
};

export class RecordConflict extends Error {
  /** True when reading again cannot help: a create found the record. */
  readonly final: boolean;

  constructor(detail?: string, final = false) {
    super(
      detail
        ? `The records changed during the operation. Read them again before retrying. ${detail}`
        : "The records changed during the operation. Read them again before retrying.",
    );
    this.name = "RecordConflict";
    this.final = final;
  }
}

const WRITE_CONFLICT_ATTEMPTS = 16;

const keyId = (schema: string, key: { hash: string | null; range?: string | null }): string =>
  JSON.stringify([schema, key.hash, key.range ?? null]);

/** The records page of one read result, or the item's own refusal as an error. */
export function recordsOf(result: ReadResult | undefined): { records: StoredRecord[]; next_cursor: string | null } {
  if (result === undefined) throw new Error("LastDB did not answer every requested read.");
  if (result.kind === "error") throw new Error(`LastDB refused a requested read: ${result.error.code}: ${result.error.message}.`);
  if (result.kind !== "records") throw new Error("LastDB answered a record read with keys.");
  return result;
}

/** Read the current record at each op's key in one request. */
async function readPreimages(db: LastDbClient, ops: BatchMutationOp[]): Promise<(StoredRecord | null)[]> {
  if (ops.length === 0) return [];
  const reads: ReadItem[] = ops.map((op) => ({ kind: "key", schema: op.schema, key: op.key, limit: 2 }));
  const { results } = await db.read({ reads });
  return ops.map((op, index) => {
    const page = recordsOf(results[index]);
    if (page.next_cursor !== null || page.records.length > 1) throw new Error("LastDB did not confirm an exact preimage.");
    const record = page.records[0] ?? null;
    if (record && keyId(op.schema, record.key) !== keyId(op.schema, op.key)) {
      throw new Error("A write preimage names a different key.");
    }
    return record;
  });
}

function mutation(op: BatchMutationOp, current: StoredRecord | null): WriteItem | null {
  if (current && op.mutationType === "create") throw new RecordConflict(undefined, true);
  if (!current) {
    return op.mutationType === "delete" ? null : { op: "create", schema: op.schema, key: op.key, record: op.fields };
  }
  if (op.mutationType === "delete") return { op: "delete", schema: op.schema, key: op.key, revision: current.revision };
  return { op: "replace", schema: op.schema, key: op.key, record: { ...current.record, ...op.fields }, revision: current.revision };
}

async function commitWrite(db: LastDbClient, ops: BatchMutationOp[]): Promise<void> {
  const unread = ops.filter((op) => op.preimage === undefined);
  const reads = await readPreimages(db, unread);
  let index = 0;
  const mutations = ops
    .map((op) => mutation(op, op.preimage === undefined ? reads[index++]! : op.preimage))
    .filter((item): item is WriteItem => item !== null);
  if (mutations.length === 0) return;
  try {
    const reply = await db.write({ mutations });
    if (reply.status !== "applied") throw new Error("LastDB queued the write as a proposal; situations writes only applied records.");
  } catch (error) {
    if (error instanceof ConflictError || error instanceof CasConflictError) {
      throw new RecordConflict([error.error.reason, error.error.message].filter(Boolean).join(": "));
    }
    throw error;
  }
}

/** Write every op in one atomic request, reading the live revision again after a failed condition. */
export async function writeRecords(db: LastDbClient, ops: BatchMutationOp[]): Promise<void> {
  if (ops.length === 0) return;
  const ids = ops.map((op) => keyId(op.schema, op.key));
  if (new Set(ids).size !== ids.length) throw new Error("An atomic write must name each record once.");
  for (let attempt = 0; attempt < WRITE_CONFLICT_ATTEMPTS; attempt++) {
    try {
      // The first attempt keeps a preimage the caller already read. A conflict
      // means that preimage is stale: drop it and read the live revision.
      const pending = attempt === 0 ? ops : ops.map((op) => ({ ...op, preimage: undefined }));
      await commitWrite(db, pending);
      return;
    } catch (error) {
      if (!(error instanceof RecordConflict) || error.final || attempt + 1 === WRITE_CONFLICT_ATTEMPTS) throw error;
      await sleep(10 * (attempt + 1) + Math.floor(Math.random() * 25));
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
