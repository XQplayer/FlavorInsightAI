"""Synthetic, non-research fixtures for the read-only RI search builder."""

import csv
import gzip
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest


SPEC = importlib.util.spec_from_file_location("ri_builder", Path(__file__).parents[1] / "build_ri_search_dataset.py")


class RiDatasetTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.base = Path(self.temporary.name)
        self.source = self.base / "synthetic-source"
        self.source.mkdir()
        self.module = importlib.util.module_from_spec(SPEC)
        SPEC.loader.exec_module(self.module)

    def fixture(self, records=None):
        records = records or [
            ["10", "C64175", "64-17-5", "SYNTHETIC ethanol", "C2H6O", "1000.50", "Capillary", "Standard polar", "DB-Wax", '["SYNTHETIC condition", ""]'],
            ["20", "C64175", "64-17-5", "SYNTHETIC ethanol", "C2H6O", "500", "Capillary", "Standard non-polar", "DB-5", '["different SYNTHETIC method"]'],
            ["30", "U999", "", "SYNTHETIC unresolved", "", "", "", "Standard polar", "", '[]'],
        ]
        paths = self.module.INPUT_CSVS
        groups = [[row for row in records if row[7] == "Standard polar"], [row for row in records if row[7] == "Standard non-polar"],
                  [row for row in records if row[7] == "Semi-standard non-polar"],
                  [row for row in records if row[7] not in ["Standard polar", "Standard non-polar", "Semi-standard non-polar"]]]
        for relative, rows in zip(paths, groups):
            target = self.source / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            with target.open("w", encoding="utf-8", newline="") as stream:
                writer = csv.writer(stream, lineterminator="\n")
                writer.writerow(self.module.INPUT_FIELDS)
                writer.writerows(rows)
        with (self.source / "柱类别映射.csv").open("w", encoding="utf-8", newline="") as stream:
            writer = csv.writer(stream, lineterminator="\n")
            writer.writerow(["RawClass", "TargetClass", "RawRecordCount"])
            for label in ["Standard polar", "Standard non-polar"]:
                writer.writerow([label, label, sum(row[7] == label for row in records)])
            for label in sorted({row[7] for row in records} - {"Standard polar", "Standard non-polar"}):
                writer.writerow([label, label if label == "Semi-standard non-polar" else "(Excluded from three aggregates)", sum(row[7] == label for row in records)])
        (self.source / "固定相名称映射.csv").write_text("RawPhase,CanonicalPhase\nDB-Wax,DB-Wax\nDB-5,DB-5\n", encoding="utf-8")
        labels = {row[7] for row in records}
        class_review = {"raw_to_canonical": {label: label if label in self.module.CLASS_KEYS else None for label in labels}}
        (self.source / "柱类别映射审定.json").write_text(json.dumps(class_review), encoding="utf-8")
        (self.source / "固定相名称映射审定.json").write_text(json.dumps({"raw_to_canonical": {"DB-Wax": "DB-Wax", "DB-5": "DB-5"}}), encoding="utf-8")
        params = {"source_RI_sha256": "0" * 64}
        for key, name in [("class_mapping_sha256", "柱类别映射审定.json"), ("phase_mapping_sha256", "固定相名称映射审定.json")]:
            params[key] = hashlib.sha256((self.source / name).read_bytes()).hexdigest()
        (self.source / "构建参数.json").write_text(json.dumps(params), encoding="utf-8")
        with (self.source / "交付文件校验.csv").open("w", encoding="utf-8", newline="") as stream:
            writer = csv.writer(stream, lineterminator="\n")
            writer.writerow(["RelativePath", "Bytes", "SHA256"])
            for file in sorted(self.source.rglob("*")):
                if file.is_file() and file.name != "交付文件校验.csv":
                    writer.writerow([file.relative_to(self.source).as_posix(), file.stat().st_size, hashlib.sha256(file.read_bytes()).hexdigest()])
        return records

    def build(self, **kwargs):
        return self.module.build_dataset(self.source, self.base / "stage", self.base / "audit", **kwargs)

    def test_two_valid_rows_one_unresolved_have_complete_lineage_and_immutable_inputs(self):
        self.fixture()
        before = {str(file): hashlib.sha256(file.read_bytes()).hexdigest() for file in self.source.rglob("*") if file.is_file()}
        self.assertEqual(before[str(self.source / self.module.INPUT_CSVS[0])], "b51ead9f87d50179980c25219c91b68135e9600afe859d5fe301518d98f64afe")
        manifest = self.build(expected_rows=3)
        self.assertEqual(manifest["rawRecordCount"], 3)
        self.assertEqual(manifest["recordCount"], 2)
        self.assertEqual(manifest["rejectedRecordCount"], 1)
        self.assertEqual(manifest["casCount"], 1)
        self.assertEqual(before, {str(file): hashlib.sha256(file.read_bytes()).hexdigest() for file in self.source.rglob("*") if file.is_file()})
        ledger = [json.loads(line) for line in (self.base / "audit" / "lineage.jsonl").read_text(encoding="utf-8").splitlines()]
        self.assertEqual({entry["sourceOffset"] for entry in ledger}, {"10", "20", "30"})
        self.assertEqual(sum(entry["decision"] == "accepted" for entry in ledger), 2)
        self.assertIn("missing_cas", [entry.get("reason") for entry in ledger])
        shard = manifest["shards"][self.module.shard_key("64-17-5")]
        self.assertTrue(shard["file"].endswith(".json.gz.bin"), "opaque suffix prevents HTTP servers from transparently decoding the gzip before integrity verification")
        raw = (self.base / "stage" / shard["file"]).read_bytes()
        self.assertEqual(hashlib.sha256(raw).hexdigest(), shard["sha256"])
        decoded = gzip.decompress(raw)
        self.assertEqual(len(decoded), shard["uncompressedBytes"])
        records = json.loads(decoded)["recordsByCas"]["64-17-5"]
        self.assertEqual([record["ri"] for record in records], ["1000.50", "500"])
        self.assertEqual({record["polarity"] for record in records}, {"polar", "nonpolar"})
        self.assertEqual(records[0]["conditionsRaw"], ["SYNTHETIC condition", ""])

    def test_an_altered_source_fails_the_pinned_byte_hash(self):
        self.fixture()
        relative = self.module.INPUT_CSVS[0]
        pinned = hashlib.sha256((self.source / relative).read_bytes()).hexdigest()
        with (self.source / relative).open("a", encoding="utf-8") as stream:
            stream.write("\n")
        with self.assertRaisesRegex(ValueError, "INPUT_HASH_MISMATCH"):
            self.build(expected_input_hashes={relative: pinned})

    def test_conflicting_duplicate_source_offsets_stop_promotion(self):
        rows = self.fixture()
        rows[1][0] = "10"
        self.fixture(rows)
        with self.assertRaisesRegex(ValueError, "CONFLICTING_SOURCE_OFFSET"):
            self.build()
        self.assertFalse((self.base / "stage" / "manifest.json").exists())

    def test_identical_projection_is_not_an_additional_observation(self):
        rows = self.fixture()
        rows.append(rows[0].copy())
        self.fixture(rows)
        manifest = self.build(expected_rows=4)
        self.assertEqual(manifest["recordCount"], 2)
        self.assertEqual(manifest["duplicateProjectionCount"], 1)
        self.assertEqual(manifest["rejectedRecordCount"], 1)

    def test_unclassified_source_and_distinct_phase_suffix_are_preserved(self):
        rows = self.fixture()
        rows.append(["40", "C64175", "64-17-5", "SYNTHETIC ethanol", "C2H6O", "1234", "Capillary", "Standard semi-polar", "DB-Wax Etr", '["SYNTHETIC unknown method"]'])
        self.fixture(rows)
        manifest = self.build(expected_rows=4)
        meta = manifest["shards"][self.module.shard_key("64-17-5")]
        records = json.loads(gzip.decompress((self.base / "stage" / meta["file"]).read_bytes()))["recordsByCas"]["64-17-5"]
        self.assertEqual(records[-1]["polarity"], "unclassified")
        self.assertEqual(records[-1]["columnClass"], "Standard semi-polar")
        self.assertEqual(records[-1]["columnGroup"], "DB-Wax Etr")

    def test_bad_checksum_and_missing_ri_are_rejected_not_replaced_with_zero(self):
        self.assertFalse(self.module.valid_cas("064-17-5"), "leading-zero CAS aliases must not disagree with client validation")
        self.assertFalse(self.module.valid_cas("64-1\u0667-5"), "Unicode digits must not produce a client-incompatible CAS shard")
        rows = self.fixture()
        rows[0][2] = "64-17-6"
        rows[1][5] = ""
        self.fixture(rows)
        manifest = self.build(expected_rows=3)
        self.assertEqual(manifest["recordCount"], 0)
        self.assertEqual(manifest["rejectedRecordCount"], 3)
        reasons = (self.base / "audit" / "lineage.jsonl").read_text(encoding="utf-8")
        self.assertIn("invalid_cas", reasons)
        self.assertIn("invalid_ri", reasons)

    def test_count_mismatch_and_source_output_collision_stop_promotion(self):
        self.fixture()
        with self.assertRaisesRegex(ValueError, "SOURCE_OUTPUT_COLLISION"):
            self.module.build_dataset(self.source, self.source / "output", self.base / "audit")
        with self.assertRaisesRegex(ValueError, "SOURCE_ROW_COUNT_MISMATCH"):
            self.build(expected_rows=4)
        self.assertFalse((self.base / "stage" / "manifest.json").exists())


if __name__ == "__main__":
    unittest.main()
