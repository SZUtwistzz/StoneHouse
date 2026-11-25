import hashlib
import importlib.util
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location("release", Path(__file__).with_name("workbench-release.py"))
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


class ReleaseTests(unittest.TestCase):
    def test_archives_optional_qq_main_template_only_when_checksummed(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            bundle, releases = base / "upload", base / "releases"
            bundle.mkdir()
            releases.mkdir()
            image = "sha256:" + "a" * 64
            live = {"Image": image, "Mounts": []}
            release.save_state(releases, {"current": "old", "previous": None})
            template = "compose.qq-main.yaml"
            for name in release.BUNDLE_FILES:
                (bundle / name).write_bytes(b"sample")
            (bundle / "release.json").write_text(json.dumps({"platform": "linux/amd64", "images": {"workbench": image}}))
            manifest = bundle / "SHA256SUMS"
            previous = "".join(f"{release.file_digest(bundle / name)}  {name}\n" for name in release.BUNDLE_FILES)
            manifest.write_text(previous)
            (bundle / ".env.qq-main").write_text("synthetic-private-marker")
            def upload_copy(destination):
                members = "\n".join(("SHA256SUMS", *release.bundle_files(bundle))) + "\n"
                archive = subprocess.run(["tar", "-C", str(bundle), "-cf", "-", "-T", "-"],
                                         input=members.encode(), capture_output=True, check=True).stdout
                destination.mkdir()
                subprocess.run(["tar", "-C", str(destination), "-xf", "-"], input=archive, check=True)
                self.assertFalse((destination / ".env.qq-main").exists())
                self.assertEqual(release.verify_bundle(destination), release.verify_bundle(bundle))
                return destination
            with patch.object(release, "run"), patch.object(release, "inspect_image", return_value={"Os":"linux", "Architecture":"amd64"}), \
                    patch.object(release, "PRIVATE", base / "private"), patch.object(release, "check_compatibility"):
                old = release.install_bundle(base, releases, upload_copy(base / "legacy-copy"), live)
                self.assertFalse((releases / old / template).exists())
                (bundle / template).write_bytes(b"version-specific template")
                with self.assertRaises(ValueError):
                    release.verify_bundle(bundle)
                manifest.write_text(previous + f"{release.file_digest(bundle / template)}  {template}\n")
                new = release.install_bundle(base, releases, upload_copy(base / "new-copy"), live)
                self.assertNotEqual(old, new)
                self.assertEqual((releases / new / template).read_bytes(), b"version-specific template")
                self.assertFalse((base / template).exists())
                self.assertEqual(release.read_state(releases)["current"], "old")
                (bundle / template).write_bytes(b"altered")
                with self.assertRaises(ValueError):
                    release.verify_bundle(bundle)
                (bundle / template).unlink()
                with self.assertRaises(ValueError):
                    release.verify_bundle(bundle)

    def test_interrupted_cutover_recovers_committed_configuration_even_with_same_image(self):
        with tempfile.TemporaryDirectory() as tmp:
            releases = Path(tmp) / "releases"
            folder = releases / "committed"
            folder.mkdir(parents=True)
            image = "sha256:" + "a" * 64
            (folder / "release.json").write_text(json.dumps({"images": {"workbench": image}}))
            release.save_state(releases, {"current": "committed", "previous": "previous"})
            def container(directory):
                return {"Image": image, "State": {"Running": True},
                        "Config": {"Labels": {"com.docker.compose.project.config_files": str(directory / "compose.yaml")}}}
            good = container(folder)
            for observed in (None, container(releases / "uncommitted"), good):
                boot = Mock()
                inspect = Mock(side_effect=[observed, good])
                self.assertEqual(release.reconcile_active(releases, inspect, boot), good)
                self.assertEqual(boot.call_count, int(observed != good))
                if observed != good:
                    boot.assert_called_once_with(releases, "committed")

    def test_rejects_modified_archive_before_loading_an_image(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            for name in release.BUNDLE_FILES:
                (directory / name).write_bytes(b"original")
            checks = "".join(f"{hashlib.sha256(b'original').hexdigest()}  {name}\n" for name in release.BUNDLE_FILES)
            (directory / "SHA256SUMS").write_text(checks)
            self.assertEqual(release.verify_bundle(directory), hashlib.sha256(checks.encode()).hexdigest())
            (directory / "images.tar.gz").write_bytes(b"corrupt")
            with self.assertRaises(ValueError):
                release.verify_bundle(directory)

    def test_failed_cutover_restarts_old_image_and_retains_rollback_point(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            state = {"current": "old", "previous": "older"}
            release.save_state(directory, state)
            boot = Mock(side_effect=[RuntimeError("unhealthy"), None])
            with self.assertRaises(RuntimeError):
                release.switch(directory, state, "candidate", boot)
            self.assertEqual([call.args[0] for call in boot.call_args_list], ["candidate", "old"])
            self.assertEqual(release.read_state(directory), state)

    def test_success_and_same_release_retry_preserve_matching_previous_config(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            state = {"current": "old", "previous": None}
            release.save_state(directory, state)
            boot = Mock()
            release.switch(directory, state, "candidate", boot)
            first = release.read_state(directory)
            self.assertEqual(first, {"current": "candidate", "previous": "old"})
            release.switch(directory, first, "candidate", boot)
            self.assertEqual(release.read_state(directory), first)
            self.assertEqual(boot.call_count, 1)


if __name__ == "__main__":
    unittest.main()
