/**
 * The LastDB runtime app client facade.
 *
 * Wraps the node's Unix-socket data plane. `read`, `write`, and `changes`
 * call the app API (`/v1`). The other methods are owner-socket operations
 * that are not record calls: version, identity, schemas, databases,
 * and the status of a write that waits.
 */
import { existsSync } from 'node:fs';
import { LASTDB_SDK_API_VERSION } from './apiVersion.generated.js';
import { executeAppChanges, executeAppDatabases, executeAppRead, executeAppWrite } from './appApi.js';
import { bindNodeDatabaseSpec, createNodeDatabase, databaseScope, listNodeDatabases, } from './databases.js';
import { TransportError } from './errors.js';
import { executeAutoIdentity, executeGetSchema, executeListSchemas, executeRequireApiVersion, executeResolveSchema, executeVersion, } from './schemaOps.js';
import { openDiscoveredSocket, udsTransport } from './transport.js';
import { executeWriteStatus } from './writeStatus.js';
/** Attach `X-LastDB-Client` unless the caller already provided one. */
function buildClientHeaders(appId, clientId, defaultHeaders) {
    const headers = { ...(defaultHeaders ?? {}) };
    if (!Object.keys(headers).some((k) => k.toLowerCase() === 'x-lastdb-client')) {
        const label = (clientId ?? appId).trim();
        if (label.length > 0)
            headers['X-LastDB-Client'] = label;
    }
    return headers;
}
/** Connect to a LastDB node over its Unix-domain socket and verify protocol compatibility. */
export async function connect(options) {
    const defaultHeaders = buildClientHeaders(options.appId, options.clientId, options.defaultHeaders);
    const transport = options.socketPath
        ? udsTransport(options.socketPath, defaultHeaders, { timeoutMs: options.timeoutMs })
        : openDiscoveredSocket({ defaultHeaders, timeoutMs: options.timeoutMs });
    const client = new LastDbClient(options.appId, transport, {
        databaseId: options.databaseId,
    });
    const required = options.requireApiVersion ?? (process.env.LASTDB_APP ? 0 : LASTDB_SDK_API_VERSION);
    if (required > 0) {
        await client.requireApiVersion(required, options.appLabel ?? options.appId);
    }
    return client;
}
/** A connected LastDB app client. Construct via {@link connect} or `ownerClient`. */
export class LastDbClient {
    appId;
    baseTransport;
    databaseId;
    context;
    constructor(appId, baseTransport, options = {}) {
        this.appId = appId;
        this.baseTransport = baseTransport;
        this.databaseId = options.databaseId;
        this.context = {
            appId,
            transport: baseTransport,
            databasePath: databaseScope(options.databaseId),
        };
    }
    /** Where this client is pointed (for diagnostics). */
    get target() {
        return this.context.transport.target;
    }
    /** `GET /api/version` — client↔node compatibility handshake. */
    version() {
        return executeVersion(this.context);
    }
    /** Refuse to proceed against a node whose `api_version` is below `required`. */
    requireApiVersion(required, appLabel) {
        return executeRequireApiVersion(this.context, required, appLabel);
    }
    /** `GET /api/system/auto-identity` — resolve the local owner identity. */
    autoIdentity() {
        return executeAutoIdentity(this.context);
    }
    /**
     * The `write_status` action: what became of a write that answered `pending`, on the
     * selected database (the default one when none is selected).
     */
    getWriteStatus(mutationId) {
        return executeWriteStatus(this.context, mutationId);
    }
    /**
     * `POST /v1/read` — one result per read, in order.
     * A per-item error is returned, not thrown. Does not use this client's `/api` database path.
     */
    read(reads) {
        return executeAppRead(this.context, reads);
    }
    /**
     * `POST /v1/write` — the one write call. The node does what the grants of the database let
     * its key do: `applied` (the list is on disk) or `pending` (one mutation, signed as a
     * proposal for a node that may decide it). Check `status`. `idempotencyKey`, a lowercase
     * UUID, names the proposal: a retry with the same key and body finds the one already signed.
     */
    write(mutations, options) {
        return executeAppWrite(this.context, mutations, options?.idempotencyKey);
    }
    /** `POST /v1/x/changes` — changed record keys after a saved position. */
    changes(options = {}) {
        return executeAppChanges(this.context, options);
    }
    /**
     * `POST /v1/x/databases` — one databases action.
     * The reply is the owner route's JSON. `submit` answers 202.
     * On the app socket the launcher sets LASTDB_APP, and this call sends that header.
     * `declare_schema` may set `app_id` to the schema namespace. Omit it to use the calling app.
     */
    databases(body, timeoutMs) {
        return executeAppDatabases(this.context, body, timeoutMs);
    }
    /** `GET /api/schemas` — list schemas loaded on the selected database. */
    listSchemas() {
        return executeListSchemas(this.context);
    }
    /** `GET /api/schema/<name>` — fetch a single loaded schema entry, or `null` on `404`. */
    getSchema(schemaName) {
        return executeGetSchema(this.context, schemaName);
    }
    /** Resolve an app-owned schema descriptor against `listSchemas()`. */
    resolveSchema(descriptor) {
        return executeResolveSchema(this.context, descriptor);
    }
    /** `GET /api/databases` — list personal, owned, and received shared databases. */
    listDatabases() {
        return listNodeDatabases(this.baseTransport, this.appId);
    }
    /** `POST /api/databases` — create an owned database on this node. */
    createDatabase(request) {
        return createNodeDatabase(this.baseTransport, request, this.appId);
    }
    /** `POST /api/databases/spec` — clear an owned database's binding. Attaching a filtered spec is refused. */
    bindDatabaseSpec(databaseId, spec) {
        return bindNodeDatabaseSpec(this.baseTransport, databaseId, spec, this.appId);
    }
    /**
     * Return a client bound to `databaseId` without mutating `this`.
     * Schema list, schema get, and `getWriteStatus` use it.
     * `read`, `write`, and `changes` do not: name `database` on each item.
     */
    select(databaseId) {
        return new LastDbClient(this.appId, this.baseTransport, { databaseId });
    }
}
/** Build a {@link LastDbClient} synchronously against an existing Unix-domain socket. */
export function ownerClient(options) {
    const { socketPath, timeoutMs } = options;
    if (socketPath.length === 0 || !existsSync(socketPath)) {
        throw new TransportError(`ownerClient requires a socketPath whose file exists, got '${socketPath}'`, 'connect');
    }
    const headers = buildClientHeaders(options.appId, options.clientId, options.defaultHeaders);
    const transport = udsTransport(socketPath, headers, { timeoutMs });
    return new LastDbClient(options.appId, transport, {
        databaseId: options.databaseId,
    });
}
//# sourceMappingURL=client.js.map