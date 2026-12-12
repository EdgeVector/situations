/**
 * Print the version reply of the node, as JSON.
 * Product-operations CI runs it with `lastdb dev exec owner`, so the SDK reaches
 * the node through the socket that command names (`LASTDB_SOCKET_PATH`).
 */
import { LastDbClient } from "@lastdb/app-sdk";

const reply = await new LastDbClient({ clientName: "situations-ci" }).version();
console.log(JSON.stringify(reply));
