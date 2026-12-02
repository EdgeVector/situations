#!/usr/bin/env python3
"""Hosted CI comparison of actual exported app functions. Each app version starts on its own fresh home."""
import argparse
import json
import math
import os
from pathlib import Path
import re
import statistics
import subprocess
import sys

OPERATIONS = ("point_read", "update", "notice_read", "active_list", "publication")
# LastDB refuses a record above its record cap.
RECORD_CAP_BYTES = 64 * 1024
# API 51 removed the app-sent named alternate keys: a schema marks a field instead.
NATIVE_API = 51


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def save(path, value):
    path.write_text(json.dumps(value, sort_keys=True, indent=2) + "\n")


def cloud_off(node, output, phase):
    # Lastdb #1586 removed /api/sync/byte-backup-v2. GET /api/status reports the
    # live tracker: no saved connection, no accepted capture log, nothing syncing.
    status = node.call("/api/status")[0]["status"]["cloud_sync"]
    require(status.get("connected") is False and status.get("captures_accepted") is False
            and status.get("payment_hold") is False and status.get("last_error") is None
            and status.get("databases") == {},
            "The generated node did not confirm that cloud sync stays OFF")
    require(status.get("environment") is None, "The generated node has a cloud connection")
    save(output / f"cloud-off-{phase}.json", status)


def product(args, node, output, label, phase, api_version):
    environment = {name: value for name, value in os.environ.items()
                   if not name.startswith(("LASTDB", "FOLD", "SITUATIONS", "FSITUATIONS", "SENTRY", "OBS_", "OTEL_"))
                   and name not in ("GH_TOKEN", "GITHUB_TOKEN", "ANTHROPIC_API_KEY")}
    environment.update(LASTDB_SUPPRESS_RECOVERY_PHRASE="1")
    command = ["bun", str(args.worker), "--baseline", str(args.baseline), "--candidate", str(args.candidate),
               "--socket", str(node.socket), "--config", str(output / "config.json"),
               "--output", str(output), "--label", label, "--mode", phase, "--records", str(args.records),
               "--api-version", str(api_version)]
    # The entrypoint is the exported-functions workload. Never run the Situations CLI.
    with (output / f"{phase}.log").open("w") as stream:
        subprocess.run(command, env=environment, stdout=stream, stderr=stream, check=True, timeout=3600)
    cloud_off(node, output, phase)


def finish_setup(node, output, cleanup):
    # Setup reclamation is a one-time cost, outside the steady-state requests.
    flushed = node.call("/api/db/flush", {})[0]
    require(flushed.get("durable") is True, "The app setup lacks a durable flush")
    save(output / "setup-cleanup.json", cleanup.request_and_wait(node))


def app_socket_proof(args, node, output):
    """Run the candidate CLI the way the launcher does: on the app socket, as a registered app, with its grant only."""
    manifest = json.loads((args.candidate / "lastdb-app.json").read_text())
    names = [schema["owner_app_id"] + "/" + schema["name"] for schema in manifest["schemas"]]
    require(manifest.get("access") == {"read": names, "write": names, "extensions": []} and manifest.get("dependencies") == [],
            "lastdb-app.json does not declare access to exactly its seven schemas")
    node.call("/api/apps/register", {"app": "situations", "access": manifest["access"]})
    app_socket = node.home / "apps.sock"
    require(app_socket.exists(), "The node has no app socket")
    scratch = node.root / "app-proof-home"
    scratch.mkdir(mode=0o700)
    base = {key: os.environ[key] for key in ("PATH", "LANG") if key in os.environ}
    base.update(HOME=str(scratch), TMPDIR=str(scratch), LASTDB_SUPPRESS_RECOVERY_PHRASE="1")

    def run(phase, arguments, *, app="situations", value=None, expect=0):
        # The launcher sets exactly these two names. Nothing names the owner socket.
        env = {**base, "LASTDB_SOCKET_PATH": str(app_socket), "LASTDB_APP": app}
        with (output / f"app-socket-{phase}.stderr").open("w") as err:
            result = subprocess.run(["bun", str(args.candidate / "src/cli.ts"), *arguments],
                                    input=json.dumps(value) if value is not None else "", env=env, cwd=args.candidate,
                                    stdout=subprocess.PIPE, stderr=err, text=True, timeout=300)
        require(result.returncode == expect, f"App socket step {phase} exited {result.returncode}, expected {expect}")
        return result.stdout

    record = {"slug": "ci-app-socket", "title": "App socket proof", "summary": "Written on the app socket",
              "severity": "p3", "status": "active", "scope_repos": ["EdgeVector/situations"],
              "blocked_actions": ["enable-ci"]}
    run("put", ["put", "-"], value=record)
    rows = json.loads(run("list", ["list", "--json"]))
    # The arm already seeded its own situations on this node, so the list holds them and the new one.
    written = [row for row in rows if row["slug"] == "ci-app-socket"]
    require(len(written) == 1 and written[0]["summary"] == record["summary"] and len(rows) == args.records + 1,
            "The app-socket list does not return the written situation with the seeded ones")
    run("preflight-blocked", ["preflight", "--action", "enable-ci", "--repo", "EdgeVector/situations"], expect=3)
    run("preflight-allowed", ["preflight", "--action", "merge-pr", "--repo", "EdgeVector/situations"])
    run("notice", ["notice", "--title", "App socket proof", "--kind", "other", "--system", "ci", "--slug", "ci-app-socket-notice"])
    notices = json.loads(run("notices", ["notices", "--json"]))
    require(sum(row["slug"] == "ci-app-socket-notice" for row in notices) == 1, "The app-socket notice list differs")
    checks = json.loads(run("doctor", ["doctor", "--json"]))
    require(checks and all(check["status"] == "ok" for check in checks), "The app-socket doctor check failed")
    published = json.loads(run("publish", ["publish-status", "--json"]))
    require(published["dryRun"] is False and published["written"]["posture"] == len(rows),
            "The app-socket publication differs")
    # An app id without a grant is refused by the node, and the command fails closed.
    run("ungranted", ["list"], app="not-situations", expect=1)
    node.call("/api/apps/unregister", {"app": "situations"})
    run("after-unregister", ["list"], expect=1)
    save(output / "app-socket-proof.json", {"complete": True, "app_socket": True, "launcher_environment_only": True})


def app_api_version(node):
    """The version a registry listing is filed under. It is the app API version, not the socket version."""
    value = node.call("/api/version")[0].get("app_api_version")
    require(isinstance(value, int) and value >= 1, "The node reports no app API version")
    return value


def prepare_registry_declarations(args, node, output, api):
    """Validate the actual manifest against the reopened home, without signing or publishing."""
    manifest = args.candidate / "lastdb-app.json"
    environment = {key: os.environ[key] for key in ("PATH", "HOME", "LANG") if key in os.environ}
    for channel in ("next", "stable"):
        declaration = output / f"registry-{channel}.json"
        command = [str(args.daemon.with_name("lastdb")), "--data-dir", str(node.home),
                   "app", "publish", "--manifest", str(manifest), "--env", "dev",
                   "--channel", channel, "--prepare", str(declaration)]
        with (output / f"registry-{channel}-prepare.log").open("w") as stream:
            subprocess.run(command, cwd=args.candidate, env=environment,
                           stdout=stream, stderr=stream, check=True, timeout=180)
        payload = json.loads(declaration.read_text())
        require(payload.get("app_id") == "situations" and payload.get("sha") == args.candidate_revision
                and payload.get("api_version") == api and payload.get("channel") == channel
                and payload.get("source") == "https://github.com/EdgeVector/situations.git"
                and "publisher_key" not in payload and "publisher_sig" not in payload,
                "The prepared registry declaration does not bind this exact app and API")


def nightly_node(Node, expected_version):
    """The lastdb helper Node, for a prebuilt nightly daemon (the same shared fix as brain).

    The helper requires `bench-<revision>` in /api/version, the stamp of a CI cargo build. A nightly
    reports `<core>-nightly.<date>.g<oid9>` instead, so this subclass swallows only that one refusal while
    the daemon is still alive, then binds the running daemon to the selected source. This is valid only
    with workers=0: start() skips its worker-count check after the version refusal. No arm passes workers.
    """
    class NightlyNode(Node):
        def start(self):
            require(not self.workers, "NightlyNode does not check a worker count")
            try:
                super().start()
            except RuntimeError as error:
                if ("differs from the selected revision" not in str(error)
                        or self.process is None or self.process.poll() is not None):
                    raise
            # The caller's finally block stops the daemon and removes the owned home.
            version = json.dumps(json.loads((self.output / "version.json").read_text()))
            if "-nightly." not in version or f".g{self.revision[:9]}" not in version:
                raise RuntimeError("The actual daemon version is not the nightly of the selected revision")
            if expected_version not in version:
                raise RuntimeError("The actual daemon version differs from the nightly build version")
    return NightlyNode


def owned_node(args, Node, output, prefix):
    binary, revision, expected_version = (
        getattr(args, prefix + suffix) for suffix in ("", "_revision", "_version")
    )
    node = nightly_node(Node, expected_version)(
        binary, revision, output, temporary_directory=Path(os.environ["RUNNER_TEMP"]).resolve(),
                environment={"LASTDB_SELF_METRICS_TO_DB": "false",
                    "LASTDB_BYTE_BACKUP_V2_ENABLED": "false", "LASTDB_TTL_SWEEP": "0"})
    # Use the product CLI's normal owner socket path inside this CI-owned home (format 16: <home>/folddb.sock).
    node.socket = node.home / "folddb.sock"
    return node, revision, expected_version


def verify_registry(args, Node):
    channel = args.verify_registry
    output = args.output / f"signed-{channel}"
    output.mkdir(mode=0o700)
    node, revision, _ = owned_node(args, Node, output, "daemon")
    try:
        home = node.root / "user"
        home.mkdir(mode=0o700)
        app_root = node.root / "managed"
        cli = [str(args.daemon.with_name("lastdb")), "--data-dir", str(node.home)]
        app = [str(home / ".local/bin/situations")]
        env = {"PATH": os.environ["PATH"], "HOME": str(home), "LASTDB_HOME": str(node.home),
               "LASTDB_APPS_ROOT": str(app_root),
               "LASTDB_SUPPRESS_RECOVERY_PHRASE": "1", "GIT_TERMINAL_PROMPT": "0"}

        def run(phase, command, *, value=None, read_json=False):
            with (output / f"{phase}.stderr").open("w") as err:
                result = subprocess.run(command, input=json.dumps(value) if value is not None else "",
                                        env=env, cwd=home, stdout=subprocess.PIPE, stderr=err,
                                        text=True, check=True, timeout=300)
            return json.loads(result.stdout) if read_json else None

        # An app that declares access has command links that point at `lastdb`, which starts it
        # on the app socket. The fresh user home needs that program beside its links.
        (home / ".local/bin").mkdir(parents=True, mode=0o700)
        launcher = args.daemon.with_name("lastdb")
        (home / ".local/bin/lastdb").symlink_to(launcher)
        node.start()
        cloud_off(node, output, "start")
        api = app_api_version(node)
        listing = run("resolve", cli + ["app", "list", "situations", "--channel", channel, "--json"],
                      read_json=True)
        require(listing.get("app_id") == "situations" and listing.get("channel") == channel
                and listing.get("sha") == args.candidate_revision and listing.get("api_version") == api
                and listing.get("source") == "https://github.com/EdgeVector/situations.git",
                "The pinned signed list does not name this exact Situations source and API")
        run("install", cli + ["app", "install", "situations", "--channel", channel, "--accept-install", "--json"])
        status, = run("status", cli + ["app", "status", "situations", "--check", "--json"], read_json=True)
        require(status.get("state") == "current" and status.get("installed_release") == args.candidate_revision
                and status["receipt"]["trust"].startswith("pinned:") and status["receipt"]["listing"] == listing
                and Path(app[0]).resolve() == launcher.resolve()
                and (app_root / "situations/current/source/lastdb-app.json").exists(),
                "The active link or managed receipt does not match the signed release")
        record = {"slug": "ci-registry-reopen", "title": "Registry managed operation",
                  "summary": "Before update", "severity": "p3", "status": "active",
                  "scope_repos": ["EdgeVector/situations"]}
        run("create", app + ["put", "-"], value=record)
        run("update", app + ["put", "-"], value={"slug": record["slug"], "summary": "After update"})
        node.stop()
        node.start()
        cloud_off(node, output, "reopen")
        observed = run("reopen-read", app + ["show", record["slug"], "--json"], read_json=True)
        require(observed.get("summary") == "After update" and observed.get("title") == record["title"]
                and observed.get("scope_repos") == record["scope_repos"],
                "The installed app did not retain the edit and unrelated fields after reopening")
        result = {"channel": channel, "sha": args.candidate_revision, "api_version": api,
                  "daemon_revision": revision, "managed_install": True, "reopen_read": True}
    finally:
        node.close()
    require(not node.root.exists(), "The signed install proof did not remove its owned home")
    save(output / "result.json", {**result, "cleanup": True})
    return f"Signed PROD {channel}: exact managed install, app write/update/reopen, and cleanup passed.\n"


def arm(args, Node, cleanup, label, pair):
    output = args.output / f"pair-{pair}-{label}"
    output.mkdir(mode=0o700)
    node, revision, expected_version = owned_node(args, Node, output, "daemon")
    try:
        node.start()
        # The home marker exists after the first start. Record the format the nightly writes.
        save(output / "home-format.json", {"format": node.home_format()})
        version = node.call("/api/version")[0]
        api = (version.get("data") or version).get("api_version", 0)
        require(api >= NATIVE_API, "A native app arm lacks the complete-record API")
        cloud_off(node, output, "start")
        product(args, node, output, label, "setup", api)
        finish_setup(node, output, cleanup)
        node.stop()
        node.start()
        cloud_off(node, output, "reopen")
        product(args, node, output, label, "measure", api)
        finish_setup(node, output, cleanup)
        node.stop()
        node.start()
        cloud_off(node, output, "final-reopen")
        product(args, node, output, label, "verify", api)
        result = json.loads((output / "result.json").read_text())
        require(result.get("complete") is True and result.get("complete_membership") is True,
                "The product run did not confirm its complete membership")
        require(json.loads((output / "final-reopen.json").read_text()).get("complete") is True,
                "The final flush/reopen did not prove the complete app values")
        if label == "candidate" and pair == 0:
            app_socket_proof(args, node, output)
            result["app_socket_proof"] = True
            prepare_registry_declarations(args, node, output, app_api_version(node))
            result["registry_declarations_prepared"] = True
        result["pair"] = pair
        result["api_version"] = api
        result["daemon_revision"] = revision
        result["daemon_version"] = expected_version
        result["home_format"] = node.home_format()
        result["cloud_sync_off"] = True
        result["disk"] = node.disk_breakdown()
        save(output / "result.json", result)
        return result
    finally:
        node.close()


def render(args, arms):
    stacks = {item["label"]: item for item in arms}
    daemon_lines = [
        f'{label.capitalize()} daemon: `{item["daemon_version"]}` at `{item["daemon_revision"]}` '
        f'(API {item["api_version"]}, home format {item["home_format"]}).'
        for label, item in stacks.items()
    ]
    pages = sorted({str(item.get("snapshot_pages")) for item in arms})
    largest = max(item.get("snapshot_page_max_field_bytes", 0) for item in arms)
    lines = ["## Situations schema ownership and latency", "",
             f"App: `{args.baseline_revision}` → `{args.candidate_revision}`.",
             *daemon_lines,
             "Both arms use the same daemon. Each declared schema owns its values.",
             f"Admin snapshot: {', '.join(pages)} page records per publication. The largest page holds {largest:,} field value bytes."
             f" LastDB refuses a record above {RECORD_CAP_BYTES:,} bytes.",
             f"Each arm seeds {args.records} situations and {args.records} notices through actual exported app functions.",
             "Two AB/BA pairs each retain 64 samples per operation. Each arm starts on its own fresh home.",
             "The proof checks accepted app-written keys, full values, record metadata, range membership, repeated setup, and flush/reopen.",
             "The candidate manifest also passed the product CLI's unsigned next and stable registry preparation. The workflow does not publish.",
             "Cloud sync stays OFF. The workflow does not invoke the Situations CLI or alter app identity gates.",
             "Times cover the complete exported app operation and accepted-write accounting. They exclude the verifier and process startup.", "",
             "| Operation | Before P50 ms | After P50 ms | Before P95 ms | After P95 ms | P95 change |",
             "|---|---:|---:|---:|---:|---:|"]
    for operation in OPERATIONS:
        cells = {}
        for label in ("baseline", "candidate"):
            values = [item["samples_ms"][operation] for item in arms if item["label"] == label]
            require(len(values) == 2 and all(len(samples) == 64 and all(math.isfinite(value) and value > 0 for value in samples)
                                          for samples in values), "The latency sample set is incomplete or invalid")
            cells[label] = [statistics.median(sorted(samples)[math.ceil(len(samples) * percentile) - 1]
                                            for samples in values) for percentile in (.50, .95)]
        old, new = cells["baseline"], cells["candidate"]
        lines.append(f"| {operation} | {old[0]:.3f} | {new[0]:.3f} | {old[1]:.3f} | {new[1]:.3f} | {(new[1]/old[1]-1)*100:+.1f}% |")
    lines.extend(["", "No sample is removed or trimmed. Each arm retains its full raw samples.",
                  "The untimed verifier uses the matching wire contract for each arm.",
                  "Timed reads, writes, list reads, and publications use their own exact source revision."])
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("baseline", "candidate", "worker", "daemon", "lastdb-source", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    for name in ("baseline-revision", "candidate-revision", "daemon-revision", "daemon-version",
                 "daemon-archive-sha256"):
        parser.add_argument("--" + name, required=True)
    parser.add_argument("--records", type=int, default=64)
    parser.add_argument("--verify-registry", choices=("none", "next", "stable"), default="none")
    args = parser.parse_args()
    require(os.environ.get("GITHUB_ACTIONS") == "true" and os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted", "Hosted CI only")
    require(64 <= args.records <= 256, "Use a declared 64 to 256 record seed")
    if args.verify_registry != "none":
        require(os.environ.get("GITHUB_REPOSITORY") == "EdgeVector/situations"
                and os.environ.get("GITHUB_EVENT_NAME") == "workflow_dispatch"
                and os.environ.get("GITHUB_REF") == "refs/heads/main"
                and os.environ.get("GITHUB_SHA") == args.candidate_revision,
                "Signed verification is a manual operation on the exact main source only")
    require(all(re.fullmatch(r"[a-f0-9]{40}", getattr(args, name)) for name in
                ("baseline_revision", "candidate_revision", "daemon_revision")),
            "Exact source revisions are required")
    revision, version, digest = (getattr(args, "daemon" + suffix)
                                 for suffix in ("_revision", "_version", "_archive_sha256"))
    require(f".g{revision[:9]}" in version, "The nightly build version does not name its source")
    require(re.fullmatch(r"[a-f0-9]{64}", digest), "The verified archive checksum is required")
    for path, revision in ((args.baseline, args.baseline_revision), (args.candidate, args.candidate_revision),
                           (args.lastdb_source, args.daemon_revision)):
        require(subprocess.check_output(["git", "-C", str(path), "rev-parse", "HEAD"], text=True).strip() == revision,
                "A source checkout differs from its selected revision")
    runner = Path(os.environ["RUNNER_TEMP"]).resolve()
    require(not args.output.exists() and args.output.parent.resolve().is_relative_to(runner), "A fresh runner output path is required")
    args.output.mkdir(mode=0o700)
    (args.output / "revisions.txt").write_text(
        f"App before: {args.baseline_revision}\nApp after: {args.candidate_revision}\n"
        f"Daemon: {args.daemon_version}, source {args.daemon_revision}, "
        f"archive SHA-256 {args.daemon_archive_sha256}\n"
    )
    sys.path.insert(0, str(args.lastdb_source / "scripts/benchmarks"))
    from node import Node, file_hash
    # Local client. Lastdb no longer ships scripts/disk_v2/cleanup.py.
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import cleanup
    result = {"complete": False, "sources": {name: str(value) for name, value in vars(args).items()},
              "binary_sha256": {"daemon": file_hash(args.daemon),
                                "cli": file_hash(args.daemon.with_name("lastdb"))},
              "arms": []}
    try:
        for pair, order in enumerate((("baseline", "candidate"), ("candidate", "baseline"))):
            for label in order:
                result["arms"].append(arm(args, Node, cleanup, label, pair))
        signed = verify_registry(args, Node) if args.verify_registry != "none" else ""
        with Path(os.environ["GITHUB_STEP_SUMMARY"]).open("a") as stream:
            stream.write(render(args, result["arms"]))
            stream.write(signed)
        result["complete"] = True
    finally:
        save(args.output / "comparison.json", result)


if __name__ == "__main__":
    main()
