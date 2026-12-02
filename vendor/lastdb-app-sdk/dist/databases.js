/**
 * Canonical API routes, database-scope path builders, and owner-socket database
 * catalog, creation, and spec binding.
 */
import { RequestRejectedError, UnexpectedResponseError } from './errors.js';
import { isObject, sendJsonObject } from './responseParsers.js';
/** Canonical LastDB runtime API route strings used by the SDK. */
export const LASTDB_API_ROUTES = {
    autoIdentity: '/api/system/auto-identity',
    schemas: '/api/schemas',
    /** Single schema lookup prefix (`/api/schema/<encoded-name>`). */
    schemaPrefix: '/api/schema',
    /** Owner socket database catalog and create endpoint. */
    databases: '/api/databases',
    /** Owner socket owned-database spec binding endpoint. */
    databasesSpec: '/api/databases/spec',
    /** Owner socket open-material acceptance endpoint. */
    databasesAccept: '/api/databases/accept',
    /** The client↔node compatibility handshake. */
    version: '/api/version',
};
const DATABASE_SELECTOR_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** True when `value` matches `lastdbd`'s `valid_selector` grammar (`[A-Za-z0-9_-]{1,64}`). */
function isValidDatabaseSelector(value) {
    return DATABASE_SELECTOR_PATTERN.test(value);
}
/** Validate a database ID or alias against `lastdbd`'s selector grammar. */
export function validateDatabaseSelector(databaseId) {
    if (!isValidDatabaseSelector(databaseId)) {
        throw new RequestRejectedError('database_id', 'Invalid LastDB database ID or alias');
    }
    return databaseId;
}
/** Path prefix (`/api/databases/<selector>`) for a selected database, or `null` for the personal default. */
export function databaseScope(databaseId) {
    return databaseId === undefined
        ? null
        : `${LASTDB_API_ROUTES.databases}/${validateDatabaseSelector(databaseId)}`;
}
/** Resolve an `/api/*` data route against an optional database scope and query string. */
export function scopedApiPath(scope, route, queryString) {
    const base = scope === null
        ? route
        : `${scope}${route.startsWith('/api/') ? route.slice('/api'.length) : route}`;
    return queryString && queryString.length > 0 ? `${base}?${queryString}` : base;
}
/** Build the single-schema metadata route (`/api/schema/<encoded>` or scoped equivalent). */
export function schemaRoute(scope, schemaName) {
    const trimmed = schemaName.trim();
    if (trimmed.length === 0) {
        throw new RequestRejectedError('invalid_request', 'schema name must not be empty');
    }
    return scopedApiPath(scope, `${LASTDB_API_ROUTES.schemaPrefix}/${encodeURIComponent(trimmed)}`);
}
const UUID_HYPHENATED = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const UUID_SIMPLE = /^[0-9a-fA-F]{32}$/;
/** `GET /api/databases` on the owner socket. */
export async function listNodeDatabases(transport, appId = 'lastdb-sdk') {
    const body = await sendJsonObject(transport, 'GET', LASTDB_API_ROUTES.databases, 'database list', appId);
    if (!Array.isArray(body['databases'])) {
        throw new UnexpectedResponseError('database list returned no databases array', 200, body);
    }
    return body['databases'].map(parseListedDatabase);
}
/** `POST /api/databases` on the owner socket. */
export async function createNodeDatabase(transport, request, appId = 'lastdb-sdk') {
    const body = await sendJsonObject(transport, 'POST', LASTDB_API_ROUTES.databases, 'database create', appId, { body: buildCreateBody(request) });
    return parseListedDatabase(body['database']);
}
/** `POST /api/databases/spec` — clear an owned database's binding. Attaching a filtered spec is refused. */
export async function bindNodeDatabaseSpec(transport, databaseId, spec, appId = 'lastdb-sdk') {
    validateDatabaseSelector(databaseId);
    if (spec !== null) {
        throw new RequestRejectedError('invalid_request', 'filtered share specs are not supported');
    }
    const body = await sendJsonObject(transport, 'POST', LASTDB_API_ROUTES.databasesSpec, 'database bind spec', appId, { body: { id: databaseId, spec: null } });
    return parseListedDatabase(body['database']);
}
function buildCreateBody(request) {
    const name = request.name;
    if (!isValidDatabaseSelector(name) || name.toLowerCase() === 'personal' || isUuidName(name)) {
        throw new RequestRejectedError('invalid_request', 'invalid database name');
    }
    const sharingMode = request.sharingMode;
    if (sharingMode !== undefined && sharingMode !== 'whole_database') {
        throw new RequestRejectedError('invalid_request', 'invalid database sharing mode');
    }
    const body = { name };
    if (sharingMode !== undefined) {
        body.sharingMode = sharingMode;
    }
    if (request.databaseId !== undefined) {
        if (sharingMode !== 'whole_database' || !/^[0-9a-f]{64}$/.test(request.databaseId)) {
            throw new RequestRejectedError('invalid_request', 'databaseId is a 64-hex whole-database id');
        }
        body.databaseId = request.databaseId;
    }
    return body;
}
function isUuidName(value) {
    return UUID_HYPHENATED.test(value) || UUID_SIMPLE.test(value);
}
function parseListedDatabase(value) {
    if (!isObject(value) || typeof value['id'] !== 'string' || value['id'].length === 0) {
        throw new UnexpectedResponseError('database list returned a row with no id', 200, value);
    }
    const name = value['name'];
    if (!(name === null || typeof name === 'string')) {
        throw new UnexpectedResponseError('database list returned a row with no name', 200, value);
    }
    if (typeof value['state'] !== 'string') {
        throw new UnexpectedResponseError('database list returned a row with no state', 200, value);
    }
    const listed = {
        id: value['id'],
        name,
        spec: parseSpec(value['spec']),
        state: value['state'],
    };
    if (typeof value['publisher'] === 'string') {
        listed.publisher = value['publisher'];
    }
    if (value['sharingMode'] === 'whole_database') {
        listed.sharingMode = value['sharingMode'];
    }
    if (typeof value['default'] === 'boolean') {
        listed.default = value['default'];
    }
    if (value['may'] !== undefined) {
        listed.may = parseDatabasePermissions(value['may']);
    }
    const role = value['role'];
    if (role === 'read' || role === 'submit' || role === 'write') {
        listed.role = role;
    }
    if (value['publish'] !== undefined) {
        listed.publish = parseReceivedPublish(value['publish']);
    }
    if (value['snapshot'] === null || typeof value['snapshot'] === 'string') {
        listed.snapshot = value['snapshot'];
    }
    return listed;
}
function parseReceivedPublish(value) {
    if (!isObject(value)) {
        throw new UnexpectedResponseError('database list returned an invalid publish state', 200, value);
    }
    const pending = value['pending'];
    if (pending !== null &&
        (typeof pending !== 'number' || !Number.isInteger(pending) || pending < 0)) {
        throw new UnexpectedResponseError('database list returned an invalid publish state', 200, value);
    }
    const last = value['lastAttempt'];
    if (last === null) {
        return { pending, lastAttempt: null };
    }
    if (!isObject(last)) {
        throw new UnexpectedResponseError('database list returned an invalid publish attempt', 200, value);
    }
    const at = last['at'];
    const outcome = last['outcome'];
    const status = last['status'];
    if (typeof at !== 'string' || !publishOutcome(outcome) || !publishStatus(status)) {
        throw new UnexpectedResponseError('database list returned an invalid publish attempt', 200, value);
    }
    return { pending, lastAttempt: { at, outcome, status } };
}
function publishStatus(value) {
    return value === null || typeof value === 'string' || (typeof value === 'number' && Number.isInteger(value));
}
function publishOutcome(value) {
    return value === 'confirmed' || value === 'refused' || value === 'unconfirmed';
}
function parseSpec(value) {
    if (value === null || value === undefined) {
        return null;
    }
    if (!isObject(value) ||
        typeof value['name'] !== 'string' ||
        typeof value['version'] !== 'number') {
        throw new UnexpectedResponseError('database list returned an invalid spec binding', 200, value);
    }
    return { name: value['name'], version: value['version'] };
}
const PERMISSIONS = [
    'read',
    'write',
    'propose',
    'attach_files',
    'grant',
    'snapshot',
    'cleanup',
];
function parseDatabasePermissions(value) {
    if (!isObject(value) || !PERMISSIONS.every((name) => typeof value[name] === 'boolean')) {
        throw new UnexpectedResponseError('database list returned invalid permissions', 200, null);
    }
    const may = (name) => value[name] === true;
    return {
        read: may('read'),
        write: may('write'),
        propose: may('propose'),
        attach_files: may('attach_files'),
        grant: may('grant'),
        snapshot: may('snapshot'),
        cleanup: may('cleanup'),
    };
}
//# sourceMappingURL=databases.js.map