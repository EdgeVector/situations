import { resolveSocketPath } from "./config.ts";
import { fieldAliasTransport, type FieldAliasProfiles } from "./field-alias-transport.ts";
import { coordinateId, keyedRead, readPage, readResults, writeRecords, type BatchMutationOp, type QueryFilter, type QueryRow } from "./native-records.ts";
export type { BatchMutationOp, QueryFilter, QueryRow } from "./native-records.ts";

// The SDK supplies the socket transport and the version handshake. The data
// plane sends complete native records to `/v1/read` and `/v1/write`, which the
// app socket serves to an installed app.
import {
  LastDbClient,
  NodeTooOldError,
  udsTransport,
  type NodeVersion as SdkNodeVersion,
  type Transport as SdkTransport,
} from "@lastdb/app-sdk";
import { MIN_LASTDB_API_VERSION, SITUATIONS_APP_LABEL } from "./lastdb-version.ts";

import { OWNER_APP_ID } from "./schemas.ts";

export type Verbose = (msg: string) => void;
const noopVerbose: Verbose = () => {};

export class FsituationsError extends Error {
  readonly code: string;
  readonly hint?: string;
  override readonly cause?: unknown;

  constructor(opts: { code: string; message: string; hint?: string; cause?: unknown }) {
    super(opts.message);
    this.name = "FsituationsError";
    this.code = opts.code;
    this.hint = opts.hint;
    this.cause = opts.cause;
  }
}

export type QueryResponse = {
  ok: boolean;
  results: QueryRow[];
  total_count?: number;
  returned_count?: number;
};

export type NodeClient = {
  readonly canonicalVocabulary?: boolean;
  // GET /api/version, the client and node compatibility handshake. The owner
  // socket serves it. The app socket does not, and the launcher has already
  // matched the app to the node.
  nodeVersion?(): Promise<SdkNodeVersion>;
  rawCall(method:"GET"|"POST", path:string, body?:unknown): Promise<{status:number; body:unknown}>;
  createRecord(opts: {
    schemaHash: string;
    fields: Record<string, unknown>;
    keyHash: string;
    keyRange?: string;
  }): Promise<void>;
  updateRecord(opts: {
    schemaHash: string;
    fields: Record<string, unknown>;
    keyHash: string;
    keyRange?: string;
  }): Promise<void>;
  /**
   * `POST /v1/write`: every op commits in ONE request (one resident
   * commit, one revision). Callers chunk with `commitOps` in index-entry.ts.
   */
  mutateBatch(ops: BatchMutationOp[]): Promise<void>;
  queryAll(opts: {
    schemaHash: string;
    fields: string[];
    filter?: QueryFilter;
    /** Rows per page of the auto-paginating drain (1..1000, default 100). */
    pageSize?: number;
  }): Promise<QueryResponse>;
};

const DEFAULT_TIMEOUT_MS = 30_000;
// Safety ceiling for complete keyed page drains. Situations record sets
// are small; this only guards against a pathological node.
const QUERY_MAX_ROWS = 100_000;

export function newNodeClient(opts: {
  schemaFieldAliases?: FieldAliasProfiles;
  verbose?: Verbose;
  timeoutMs?: number;
  /** The socket to use. The default is the launcher's socket, else the owner socket. */
  socketPath?: string;
}): NodeClient {
  const fieldProfiles: FieldAliasProfiles = {...opts.schemaFieldAliases};
  const verbose = opts.verbose ?? noopVerbose;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  // The launcher names the app. A run on the owner socket sends no app header.
  const launchedAs = process.env.LASTDB_APP && process.env.LASTDB_APP.length > 0 ? process.env.LASTDB_APP : null;

  let base: SdkTransport | null = null;
  const transport = (): SdkTransport => {
    if (base === null) {
      const socketPath = opts.socketPath ?? resolveSocketPath();
      // Best-effort node request telemetry label (not a security boundary).
      const headers: Record<string, string> = { "X-LastDB-Client": "situations" };
      if (launchedAs) headers["X-LastDB-App"] = launchedAs;
      base = fieldAliasTransport(udsTransport(socketPath, headers, { timeoutMs }), fieldProfiles);
    }
    return base;
  };

  // Resolve the version gate once before the first request on the owner socket.
  let apiVersionGate: Promise<void> | null = null;
  const requireNodeApiVersion = (path: string): Promise<void> => {
    if (launchedAs || isVersionGateExempt(path) || MIN_LASTDB_API_VERSION === 0) return Promise.resolve();
    apiVersionGate ??= new LastDbClient(OWNER_APP_ID, transport())
      .requireApiVersion(MIN_LASTDB_API_VERSION, SITUATIONS_APP_LABEL)
      .then(() => undefined);
    return apiVersionGate;
  };

  async function callJson(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: unknown }> {
    verbose(`-> NODE ${method} ${path}`);
    try {
      await requireNodeApiVersion(path);
      const reply = await transport().send(method, path, { body });
      verbose(`<- NODE ${method} ${path} status=${reply.status}`);
      return { status: reply.status, body: reply.body };
    } catch (err) {
      if (err instanceof FsituationsError || err instanceof NodeTooOldError) throw err;
      throw connectionError(err);
    }
  }

  return {
    canonicalVocabulary: true,
    rawCall: callJson,
    nodeVersion() {
      return new LastDbClient(OWNER_APP_ID, transport()).version();
    },
    async createRecord(op) {
      return writeRecords(callJson, [{ ...op, mutationType: "create" }], mapNodeError);
    },
    async updateRecord(op) {
      return writeRecords(callJson, [{ ...op, mutationType: "update" }], mapNodeError);
    },
    async mutateBatch(ops) {
      if (!ops.length) return;
      return writeRecords(callJson, ops, mapNodeError);
    },
    async queryAll({ schemaHash, filter, pageSize }) {
      if (!filter) throw new Error("A query requires known keys.");
      const limit = Math.min(1000, Math.max(1, pageSize ?? 100));
      const rows: QueryRow[] = [];
      const seenKeys = new Set<string>();
      const filters = Array.isArray(filter.HashRangeKeys) ? filter.HashRangeKeys.map((pair) => {
        if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string" || typeof pair[1] !== "string") {
          throw new Error("A multi-key read requires hash and range pairs.");
        }
        return { HashRangeKey: { hash: pair[0], range: pair[1] === "" ? null : pair[1] } };
      }) : [filter];
      let pending = filters.map((selection) => ({ filter: selection, cursor: undefined as unknown, seen: new Set<string>() }));
      for (let page = 0; pending.length && page < 1000; page++) {
        const group = pending.slice(0, 64);
        const reads = group.map((item) => keyedRead(schemaHash, item.filter, limit, item.cursor));
        const response = await callJson("POST", "/v1/read", { reads });
        if (response.status !== 200) throw mapNodeError(response.status, response.body, "/v1/read");
        const again: typeof pending = [];
        for (const [index, item] of readResults(response.body, reads.length).entries()) {
          const selection = group[index]!;
          const result = readPage(item, selection.filter);
          for (const row of result.rows) {
            const id = coordinateId(schemaHash, row.key);
            if (seenKeys.has(id)) throw new Error("The query returned the same key on multiple pages.");
            seenKeys.add(id);
            rows.push(row);
          }
          if (result.hasMore) {
            const next = result.cursor;
            if (typeof next !== "string" || !next || selection.seen.has(next)) {
              throw new Error("The query lacks a fresh continuation cursor.");
            }
            selection.seen.add(next);
            again.push({ ...selection, cursor: next });
          }
        }
        if (rows.length > QUERY_MAX_ROWS) throw new Error("The query exceeds its complete-result limit.");
        pending = [...again, ...pending.slice(group.length)];
      }
      if (pending.length) throw new Error("The query page limit stopped an incomplete result.");
      return { ok: true, results: rows, total_count: rows.length, returned_count: rows.length };
    },
  };
}

// Paths the version gate never waits on: the handshake itself and the
// liveness probe.
function isVersionGateExempt(path: string): boolean {
  const bare = path.split("?")[0] ?? path;
  return bare === "/api/version" || bare === "/health" || bare === "/api/health";
}

function bodyError(body: unknown): string | undefined {
  if (body && typeof body === "object") {
    const value = (body as Record<string, unknown>).error;
    if (typeof value === "string") return value;
    if (value && typeof value === "object") {
      const code = (value as Record<string, unknown>).code;
      if (typeof code === "string") return code;
    }
  }
  return undefined;
}

function bodyMessage(body: unknown): string | undefined {
  if (body && typeof body === "object") {
    const record = body as Record<string, unknown>;
    if (typeof record.message === "string") return record.message;
    const error = record.error;
    if (error && typeof error === "object") {
      const message = (error as Record<string, unknown>).message;
      if (typeof message === "string") return message;
    }
  }
  return undefined;
}

function rawBodySuffix(body: unknown): string {
  if (body === null || body === undefined) return "";
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return text && text !== "{}" ? `: ${text.slice(0, 300)}` : "";
}

function mapNodeError(status: number, body: unknown, path: string): FsituationsError {
  const code = bodyError(body) ?? `http_${status}`;
  const message = bodyMessage(body) ?? `LastDB node ${path} failed with HTTP ${status}${rawBodySuffix(body)}.`;
  return new FsituationsError({ code, message });
}

function connectionError(err: unknown): FsituationsError {
  const detail = err instanceof Error ? err.message : String(err);
  return new FsituationsError({
    code: "node_unreachable",
    message: `Could not reach the LastDB node: ${detail}.`,
    cause: err,
  });
}
