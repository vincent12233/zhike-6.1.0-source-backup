import base64
import hashlib
import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import call, patch


SCRIPT = Path(__file__).resolve().parents[1] / "scripts/delivery/promote-s5-qa.py"
SPEC = importlib.util.spec_from_file_location("s5_update_promotion", SCRIPT)
promotion = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(promotion)
SOURCE = "a" * 40
PREVIOUS_SOURCE = "b" * 40
CHANNEL_HEAD = "c" * 40
NEW_CHANNEL_HEAD = "d" * 40
RUN_ID = "101"
ASSET = "zhike-6.1.0-s5-qa-win-x64-setup.exe"
SLUG = "untagged-" + "a" * 20


def channel():
    return {
        "schemaVersion": 1, "channel": "s5-qa", "sequence": 2, "sourceCommit": SOURCE,
        "version": "6.1.0", "publishedAtUtc": "2026-11-24T12:00:00.000Z",
        "linuxRunId": RUN_ID, "windowsRunId": "102", "releaseId": "103", "assetId": "104",
        "assetName": ASSET, "sha256": hashlib.sha256(b"synthetic installer").hexdigest(),
        "bytes": 19, "signingStatus": "unsigned", "draftUrl": f"{promotion.RELEASE_URL}/tag/{SLUG}",
        "downloadUrl": f"{promotion.RELEASE_URL}/download/{SLUG}/{ASSET}",
    }


class S5UpdatePromotionTests(unittest.TestCase):
    def test_only_allowed_release_urls_are_accepted(self):
        manifest = channel()
        promotion.validate_channel(manifest)
        for url in (
            f"https://downloads.invalid/{ASSET}",
            manifest["downloadUrl"] + "?redirect=unexpected",
            manifest["downloadUrl"].replace(SLUG, "untagged-" + "b" * 20),
        ):
            with self.subTest(url=url), self.assertRaisesRegex(promotion.PromotionError, "installer URL"):
                promotion.validate_channel({**manifest, "downloadUrl": url})
        wrong_run_tag = "windows-recovery-999-1"
        with self.assertRaisesRegex(promotion.PromotionError, "draft URL suffix"):
            promotion.validate_channel({
                **manifest, "draftUrl": f"{promotion.RELEASE_URL}/tag/{wrong_run_tag}",
                "downloadUrl": f"{promotion.RELEASE_URL}/download/{wrong_run_tag}/{ASSET}",
            })

    def test_schema_matches_the_native_update_parser(self):
        for key, value in (
            ("publishedAtUtc", "2026-11-24T12:00:00Z"),
            ("assetId", str(2**63)),
            ("version", "65536.0.0"),
        ):
            with self.subTest(key=key), self.assertRaises(promotion.PromotionError):
                promotion.validate_channel({**channel(), key: value})

    def test_download_page_uses_only_validated_installer_fields(self):
        manifest = channel()
        page = promotion.render_download_page(manifest)
        self.assertIn(f"[下载 Windows 安装包]({manifest['downloadUrl']})", page)
        self.assertIn(f"[查看私有草稿]({manifest['draftUrl']})", page)
        self.assertIn(f"来源提交 `{SOURCE}`", page)
        self.assertIn(f"SHA-256 `{manifest['sha256']}`", page)
        self.assertIn("文件大小 19 字节", page)
        self.assertIn("签名状态 未签名", page)
        self.assertIn("签名状态 已签名并核验", promotion.render_download_page({**manifest, "signingStatus": "signed-and-verified"}))
        for key, value in (
            ("downloadUrl", manifest["downloadUrl"] + ")\n[错误链接](https://invalid.example"),
            ("draftUrl", manifest["draftUrl"] + "?unexpected=1"),
            ("sourceCommit", "`\n[错误链接](https://invalid.example)"),
        ):
            with self.subTest(key=key), self.assertRaises(promotion.PromotionError):
                promotion.render_download_page({**manifest, key: value})

    def test_channel_readback_allows_legacy_tree_and_verifies_download_page(self):
        manifest = channel()
        tree_id = "b" * 40
        manifest_id = "c" * 40
        page_id = "d" * 40

        def blob(name, sha, text):
            contents = text.encode("utf-8")
            return (
                {"path": name, "mode": "100644", "type": "blob", "sha": sha, "size": len(contents)},
                {"encoding": "base64", "size": len(contents), "content": base64.b64encode(contents).decode("ascii")},
            )

        manifest_entry, manifest_blob = blob("channel.json", manifest_id, json.dumps(manifest))
        page = promotion.render_download_page(manifest)
        for page_text, required, error in (
            (None, False, None),
            (None, True, "Expected exactly one update channel file named download.md"),
            (page, True, None),
            (page.replace(manifest["sha256"], "0" * 64), False, "download page does not match"),
        ):
            entries = [manifest_entry]
            responses = [{"tree": {"sha": tree_id}}, {"truncated": False, "tree": entries}, manifest_blob]
            expected_calls = [call(f"/git/commits/{CHANNEL_HEAD}"), call(f"/git/trees/{tree_id}"), call(f"/git/blobs/{manifest_id}")]
            if page_text is not None:
                page_entry, page_blob = blob("download.md", page_id, page_text)
                entries.append(page_entry)
                responses.append(page_blob)
                expected_calls.append(call(f"/git/blobs/{page_id}"))
            with self.subTest(required=required, error=error), patch.object(promotion, "api", side_effect=responses) as api:
                if error:
                    with self.assertRaisesRegex(promotion.PromotionError, error):
                        promotion.read_channel(CHANNEL_HEAD, require_download_page=required)
                else:
                    self.assertEqual(promotion.read_channel(CHANNEL_HEAD, require_download_page=required), manifest)
                self.assertEqual(api.call_args_list, expected_calls)

        unexpected = {"path": ".github", "type": "tree", "mode": "040000", "sha": "e" * 40}
        with patch.object(promotion, "api", side_effect=[
            {"tree": {"sha": tree_id}}, {"truncated": False, "tree": [manifest_entry, unexpected]},
        ]), self.assertRaisesRegex(promotion.PromotionError, "Unexpected file"):
            promotion.read_channel(CHANNEL_HEAD)

    def test_run_rejects_mixed_source_or_workflow_and_missing_steps(self):
        run = {
            "id": int(RUN_ID), "workflow_id": promotion.LINUX_WORKFLOW, "event": "workflow_dispatch",
            "status": "completed", "conclusion": "success", "head_branch": promotion.VALIDATION_REF,
            "head_sha": SOURCE, "repository": {"id": promotion.REPOSITORY_ID},
            "head_repository": {"id": promotion.REPOSITORY_ID}, "run_attempt": 1,
        }
        job = {"name": "regression", "conclusion": "success", "steps": [{"name": "Required", "conclusion": "success"}]}
        with patch.object(promotion, "api", side_effect=[run, {"jobs": [job]}]):
            self.assertEqual(promotion.require_run(RUN_ID, promotion.LINUX_WORKFLOW, SOURCE, "regression", ("Required",)), 1)
        for override in ({"head_sha": PREVIOUS_SOURCE}, {"workflow_id": promotion.WINDOWS_WORKFLOW}):
            with self.subTest(override=override), patch.object(promotion, "api", return_value={**run, **override}):
                with self.assertRaisesRegex(promotion.PromotionError, "not a successful validation of this source"):
                    promotion.require_run(RUN_ID, promotion.LINUX_WORKFLOW, SOURCE, "regression", ("Required",))
        incomplete_job = {**job, "steps": [{"name": "Required", "conclusion": "skipped"}]}
        with patch.object(promotion, "api", side_effect=[run, {"jobs": [incomplete_job]}]):
            with self.assertRaisesRegex(promotion.PromotionError, "missing passing validation steps"):
                promotion.require_run(RUN_ID, promotion.LINUX_WORKFLOW, SOURCE, "regression", ("Required",))

    def test_raw_release_evidence_rejects_matching_size_with_wrong_digest(self):
        verified = b'{"status":"passed"}'
        changed = b'{"status":"denied"}'
        self.assertEqual(len(verified), len(changed))
        asset = {"id": 104, "state": "uploaded", "size": len(verified),
                 "digest": "sha256:" + hashlib.sha256(verified).hexdigest()}
        with patch.object(promotion, "api", return_value=verified) as api:
            self.assertEqual(promotion.read_evidence(asset), {"status": "passed"})
            api.assert_called_once_with("/releases/assets/104", binary=True)
        with patch.object(promotion, "api", return_value=changed):
            with self.assertRaisesRegex(promotion.PromotionError, "size or SHA-256 mismatch"):
                promotion.read_evidence(asset)

    def test_post_seed_candidates_require_the_installed_updater_and_matching_bundle(self):
        bundle = {"sourceCommit": SOURCE, "sourceCommitIsBase": True, "sourceWorktreeDirty": False,
                  "distribution": "s5-qa", "version": "6.1.0", "runtime": "win-x64",
                  "releaseGate": "passed", "windowsRunId": RUN_ID}
        update = {key: True for key in (
            "nativeSettingsWindow", "nativeUpdateBrowserReady", "nativeUpdateBrowserFailureReproduced",
            "nativeUpdateBrowserRetryReady", "nativeWebView2Transport", "nativeSignInRoundTripFixture", "downloadVerified", "currentRejected",
            "parentWaitVerified", "installedAndVerified", "ownedSidecarShutdown", "qaDataAndProfileRetained",
            "hashMismatchRejected", "rollbackRejected", "productionBundleRejected", "windowsProcessStartChecked",
        )}
        update.update({"status": "passed", "transport": "synthetic-official-fixture", "windowsRunId": RUN_ID,
                       "downloadCount": 1, "reopenedStartup": {"status": "passed", "stage": "ready", "offline": True,
                                                               "qaSidecarExited": True}})
        smoke = {"checks": {"s5Update": update}}
        promotion.verify_updater(smoke, bundle, SOURCE, "6.1.0", RUN_ID)
        with self.assertRaisesRegex(promotion.PromotionError, "bundle does not match"):
            promotion.verify_updater(smoke, {**bundle, "windowsRunId": "102"}, SOURCE, "6.1.0", RUN_ID)
        window_only = {key: value for key, value in update.items() if key != "nativeUpdateBrowserReady"}
        for result in ({}, window_only, {**update, "nativeUpdateBrowserReady": False},
                       {**update, "nativeUpdateBrowserFailureReproduced": False}, {**update, "nativeUpdateBrowserRetryReady": False},
                       {**update, "nativeSignInRoundTripFixture": False}, {**update, "nativeSettingsWindow": False},
                       {**update, "hashMismatchRejected": False}):
            with self.subTest(result=result), self.assertRaisesRegex(promotion.PromotionError, "updater lifecycle did not pass"):
                promotion.verify_updater({"checks": {"s5Update": result}}, bundle, SOURCE, "6.1.0", RUN_ID)

    def test_customer_workspace_requires_the_installed_sidecar_mode_on_launch_and_reopen(self):
        digest = channel()["sha256"]
        offline = dict(status="passed", stage="ready", offline=True, qaSidecarExited=True, customerWorkspaceEnabled=False)
        live = dict(status="passed", consent="accept", stage="ready", offline=False, customerWorkspaceEnabled=True, workbenchClose="posted",
                    qaDatabase=True, qaWebView2=True, qaSidecarExited=True)
        customer = dict(declined=dict(status="passed", consent="decline"), accepted=live, reopened=live)
        recovery = dict(status="passed", sourceCommit=SOURCE, installerSha256=digest, numberedSlot=2,
                        bothOldPositionsPreserved=True, protectedStatePreserved=True, numberedUpgradeReusedWithPrimaryAvailable=True,
                        numberedTamperedShortcutRefused=True, numberedOwnedUninstallVerified=True)
        isolation = dict(status="passed", defaultPathFreshInstall=True, defaultPathUpgrade=True, productionSentinelsPreserved=True,
                         refusedProductionDestination=True, refusedLinkedQaDestination=True, qaDataRetained=True,
                         reinstallRetainedQaData=True, scanShortcutVerified=True, qaRelaunchVerified=True, sideBySideRecovery=recovery)
        checks = dict(shellStartup=offline, relaunch=offline, customerWorkspace=customer, installIsolation=isolation)
        smoke = dict(status="passed", distribution="s5-qa", sourceCommit=SOURCE, installerSha256=digest, checks=checks)
        promotion.verify_smoke(smoke, SOURCE, digest)
        for name, mode in (("accepted", False), ("reopened", "true")):
            changed = {**customer, name: {**live, "customerWorkspaceEnabled": mode}}
            with self.subTest(name=name), self.assertRaisesRegex(promotion.PromotionError, "customer workspace"):
                promotion.verify_smoke({**smoke, "checks": {**checks, "customerWorkspace": changed}}, SOURCE, digest)
        declined_close = {**customer, "accepted": {**live, "workbenchClose": "ambiguous"}}
        with self.assertRaisesRegex(promotion.PromotionError, "customer workspace accepted"):
            promotion.verify_smoke({**smoke, "checks": {**checks, "customerWorkspace": declined_close}}, SOURCE, digest)
        with self.assertRaisesRegex(promotion.PromotionError, "boundary"):
            promotion.verify_smoke({**smoke, "checks": {**checks, "shellStartup": {**offline, "customerWorkspaceEnabled": True}}},
                                   SOURCE, digest)

    def test_only_the_pinned_seed_can_be_published_without_updater_evidence(self):
        repo = {"id": promotion.REPOSITORY_ID, "full_name": promotion.REPOSITORY, "private": True}
        fields = ("version", "releaseId", "assetId", "assetName", "sha256", "bytes", "signingStatus", "downloadUrl", "draftUrl")
        asset = {key: value for key, value in channel().items() if key in fields}
        for source, needs_updater in ((promotion.LEGACY_SEED_SOURCE, False), (SOURCE, True)):
            args = SimpleNamespace(source=source, windows_run="102", linux_run=RUN_ID, publish=False)
            with self.subTest(source=source), patch.object(promotion, "api", return_value=repo), \
                 patch.object(promotion, "read_ref", side_effect=[source, None]), \
                 patch.object(promotion, "require_run", return_value=1), \
                 patch.object(promotion, "verify_draft", return_value=asset) as draft:
                self.assertEqual(promotion.promote(args)["sequence"], 1)
                draft.assert_called_once_with(args, 1, require_updater=needs_updater)

    def test_an_older_source_or_windows_run_is_rejected_before_ci_or_publication(self):
        prior = {**channel(), "sequence": 1, "sourceCommit": PREVIOUS_SOURCE}
        repo = {"id": promotion.REPOSITORY_ID, "full_name": promotion.REPOSITORY, "private": True}
        for comparison, message in (
            ({"status": "behind", "behind_by": 1, "ahead_by": 0, "merge_base_commit": {"sha": SOURCE}}, "not a strict descendant"),
            ({"status": "ahead", "behind_by": 0, "ahead_by": 1, "merge_base_commit": {"sha": PREVIOUS_SOURCE}}, "Windows run would roll back"),
        ):
            with self.subTest(comparison=comparison), \
                 patch.object(promotion, "api", side_effect=[repo, comparison]) as api, \
                 patch.object(promotion, "read_ref", side_effect=[SOURCE, CHANNEL_HEAD]), \
                 patch.object(promotion, "read_channel", return_value=prior):
                with self.assertRaisesRegex(promotion.PromotionError, message):
                    promotion.promote(SimpleNamespace(source=SOURCE, windows_run=prior["windowsRunId"], publish=True))
                self.assertEqual(api.call_args_list, [call(""), call(f"/compare/{PREVIOUS_SOURCE}...{SOURCE}?per_page=1")])

    def test_channel_change_before_writes_stops_promotion(self):
        with patch.object(promotion, "api") as api, \
             patch.object(promotion, "read_ref", side_effect=[SOURCE, "e" * 40]):
            with self.assertRaisesRegex(promotion.PromotionError, "channel moved"):
                promotion.advance(CHANNEL_HEAD, channel())
            api.assert_not_called()

    def test_publication_writes_both_channel_files_over_the_prior_tree_without_force(self):
        manifest = channel()
        old_tree = "e" * 40
        with patch.object(promotion, "api", side_effect=[{"tree": {"sha": old_tree}}, {"sha": "f" * 40},
                          {"sha": NEW_CHANNEL_HEAD, "parents": [{"sha": CHANNEL_HEAD}]}, {}]) as api, \
             patch.object(promotion, "read_ref", side_effect=[SOURCE, CHANNEL_HEAD, SOURCE, NEW_CHANNEL_HEAD]), \
             patch.object(promotion, "read_channel", return_value=manifest) as read_channel:
            promotion.advance(CHANNEL_HEAD, manifest)
        read_tree, create_tree, create_commit, update = api.call_args_list
        self.assertEqual(read_tree, call(f"/git/commits/{CHANNEL_HEAD}"))
        self.assertEqual(create_tree, call("/git/trees", method="POST", data={"base_tree": old_tree, "tree": [
            {"path": "channel.json", "mode": "100644", "type": "blob",
             "content": json.dumps(manifest, indent=2) + "\n"},
            {"path": "download.md", "mode": "100644", "type": "blob",
             "content": promotion.render_download_page(manifest)},
        ]}))
        self.assertEqual(create_commit, call("/git/commits", method="POST", data={
            "message": f"Promote S5 QA sequence 2 at {SOURCE}", "tree": "f" * 40, "parents": [CHANNEL_HEAD],
        }))
        read_channel.assert_called_once_with(NEW_CHANNEL_HEAD, require_download_page=True)
        self.assertEqual(update, call(f"/git/refs/heads/{promotion.CHANNEL_REF}", method="PATCH",
                                      data={"sha": NEW_CHANNEL_HEAD, "force": False}))


if __name__ == "__main__":
    unittest.main()
