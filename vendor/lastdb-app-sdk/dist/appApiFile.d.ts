/**
 * File and inline_file request/reply helpers for the app API.
 */
import type * as Api from './appApi.generated.js';
import type { JsonValue } from './types.js';
export declare function fileLinkBody(link: Api.FileLink): Record<string, unknown>;
export declare function parseFile(value: JsonValue | undefined, body: unknown): Api.FileInfo | null;
export declare function parseInlineFile(value: JsonValue | undefined, body: unknown): Api.InlineFileInfo | null;
//# sourceMappingURL=appApiFile.d.ts.map