/**
 * App API: `POST /v1/read`, `POST /v1/write`, `POST /v1/x/changes`, and `POST /v1/x/databases`.
 * A refused reply throws {@link AppApiError}. A failed read in a list is a result.
 * Request and reply types live in `appApi.generated.ts`.
 */
import type * as Api from './appApi.generated.js';
import type { ClientContext } from './databases.js';
export { AppApiError } from './appApiError.js';
/** Reply from `POST /api/apps/register`. `app` is the app id. There is no expiry. */
export interface AppRegistration {
    app: string;
}
/** Owner JSON for one `databases` action. */
export type DatabasesReplyFor<T extends Api.DatabasesRequest> = T extends {
    action: 'list';
} ? Api.DatabasesListReply : T extends {
    action: 'create' | 'accept';
} ? Api.DatabasesDatabaseReply : T extends {
    action: 'schemas';
} ? Api.DatabasesSchemasReply : T extends {
    action: 'declare_schema';
} ? Api.DatabasesDeclareReply : T extends {
    action: 'grant' | 'remove_member';
} ? Api.DatabasesGrantReply : T extends {
    action: 'grants';
} ? Api.DatabasesGrantsReply : T extends {
    action: 'heads';
} ? Api.DatabasesHeadsReply : T extends {
    action: 'relays';
} ? Api.DatabasesRelaysReply : T extends {
    action: 'bootstrap_relay';
} ? Api.DatabasesBootstrapRelayReply : T extends {
    action: 'share_link';
} ? Api.DatabasesShareLinkReply : T extends {
    action: 'write_status';
} ? Api.DatabasesStatusReply : never;
export declare function executeAppRead(ctx: ClientContext, reads: readonly Api.ReadItem[]): Promise<Api.ReadResult[]>;
export declare function executeAppWrite(ctx: ClientContext, mutations: readonly Api.WriteItem[], idempotencyKey?: string): Promise<Api.WriteResult | Api.WritePending>;
export declare function executeAppChanges(ctx: ClientContext, options: Api.ChangesRequest): Promise<Api.ChangesReply>;
/** `POST /v1/x/databases`. Accepts 200 and 202. The body is the owner JSON. */
export declare function executeAppDatabases<T extends Api.DatabasesRequest>(ctx: ClientContext, body: T, timeoutMs?: number): Promise<DatabasesReplyFor<T>>;
//# sourceMappingURL=appApi.d.ts.map