/** Read what became of a write that waits for a node that may decide it. */
import { type ClientContext } from './databases.js';
import type { WriteStatus } from './types.js';
/**
 * `write_status`: what became of a write that waits for a node that may decide it, on the
 * selected database, or on the default database when none is selected. `unknown`: this node
 * signed no pending write under that id; a write it applied itself does not wait.
 */
export declare function executeWriteStatus(ctx: ClientContext, mutationId: string): Promise<WriteStatus>;
//# sourceMappingURL=writeStatus.d.ts.map