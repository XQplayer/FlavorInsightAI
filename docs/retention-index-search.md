# RI source records in compound retrieval

## Reading the interface

The compound overview opens with **Standard polar** selected. The summary lists
up to three actual RI observations with their stationary-phase group; additional
observations are counted, not averaged. If no polar observation exists, the
interface explicitly says so and does not substitute nonpolar values.

Two selectable grouping dimensions use the same observations:

- **By source polarity class**: Standard polar, Standard non-polar,
  Semi-standard non-polar, and unclassified.
- **By stationary phase / column**: the reviewed phase groups, retaining the
  current source-class filter. Switching dimensions resets the phase filter to
  all phases. Choose all source classes to compare every record for a phase.

Semi-standard non-polar is the source label, not a synonym for semi-polar.
Other original labels, including Standard semi-polar, remain visible in
unclassified records rather than being silently reassigned. Original phase
spellings and reviewed group names are both available. DB-5 and DB-5MS, or
DB-Wax and DB-Wax Etr, are not chemically collapsed into one column.

Each table starts with at most 25 observations. “Show 25 more” changes only
visible disclosure, not the export scope. Source details preserve RI text,
native ID, offset, CSV record number, original class and phase, and the ordered
raw experimental-field array. Positions in that array are not presented as a
verified temperature/method/reference dictionary. Short source reference codes
are not expanded into invented literature citations.

Loading, successful retrieval, checked-no-data, and failure are distinct states.
A failed request is not evidence of absence. A CAS change resets the RI filter
to polar and prevents the previous compound's late response being displayed.

## Three export choices

1. Existing compact and detailed **threshold CSVs** append six RI columns:
   retrieval status; polar, nonpolar and semi-standard-nonpolar individual-value
   summaries; total source-observation count; and dataset version. Threshold
   rows, units and filtering semantics are unchanged. There is no threshold × RI
   Cartesian product. Failed or not-yet-known RI counts remain blank, not zero.
2. **Export RI details CSV (all matched compounds)** retrieves all exact CAS
   identities matched by the query, regardless of the selected RI phase or
   legacy medium filter. It emits one source RI observation per row. Checked
   no-data and failed compounds receive explicit status rows. Preparing a new
   query cancels a pending old-query download.
3. **Download current filtered RI CSV** exports all matching RI observations
   for the displayed CAS and current class/phase filter, not merely the visible
   25. An empty filter yields headers only, never a false claim that the CAS has
   no observations anywhere in the dataset.

RI detail CSVs include canonical CAS, original CAS text, original RI and column
metadata, raw conditions as JSON, source input/CSV row/offset, native RI ID,
dataset version, source label and status. Text cells are protected against
spreadsheet formula prefixes; CSV quoting preserves commas, quotes and newlines.

## Resource and provenance

Dataset version: `nist23-ri-20261224-v1`. Inputs are the four nonoverlapping
category/unclassified CSV files, never the phase-directory copies as well.
491,790 source observations reconcile to:

| Result | Observations |
| --- | ---: |
| Valid exact-CAS observations made searchable | 342,157 |
| No CAS; retained in local lineage, not guessed from names | 149,633 |
| Duplicate source offsets counted twice | 0 |

Searchable observations cover 56,568 CAS identities: 80,567 polar, 95,539
nonpolar, 165,730 semi-standard-nonpolar and 321 unclassified observations.
These are observation counts, not independent publications or experimental
replicates. No new median, curated reference value or applicability assessment
is produced.

The builder verifies consumed bytes against the supplied delivery ledger and
the adjudication-JSON hashes, checks CSV/JSON mapping agreement and source-class
counts, and rechecks source hashes after processing. Conflicting offsets or
other integrity mismatches stop manifest promotion. The delivered ledger is
unsigned: consistency with it is not independent authentication of NIST or
verification of scientific accuracy. The native-library source hash is retained
from existing metadata; the native library itself is never read by this build.

256 independently hashed gzip payloads, about16 MB together, are lazy-loaded by
exact CAS. The suffix `.json.gz.bin` keeps static hosts from attaching an extra
HTTP gzip decoding layer before compressed-byte integrity verification. Version,
counts, byte lengths, hashes and source provenance are in the manifest; resource
paths are fixed, not selected by arbitrary source fields. Browser support for
Web Crypto and native gzip decompression is required; unsupported browsers show
an explicit failure. Successful payloads use a bounded cache; failed requests
are not cached as successful no-data results.

The resource contains only user-separated RI numerical observations and necessary
metadata, no native library, spectrum peak arrays, unrelated experiment files
or conversion tools. Commercial-source restrictions were shown to the user, who
explicitly instructed uploading the separated exports. Independent public
redistribution rights were not supplied or verified. The manifest/UI retain this
limitation; the resource is not represented as openly licensed.

## Local verification and safe rebuild

The raw-source directory is read-only. Build into new, empty stage/audit
directories outside it; never overwrite the source or an existing resource:

```powershell
python scripts/build_ri_search_dataset.py --source-root '<separated-export-root>' --stage-dir '_local/ri-stage-new' --audit-dir '_local/ri-audit-new' --expected-rows 491790
python -m unittest scripts.tests.test_ri_search_dataset -v
cd frontend
pnpm run test:search-workbench
pnpm run build
pnpm run test:e2e:ri
pnpm run test:e2e:proxy-warmup
```

The synthetic builder fixture is explicitly labelled and has a pinned source
checksum, two valid source observations and one unresolved observation. Tests
also cover altered-source rejection, duplicate/conflicting offsets, invalid
identities and missing RI. Real data acceptance is separate from these synthetic
tests. A change to the resource contents requires a new dataset version and
independent data validation, not replacement of bytes under an existing version.
