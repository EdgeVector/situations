#!/usr/bin/env bun
/**
 * Write lastdb-app.json from src/schemas.ts and package.json.
 *   bun scripts/manifest.ts           write the file
 *   bun scripts/manifest.ts --check   exit 1 when the committed file differs
 */
import { LASTDB_APP_API_VERSION } from "@lastdb/app-sdk";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import pkg from "../package.json" with { type: "json" };
import { OWNER_APP_ID, SCHEMAS } from "../src/schemas.ts";

const root = join(import.meta.dir, "..");
const target = join(root, "lastdb-app.json");
const names = SCHEMAS.map((schema) => `${OWNER_APP_ID}/${schema.name}`);

const manifest = {
  app_id: OWNER_APP_ID,
  version: pkg.version,
  // The one app API version LastDB binds; any other value is refused with version_mismatch.
  app_api_version: LASTDB_APP_API_VERSION,
  skills: {
    "situations-read-brief": {
      path: "skills/situations-read-brief/SKILL.md",
      description: "Read current Situations priorities for a project or repository and distinguish items past their review date.",
    },
    "situations-maintain-item": {
      path: "skills/situations-maintain-item/SKILL.md",
      description: "Add, edit, renew or close a Situations item in the requested project and verify the result.",
    },
  },
  source: "https://github.com/EdgeVector/situations.git",
  audience: "public",
  metadata: {
    display_name: "situations",
    description: pkg.description,
    homepage_url: "https://github.com/EdgeVector/situations",
  },
  run: { runtime: "bun", entrypoint: "src/cli.ts" },
  // How the registry installer prepares, links and checks an installed copy.
  install: {
    prepare: [{ argv: ["bun", "install", "--frozen-lockfile"], timeout_ms: 300000 }],
    links: [
      { source: "bin/registry-situations", command: "situations" },
      { source: "bin/registry-fsituations", command: "fsituations" },
    ],
    probe: [{ argv: ["./bin/registry-situations", "--help"], timeout_ms: 30000 }],
    post_install: [],
    requires: [],
  },
  dependencies: {},
  access: { read: names, write: names, extensions: [] },
  schemas: SCHEMAS,
};

const text = `${JSON.stringify(manifest, null, 2)}\n`;
if (process.argv.includes("--check")) {
  if (readFileSync(target, "utf8") !== text) {
    console.error("lastdb-app.json differs from src/schemas.ts. Run `bun scripts/manifest.ts` and commit the result.");
    process.exit(1);
  }
  console.log("lastdb-app.json matches src/schemas.ts");
} else {
  writeFileSync(target, text);
  console.log(`wrote ${target}`);
}
