/**
 * Print the app version reply of the node (`GET /app/v6/version`), as JSON. A node
 * that serves another app API version than the SDK is refused.
 * Product-operations CI runs it with `lastdb dev exec owner`, so the SDK reaches
 * the node through the socket that command names (`LASTDB_SOCKET_PATH`).
 */
import { LastDbClient } from "@lastdb/app-sdk";

const reply = await new LastDbClient({ clientName: "situations-ci" }).checkVersion();
console.log(JSON.stringify(reply));
