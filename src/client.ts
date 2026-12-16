/**
 * The LastDB client of situations: the generated `@lastdb/app-sdk` client on
 * the launcher's app socket (`LASTDB_SOCKET_PATH` + `LASTDB_APP`), else the
 * owner socket in `LASTDB_HOME` (default `~/.lastdb/owner.sock`).
 */
import {
  AppApiError,
  ContractMismatchError,
  LastDbClient,
  NodeVersionError,
  SplitCallError,
  TransportError,
  type ReadRequest,
  type ReadReply,
} from "@lastdb/app-sdk";

import { writeRecords, type BatchMutationOp } from "./native-records.ts";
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
  /** `POST /app/v6/read`. */
  read(request: ReadRequest): Promise<ReadReply>;
  /** `POST /app/v6/write`: every op commits in one request, checked against the read revision. */
  mutateBatch(ops: BatchMutationOp[]): Promise<void>;
};

const DEFAULT_TIMEOUT_MS = 30_000;

export function newNodeClient(opts: { verbose?: Verbose; timeoutMs?: number; socketPath?: string }): NodeClient {
  const verbose = opts.verbose ?? noopVerbose;
  const db = new LastDbClient({
    socketPath: opts.socketPath,
    clientName: OWNER_APP_ID,
    timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  });

  // One app API version, no range: the first request asks the node for its version and a node
  // that serves another one is refused before any read or write is sent to it.
  let checked: Promise<unknown> | undefined;

  async function traced<T>(label: string, work: () => Promise<T>): Promise<T> {
    verbose(`-> NODE ${label} on ${db.socketPath}`);
    try {
      await (checked ??= db.checkVersion());
      const reply = await work();
      verbose(`<- NODE ${label} ok`);
      return reply;
    } catch (error) {
      verbose(`<- NODE ${label} failed`);
      throw nodeError(error);
    }
  }

  return {
    read: (request) => traced("POST /app/v6/read", () => db.read(request)),
    mutateBatch: (ops) => (ops.length ? traced("POST /app/v6/write", () => writeRecords(db, ops)) : Promise.resolve()),
  };
}

/** One error type for the CLI. App errors (FsituationsError, RecordConflict, ...) pass through. */
function nodeError(error: unknown): unknown {
  if (error instanceof SplitCallError) return nodeError(error.cause);
  if (error instanceof AppApiError) {
    return new FsituationsError({ code: error.code, message: `LastDB refused the request: ${error.error.message}`, cause: error });
  }
  if (error instanceof NodeVersionError) {
    return new FsituationsError({
      code: "node_version",
      message: `This LastDB node (${error.build}) serves app API ${error.reported}. This Situations release needs app API ${error.expected}.`,
      hint: "Run `lastdb app upgrade situations` to get the Situations release for this LastDB, or update LastDB.",
      cause: error,
    });
  }
  if (error instanceof TransportError) {
    return new FsituationsError({ code: "node_unreachable", message: `Could not reach the LastDB node: ${error.message}.`, cause: error });
  }
  if (error instanceof ContractMismatchError) {
    return new FsituationsError({ code: "contract_mismatch", message: error.message, cause: error });
  }
  return error;
}
