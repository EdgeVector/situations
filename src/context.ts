import { newNodeClient, type NodeClient, type Verbose } from "./client.ts";
import { appConfig, type Config } from "./config.ts";

export type Ctx = {
  cfg: Config;
  node: NodeClient;
};

/** The fixed schema names and one client on the launcher's socket. Nothing is read from disk. */
export function loadCtx(opts: { verbose?: Verbose } = {}): Ctx {
  const cfg = appConfig();
  const node = newNodeClient({ schemaFieldAliases: cfg.schemaFieldAliases, verbose: opts.verbose });
  return { cfg, node };
}
