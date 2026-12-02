/** JSON request helper for the owner-socket routes that remain. */
import { isObject } from './errors.js';
import type { Transport, TransportSendOptions } from './transport.js';
import type { JsonValue } from './types.js';
export { isObject };
/** Send a JSON request, map non-200 errors, and require a JSON object reply. */
export declare function sendJsonObject(transport: Transport, method: 'GET' | 'POST', path: string, verb: string, appId: string, options?: TransportSendOptions & {
    redactBody?: boolean;
}): Promise<Record<string, JsonValue>>;
//# sourceMappingURL=responseParsers.d.ts.map