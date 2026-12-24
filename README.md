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

It holds no metrics, blocks nothing, and is not a ticket tracker.

## Use

```bash
situations                                  # the headline
situations brief --repo EdgeVector/lastdb   # headline + detail for that repo's areas
situations brief --area sharing             # headline + detail for one area
                                            # (items for `all` by title only)
situations list                             # every item, including ones past review
situations list --past-review               # only the items past review
situations show <slug>

situations add <slug> --title "..." --level p0|p1|note --owner <name> \
  [--area <name>]... [--detail "..."] [--review-by YYYY-MM-DD]
situations edit <slug> [--title ...] [--level ...] [--area ...] [--detail ...]
situations renew <slug> [--days N | --review-by YYYY-MM-DD]
situations close <slug>                     # deletes the item
situations edit <slug> --detail -           # detail from stdin (add takes it too)

situations areas                            # repo -> areas map
situations areas set EdgeVector/lastdb lastdb sharing
```

`--project <name>` (or `SITUATIONS_PROJECT`) picks the project; the default is
`default`. `--json` gives machine-readable output.

## Items

| Field | Meaning |
|---|---|
| level | `p0`: broken or at risk now. `p1`: a real problem being worked on. `note`: be aware. |
| areas | Area names, or `all` (the default). |
| owner | The person who keeps the item true and closes it. |
| detail | A short paragraph with what to do or avoid and a link. |
| review by | P0/P1 default 7 days, notes 30 days. Past this date an item leaves the headline and is listed as past review until its owner renews or closes it. |

A project exists once it has an item or a repo mapping. `brief`, `list` and
`areas` warn on stderr for any other name, so a typo does not read as all clear.
The exit code stays 0.
`brief --area` warns on stderr when no item or repo mapping uses the area.

## Storage

Two LastDB schemas, declared in `src/schemas.ts` (`lastdb-app.json` is generated
from it with `bun scripts/manifest.ts`):

- `situations/Item`, HashRange: hash = project, range = item slug. A whole
  page is one range read.
- `situations/Project`, Hash: hash = project. The repo -> areas map.

## Development

Work in a worktree from the portal (`./bin/wt start <branch>`). CI runs
`scripts/ci.sh` (syntax, install, typecheck, build, manifest check) and
`product-operations.yml`, which runs the real CLI on a fresh node of a released
LastDB: the newest stable and the newest nightly both run. The stable lane is
advisory until a stable LastDB with app API 6 ships, and the nightly is a
warning. Neither blocks.
There are no tests.
