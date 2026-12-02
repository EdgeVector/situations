import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

import { profilesFor } from "./canonical-vocabulary.ts";
import type { FieldAliasProfiles } from "./field-alias-transport.ts";
import { APP_SCHEMAS } from "./schema-layout.ts";
import { OWNER_APP_ID } from "./schemas.ts";

/**
 * What the commands need to name the seven record types. The installer places
 * the schemas from `lastdb-app.json`, so their names are fixed
 * (`situations/<Name>`) and nothing is saved to disk.
 */
export type Config = {
  /** Record type key to schema name, for all seven record types. */
  schemaHashes: Record<string, string>;
  schemaFieldAliases: FieldAliasProfiles;
};

/** The field vocabulary of each record type, keyed by each schema name in `hashes`. */
export function canonicalProfilesForHashes(hashes: Record<string, string>): FieldAliasProfiles {
  return Object.assign(
    {},
    ...APP_SCHEMAS.map(({ key, definition }) =>
      profilesFor(definition, [hashes[key] ?? "", `${OWNER_APP_ID}/${definition.name}`]),
    ),
  );
}

export function appConfig(): Config {
  const schemaHashes = Object.fromEntries(
    APP_SCHEMAS.map(({ key, definition }) => [key, `${OWNER_APP_ID}/${definition.name}`]),
  );
  return { schemaHashes, schemaFieldAliases: canonicalProfilesForHashes(schemaHashes) };
}

export function schemaHashFor(type: string, cfg: { schemaHashes: Record<string, string> }): string {
  const hash = cfg.schemaHashes[type];
  if (!hash) throw new Error(`No schema name is known for record type "${type}".`);
  return hash;
}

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
