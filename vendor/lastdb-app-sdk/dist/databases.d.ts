/**
 * Canonical API routes, database-scope path builders, and owner-socket database
 * catalog, creation, and spec binding.
 */
import type { Transport } from './transport.js';
/** Canonical LastDB runtime API route strings used by the SDK. */
export declare const LASTDB_API_ROUTES: {
    readonly autoIdentity: "/api/system/auto-identity";
    readonly schemas: "/api/schemas";
    /** Single schema lookup prefix (`/api/schema/<encoded-name>`). */
    readonly schemaPrefix: "/api/schema";
    /** Owner socket database catalog and create endpoint. */
    readonly databases: "/api/databases";
    /** Owner socket owned-database spec binding endpoint. */
    readonly databasesSpec: "/api/databases/spec";
    /** Owner socket open-material acceptance endpoint. */
    readonly databasesAccept: "/api/databases/accept";
    /** The client↔node compatibility handshake. */
    readonly version: "/api/version";
};
/** Shared runtime context passed to domain operation modules. */
export interface ClientContext {
    readonly appId: string;
    readonly transport: Transport;
    readonly databasePath: string | null;
}
/** Validate a database ID or alias against `lastdbd`'s selector grammar. */
export declare function validateDatabaseSelector(databaseId: string): string;
/** Path prefix (`/api/databases/<selector>`) for a selected database, or `null` for the personal default. */
export declare function databaseScope(databaseId: string | undefined): string | null;
/** Resolve an `/api/*` data route against an optional database scope and query string. */
export declare function scopedApiPath(scope: string | null, route: string, queryString?: string): string;
/** Build the single-schema metadata route (`/api/schema/<encoded>` or scoped equivalent). */
export declare function schemaRoute(scope: string | null, schemaName: string): string;
/**
 * What this node's key may do in a database now. Each field is one answer of the
 * admission function, from the birth and the grants the database holds.
 */
export interface DatabasePermissions {
    read: boolean;
    write: boolean;
    propose: boolean;
    attach_files: boolean;
    grant: boolean;
    snapshot: boolean;
    cleanup: boolean;
}
/** Versioned spec binding stored on an owned database. */
export interface DatabaseSpec {
    name: string;
    version: number;
}
export type PublishOutcome = 'confirmed' | 'refused' | 'unconfirmed';
export interface PublishAttempt {
    at: string;
    outcome: PublishOutcome;
    status: number | string | null;
}
export interface ReceivedPublish {
    pending: number | null;
    lastAttempt: PublishAttempt | null;
}
/** One row from `GET /api/databases`: one database of this node. */
export interface ListedDatabase {
    id: string;
    name: string | null;
    spec: DatabaseSpec | null;
    state: string;
    sharingMode?: 'whole_database';
    /** True for the one database a call reaches when it names none. */
    default?: boolean;
    /** What this node's key may do in the database. Absent while its store is not open. */
    may?: DatabasePermissions;
    /** The role the grants give this node's key, when they give one. */
    role?: 'read' | 'submit' | 'write';
    publish?: ReceivedPublish;
    publisher?: string;
    snapshot?: string | null;
}
/** Body of `POST /api/databases`. */
export interface CreateDatabaseRequest {
    name: string;
    /** Whole-database sharing only. Filtered or app catalog specs are refused. */
    sharingMode?: 'whole_database';
    /** Join a whole database another device of this owner created (64-hex id). Its birth comes from the relay. */
    databaseId?: string;
}
/** `GET /api/databases` on the owner socket. */
export declare function listNodeDatabases(transport: Transport, appId?: string): Promise<ListedDatabase[]>;
/** `POST /api/databases` on the owner socket. */
export declare function createNodeDatabase(transport: Transport, request: CreateDatabaseRequest, appId?: string): Promise<ListedDatabase>;
/** `POST /api/databases/spec` — clear an owned database's binding. Attaching a filtered spec is refused. */
export declare function bindNodeDatabaseSpec(transport: Transport, databaseId: string, spec: DatabaseSpec | null, appId?: string): Promise<ListedDatabase>;
//# sourceMappingURL=databases.d.ts.map