"""Build lazy RI search shards from user-provided plain CSV exports, read-only.

Never reads native libraries, spectra, programs, credentials or unrelated files.
Outputs are staged separately; a manifest is written only after integrity gates pass.
"""

import argparse
from collections import Counter, defaultdict
import csv
from decimal import Decimal, InvalidOperation
import gzip
import hashlib
import json
from pathlib import Path
import re


DATASET_VERSION = "nist23-ri-20261224-v1"
INPUT_FIELDS = ["SourceOffset", "RI_ID", "CAS", "Name", "Formula", "RI", "ColumnFormat", "ColumnClass", "StationaryPhase", "RemainingOriginalFields_JSON"]
INPUT_CSVS = [
    "01_柱类别汇总库/Standard_polar/raw_records.csv",
    "01_柱类别汇总库/Standard_non-polar/raw_records.csv",
    "01_柱类别汇总库/Semi-standard_non-polar/raw_records.csv",
    "未归入三大类别的原始记录.csv",
]
CLASS_KEYS = {"Standard polar": "polar", "Standard non-polar": "nonpolar", "Semi-standard non-polar": "semi_nonpolar"}
RIGHTS_NOTE = "User-provided NIST23 RI exports. Commercial source restrictions apply; public redistribution rights were not independently verified. No spectra or native libraries are included."


def sha256_file(path):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def valid_cas(value):
    if not re.fullmatch(r"[1-9][0-9]{1,6}-[0-9]{2}-[0-9]", value):
        return False
    digits = value.replace("-", "")
    return sum(int(digit) * weight for weight, digit in enumerate(reversed(digits[:-1]), 1)) % 10 == int(digits[-1])


def shard_key(cas):
    return f"{int(cas.replace('-', '')) % 256:02x}"


def read_csv(path):
    with Path(path).open("r", encoding="utf-8-sig", newline="") as stream:
        yield from csv.DictReader(stream)


def build_dataset(source_root, stage_dir, audit_dir, *, expected_rows=None, expected_input_hashes=None, dataset_version=DATASET_VERSION):
    source_root, stage_dir, audit_dir = (Path(path).resolve() for path in [source_root, stage_dir, audit_dir])
    if any(target == source_root or source_root in target.parents for target in [stage_dir, audit_dir]):
        raise ValueError("SOURCE_OUTPUT_COLLISION")
    if stage_dir == audit_dir or stage_dir in audit_dir.parents or audit_dir in stage_dir.parents:
        raise ValueError("STAGE_AUDIT_COLLISION")
    expected_input_hashes = expected_input_hashes or {}
    names = [*INPUT_CSVS, "柱类别映射.csv", "固定相名称映射.csv", "构建参数.json", "柱类别映射审定.json", "固定相名称映射审定.json", "交付文件校验.csv"]
    inputs = []
    for name in names:
        file = source_root / name
        digest = sha256_file(file)
        if name in expected_input_hashes and digest != expected_input_hashes[name]:
            raise ValueError(f"INPUT_HASH_MISMATCH: {name}")
        inputs.append({"path": name, "sha256": digest, "bytes": file.stat().st_size})
    delivery = {row["RelativePath"].replace("\\", "/"): row for row in read_csv(source_root / "交付文件校验.csv")}
    for item in inputs[:-1]:
        declared = delivery.get(item["path"])
        if not declared or declared["SHA256"].lower() != item["sha256"] or int(declared["Bytes"]) != item["bytes"]:
            raise ValueError(f"DELIVERY_CHECKSUM_MISMATCH: {item['path']}")
    params = json.loads((source_root / "构建参数.json").read_text(encoding="utf-8-sig"))
    source_hash = params.get("source_RI_sha256", "")
    if not re.fullmatch(r"[a-f0-9]{64}", source_hash):
        raise ValueError("INVALID_SOURCE_RI_HASH")
    # The source delivery checksum ledger identifies these as adjudication-JSON
    # byte hashes, NOT the two CSV hashes. Validate the right objects explicitly.
    for key, index in [("class_mapping_sha256", 7), ("phase_mapping_sha256", 8)]:
        if params.get(key) != inputs[index]["sha256"]:
            raise ValueError(f"MAPPING_HASH_MISMATCH: {key}")
    class_rows = list(read_csv(source_root / "柱类别映射.csv"))
    classes = {row["RawClass"]: row["TargetClass"] for row in class_rows}
    expected_classes = {row["RawClass"]: int(row["RawRecordCount"]) for row in class_rows}
    phases = {row["RawPhase"]: row["CanonicalPhase"] for row in read_csv(source_root / "固定相名称映射.csv")}
    class_review = json.loads((source_root / "柱类别映射审定.json").read_text(encoding="utf-8-sig"))
    phase_review = json.loads((source_root / "固定相名称映射审定.json").read_text(encoding="utf-8-sig"))
    if {key: value if value in CLASS_KEYS else None for key, value in classes.items()} != class_review["raw_to_canonical"]:
        raise ValueError("CLASS_CSV_REVIEW_MISMATCH")
    if phases != phase_review["raw_to_canonical"]:
        raise ValueError("PHASE_CSV_REVIEW_MISMATCH")
    for directory in [stage_dir, audit_dir]:
        if directory.exists() and any(directory.iterdir()):
            raise ValueError(f"OUTPUT_NOT_EMPTY: {directory}")
        directory.mkdir(parents=True, exist_ok=True)
    buckets = defaultdict(lambda: defaultdict(list))
    seen_offsets = {}
    source_classes, accepted_classes, rejected = Counter(), Counter(), Counter()
    counts = {"rawRecordCount": 0, "recordCount": 0, "duplicateProjectionCount": 0}
    with (audit_dir / "lineage.jsonl").open("x", encoding="utf-8", newline="\n") as ledger:
        for input_index, name in enumerate(INPUT_CSVS):
            file_rows = 0
            with (source_root / name).open("r", encoding="utf-8-sig", newline="") as stream:
                reader = csv.DictReader(stream)
                if reader.fieldnames != INPUT_FIELDS:
                    raise ValueError(f"UNEXPECTED_CSV_SCHEMA: {name}")
                for row_number, row in enumerate(reader, 2):
                    file_rows += 1
                    counts["rawRecordCount"] += 1
                    raw_class = row["ColumnClass"]
                    source_classes[raw_class] += 1
                    offset = row["SourceOffset"]
                    if not re.fullmatch(r"[0-9]+", offset):
                        raise ValueError(f"INVALID_SOURCE_OFFSET: {name}:{row_number}")
                    fingerprint = hashlib.sha256(json.dumps(row, ensure_ascii=False, separators=(",", ":")).encode("utf-8")).digest()
                    entry = {"sourceInput": input_index, "sourceRow": row_number, "sourceOffset": offset, "riId": row["RI_ID"]}
                    if offset in seen_offsets:
                        if seen_offsets[offset] != fingerprint:
                            raise ValueError(f"CONFLICTING_SOURCE_OFFSET: {offset}")
                        counts["duplicateProjectionCount"] += 1
                        entry.update(decision="duplicate_projection", reason="same_source_record")
                    else:
                        seen_offsets[offset] = fingerprint
                        cas = row["CAS"].strip()
                        reason = "missing_cas" if not cas else "invalid_cas" if not valid_cas(cas) else None
                        try:
                            numeric_ri = Decimal(row["RI"])
                            if not numeric_ri.is_finite() or numeric_ri <= 0:
                                raise InvalidOperation
                        except (InvalidOperation, ValueError):
                            reason = reason or "invalid_ri"
                        try:
                            conditions = json.loads(row["RemainingOriginalFields_JSON"])
                        except (ValueError, TypeError) as error:
                            raise ValueError(f"INVALID_CONDITIONS_JSON: {name}:{row_number}") from error
                        if not isinstance(conditions, list) or not all(isinstance(value, str) for value in conditions):
                            raise ValueError(f"INVALID_CONDITIONS_SCHEMA: {name}:{row_number}")
                        polarity = CLASS_KEYS.get(classes.get(raw_class), "unclassified")
                        if input_index < 3 and polarity != ["polar", "nonpolar", "semi_nonpolar"][input_index]:
                            raise ValueError(f"INPUT_CLASS_MISMATCH: {name}:{row_number}")
                        if reason:
                            rejected[reason] += 1
                            entry.update(decision="rejected", reason=reason, cas=cas)
                        else:
                            record = {
                                "id": f"ri:{offset}", "cas": cas, "riId": row["RI_ID"], "sourceOffset": offset,
                                "sourceInput": input_index, "sourceRow": row_number, "name": row["Name"], "formula": row["Formula"],
                                "ri": row["RI"], "polarity": polarity, "columnClass": raw_class,
                                "stationaryPhase": row["StationaryPhase"], "columnGroup": phases.get(row["StationaryPhase"], row["StationaryPhase"]),
                                "columnFormat": row["ColumnFormat"], "conditionsRaw": conditions,
                            }
                            if row["CAS"] != cas:
                                record["casOriginal"] = row["CAS"]
                            buckets[shard_key(cas)][cas].append((int(offset), json.dumps(record, ensure_ascii=False, separators=(",", ":"))))
                            counts["recordCount"] += 1
                            accepted_classes[polarity] += 1
                            entry.update(decision="accepted", cas=cas, id=record["id"])
                    ledger.write(json.dumps(entry, ensure_ascii=False, separators=(",", ":")) + "\n")
            inputs[input_index]["rows"] = file_rows
    if expected_rows is not None and counts["rawRecordCount"] != expected_rows:
        raise ValueError(f"SOURCE_ROW_COUNT_MISMATCH: {counts['rawRecordCount']} != {expected_rows}")
    if dict(source_classes) != expected_classes:
        raise ValueError(f"SOURCE_CLASS_COUNTS_MISMATCH: {dict(source_classes)} != {expected_classes}")
    shards = {}
    for key, compounds in sorted(buckets.items()):
        groups = [json.dumps(cas) + ":[" + ",".join(value for _, value in sorted(records)) + "]" for cas, records in sorted(compounds.items())]
        payload = ('{"schemaVersion":1,"datasetVersion":' + json.dumps(dataset_version) + ',"recordsByCas":{' + ",".join(groups) + "}}").encode("utf-8")
        compressed = gzip.compress(payload, compresslevel=9, mtime=0)
        # .bin prevents static hosts from setting Content-Encoding:gzip and
        # transparently decoding bytes before the browser can verify the hash.
        filename = f"{key}.json.gz.bin"
        (stage_dir / filename).write_bytes(compressed)
        shards[key] = {"file": filename, "sha256": hashlib.sha256(compressed).hexdigest(), "bytes": len(compressed), "uncompressedBytes": len(payload), "records": sum(map(len, compounds.values())), "casCount": len(compounds)}
    for item in inputs:
        if sha256_file(source_root / item["path"]) != item["sha256"]:
            raise ValueError(f"SOURCE_CHANGED_DURING_BUILD: {item['path']}")
    if sum(shard["records"] for shard in shards.values()) != counts["recordCount"]:
        raise ValueError("OUTPUT_RECORD_COUNT_MISMATCH")
    manifest = {
        "schemaVersion": 1, "datasetVersion": dataset_version, "sourceLabel": "NIST23 RI · user-separated exports",
        "sourceRightsNote": RIGHTS_NOTE, "sourceRiSha256": source_hash,
        "sourceRiHashVerification": "Provided by the existing export metadata; native library not accessed by this build.",
        **counts, "rejectedRecordCount": sum(rejected.values()), "rejectionReasons": dict(rejected),
        "casCount": sum(shard["casCount"] for shard in shards.values()), "polarityCounts": dict(accepted_classes),
        "sourceClassCounts": dict(source_classes), "sourceFiles": inputs, "shards": shards,
        "notes": ["Individual source observations; no averaging, outlier removal or method/temperature pooling.",
                  "Semi-standard non-polar is preserved as a source classification, not relabelled semi-polar.",
                  "SP source alias follows the provided class adjudication; source exports flag VF-17MS/DB-17ms context. No chemical polarity is inferred from a phase name.",
                  "Conditions are preserved as the original unnamed array; no experimental-field dictionary is inferred.",
                  "sourceRow is the CSV record number with the header numbered 1. Counts are observations, not independent compounds or publications.",
                  "Class and stationary-phase directories overlap; only the three class files plus the unclassified file are ingested."],
    }
    (audit_dir / "audit-summary.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    # Last file is the promotion marker. Failed builds never receive a manifest.
    (stage_dir / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-root", required=True, type=Path)
    parser.add_argument("--stage-dir", required=True, type=Path)
    parser.add_argument("--audit-dir", required=True, type=Path)
    parser.add_argument("--expected-rows", type=int, default=491790)
    parser.add_argument("--expected-input-manifest", type=Path)
    args = parser.parse_args()
    expected = None
    if args.expected_input_manifest:
        expected = {item["path"]: item["sha256"] for item in json.loads(args.expected_input_manifest.read_text(encoding="utf-8"))["sourceFiles"]}
    result = build_dataset(args.source_root, args.stage_dir, args.audit_dir, expected_rows=args.expected_rows, expected_input_hashes=expected)
    print(json.dumps({key: result[key] for key in ["datasetVersion", "rawRecordCount", "recordCount", "rejectedRecordCount", "casCount"]}, ensure_ascii=False))


if __name__ == "__main__":
    main()
