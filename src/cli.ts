#!/usr/bin/env bun
/**
 * situations: one short page per project that says what is going on right now.
 *
 * A headline (every P0 and P1, plus notes tagged `all`) that every agent reads
 * at session start, and areas that an agent reads only when it works in a repo
 * mapped to that area. Items expire from the headline on their review date.
 */
import { parseArgs } from "node:util";

import pkg from "../package.json" with { type: "json" };
import { FsituationsError, newNodeClient, type NodeClient } from "./client.ts";
import { RecordConflict } from "./native-records.ts";
import {
  LEVELS,
  createItem,
  deleteItem,
  readPageOf,
  replaceItem,
  writeRepoAreas,
  type Item,
  type Level,
  type Page,
} from "./store.ts";

const HEADLINE_LIMIT = 10;
const PAST_REVIEW_LIMIT = 6;
const PAST_REVIEW_TITLE = 60;
const DEFAULT_REVIEW_DAYS: Record<Level, number> = { p0: 7, p1: 7, note: 30 };
const SLUG = /^[a-z0-9][a-z0-9-]{0,79}$/;
const AREA = /^[a-z0-9][a-z0-9-]{0,39}$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TITLE = 200;
const MAX_DETAIL = 4000;
const MAX_OWNER = 100;

const USAGE = `situations ${pkg.version}: what agents should know right now

Usage:
  situations [brief] [--repo <owner/name>] [--area <name>]...
      The headline: every P0 and P1, plus notes for area "all".
      With --repo or --area, also the full detail of the items in those areas
      (items for "all" by title).
  situations list [--past-review]      every item, or only the ones past review
  situations show <slug>
  situations add <slug> --title <t> --level p0|p1|note --owner <name>
                 [--area <name>]... [--detail <text|->] [--review-by YYYY-MM-DD]
  situations edit <slug> [--title] [--level] [--owner] [--area]... [--detail] [--review-by]
  situations renew <slug> [--review-by YYYY-MM-DD | --days <n>]
  situations close <slug>
  situations areas                     the repo -> areas map
  situations areas set <owner/name> [<area>...]   set a repo's areas (none = remove)

Options:
  --project <name>   the project (default: $SITUATIONS_PROJECT, else "default")
  --json             machine-readable output
  -h, --help

--detail - reads the detail from stdin, on add and edit.
An item with no --area applies to "all". Review dates default to 7 days for
P0 and P1, 30 days for notes. Closing an item deletes it.
`;

type Opts = {
  project?: string;
  json?: boolean;
  "past-review"?: boolean;
  repo?: string;
  area?: string[];
  title?: string;
  level?: string;
  owner?: string;
  detail?: string;
  "review-by"?: string;
  days?: string;
  help?: boolean;
  verbose?: boolean;
};

function fail(code: string, message: string, hint?: string): never {
  throw new FsituationsError({ code, message, hint });
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function checkDate(value: string): string {
  if (!DATE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    fail("bad_date", `"${value}" is not a YYYY-MM-DD date.`);
  }
  return value;
}

function checkSlug(value: string | undefined): string {
  if (!value || !SLUG.test(value)) fail("bad_slug", "A slug is 1-80 lowercase letters, digits or dashes, starting with a letter or digit.");
  return value;
}

function checkAreas(values: string[] | undefined): string[] {
  const areas = [...new Set((values ?? []).flatMap((v) => v.split(",")).map((v) => v.trim()).filter(Boolean))];
  for (const area of areas) {
    if (area !== "all" && !AREA.test(area)) fail("bad_area", `"${area}" is not an area name (lowercase letters, digits, dashes).`);
  }
  return areas.length ? areas.sort() : ["all"];
}

function checkLevel(value: string | undefined): Level {
  const level = (value ?? "").toLowerCase();
  if (!(LEVELS as readonly string[]).includes(level)) fail("bad_level", "--level is p0, p1 or note.");
  return level as Level;
}

function checkText(name: string, value: string | undefined, max: number, required: boolean): string {
  const v = (value ?? "").trim();
  if (required && !v) fail("missing", `--${name} is required.`);
  if (v.length > max) fail("too_long", `--${name} is longer than ${max} characters.`);
  return v;
}

function project(opts: Opts): string {
  const name = opts.project ?? process.env.SITUATIONS_PROJECT ?? "default";
  if (!name || name.length > 100 || /[\u0000-\u001f]/.test(name)) fail("bad_project", "The project name is 1-100 printable characters.");
  return name;
}

const RANK: Record<Level, number> = { p0: 0, p1: 1, note: 2 };
const byRank = (a: Item, b: Item) => RANK[a.level] - RANK[b.level] || a.slug.localeCompare(b.slug);
const isCurrent = (item: Item, day: string) => item.review_by >= day;
const LABEL: Record<Level, string> = { p0: "P0", p1: "P1", note: "Note" };

function headlineLine(item: Item): string {
  return `${LABEL[item.level].padEnd(5)} ${item.title}  [${item.areas.join(", ")}] ${item.owner}  (${item.slug})`;
}

function pastReviewEntry(item: { level: Level; title: string; slug: string; owner: string }): string {
  const title = item.title.length > PAST_REVIEW_TITLE ? `${item.title.slice(0, PAST_REVIEW_TITLE - 3).trimEnd()}...` : item.title;
  return `${LABEL[item.level]} ${title} (${item.slug}, ${item.owner})`;
}

function itemBlock(item: Item, day: string): string {
  const past = isCurrent(item, day) ? "" : "  PAST REVIEW";
  const lines = [`${item.slug} · ${LABEL[item.level]} · ${item.owner} · areas ${item.areas.join(", ")} · review by ${item.review_by}${past}`,
    `  ${item.title}`];
  if (item.detail) lines.push(...item.detail.split("\n").map((line) => `  ${line}`));
  return lines.join("\n");
}

function brief(page: Page, opts: Opts, day: string) {
  const current = page.items.filter((item) => isCurrent(item, day)).sort(byRank);
  const pastReview = page.items.filter((item) => !isCurrent(item, day)).sort(byRank);
  const headline = current.filter((item) => item.level !== "note" || item.areas.includes("all"));
  const shown = headline.slice(0, HEADLINE_LIMIT);

  // Areas asked for: each --area, plus the areas mapped to --repo.
  const areas = new Set<string>(opts.area?.length ? checkAreas(opts.area) : []);
  let unmappedRepo = false;
  if (opts.repo) {
    if (!REPO.test(opts.repo)) fail("bad_repo", "--repo is owner/name.");
    const mapped = page.repoAreas[opts.repo];
    if (mapped) for (const area of mapped) areas.add(area);
    else unmappedRepo = true;
  }
  // Full detail for every current item in those areas, and for items that apply to all areas.
  const areaItems = areas.size
    ? current.filter((item) => areas.has("all") || item.areas.includes("all") || item.areas.some((area) => areas.has(area)))
    : [];

  return {
    project: page.project,
    date: day,
    headline: shown,
    over_limit: Math.max(0, headline.length - HEADLINE_LIMIT),
    past_review: pastReview.map((item) => ({ slug: item.slug, level: item.level, title: item.title, owner: item.owner, review_by: item.review_by })),
    areas: [...areas].sort(),
    unmapped_repo: unmappedRepo ? opts.repo : null,
    area_items: areaItems,
  };
}

function printBrief(view: ReturnType<typeof brief>, day: string) {
  const out: string[] = [`${view.project} · situation on ${view.date}`];
  const p0 = view.headline.filter((item) => item.level === "p0");
  if (!p0.length) out.push(`${"P0".padEnd(5)} none`);
  for (const item of view.headline) out.push(headlineLine(item));
  if (view.over_limit) {
    out.push(`+${view.over_limit} more over the ${HEADLINE_LIMIT}-line limit. Close or merge items: \`situations list\`.`);
  }
  if (view.past_review.length) {
    const entries = view.past_review.slice(0, PAST_REVIEW_LIMIT).map(pastReviewEntry);
    const rest = view.past_review.length - entries.length;
    if (rest) entries.push(`+${rest} more: \`situations list --past-review\``);
    out.push(`${view.past_review.length} item(s) past review; owners should renew or close them: ${entries.join("; ")}`);
  }
  if (view.unmapped_repo) out.push(`No areas are set for ${view.unmapped_repo}. Set them with \`situations areas set ${view.unmapped_repo} <area>...\`.`);
  if (view.areas.length) {
    out.push("", `== ${view.areas.join(", ")} ==`);
    // Items that match only through "all" are already in the headline: list them by title.
    const asked = (item: Item) => view.areas.includes("all") || item.areas.some((area) => view.areas.includes(area));
    const full = view.area_items.filter(asked);
    const byTitle = view.area_items.filter((item) => !asked(item));
    if (!full.length) out.push("nothing current in these areas");
    for (const item of full) out.push(itemBlock(item, day));
    if (byTitle.length) {
      out.push("For all areas (detail: `situations show <slug>`):");
      for (const item of byTitle) out.push(`  ${LABEL[item.level]} ${item.title}  (${item.slug})`);
    }
  }
  console.log(out.join("\n"));
}

async function withConflictMessage<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof RecordConflict) fail("conflict", "Someone changed this item at the same time. Read it again and retry.");
    throw error;
  }
}

function requireItem(page: Page, slug: string) {
  const row = page.rows.get(slug);
  const item = page.items.find((candidate) => candidate.slug === slug);
  if (!row || !item) fail("not_found", `No item "${slug}" in project "${page.project}".`);
  return { row, item };
}

function emit(opts: Opts, value: unknown, textOut: () => void) {
  if (opts.json) console.log(JSON.stringify(value, null, 2));
  else textOut();
}

async function run(argv: string[]): Promise<number> {
  const parsed = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      project: { type: "string" },
      json: { type: "boolean" },
      "past-review": { type: "boolean" },
      repo: { type: "string" },
      area: { type: "string", multiple: true },
      title: { type: "string" },
      level: { type: "string" },
      owner: { type: "string" },
      detail: { type: "string" },
      "review-by": { type: "string" },
      days: { type: "string" },
      help: { type: "boolean", short: "h" },
      verbose: { type: "boolean", short: "v" },
    },
  });
  const opts = parsed.values as Opts;
  const [command = "brief", ...rest] = parsed.positionals;
  if (opts.help || command === "help") {
    console.log(USAGE);
    return 0;
  }
  if (command === "version" || command === "--version") {
    console.log(pkg.version);
    return 0;
  }

  const known = ["brief", "list", "show", "add", "edit", "renew", "close", "areas"];
  if (!known.includes(command)) fail("usage", `Unknown command "${command}".`, "Run `situations --help`.");

  if (opts.detail === "-" && (command === "add" || command === "edit")) opts.detail = await Bun.stdin.text();

  const node: NodeClient = newNodeClient({ verbose: opts.verbose ? (msg) => console.error(msg) : undefined });
  const name = project(opts);
  const day = today();
  const now = new Date().toISOString();
  const page = await readPageOf(node, name);

  // A project exists once it has an item or a settings record. Say so on stderr for any other name, so a
  // mistyped name does not read as all clear. The page still prints and the exit stays 0: closing the last
  // item of a project deletes it, and a hook that reads the brief must not start failing then.
  const reads = command === "brief" || command === "list" || (command === "areas" && rest[0] !== "set");
  if (reads && !page.items.length && !page.projectRow) {
    console.error(`situations: warning: project "${name}" has no items and no settings. Check --project.`);
  }

  switch (command) {
    case "brief": {
      const view = brief(page, opts, day);
      if (opts.area?.length) {
        const inUse = new Set(["all", ...page.items.flatMap((item) => item.areas), ...Object.values(page.repoAreas).flat()]);
        for (const area of checkAreas(opts.area)) {
          if (!inUse.has(area)) console.error(`situations: warning: no item or repo mapping uses area "${area}".`);
        }
      }
      emit(opts, view, () => printBrief(view, day));
      return 0;
    }
    case "list": {
      const pastOnly = opts["past-review"];
      const items = page.items.filter((item) => !pastOnly || !isCurrent(item, day)).sort(byRank);
      emit(opts, items, () => {
        if (!items.length) console.log(`No items${pastOnly ? " past review" : ""} in project "${name}".`);
        for (const item of items) console.log(itemBlock(item, day));
      });
      return 0;
    }
    case "show": {
      const { item } = requireItem(page, checkSlug(rest[0]));
      emit(opts, item, () => console.log(itemBlock(item, day)));
      return 0;
    }
    case "add": {
      const slug = checkSlug(rest[0]);
      const level = checkLevel(opts.level);
      const item: Item = {
        project: name,
        slug,
        title: checkText("title", opts.title, MAX_TITLE, true),
        level,
        areas: checkAreas(opts.area),
        owner: checkText("owner", opts.owner, MAX_OWNER, true),
        detail: checkText("detail", opts.detail, MAX_DETAIL, false),
        review_by: opts["review-by"] ? checkDate(opts["review-by"]) : addDays(day, DEFAULT_REVIEW_DAYS[level]),
        created_at: now,
        updated_at: now,
      };
      await withConflictMessage(() => createItem(node, item, page.rows.get(slug) ?? null));
      emit(opts, item, () => console.log(`added ${slug} (${LABEL[level]}, review by ${item.review_by})`));
      return 0;
    }
    case "edit": {
      const { row, item } = requireItem(page, checkSlug(rest[0]));
      const next: Item = {
        ...item,
        title: opts.title !== undefined ? checkText("title", opts.title, MAX_TITLE, true) : item.title,
        level: opts.level !== undefined ? checkLevel(opts.level) : item.level,
        owner: opts.owner !== undefined ? checkText("owner", opts.owner, MAX_OWNER, true) : item.owner,
        detail: opts.detail !== undefined ? checkText("detail", opts.detail, MAX_DETAIL, false) : item.detail,
        areas: opts.area !== undefined ? checkAreas(opts.area) : item.areas,
        review_by: opts["review-by"] !== undefined ? checkDate(opts["review-by"]) : item.review_by,
        updated_at: now,
      };
      await withConflictMessage(() => replaceItem(node, next, row));
      emit(opts, next, () => console.log(`updated ${next.slug}`));
      return 0;
    }
    case "renew": {
      const { row, item } = requireItem(page, checkSlug(rest[0]));
      let reviewBy: string;
      if (opts["review-by"]) reviewBy = checkDate(opts["review-by"]);
      else {
        const days = opts.days !== undefined ? Number(opts.days) : DEFAULT_REVIEW_DAYS[item.level];
        if (!Number.isInteger(days) || days < 1 || days > 365) fail("bad_days", "--days is a whole number from 1 to 365.");
        reviewBy = addDays(day, days);
      }
      const next = { ...item, review_by: reviewBy, updated_at: now };
      await withConflictMessage(() => replaceItem(node, next, row));
      emit(opts, next, () => console.log(`renewed ${next.slug}: review by ${reviewBy}`));
      return 0;
    }
    case "close": {
      const slug = checkSlug(rest[0]);
      const { row } = requireItem(page, slug);
      await withConflictMessage(() => deleteItem(node, name, slug, row));
      emit(opts, { closed: slug }, () => console.log(`closed ${slug}`));
      return 0;
    }
    case "areas": {
      if (rest[0] === "set") {
        const repo = rest[1];
        if (!repo || !REPO.test(repo)) fail("bad_repo", "Usage: situations areas set <owner/name> [<area>...]");
        const map = { ...page.repoAreas };
        const areas = rest.slice(2).length ? checkAreas(rest.slice(2)).filter((a) => a !== "all") : [];
        if (areas.length) map[repo] = areas;
        else delete map[repo];
        await withConflictMessage(() => writeRepoAreas(node, name, map, page.projectRow, now));
        emit(opts, map, () => console.log(areas.length ? `${repo} -> ${areas.join(", ")}` : `${repo} has no areas`));
        return 0;
      }
      if (rest.length) fail("usage", "Usage: situations areas [set <owner/name> [<area>...]]");
      emit(opts, page.repoAreas, () => {
        const entries = Object.entries(page.repoAreas);
        if (!entries.length) console.log(`No repos have areas in project "${name}".`);
        for (const [repo, areas] of entries) console.log(`${repo} -> ${areas.join(", ")}`);
      });
      return 0;
    }
  }
  return 2;
}

run(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error: unknown) => {
    if (error instanceof FsituationsError) {
      console.error(`situations: ${error.message}`);
      if (error.hint) console.error(`hint: ${error.hint}`);
      process.exit(error.code === "usage" ? 2 : 1);
    }
    if (error instanceof Error && (error as { code?: string }).code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") {
      console.error(`situations: ${error.message}`);
      process.exit(2);
    }
    console.error(`situations: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  },
);
