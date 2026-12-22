# situations

**One short page per project of what is happening right now (current P0s, P1s and notes), for people and agents.**

A [LastDB](https://lastdb.com) app. LastDB lets you build collaborative apps without running infrastructure.

[All apps](https://lastdb.com/apps) · [Install LastDB](https://lastdb.com/docs/install) · [Build an app](https://lastdb.com/developer)

One short page per project that says what is going on right now, for the
people and the AI agents working on it.

- **Headline.** Every agent reads it at the start of every session: one line for
  each current P0 and P1, plus notes that apply to all areas. At most 10 lines.
- **Areas.** An agent working in a repo also reads the full detail of the items
  in that repo's areas, and nothing else.

It holds no metrics, blocks nothing, and is not a ticket tracker. Design:
https://claude.ai/artifact/VHTpVQLEL2QX1R3zaqYhxX (Brain
`design-situations-v2-commitments-protected-environments`).

## Agent skills

The signed app archive includes both skills. Inspect the installed version with
`lastdb app skills list situations --json` and read the instructions for a task.

```sh
lastdb app skills show situations situations-read-brief
lastdb app skills show situations situations-maintain-item
```

## Use

```bash
situations                                  # the headline
situations brief --repo EdgeVector/lastdb   # headline + detail for that repo's areas
situations brief --area sharing             # headline + detail for one area
situations list                             # every item, including ones past review
situations show <slug>

situations add <slug> --title "..." --level p0|p1|note --owner <name> \
  [--area <name>]... [--detail "..."] [--review-by YYYY-MM-DD]
situations edit <slug> [--title ...] [--level ...] [--area ...] [--detail ...]
situations renew <slug> [--days N | --review-by YYYY-MM-DD]
situations close <slug>                     # deletes the item

situations areas                            # repo -> areas map
situations areas set EdgeVector/lastdb lastdb sharing
```

`--project <name>` (or `SITUATIONS_PROJECT`) picks the project; the default is
`default`. `--json` gives machine-readable output.

Edits and renewals keep fields outside the requested change. If a record changes
after the CLI reads it, the write fails with a conflict. Read the item or area
map again before retrying. An edit cannot recreate a deleted item.

## Items

| Field | Meaning |
|---|---|
| level | `p0`: broken or at risk now. `p1`: a real problem being worked on. `note`: be aware. |
| areas | Area names, or `all` (the default). |
| owner | The person who keeps the item true and closes it. |
| detail | A short paragraph with what to do or avoid and a link. |
| review by | P0/P1 default 7 days, notes 30 days. Past this date an item leaves the headline and is listed as past review until its owner renews or closes it. |

## Storage

Two LastDB schemas, declared in `src/schemas.ts` (`lastdb-app.json` is generated
from it with `bun scripts/manifest.ts`):

- `situations/Item`, HashRange: hash = project, range = item slug. A whole
  page is one range read.
- `situations/Project`, Hash: hash = project. The repo -> areas map.

## Development

From this checkout, use the isolated LastDB Dev owner and app socket.

```sh
bun install --frozen-lockfile
lastdb dev up
lastdb dev install owner .
lastdb dev exec --as-app situations owner -- bun src/cli.ts brief --json
lastdb app publish --dry-run --json
```

The dry run checks the archive and declared skills without publishing.
CI runs `scripts/ci.sh` for syntax, install, type checking, build and manifest
checks. Product operations run the real CLI on a fresh node. Nightly gates
merges. The stable lane is advisory and waits for a compatible release.

## Contributing

Open issues and pull requests in this repository. LastDB's
[contributing guide](https://github.com/EdgeVector/lastdb/blob/main/CONTRIBUTING.md)
and [code of conduct](https://github.com/EdgeVector/lastdb/blob/main/CODE_OF_CONDUCT.md)
apply here too. Ask questions in
[LastDB Discussions](https://github.com/EdgeVector/lastdb/discussions).
