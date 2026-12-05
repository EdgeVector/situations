import { resolveSocketPath } from "./config.ts";
import { writeRecords, type BatchMutationOp } from "./native-records.ts";

// The SDK supplies the socket transport and the version handshake. The data
// plane sends complete native records to `/v1/read` and `/v1/write`, which the
// app socket serves to an installed app.
import {
  LastDbClient,
  NodeTooOldError,
  udsTransport,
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

export type NodeClient = {
  rawCall(method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; body: unknown }>;
  /** `POST /v1/write`: every op commits in one request, checked against the read revision. */
  mutateBatch(ops: BatchMutationOp[]): Promise<void>;
  mapError(status: number, body: unknown, path: string): FsituationsError;
};

const DEFAULT_TIMEOUT_MS = 30_000;

export function newNodeClient(opts: {
  verbose?: Verbose;
  timeoutMs?: number;
  /** The socket to use. The default is the launcher's socket, else the owner socket. */
  socketPath?: string;
}): NodeClient {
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
      base = udsTransport(socketPath, headers, { timeoutMs });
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
    rawCall: callJson,
    mapError: mapNodeError,
    async mutateBatch(ops) {
      if (!ops.length) return;
      return writeRecords(callJson, ops, mapNodeError);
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
