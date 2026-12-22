/**
 * The LastDB client of situations: the generated `@lastdb/app-sdk` client on
 * the launcher's app socket (`LASTDB_SOCKET_PATH` + `LASTDB_APP`), else the
 * owner socket in `LASTDB_HOME` (default `~/.lastdb/owner.sock`).
 */
import {
  AppApiError,
  CasConflictError,
  ConflictError,
  ContractMismatchError,
  LastDbClient,
  NodeVersionError,
  SplitCallError,
  TransportError,
  type ReadRequest,
  type ReadReply,
  type RecordUpdate,
  type WriteCreate,
  type WriteDelete,
  type WriteReply,
} from "@lastdb/app-sdk";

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
  write(mutation: WriteCreate | WriteDelete): Promise<void>;
  update(edit: RecordUpdate): Promise<void>;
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

  // Never refresh the revision underneath an edit. The CLI derived its
  // changes from the original row, including any repository area mappings.
  const commit = (work: () => Promise<WriteReply>) => traced("POST /app/v6/write", async () => {
    const reply = await work();
    if (reply.status !== "applied") throw new Error("LastDB queued the write as a proposal; situations writes only applied records.");
  });

  return {
    read: (request) => traced("POST /app/v6/read", () => db.read(request)),
    write: (mutation) => commit(() => db.write({ mutations: [mutation] })),
    update: (edit) => commit(() => db.update(edit)),
  };
}

/** One error type for the CLI. Use the same conflict message for every conditional write. */
function nodeError(error: unknown): unknown {
  if (error instanceof SplitCallError) return nodeError(error.cause);
  if (error instanceof ConflictError || error instanceof CasConflictError) {
    return new FsituationsError({ code: "conflict", message: "Someone changed this item at the same time. Read it again and retry.", cause: error });
  }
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
