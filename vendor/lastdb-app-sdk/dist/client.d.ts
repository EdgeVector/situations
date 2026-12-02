/**
 * The LastDB runtime app client facade.
 *
 * Wraps the node's Unix-socket data plane. `read`, `write`, and `changes`
 * call the app API (`/v1`). The other methods are owner-socket operations
 * that are not record calls: version, identity, schemas, databases,
 * and the status of a write that waits.
 */
import type { DatabasesReplyFor } from './appApi.js';
import type { ChangesReply, ChangesRequest, DatabasesRequest, ReadItem, ReadResult, WriteItem, WritePending, WriteResult } from './appApi.generated.js';
import { type CreateDatabaseRequest, type DatabaseSpec, type ListedDatabase } from './databases.js';
import { type AutoIdentityResult, type LoadedSchema, type SchemaDescriptor } from './schemaOps.js';
import { type Transport } from './transport.js';
import type * as Types from './types.js';
/** Connect to a LastDB node over its Unix-domain socket and verify protocol compatibility. */
export declare function connect<DatabaseId extends string | undefined = undefined>(options: Types.ConnectOptions<DatabaseId>): Promise<LastDbClient<DatabaseId>>;
/** Behavior switches for {@link LastDbClient} (set via `ConnectOptions` or `ownerClient`). */
export interface LastDbClientOptions<DatabaseId extends string | undefined = undefined> {
    databaseId?: DatabaseId;
}
/** A connected LastDB app client. Construct via {@link connect} or `ownerClient`. */
export declare class LastDbClient<DatabaseId extends string | undefined = undefined> {
    readonly appId: string;
    private readonly baseTransport;
    readonly databaseId: DatabaseId;
    private readonly context;
    constructor(appId: string, baseTransport: Transport, options?: LastDbClientOptions<DatabaseId>);
    /** Where this client is pointed (for diagnostics). */
    get target(): string;
    /** `GET /api/version` — client↔node compatibility handshake. */
    version(): Promise<Types.NodeVersion>;
    /** Refuse to proceed against a node whose `api_version` is below `required`. */
    requireApiVersion(required: number, appLabel?: string): Promise<Types.NodeVersion>;
    /** `GET /api/system/auto-identity` — resolve the local owner identity. */
    autoIdentity(): Promise<AutoIdentityResult>;
    /**
     * The `write_status` action: what became of a write that answered `pending`, on the
     * selected database (the default one when none is selected).
     */
    getWriteStatus(mutationId: string): Promise<Types.WriteStatus>;
    /**
     * `POST /v1/read` — one result per read, in order.
     * A per-item error is returned, not thrown. Does not use this client's `/api` database path.
     */
    read(reads: readonly ReadItem[]): Promise<ReadResult[]>;
    /**
     * `POST /v1/write` — the one write call. The node does what the grants of the database let
     * its key do: `applied` (the list is on disk) or `pending` (one mutation, signed as a
     * proposal for a node that may decide it). Check `status`. `idempotencyKey`, a lowercase
     * UUID, names the proposal: a retry with the same key and body finds the one already signed.
     */
    write(mutations: readonly WriteItem[], options?: {
        idempotencyKey?: string;
    }): Promise<WriteResult | WritePending>;
    /** `POST /v1/x/changes` — changed record keys after a saved position. */
    changes(options?: ChangesRequest): Promise<ChangesReply>;
    /**
     * `POST /v1/x/databases` — one databases action.
     * The reply is the owner route's JSON. `submit` answers 202.
     * On the app socket the launcher sets LASTDB_APP, and this call sends that header.
     * `declare_schema` may set `app_id` to the schema namespace. Omit it to use the calling app.
     */
    databases<T extends DatabasesRequest>(body: T, timeoutMs?: number): Promise<DatabasesReplyFor<T>>;
    /** `GET /api/schemas` — list schemas loaded on the selected database. */
    listSchemas(): Promise<LoadedSchema[]>;
    /** `GET /api/schema/<name>` — fetch a single loaded schema entry, or `null` on `404`. */
    getSchema(schemaName: string): Promise<LoadedSchema | null>;
    /** Resolve an app-owned schema descriptor against `listSchemas()`. */
    resolveSchema(descriptor: SchemaDescriptor): Promise<LoadedSchema | null>;
    /** `GET /api/databases` — list personal, owned, and received shared databases. */
    listDatabases(): Promise<ListedDatabase[]>;
    /** `POST /api/databases` — create an owned database on this node. */
    createDatabase(request: CreateDatabaseRequest): Promise<ListedDatabase>;
    /** `POST /api/databases/spec` — clear an owned database's binding. Attaching a filtered spec is refused. */
    bindDatabaseSpec(databaseId: string, spec: DatabaseSpec | null): Promise<ListedDatabase>;
    /**
     * Return a client bound to `databaseId` without mutating `this`.
     * Schema list, schema get, and `getWriteStatus` use it.
     * `read`, `write`, and `changes` do not: name `database` on each item.
     */
    select(databaseId: string): LastDbClient<string>;
}
/** Options for {@link ownerClient}. */
export interface OwnerClientOptions<DatabaseId extends string | undefined = undefined> {
    /** Canonical app id this client acts as. */
    appId: string;
    /** Database ID or local alias. Omit for the personal default. */
    databaseId?: DatabaseId;
    /** Best-effort client label (`X-LastDB-Client`). Defaults to `appId`. */
    clientId?: string;
    /** Control-socket path. The file must exist. */
    socketPath: string;
    /** Headers attached to every request this client sends (per-call headers win). */
    defaultHeaders?: Record<string, string>;
    /** Per-request transport timeout in milliseconds (defaults to 30_000). */
    timeoutMs?: number;
}
/** Build a {@link LastDbClient} synchronously against an existing Unix-domain socket. */
export declare function ownerClient<DatabaseId extends string | undefined = undefined>(options: OwnerClientOptions<DatabaseId>): LastDbClient<DatabaseId>;
//# sourceMappingURL=client.d.ts.map