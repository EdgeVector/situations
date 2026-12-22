import type { ReadResult, Record as StoredRecord } from "@lastdb/app-sdk";

export type { StoredRecord };

/** The records page of one read result, or the item's own refusal as an error. */
export function recordsOf(result: ReadResult | undefined): { records: StoredRecord[]; next_cursor: string | null } {
  if (result === undefined) throw new Error("LastDB did not answer every requested read.");
  if (result.kind === "error") throw new Error(`LastDB refused a requested read: ${result.error.code}: ${result.error.message}.`);
  if (result.kind !== "records") throw new Error("LastDB answered a record read with keys.");
  return result;
}
