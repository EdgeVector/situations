/**
 * Print the version reply of the node this process is launched against, as JSON.
 * Product-operations CI runs it with `lastdb dev exec --as-app situations owner`,
 * so the SDK reaches the node through the launcher's socket (`LASTDB_SOCKET_PATH`).
 */
import { LastDbClient } from "@lastdb/app-sdk";

const reply = await new LastDbClient({ clientName: "situations" }).version();
console.log(JSON.stringify(reply));
