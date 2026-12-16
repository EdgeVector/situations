# Situations compatibility

Situations 0.8.0 requires App API 6. Its CLI, machine-readable briefs and
area mapping are still evolving. Use a minor increment for incompatible
changes and a patch increment for compatible fixes until a stable review.

Preserve project, slug, level, owner, area and review date when changing
the reader. Keep existing record identities, project filters, command names,
exit behavior and JSON output compatible within each minor series. Check the
upgrade with the supported node before releasing. Older nodes must still
resolve their previous app.

`package.json` supplies the app version for the generated manifest. The
LastDB SDK has an independent version.
