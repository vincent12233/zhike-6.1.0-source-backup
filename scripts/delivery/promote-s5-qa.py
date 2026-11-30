#!/usr/bin/env python3
"""Verify a private S5 build and optionally advance the GitHub update channel."""

import argparse
import base64
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys


REPOSITORY = "vincent12233/zhike-4.2-ws-workbench"
REPOSITORY_ID = 1446486420
VALIDATION_REF = "codex/zhike61-v3-validation"
CHANNEL_REF = "codex/s5-qa-updates"
LEGACY_SEED_SOURCE = "85f89e146b28324a17f9631f68f932b185c6b8ba"
REPOSITORY_PATH = f"repos/{REPOSITORY}"
RELEASE_URL = f"https://github.com/{REPOSITORY}/releases"
LINUX_WORKFLOW = 428675675
WINDOWS_WORKFLOW = 423702911
MAX_ASSET_BYTES = 512 * 1024 * 1024
ID = re.compile(r"[1-9][0-9]{0,18}")
COMMIT = re.compile(r"[0-9a-f]{40}")
DIGEST = re.compile(r"[0-9a-f]{64}")
SEMVER = re.compile(r"(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){2}")
UTC_TIME = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,7})?Z")
CHANNEL_TIME = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z")
DRAFT_SLUG = re.compile(r"untagged-[0-9a-f]{20}")
SIGNING = {"unsigned", "signed-and-verified"}
CHANNEL_FIELDS = {
    "schemaVersion", "channel", "sequence", "sourceCommit", "version", "publishedAtUtc",
    "linuxRunId", "windowsRunId", "releaseId", "assetId", "assetName", "sha256", "bytes",
    "signingStatus", "downloadUrl", "draftUrl",
}


class PromotionError(Exception):
    pass


def require(condition, message):
    if not condition:
        raise PromotionError(message)


def unique_json_keys(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "A GitHub record has duplicate JSON keys.")
        result[key] = value
    return result


def read_json(data):
    return json.loads(data.decode("utf-8-sig"), object_pairs_hook=unique_json_keys)


def api(path, *, method="GET", data=None, binary=False, allow_missing=False):
    args = ["gh", "api", "--hostname", "github.com", "--method", method]
    if binary:
        args += ["--header", "Accept: application/octet-stream"]
    if data is not None:
        args += ["--input", "-"]
    result = subprocess.run(
        [*args, f"{REPOSITORY_PATH}{path}"],
        input=json.dumps(data).encode("utf-8") if data is not None else b"",
        capture_output=True, timeout=45, check=False,
    )
    if result.returncode:
        status = re.search(rb"\bHTTP ([0-9]{3})\b", result.stderr)
        if allow_missing and status and status[1] == b"404":
            return None
        status_text = f" (HTTP {status[1].decode()})" if status else ""
        raise PromotionError(f"GitHub rejected {method} {path}{status_text}.")
    return result.stdout if binary else read_json(result.stdout)


def matches(pattern, value):
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def valid_id(value):
    return matches(ID, value) and int(value) < 2**63


def valid_version(value):
    return matches(SEMVER, value) and all(int(part) <= 65535 for part in value.split("."))


def checked_timestamp(value):
    require(matches(UTC_TIME, value), "Invalid UTC timestamp.")
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def validate_urls(draft_url, download_url, asset_name, windows_run_id):
    prefix = f"{RELEASE_URL}/tag/"
    require(isinstance(draft_url, str) and draft_url.startswith(prefix), "Not a GitHub draft URL for this repository.")
    slug = draft_url[len(prefix):]
    tag_prefix = f"windows-recovery-{windows_run_id}-"
    require(matches(DRAFT_SLUG, slug) or (slug.startswith(tag_prefix) and matches(ID, slug[len(tag_prefix):])),
            "Invalid GitHub draft URL suffix.")
    require(download_url == f"{RELEASE_URL}/download/{slug}/{asset_name}", "Invalid GitHub installer URL.")


def validate_channel(channel):
    require(isinstance(channel, dict) and set(channel) == CHANNEL_FIELDS, "Unexpected update channel schema.")
    require(type(channel["schemaVersion"]) is int and channel["schemaVersion"] == 1 and channel["channel"] == "s5-qa",
            "Unrecognized S5 update channel.")
    require(type(channel["sequence"]) is int and 0 < channel["sequence"] < 2**53,
            "Channel sequence must be a positive safe integer.")
    require(type(channel["bytes"]) is int and 0 < channel["bytes"] <= MAX_ASSET_BYTES, "Invalid installer size.")
    require(matches(COMMIT, channel["sourceCommit"]) and matches(DIGEST, channel["sha256"]) and
            valid_version(channel["version"]) and channel["signingStatus"] in SIGNING,
            "Invalid installer source, digest, version or signing status.")
    for key in ("linuxRunId", "windowsRunId", "releaseId", "assetId"):
        require(valid_id(channel[key]), f"Invalid {key}.")
    require(channel["assetName"] == f"zhike-{channel['version']}-s5-qa-win-x64-setup.exe", "Invalid S5 installer file name.")
    require(matches(CHANNEL_TIME, channel["publishedAtUtc"]), "Invalid channel publication timestamp.")
    checked_timestamp(channel["publishedAtUtc"])
    validate_urls(channel["draftUrl"], channel["downloadUrl"], channel["assetName"], channel["windowsRunId"])


def render_download_page(channel):
    validate_channel(channel)
    signing = "已签名并核验" if channel["signingStatus"] == "signed-and-verified" else "未签名"
    return (
        "# 知客 S5 测试版下载\n\n"
        "请在系统浏览器中登录有权访问该私有草稿的 GitHub 账户。\n\n"
        f"[下载 Windows 安装包]({channel['downloadUrl']}) · [查看私有草稿]({channel['draftUrl']})\n\n"
        f"- 版本 {channel['version']}（频道序号 {channel['sequence']}）\n"
        f"- 来源提交 `{channel['sourceCommit']}`\n"
        f"- SHA-256 `{channel['sha256']}`\n"
        f"- 文件大小 {channel['bytes']:,} 字节\n"
        f"- 签名状态 {signing}\n\n"
        "下载后先关闭 S5，再运行安装程序覆盖升级。\n"
    )


def read_ref(branch, *, allow_missing=False):
    ref = api(f"/git/ref/heads/{branch}", allow_missing=allow_missing)
    if ref is None:
        return None
    target = ref.get("object", {})
    require(ref.get("ref") == f"refs/heads/{branch}" and target.get("type") == "commit" and matches(COMMIT, target.get("sha")),
            "GitHub returned an unexpected channel or validation ref.")
    return target["sha"]


def channel_tree(head):
    tree_sha = api(f"/git/commits/{head}").get("tree", {}).get("sha")
    require(matches(COMMIT, tree_sha), "Invalid update channel tree.")
    return tree_sha


def read_channel_blob(entries, name):
    matching = [entry for entry in entries if entry.get("path") == name]
    require(len(matching) == 1, f"Expected exactly one update channel file named {name}.")
    entry = matching[0]
    require(entry.get("mode") == "100644" and entry.get("type") == "blob" and
            matches(COMMIT, entry.get("sha")) and type(entry.get("size")) is int and 0 < entry["size"] <= 4096,
            f"Invalid update channel file {name}.")
    blob = api(f"/git/blobs/{entry['sha']}")
    require(blob.get("encoding") == "base64" and blob.get("size") == entry["size"], "Invalid update channel blob.")
    contents = base64.b64decode("".join(blob["content"].splitlines()), validate=True)
    require(len(contents) == blob["size"], "Update channel blob size mismatch.")
    return contents


def read_channel(head, *, require_download_page=False):
    tree = api(f"/git/trees/{channel_tree(head)}")
    entries = tree.get("tree")
    require(tree.get("truncated") is False and isinstance(entries, list), "Incomplete update channel tree.")
    require(all(isinstance(entry, dict) and entry.get("path") in ("channel.json", "download.md") for entry in entries),
            "Unexpected file in the private update channel.")
    channel = read_json(read_channel_blob(entries, "channel.json"))
    validate_channel(channel)
    if require_download_page or any(entry.get("path") == "download.md" for entry in entries):
        page = read_channel_blob(entries, "download.md")
        require(page == render_download_page(channel).encode("utf-8"), "The download page does not match the update channel.")
    return channel


def require_run(run_id, workflow, source, job_name, required_steps):
    run = api(f"/actions/runs/{run_id}")
    attempt = run.get("run_attempt")
    require(str(run.get("id")) == run_id and run.get("workflow_id") == workflow and
            run.get("event") == "workflow_dispatch" and run.get("status") == "completed" and
            run.get("conclusion") == "success" and run.get("head_branch") == VALIDATION_REF and
            run.get("head_sha") == source and run.get("repository", {}).get("id") == REPOSITORY_ID and
            run.get("head_repository", {}).get("id") == REPOSITORY_ID and type(attempt) is int and attempt > 0,
            f"Run {run_id} is not a successful validation of this source on the allowed branch.")
    jobs = api(f"/actions/runs/{run_id}/attempts/{attempt}/jobs?per_page=100").get("jobs", [])
    jobs = [job for job in jobs if job.get("name") == job_name]
    require(len(jobs) == 1 and jobs[0].get("conclusion") == "success", f"Run {run_id} did not pass {job_name}.")
    outcomes = {step.get("name"): step.get("conclusion") for step in jobs[0].get("steps", [])}
    require(all(outcomes.get(step) == "success" for step in required_steps), f"Run {run_id} is missing passing validation steps.")
    return attempt


def verify_bytes(asset, actual_size, actual_sha256):
    require(asset.get("state") == "uploaded" and valid_id(str(asset.get("id"))) and
            type(asset.get("size")) is int and asset["size"] == actual_size and
            asset.get("digest") == f"sha256:{actual_sha256}", "GitHub asset size or SHA-256 mismatch.")


def read_evidence(asset):
    asset_id = str(asset.get("id"))
    require(valid_id(asset_id) and type(asset.get("size")) is int and 0 < asset["size"] <= 1024 * 1024,
            "Missing or oversized release evidence.")
    data = api(f"/releases/assets/{asset_id}", binary=True)
    verify_bytes(asset, len(data), hashlib.sha256(data).hexdigest())
    return read_json(data)


def verify_smoke(smoke, source, digest):
    require(smoke.get("status") == "passed" and smoke.get("distribution") == "s5-qa" and
            smoke.get("sourceCommit") == source and str(smoke.get("installerSha256")).lower() == digest,
            "S5 installation smoke does not match this build.")
    checks = smoke.get("checks", {})
    for name in ("shellStartup", "relaunch"):
        launch = checks.get(name, {})
        require(launch.get("status") == "passed" and launch.get("stage") == "ready" and
                launch.get("offline") is True and launch.get("qaSidecarExited") is True,
                f"Installed S5 {name} did not pass.")
    customer_workspace = checks.get("customerWorkspace", {})
    declined = customer_workspace.get("declined", {})
    require(declined.get("status") == "passed" and declined.get("consent") == "decline" and
            checks["shellStartup"].get("customerWorkspaceEnabled") is False,
            "The installed customer workspace consent or ordinary QA boundary check did not pass.")
    for name in ("accepted", "reopened"):
        launch = customer_workspace.get(name, {})
        require(launch.get("status") == "passed" and launch.get("consent") == "accept" and launch.get("workbenchClose") == "posted" and
                launch.get("stage") == "ready" and launch.get("offline") is False and
                all(launch.get(key) is True for key in ("qaDatabase", "qaWebView2", "qaSidecarExited", "customerWorkspaceEnabled")),
                f"The installed customer workspace {name} check did not pass.")
    isolation = checks.get("installIsolation", {})
    require(isolation.get("status") == "passed" and all(isolation.get(key) is True for key in (
        "defaultPathFreshInstall", "defaultPathUpgrade", "productionSentinelsPreserved", "refusedProductionDestination",
        "refusedLinkedQaDestination", "qaDataRetained", "reinstallRetainedQaData", "scanShortcutVerified", "qaRelaunchVerified",
    )), "S5 install or data isolation did not pass.")
    recovery = isolation.get("sideBySideRecovery", {})
    require(recovery.get("status") == "passed" and recovery.get("sourceCommit") == source and
            str(recovery.get("installerSha256")).lower() == digest and recovery.get("numberedSlot") == 2 and
            all(recovery.get(key) is True for key in (
                "bothOldPositionsPreserved", "protectedStatePreserved", "numberedUpgradeReusedWithPrimaryAvailable",
                "numberedTamperedShortcutRefused", "numberedOwnedUninstallVerified",
            )), "S5 numbered recovery did not pass.")


def verify_updater(smoke, bundle, source, version, windows_run):
    require(bundle.get("sourceCommit") == source and bundle.get("sourceCommitIsBase") is True and
            bundle.get("sourceWorktreeDirty") is False and bundle.get("releaseGate") == "passed" and
            bundle.get("distribution") == "s5-qa" and bundle.get("version") == version and
            bundle.get("runtime") == "win-x64" and bundle.get("windowsRunId") == windows_run,
            "The S5 updater bundle does not match the verified Windows run.")
    update = smoke.get("checks", {}).get("s5Update", {})
    require(update.get("status") == "passed" and update.get("transport") == "synthetic-official-fixture" and
            update.get("windowsRunId") == windows_run and type(update.get("downloadCount")) is int and update["downloadCount"] == 1 and
            all(update.get(key) is True for key in (
                "nativeSettingsWindow", "nativeUpdateBrowserReady", "nativeUpdateBrowserFailureReproduced",
                "nativeUpdateBrowserRetryReady", "nativeWebView2Transport", "nativeSignInRoundTripFixture", "downloadVerified", "currentRejected",
                "parentWaitVerified", "installedAndVerified", "ownedSidecarShutdown", "qaDataAndProfileRetained",
                "hashMismatchRejected", "rollbackRejected", "productionBundleRejected", "windowsProcessStartChecked",
            )), "The packaged S5 updater lifecycle did not pass.")
    relaunch = update.get("reopenedStartup", {})
    require(relaunch.get("status") == "passed" and relaunch.get("stage") == "ready" and
            relaunch.get("offline") is True and relaunch.get("qaSidecarExited") is True,
            "The verified S5 updater did not reopen the installed workbench offline.")


def verify_draft(args, attempt, *, require_updater):
    release = api(f"/releases/{args.release}")
    require(str(release.get("id")) == args.release and release.get("draft") is True and release.get("prerelease") is True and
            release.get("tag_name") == f"windows-recovery-{args.windows_run}-{attempt}" and
            release.get("target_commitish") == VALIDATION_REF, "Release is not this run's private S5 draft.")
    release_assets = release.get("assets", [])
    assets = {asset.get("name"): asset for asset in release_assets}
    require(len(release_assets) == len(assets) and
            {"release-output-manifest.json", "installer-smoke-result.json"} <= assets.keys(),
            "Missing or duplicate private draft assets.")
    manifest = read_evidence(assets["release-output-manifest.json"])
    smoke = read_evidence(assets["installer-smoke-result.json"])
    version = manifest.get("version")
    require(valid_version(version), "The release manifest has an invalid version.")
    asset_name = f"zhike-{version}-s5-qa-win-x64-setup.exe"
    digest = str(manifest.get("sha256")).lower()
    size = manifest.get("bytes")
    signing = manifest.get("signingStatus")
    require(manifest.get("sourceCommit") == args.source and manifest.get("releaseGate") == "passed" and
            manifest.get("distribution") == "s5-qa" and manifest.get("releaseAsset") == manifest.get("installer") == asset_name and
            matches(DIGEST, digest) and type(size) is int and 0 < size <= MAX_ASSET_BYTES and signing in SIGNING,
            "S5 release manifest does not match this build.")
    checked_timestamp(manifest.get("generatedAtUtc"))
    require(release.get("body") == (f"Private S5 isolated acceptance test installer. Source: {args.source}. "
            f"SHA-256: {manifest['sha256']}. Signing: {signing}."), "Private draft provenance does not match the manifest.")
    require(asset_name in assets, "The private draft has no matching S5 installer.")
    asset = assets[asset_name]
    verify_bytes(asset, size, digest)
    validate_urls(release.get("html_url"), asset.get("browser_download_url"), asset_name, args.windows_run)
    verify_smoke(smoke, args.source, digest)
    if require_updater:
        require("bundle-manifest.json" in assets, "The private draft is missing its updater bundle manifest.")
        bundle = read_evidence(assets["bundle-manifest.json"])
        verify_updater(smoke, bundle, args.source, version, args.windows_run)
    with args.installer.open("rb") as file:
        require(os.fstat(file.fileno()).st_size == size and hashlib.file_digest(file, "sha256").hexdigest() == digest,
                "The local installer does not match the verified GitHub asset.")
    return {"version": version, "releaseId": args.release, "assetId": str(asset["id"]), "assetName": asset_name,
            "sha256": digest, "bytes": size, "signingStatus": signing, "downloadUrl": asset["browser_download_url"],
            "draftUrl": release["html_url"]}


def advance(old_head, channel):
    require(read_ref(VALIDATION_REF) == channel["sourceCommit"], "The validation branch moved during verification.")
    require(read_ref(CHANNEL_REF, allow_missing=True) == old_head, "The update channel moved during verification.")
    files = {
        "channel.json": json.dumps(channel, indent=2) + "\n",
        "download.md": render_download_page(channel),
    }
    update = {"tree": [
        {"path": name, "mode": "100644", "type": "blob", "content": contents}
        for name, contents in files.items()
    ]}
    if old_head:
        update["base_tree"] = channel_tree(old_head)
    tree = api("/git/trees", method="POST", data=update)
    commit = api("/git/commits", method="POST", data={
        "message": f"Promote S5 QA sequence {channel['sequence']} at {channel['sourceCommit']}",
        "tree": tree["sha"], "parents": [old_head] if old_head else [],
    })
    new_head = commit.get("sha")
    require(matches(COMMIT, new_head) and [parent["sha"] for parent in commit.get("parents", [])] ==
            ([old_head] if old_head else []) and read_channel(new_head, require_download_page=True) == channel,
            "The created channel commit does not match the verified manifest and download page.")
    require(read_ref(VALIDATION_REF) == channel["sourceCommit"], "The validation branch moved before publication.")
    if old_head:
        api(f"/git/refs/heads/{CHANNEL_REF}", method="PATCH", data={"sha": new_head, "force": False})
    else:
        api("/git/refs", method="POST", data={"ref": f"refs/heads/{CHANNEL_REF}", "sha": new_head})
    require(read_ref(CHANNEL_REF) == new_head, "The verified channel commit is not at the remote branch tip.")


def promote(args):
    repo = api("")
    require(repo.get("id") == REPOSITORY_ID and repo.get("full_name") == REPOSITORY and repo.get("private") is True,
            "The allowed private GitHub repository is not accessible.")
    require(read_ref(VALIDATION_REF) == args.source, "The source is not the approved validation branch tip.")
    head = read_ref(CHANNEL_REF, allow_missing=True)
    previous = read_channel(head) if head else None
    if previous:
        require(previous["sourceCommit"] != args.source, "This source is already on the update channel.")
        comparison = api(f"/compare/{previous['sourceCommit']}...{args.source}?per_page=1")
        require(comparison.get("status") == "ahead" and comparison.get("behind_by") == 0 and comparison.get("ahead_by", 0) > 0 and
                comparison.get("merge_base_commit", {}).get("sha") == previous["sourceCommit"],
                "The candidate is not a strict descendant of the latest channel source.")
        require(int(args.windows_run) > int(previous["windowsRunId"]), "The candidate's Windows run would roll back the channel.")
    require_run(args.linux_run, LINUX_WORKFLOW, args.source, "regression", (
        "Prepare the development tools", "Verify migrations, security rules, synthetic browser and local regressions",
    ))
    attempt = require_run(args.windows_run, WINDOWS_WORKFLOW, args.source, "windows_recovery", (
        "Build the production WinUI application", "Validate isolated WS, SQLite and sidecar behavior",
        "Validate Windows Named Pipe, Worker recovery, DPAPI and durable queue",
        "Build the self-contained release bundle and installer", "Probe the packaged sidecar with an isolated empty database",
        "Verify install, installed workbench startup and uninstall", "Collect verified candidate assets",
        "Verify a private draft of the approved installer and evidence",
    ))
    is_legacy_seed = previous is None and args.source == LEGACY_SEED_SOURCE
    assets = verify_draft(args, attempt, require_updater=not is_legacy_seed)
    now = datetime.now(timezone.utc)
    if previous:
        require(tuple(map(int, assets["version"].split("."))) >= tuple(map(int, previous["version"].split("."))) and
                now > checked_timestamp(previous["publishedAtUtc"]), "The candidate would roll back the channel version or publication clock.")
    channel = {"schemaVersion": 1, "channel": "s5-qa", "sequence": previous["sequence"] + 1 if previous else 1,
               "sourceCommit": args.source, "publishedAtUtc": now.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
               "linuxRunId": args.linux_run, "windowsRunId": args.windows_run, **assets}
    validate_channel(channel)
    if args.publish:
        advance(head, channel)
    return channel


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", required=True, help="Full SHA at the approved validation branch tip")
    parser.add_argument("--linux-run", required=True)
    parser.add_argument("--windows-run", required=True)
    parser.add_argument("--release", required=True, help="Private draft release ID verified by the Windows run")
    parser.add_argument("--installer", required=True, type=Path, help="Path to the downloaded S5 installer to verify")
    parser.add_argument("--publish", action="store_true", help="Create or fast-forward the private channel branch")
    args = parser.parse_args()
    if not matches(COMMIT, args.source) or not all(valid_id(value) for value in (args.linux_run, args.windows_run, args.release)):
        parser.error("Use a full lowercase source commit and positive numeric GitHub run and release IDs.")
    try:
        print(json.dumps(promote(args), indent=2))
    except PromotionError as error:
        sys.exit(str(error))
    except (KeyError, TypeError, ValueError, OSError, subprocess.TimeoutExpired):
        sys.exit("Could not validate the GitHub records or installer file.")


if __name__ == "__main__":
    main()
