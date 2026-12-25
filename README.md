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
situations add <slug> --title "..." --level p0|p1|note --owner <name> \
  [--area <name>]... [--detail "..."] [--review-by YYYY-MM-DD]
situations close <slug>                     # deletes the item
```

`situations --help` lists the other commands. `--project <name>` (or
`SITUATIONS_PROJECT`) picks the project; the default is `default`.

## Development

CI runs `scripts/ci.sh`. There are no tests.
