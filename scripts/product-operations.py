#!/usr/bin/env python3
"""Hosted CI proof: run the actual Situations CLI on a fresh node of a released LastDB.

The workflow picks the release: the newest stable (the gate) or the newest
nightly (a warning).

`lastdb dev up` starts the node on a fresh session home with no LastDB Cloud
connection. `lastdb dev install` places the two schemas from lastdb-app.json and
registers the app with its declared access, as the installer does, and
`lastdb dev exec --as-app situations` runs `bun src/cli.ts` on the app socket
exactly as the launcher does. It checks the headline, the area view, review
expiry, the 10-line limit, edits across a flushed stop and reopen, close, and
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


class DevNode:
    """The CI node: one `lastdb dev` session of the candidate checkout, with one node, `owner`.

    Every `lastdb dev` command runs in the candidate checkout, which names the session.
    Only PATH, LANG and HOME come from the runner. No token reaches the node or the app.
    """

    def __init__(self, args, output):
        self.lastdb, self.cwd, self.output = str(args.lastdb), args.candidate, output
        self.env = {key: os.environ[key] for key in ("PATH", "LANG", "HOME") if key in os.environ}
        # Released clients keep CI even when a nested status command clears LASTDB_*.
        self.env.update(CI="true", LASTDB_TELEMETRY="off")

    def dev(self, *arguments, json_out=False, timeout=300):
        result = subprocess.run([self.lastdb, "dev", *arguments], cwd=self.cwd, env=self.env,
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, text=True,
                                timeout=timeout, check=True)
        return json.loads(result.stdout) if json_out else result.stdout

    def report(self):
        """The owner row of `lastdb dev status`: home, owner and app sockets, build, readiness."""
        rows = self.dev("status", "--json", json_out=True)["nodes"]
        require([row["name"] for row in rows] == ["owner"], "The dev session has another node set")
        return rows[0]

    def exec(self, *command, app=None, timeout=300, **options):
        selector = ["--as-app", app] if app else []
        return subprocess.run([self.lastdb, "dev", "exec", *selector, "owner", "--", *command],
                              cwd=self.cwd, env=self.env, stdin=subprocess.DEVNULL,
                              timeout=timeout, **options)


def cloud_off(node, output, phase):
    """The session node has no LastDB Cloud connection: `cloud_sync` of `lastdb status --json`.

    A `lastdb dev` session gives its node a loopback relay of its own, so the node captures
    writes for that local relay (`captures_accepted` is true). Nothing leaves the runner.
    """
    report = json.loads(node.exec("lastdb", "status", "--json", stdout=subprocess.PIPE,
                                  text=True, check=True).stdout)
    telemetry = node.exec("lastdb", "telemetry", "status", "--json", stdout=subprocess.PIPE, text=True, check=True)
    usage = json.loads(telemetry.stdout)["usage"]
    require(usage["enabled"] is False and usage["install_id"] is None,
            "The disposable session must have usage disabled and no install id")
    status = report["cloud_sync"]
    save(output / f"cloud-off-{phase}.json", status)
    require(status.get("connected") is False and status.get("environment") is None
            and status.get("payment_hold") is False and status.get("last_error") is None,
            "The CI node did not confirm that it has no LastDB Cloud connection")


def node_version(node, output, channel, expected_version, revision):
    """The node's version reply through the SDK, and proof that it is the selected release.

    A release reports its own version: `<core>` for a stable and
    `<core>-nightly.<date>.g<oid9>` for a nightly.
    """
    if channel == "nightly":
        named = "-nightly." in expected_version and expected_version.endswith(f".g{revision[:9]}")
    else:
        named = re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", expected_version) is not None
    require(named, f"The daemon is not the {channel} release of the selected revision")
    # GET /app/v6/version through the SDK's checkVersion: a node on another app API version is refused here.
    reply = json.loads(node.exec("bun", "scripts/node-version.ts",
                                 stdout=subprocess.PIPE, text=True, check=True).stdout)
    save(output / "version.json", reply)
    require(expected_version in json.dumps(reply) and node.report()["build"] == reply["build"],
            f"The daemon is not the {channel} release of the selected revision")
    return reply


class Cli:
    def __init__(self, args, node, output, scratch):
        self.args, self.node, self.output = args, node, output
        self.scratch = scratch
        self.scratch.mkdir(mode=0o700)
        self.timings = []

    def run(self, phase, arguments, *, app="situations", expect=0, read_json=True):
        command = ["env", f"HOME={self.scratch}", f"SITUATIONS_PROJECT={PROJECT}"]
        # The launcher's environment: the app socket and the app's own folder. The node takes the app
        # from the socket the launcher binds, not from LASTDB_APP, so the refusal of an app without a
        # grant is asked of the launcher: an app id that is not installed gets no socket.
        selector = app
        command += ["bun", str(self.args.candidate / "src/cli.ts"), *arguments]
        started = time.monotonic()
        with (self.output / f"{phase}.stderr").open("w") as err:
            result = self.node.exec(*command, app=selector, stdout=subprocess.PIPE, stderr=err, text=True)
        elapsed = (time.monotonic() - started) * 1000
        self.timings.append((phase, arguments[0] if arguments else "brief", elapsed))
        (self.output / f"{phase}.stdout").write_text(result.stdout)
        require(result.returncode == expect, f"Step {phase} exited {result.returncode}, expected {expect}")
        return json.loads(result.stdout) if read_json and expect == 0 else result.stdout


def slugs(rows):
    return [row["slug"] for row in rows]


def reopen(node, output, phase, read_shutdown_receipt):
    """Stop the node, require its own shutdown receipt of a successful flush, and start it again."""
    home = Path(node.report()["home"])
    before = read_shutdown_receipt(home)
    node.dev("stop", "owner")
    after = read_shutdown_receipt(home)
    save(output / f"shutdown-{phase}.json", {"before": before, "after": after})
    require(isinstance(after, dict) and after.get("flush_ok") is True and after != before,
            "The stop did not leave a new successful flush receipt")
    node.dev("start", "owner")
    require(node.report()["ready"] is True, "The node is not ready after the reopen")
    cloud_off(node, output, phase)


def operations(args, node, output, scratch, read_shutdown_receipt):
    manifest = json.loads((args.candidate / "lastdb-app.json").read_text())
    names = [manifest["app_id"] + "/" + schema["name"] for schema in manifest["schemas"]]
    require(manifest["access"] == {"read": names, "write": names, "extensions": []}, "The manifest access differs")
    cli = Cli(args, node, output, scratch)

    empty = cli.run("empty", ["brief", "--json"])
    require(empty["headline"] == [] and empty["past_review"] == [] and empty["project"] == PROJECT,
            "A new project page is not empty")

    cli.run("add-p0", ["add", "lastdb-p0", "--title", "Primary refuses writes", "--level", "p0",
                       "--owner", "ci-owner", "--area", "lastdb", "--detail", "Do not upgrade.\nSee the PR.", "--json"])
    cli.run("add-p1", ["add", "share-p1", "--title", "Stale share permissions", "--level", "p1",
                       "--owner", "ci-owner", "--area", "sharing", "--json"])
    cli.run("add-note-all", ["add", "everyone-note", "--title", "A new contributor joined", "--level", "note",
                             "--owner", "ci-owner", "--json"])
    cli.run("add-note-web", ["add", "web-note", "--title", "Website copy freeze", "--level", "note",
                             "--owner", "ci-owner", "--area", "website", "--json"])
    cli.run("add-past", ["add", "old-p1", "--title", "Old problem", "--level", "p1", "--owner", "ci-owner",
                         "--area", "lastdb", "--review-by", "2020-01-01", "--json"])
    cli.run("add-duplicate", ["add", "lastdb-p0", "--title", "x", "--level", "p0", "--owner", "ci-owner"], expect=1)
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
    reopen(node, output, "reopen", read_shutdown_receipt)
    after = cli.run("brief-reopen", ["brief", "--json"])
    titles = {row["slug"]: row["title"] for row in after["headline"]}
    require(titles.get("share-p1") == "Stale share permissions after relaunch" and "old-p1" in titles
            and after["past_review"] == [], "The edits did not survive the flush and reopen")
    shown = cli.run("show", ["show", "share-p1", "--json"])
    require(shown["areas"] == ["sharing"] and shown["owner"] == "ci-owner", "show lost unrelated fields")

    cli.run("close", ["close", "lastdb-p0", "--json"])
    cli.run("close-missing", ["close", "lastdb-p0"], expect=1)
    closed = cli.run("brief-closed", ["brief", "--json"])
    require(not any(row["level"] == "p0" for row in closed["headline"]), "The closed P0 is still in the headline")

    for index in range(9):
        cli.run(f"add-bulk-{index}", ["add", f"bulk-{index}", "--title", f"Bulk {index}", "--level", "p1",
                                      "--owner", "ci-owner", "--area", "lastdb", "--json"])
    full = cli.run("brief-full", ["brief", "--json"])
    require(len(full["headline"]) == 10 and full["over_limit"] == 2, "The 10-line headline limit differs")

    cli.run("ungranted", ["brief"], app="not-situations", expect=1)
    return cli.timings


def prepare_registry(args, node, output, version):
    api = version.get("app_api_version")
    for channel in ("next", "stable"):
        declaration = output / f"registry-{channel}.json"
        command = ["lastdb", "app", "publish",
                   "--manifest", str(args.candidate / "lastdb-app.json"), "--env", "dev",
                   "--channel", channel, "--prepare", str(declaration)]
        log_path = output / f"registry-{channel}.log"
        with log_path.open("w") as stream:
            result = node.exec(*command, stdout=stream, stderr=stream, check=False, timeout=180)
        if result.returncode != 0:
            print(log_path.read_text(encoding="utf-8", errors="replace"), file=sys.stderr)
            raise subprocess.CalledProcessError(result.returncode, command)
        payload = json.loads(declaration.read_text())
        require(payload.get("app_id") == "situations" and payload.get("sha") == args.candidate_revision
                and payload.get("api_version") == api and payload.get("channel") == channel,
                "The prepared registry declaration does not bind this exact app and API")
    # The publish dry run also checks the install plan (prepare, links, probe), which --prepare does not.
    dry = node.exec("lastdb", "app", "publish",
                    "--manifest", str(args.candidate / "lastdb-app.json"), "--env", "dev",
                    "--channel", "next", "--dry-run", "--json",
                    stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=180)
    (output / "registry-dry-run.json").write_text(dry.stdout)
    (output / "registry-dry-run.stderr").write_text(dry.stderr)
    require(dry.returncode == 0 and json.loads(dry.stdout or "{}").get("ok") is not False,
            "The registry publish dry run refused the manifest")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("candidate", "lastdb", "lastdb-source", "output"):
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
    # The shutdown receipt reader of the release's own source, so the reader and daemon match.
    sys.path.insert(0, str(args.lastdb_source / "scripts"))
    from harness import read_shutdown_receipt

    node = DevNode(args, args.output)
    node.dev("down", "--delete")
    try:
        session = node.dev("up", "--json", json_out=True)
        save(args.output / "session.json", session)
        require(session["action"] == "created", "The dev session is not fresh")
        cloud_off(node, args.output, "start")
        # The installer's steps for a checkout: place the schemas, register the declared access.
        node.dev("install", "owner", str(args.candidate))
        version = node_version(node, args.output, args.daemon_channel, args.daemon_version, args.daemon_revision)
        timings = operations(args, node, args.output, runner / "situations-cli-home", read_shutdown_receipt)
        prepare_registry(args, node, args.output, version)
    finally:
        node.dev("down", "--delete")
    require(not Path(session["directory"]).exists(), "The CI node did not remove its session")

    by_command = {}
    for _, command, ms in timings:
        by_command.setdefault(command, []).append(ms)
    lines = ["## Situations product operations", "",
             f"App `{args.candidate_revision}` on LastDB {args.daemon_channel} `{args.daemon_version}` (`{args.daemon_revision}`), fresh `lastdb dev` session, no LastDB Cloud connection.",
             "The actual CLI ran on the app socket with only its declared access. Passed: empty page, add, duplicate refusal,",
             "repo areas, headline, area detail, past review, edit and renew across a flushed stop and reopen, close,",
             "the 10-line limit, an ungranted app refused, and unsigned next/stable registry preparation.", "",
             "| Command | Runs | Median ms (includes `lastdb dev exec` and bun start) |", "|---|---:|---:|"]
    for command, values in sorted(by_command.items()):
        values.sort()
        lines.append(f"| {command} | {len(values)} | {values[len(values) // 2]:.0f} |")
    with Path(os.environ["GITHUB_STEP_SUMMARY"]).open("a") as stream:
        stream.write("\n".join(lines) + "\n")
    save(args.output / "result.json", {"complete": True, "timings_ms": timings})


if __name__ == "__main__":
    main()
