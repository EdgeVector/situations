#!/usr/bin/env python3
"""Hosted CI proof: run the actual Situations CLI on a fresh node of a released LastDB.

The workflow picks the release: the newest stable (the gate) or the newest
nightly (a warning).

The node starts on its own CI-owned home with cloud sync off. The harness places
the two schemas from lastdb-app.json, registers the app with its declared
access, and runs `bun src/cli.ts` on the app socket exactly as the launcher
does (LASTDB_SOCKET_PATH + LASTDB_APP). It checks the headline, the area view,
review expiry, the 10-line limit, edits across a flush and reopen, close, and
that an app without a grant is refused. It also prepares (does not publish) the
unsigned registry declarations from the manifest.
"""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time

PROJECT = "ci-project"


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def save(path, value):
    path.write_text(json.dumps(value, sort_keys=True, indent=2) + "\n")


def cloud_off(node, output, phase):
    status = node.call("/api/status")[0]["status"]["cloud_sync"]
    require(status.get("connected") is False and status.get("captures_accepted") is False
            and status.get("databases") == {} and status.get("environment") is None,
            "The CI node did not confirm that cloud sync stays OFF")
    save(output / f"cloud-off-{phase}.json", status)


def release_node(Node, channel, expected_version):
    """The lastdb helper Node for a released daemon, stable or nightly.

    Older Node helpers expect a `bench-<revision>` CI build stamp in /api/version,
    while newer ones accept `version_marker`. A release reports its own version:
    `<core>` for a stable and `<core>-nightly.<date>.g<oid9>` for a nightly.
    Verify the release format, set `version_marker` when present, and tolerate
    only the live-daemon version-marker mismatch before checking version.json.
    """
    class ReleaseNode(Node):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            if channel == "nightly":
                named = "-nightly." in expected_version and expected_version.endswith(f".g{self.revision[:9]}")
            else:
                named = re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", expected_version) is not None
            require(named, f"The daemon is not the {channel} release of the selected revision")
            if hasattr(self, "version_marker"):
                self.version_marker = expected_version

        def start(self):
            try:
                super().start()
            except RuntimeError as error:
                if (("differs from the selected revision" not in str(error)
                     and "Daemon identity mismatch" not in str(error))
                        or self.process is None or self.process.poll() is not None):
                    raise
            version = json.dumps(json.loads((self.output / "version.json").read_text()))
            require(expected_version in version,
                    f"The daemon is not the {channel} release of the selected revision")
    return ReleaseNode


class Cli:
    def __init__(self, args, node, output):
        self.args, self.node, self.output = args, node, output
        self.scratch = node.root / "cli-home"
        self.scratch.mkdir(mode=0o700)
        self.timings = []

    def run(self, phase, arguments, *, app="situations", expect=0, read_json=True):
        env = {key: os.environ[key] for key in ("PATH", "LANG") if key in os.environ}
        env.update(HOME=str(self.scratch), TMPDIR=str(self.scratch),
                   LASTDB_SOCKET_PATH=str(self.node.home / "apps.sock"), LASTDB_APP=app,
                   SITUATIONS_PROJECT=PROJECT)
        started = time.monotonic()
        with (self.output / f"{phase}.stderr").open("w") as err:
            result = subprocess.run(["bun", str(self.args.candidate / "src/cli.ts"), *arguments],
                                    env=env, cwd=self.args.candidate, stdout=subprocess.PIPE,
                                    stderr=err, text=True, timeout=300)
        elapsed = (time.monotonic() - started) * 1000
        self.timings.append((phase, arguments[0] if arguments else "brief", elapsed))
        (self.output / f"{phase}.stdout").write_text(result.stdout)
        require(result.returncode == expect, f"Step {phase} exited {result.returncode}, expected {expect}")
        return json.loads(result.stdout) if read_json and expect == 0 else result.stdout


def slugs(rows):
    return [row["slug"] for row in rows]


def declare(node, manifest):
    for schema in manifest["schemas"]:
        node.call("/api/apps/declare-schema", {"app_id": manifest["app_id"], "schema": schema})
    node.call("/api/apps/register", {"app": "situations", "app_api_version": manifest["app_api_version"],
                                     "access": manifest["access"]})
    require((node.home / "apps.sock").exists(), "The node has no app socket")


def reopen(node, output, phase):
    flushed = node.call("/api/db/flush", method="POST")[0]
    require(flushed.get("durable") is True, "The flush was not durable")
    node.stop()
    node.start()
    cloud_off(node, output, phase)


def operations(args, node, output):
    manifest = json.loads((args.candidate / "lastdb-app.json").read_text())
    names = [schema["owner_app_id"] + "/" + schema["name"] for schema in manifest["schemas"]]
    require(manifest["access"] == {"read": names, "write": names, "extensions": []}, "The manifest access differs")
    declare(node, manifest)
    cli = Cli(args, node, output)

    empty = cli.run("empty", ["brief", "--json"])
    require(empty["headline"] == [] and empty["past_review"] == [] and empty["project"] == PROJECT,
            "A new project page is not empty")

    cli.run("add-p0", ["add", "lastdb-p0", "--title", "Primary refuses writes", "--level", "p0",
                       "--owner", "Tom", "--area", "lastdb", "--detail", "Do not upgrade.\nSee the PR.", "--json"])
    cli.run("add-p1", ["add", "share-p1", "--title", "Stale share permissions", "--level", "p1",
                       "--owner", "Tom", "--area", "sharing", "--json"])
    cli.run("add-note-all", ["add", "everyone-note", "--title", "Fei is an alpha user", "--level", "note",
                             "--owner", "Tom", "--json"])
    cli.run("add-note-web", ["add", "web-note", "--title", "Website copy freeze", "--level", "note",
                             "--owner", "Tom", "--area", "website", "--json"])
    cli.run("add-past", ["add", "old-p1", "--title", "Old problem", "--level", "p1", "--owner", "Tom",
                         "--area", "lastdb", "--review-by", "2020-01-01", "--json"])
    cli.run("add-duplicate", ["add", "lastdb-p0", "--title", "x", "--level", "p0", "--owner", "Tom"], expect=1)
    cli.run("areas-set", ["areas", "set", "EdgeVector/lastdb", "lastdb", "sharing", "--json"])

    view = cli.run("brief-repo", ["brief", "--repo", "EdgeVector/lastdb", "--json"])
    require(slugs(view["headline"]) == ["lastdb-p0", "share-p1", "everyone-note"],
            f"The headline differs: {slugs(view['headline'])}")
    require([row["slug"] for row in view["past_review"]] == ["old-p1"], "The past-review list differs")
    require(view["areas"] == ["lastdb", "sharing"], "The repo areas differ")
    require(slugs(view["area_items"]) == ["lastdb-p0", "share-p1", "everyone-note"],
            f"The area items differ: {slugs(view['area_items'])}")
    web = cli.run("brief-area", ["brief", "--area", "website", "--json"])
    require(slugs(web["area_items"]) == ["everyone-note", "web-note"], "The website area items differ")
    text = cli.run("brief-text", ["brief", "--repo", "EdgeVector/lastdb"], read_json=False)
    require("Primary refuses writes" in text and "== lastdb, sharing ==" in text and "Do not upgrade." in text,
            "The text headline differs")
    unmapped = cli.run("brief-unmapped", ["brief", "--repo", "example/unmapped-repo", "--json"])
    require(unmapped["unmapped_repo"] == "example/unmapped-repo" and unmapped["area_items"] == [],
            "An unmapped repo is not reported")

    cli.run("edit", ["edit", "share-p1", "--title", "Stale share permissions after relaunch", "--json"])
    cli.run("renew", ["renew", "old-p1", "--days", "3", "--json"])
    reopen(node, output, "reopen")
    after = cli.run("brief-reopen", ["brief", "--json"])
    titles = {row["slug"]: row["title"] for row in after["headline"]}
    require(titles.get("share-p1") == "Stale share permissions after relaunch" and "old-p1" in titles
            and after["past_review"] == [], "The edits did not survive the flush and reopen")
    shown = cli.run("show", ["show", "share-p1", "--json"])
    require(shown["areas"] == ["sharing"] and shown["owner"] == "Tom", "show lost unrelated fields")

    cli.run("close", ["close", "lastdb-p0", "--json"])
    cli.run("close-missing", ["close", "lastdb-p0"], expect=1)
    closed = cli.run("brief-closed", ["brief", "--json"])
    require(not any(row["level"] == "p0" for row in closed["headline"]), "The closed P0 is still in the headline")

    for index in range(9):
        cli.run(f"add-bulk-{index}", ["add", f"bulk-{index}", "--title", f"Bulk {index}", "--level", "p1",
                                      "--owner", "Tom", "--area", "lastdb", "--json"])
    full = cli.run("brief-full", ["brief", "--json"])
    require(len(full["headline"]) == 10 and full["over_limit"] == 2, "The 10-line headline limit differs")

    cli.run("ungranted", ["brief"], app="not-situations", expect=1)
    return cli.timings


def prepare_registry(args, node, output):
    environment = {key: os.environ[key] for key in ("PATH", "HOME", "LANG") if key in os.environ}
    api = node.call("/api/version")[0].get("app_api_version")
    for channel in ("next", "stable"):
        declaration = output / f"registry-{channel}.json"
        command = [str(args.daemon.with_name("lastdb")), "--data-dir", str(node.home), "app", "publish",
                   "--manifest", str(args.candidate / "lastdb-app.json"), "--env", "dev",
                   "--channel", channel, "--prepare", str(declaration)]
        with (output / f"registry-{channel}.log").open("w") as stream:
            subprocess.run(command, cwd=args.candidate, env=environment, stdout=stream, stderr=stream,
                           check=True, timeout=180)
        payload = json.loads(declaration.read_text())
        require(payload.get("app_id") == "situations" and payload.get("sha") == args.candidate_revision
                and payload.get("api_version") == api and payload.get("channel") == channel,
                "The prepared registry declaration does not bind this exact app and API")
    # The publish dry run also checks the install plan (prepare, links, probe), which --prepare does not.
    dry = subprocess.run([str(args.daemon.with_name("lastdb")), "--data-dir", str(node.home), "app", "publish",
                          "--manifest", str(args.candidate / "lastdb-app.json"), "--env", "dev",
                          "--channel", "next", "--dry-run", "--json"],
                         cwd=args.candidate, env=environment, stdout=subprocess.PIPE,
                         stderr=subprocess.PIPE, text=True, timeout=180)
    (output / "registry-dry-run.json").write_text(dry.stdout)
    (output / "registry-dry-run.stderr").write_text(dry.stderr)
    require(dry.returncode == 0 and json.loads(dry.stdout or "{}").get("ok") is not False,
            "The registry publish dry run refused the manifest")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("candidate", "daemon", "lastdb-source", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    for name in ("candidate-revision", "daemon-revision", "daemon-version"):
        parser.add_argument("--" + name, required=True)
    parser.add_argument("--daemon-channel", choices=("stable", "nightly"), required=True)
    args = parser.parse_args()
    require(os.environ.get("GITHUB_ACTIONS") == "true", "Hosted CI only")
    require(re.fullmatch(r"[a-f0-9]{40}", args.candidate_revision) and re.fullmatch(r"[a-f0-9]{40}", args.daemon_revision),
            "Exact source revisions are required")
    runner = Path(os.environ["RUNNER_TEMP"]).resolve()
    require(not args.output.exists() and args.output.parent.resolve().is_relative_to(runner), "A fresh runner output path is required")
    args.output.mkdir(mode=0o700)
    sys.path.insert(0, str(args.lastdb_source / "scripts/benchmarks"))
    from node import Node

    node = release_node(Node, args.daemon_channel, args.daemon_version)(
        args.daemon, args.daemon_revision, args.output, temporary_directory=runner,
        environment={"LASTDB_SELF_METRICS_TO_DB": "false", "LASTDB_BYTE_BACKUP_V2_ENABLED": "false",
                     "LASTDB_TTL_SWEEP": "0"})
    node.socket = node.home / "owner.sock"
    try:
        node.start()
        cloud_off(node, args.output, "start")
        timings = operations(args, node, args.output)
        prepare_registry(args, node, args.output)
    finally:
        node.close()
    require(not node.root.exists(), "The CI node did not remove its owned home")

    by_command = {}
    for _, command, ms in timings:
        by_command.setdefault(command, []).append(ms)
    lines = ["## Situations product operations", "",
             f"App `{args.candidate_revision}` on LastDB {args.daemon_channel} `{args.daemon_version}` (`{args.daemon_revision}`), fresh home, cloud sync off.",
             "The actual CLI ran on the app socket with only its declared access. Passed: empty page, add, duplicate refusal,",
             "repo areas, headline, area detail, past review, edit and renew across a flush and reopen, close,",
             "the 10-line limit, an ungranted app refused, and unsigned next/stable registry preparation.", "",
             "| Command | Runs | Median ms (includes bun start) |", "|---|---:|---:|"]
    for command, values in sorted(by_command.items()):
        values.sort()
        lines.append(f"| {command} | {len(values)} | {values[len(values) // 2]:.0f} |")
    with Path(os.environ["GITHUB_STEP_SUMMARY"]).open("a") as stream:
        stream.write("\n".join(lines) + "\n")
    save(args.output / "result.json", {"complete": True, "timings_ms": timings})


if __name__ == "__main__":
    main()
