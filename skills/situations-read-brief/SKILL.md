---
name: situations-read-brief
description: "Read current Situations priorities for a project or repository and distinguish items past their review date."
---

# Read a project brief

Use the requested project. Without `--project`, the CLI uses `SITUATIONS_PROJECT` or `default`. For repository work, use its full owner/name.

```sh
situations brief --project "$project" --repo "$repo" --json
```

For a single area, replace `--repo "$repo"` with `--area "$area"`. The headline shows at most ten current priorities and global notes. Use `area_items` for detail. An `unmapped_repo` means the repository has no area mapping. Consult `situations areas --project "$project" --json` without changing it.

If `over_limit` is positive or a review date matters, use `situations list --project "$project" --json`. Check a specific item with `situations show "$slug" --project "$project" --json`. Report P0s first, then P1s and applicable notes, with their slugs, owners and review dates. Keep past-review items separate from current work.
