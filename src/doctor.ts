// `situations doctor`: read-only checks of the index layout. It never writes.
//
// It answers two questions:
//   1. Are the IndexEntry and NoticeHistory schemas placed on the node?
//   2. Can every entry be read?

import type { NodeClient } from "./client.ts";
import type { Config } from "./config.ts";
import { loadPartition, resolveLayout, type PartitionSpec } from "./index-entry.ts";
import { NOTICE_DAYS_SPEC } from "./notice.ts";
import { ACTIVE_SPEC, SITUATION_DAYS_SPEC } from "./record.ts";

export type DoctorCheck = { name: string; status: "ok" | "warn" | "fail"; detail: string };

export async function runDoctor(node: NodeClient, cfg: Config): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];
  const layout = await resolveLayout(node, cfg);

  // A read of an absent schema fails with the schema name. Each partition read
  // below therefore also proves that its schema is placed and granted.
  const gates: ReadonlyArray<PartitionSpec<unknown>> = [ACTIVE_SPEC, SITUATION_DAYS_SPEC, NOTICE_DAYS_SPEC];
  for (const spec of gates) {
    const name = `partition ${spec.hash}`;
    try {
      const { entries } = await loadPartition(node, layout, spec);
      checks.push({ name, status: "ok", detail: `${entries.length} entries` });
    } catch (err) {
      checks.push({
        name,
        status: "fail",
        detail: `${err instanceof Error ? err.message : String(err)} If the schema is missing, run \`lastdb app install situations\`.`,
      });
    }
  }
  return checks;
}
