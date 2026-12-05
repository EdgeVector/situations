import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

/**
 * The socket this process talks to. The launcher sets `LASTDB_SOCKET_PATH` to
 * the app socket. A run outside the launcher asks the installed `lastdb` for
 * the owner socket. No path is built by hand.
 */
export function resolveSocketPath(): string {
  const launched = process.env.LASTDB_SOCKET_PATH;
  if (launched && launched.length > 0) return launched;
  let text: string;
  try {
    text = execFileSync("lastdb", ["status", "--json"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 30_000,
    });
  } catch {
    throw new Error(
      "No LastDB socket: run `situations` from its installed command (`lastdb app install situations`) or set LASTDB_SOCKET_PATH.",
    );
  }
  const socket = (JSON.parse(text) as { socket?: unknown }).socket;
  if (typeof socket !== "string" || socket.length === 0 || !existsSync(socket)) {
    throw new Error("`lastdb status --json` named no LastDB socket that exists. Is the LastDB node running?");
  }
  return socket;
}
