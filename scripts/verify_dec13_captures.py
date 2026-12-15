"""One-time, read-only verification of the two December 13 Drive archives."""
import json
import os
from pathlib import Path
import re
import tempfile

import backup as engine
from drive_store import DriveError, safe_diagnostic
from targets import PROJECT, TARGET
from runtime import configure

CAPTURE_TIMES = {"core": "20261213T134152Z", "portal": "20261213T133646Z"}


def select_manifest(store, folder, owner, timestamp):
    if timestamp not in CAPTURE_TIMES.values():
        raise engine.GateError("CAPTURE_NOT_PINNED")
    matcher = re.compile(re.escape(engine.PREFIX + timestamp) + r"-[a-f0-9]{32}/complete\.json")
    keys = [item["Key"]
            for page in store.get_paginator("list_objects_v2").paginate(Bucket=folder, Prefix=engine.PREFIX, ExpectedBucketOwner=owner)
            for item in page.get("Contents", [])
            if matcher.fullmatch(item["Key"])]
    engine.require(len(keys) == 1, "CAPTURE_NOT_UNIQUE")
    with store.get_object(Bucket=folder, Key=keys[0], ExpectedBucketOwner=owner)["Body"] as body:
        manifest = json.loads(body.read(65537))
    archive_id = keys[0][len(engine.PREFIX):-len("/complete.json")]
    engine.require(manifest.get("project") == PROJECT and manifest.get("backup_id") == archive_id
                   and manifest.get("format") == 2, "CAPTURE_MANIFEST_MISMATCH")
    return manifest


def verify():
    engine.require(os.environ.get("GITHUB_EVENT_NAME") == "push"
                   and os.environ.get("GITHUB_REPOSITORY") == "asm114/adwaa-alsharq"
                   and os.environ.get("GITHUB_REF") == "refs/heads/ops/encrypted-daily-backup-20261024"
                   and os.environ.get("BACKUP_RESTORE_APPROVED") == "true",
                   "CAPTURE_SCOPE_NOT_APPROVED")
    engine.require(os.environ.get("BACKUP_STORAGE_PROVIDER") == "drive"
                   and all(os.environ.get(key) == "false" for key in
                           ("BACKUP_SCHEDULE_APPROVED", "BACKUP_DRIVE_RETENTION_APPROVED"))
                   and not any(os.environ.get(key) for key in
                               ("PGHOST", "PGPASSWORD", "BACKUP_STORAGE_API_KEY")),
                   "CAPTURE_UNSAFE_SCOPE")
    engine.require((os.environ.get("BACKUP_VERIFY_STORAGE_SERVICE") == "true") == (TARGET == "portal"),
                   "CAPTURE_STORAGE_SCOPE_MISMATCH")
    root = Path(engine.env("RUNNER_TEMP")).resolve()
    engine.require(not root.is_relative_to(Path.cwd().resolve()), "CAPTURE_TEMP_LOCATION_INVALID")
    # This repository intentionally uses reviewed folder/capacity defaults:
    # the protected environment doesn't define per-target Drive variables.
    configure()
    store, folder, owner = engine.storage()
    timestamp = CAPTURE_TIMES[TARGET]
    manifest = select_manifest(store, folder, owner, timestamp)
    with tempfile.TemporaryDirectory(prefix="adwaa-dec13-encrypted-", dir=root) as directory:
        engine.fetch_committed(store, folder, owner, manifest, directory)
        result = engine.isolated_restore(directory, manifest)
    engine.require(result.get("restore_verified") is True and result.get("storage_files_verified") is True
                   and (TARGET != "portal" or result.get("storage_service_restore_verified") is True),
                   "CAPTURE_VERIFICATION_INCOMPLETE")
    counts = {k: result[k] for k in ("tables_verified", "rows_verified", "sequences_verified",
                                     "storage_service_objects_verified") if k in result and type(result[k]) is int}
    return {"code": "PINNED_CAPTURE_RESTORE_VERIFIED", "target": TARGET, "capture_utc": timestamp,
            "storage_files_verified": True,
            "storage_service_restore_verified": result.get("storage_service_restore_verified") is True,
            "new_backup_created": False, "production_modified": False, **counts}


def main():
    try:
        print(json.dumps(verify()), flush=True)
        return 0
    except engine.RestoreError as error:
        report = {"code": error.code, "target": TARGET, "capture_utc": CAPTURE_TIMES[TARGET]}
        if hasattr(error, "postgres_diagnostics"):
            report["postgres_diagnostics"] = error.postgres_diagnostics
        if hasattr(error, "storage_service_diagnostic"):
            report["storage_service_diagnostic"] = error.storage_service_diagnostic
    except DriveError as error:
        report = {"code": safe_diagnostic(error), "target": TARGET}
    except engine.GateError as error:
        message = str(error)
        report = {"code": message if re.fullmatch(r"CAPTURE_[A-Z_]+", message) else "CAPTURE_GATE_FAILED",
                  "target": TARGET}
    except Exception:
        report = {"code": "CAPTURE_VERIFICATION_FAILED", "target": TARGET}
    print(json.dumps(report), flush=True)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
