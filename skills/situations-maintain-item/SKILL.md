---
name: situations-maintain-item
description: "Add, edit, renew or close a Situations item in the requested project and verify the result."
---

# Maintain a situation

Use the requested project and slug throughout. Inspect `situations show "$slug" --project "$project" --json` before editing. For a new item, confirm the slug is unused and check the owner and priority. Choose `p0` for an immediate problem, `p1` for a problem being worked on, or `note` for awareness.

```sh
situations add "$slug" --project "$project" --title "$title" --owner "$owner" --level "$level" --area "$area" --json
```

Omitting the area on creation applies the item to all areas. For edits, send only the requested options. Supplying areas replaces the whole area list, so repeat `--area` for each one to keep.

```sh
situations edit "$slug" --project "$project" --detail "$detail" --json
situations show "$slug" --project "$project" --json
```

Use `situations renew "$slug" --project "$project" --review-by "$date" --json` for a new review date in YYYY-MM-DD format. Read the item back after each change. If a revision conflicts, re-read the latest item and reconcile the requested change before retrying.

Closing deletes the item. Only on an explicit close request, use `situations close "$slug" --project "$project" --json` and confirm absence with `situations list --project "$project" --json`.
