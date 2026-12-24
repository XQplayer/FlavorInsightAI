# RI search integration plan

Date: 2026-12-24. Baseline: c4b1b23cd58b2ee77d8286b03d47c9bd45efb9e5.

## Scope and routing

Primary route: database/API data integration, L3 implementation plus L4 production release. Frontend and scientific-data-integrity gates also apply. The user requests the already-separated RI exports under `F:\deepseek-harness\NIST23`, two selectable grouping dimensions, polar RI by default in compound summaries, linked retrieval exports, and publication together with the existing proxy-warmup change after acceptance.

Skills actually loaded: flavor-data-integrity and flavor-gcms-processing. Superpowers is unavailable in this session; use the repository's written-contract, tests-first, independent-review and acceptance gates as a documented fallback. No GC-MS Stage 0–6 algorithm is in scope.

The worktree contains the user's requested, already-tested proxy-warmup changes. Preserve those changes and review the combined release explicitly. No unrelated source, source research files, secrets, native database, mass-spectrum arrays or conversion programs may be published.

## Publication instruction and source boundary

The supplied export documentation warns that commercial-library redistribution requires permission. The user was explicitly informed and instructed: “直接按照我分离好的进行上传，以供检索”. This authorizes the requested upload operation, not a representation that third-party redistribution rights have been independently verified. Record the source restriction and instruction transparently. Process only user-provided plain RI numerical exports and necessary column/source metadata; do not access/decrypt/extract protected original libraries. Exclude spectra, credentials, and unrelated experiment files.

## Data contract

- Read the already-exported raw_records.csv files and the existing column/phase mapping tables read-only. Hash all inputs actually consumed; stage derived outputs separately.
- The two directory layers overlap. Never count category and phase copies as independent observations. Deduplicate using the original source offset, verifying that overlapping payloads agree; fail promotion on conflicts.
- Associate searchable records only through validated exact CAS. Keep unresolved or invalid identities in an audit/rejection ledger, never guess by name or convert native C/U/R identifiers into CAS.
- Preserve RI text, native identifier, source offset, original class, original stationary-phase name, column format and remaining experimental fields. Preserve unclassified records, missing phase and ambiguous conditions explicitly.
- Classes remain Standard polar, Standard non-polar, Semi-standard non-polar, or unclassified. Do not relabel Semi-standard non-polar as a scientifically equivalent “semi-polar” category.
- Do not recalculate or silently adopt cross-method medians as a method-specific standard. The UI must display attributable individual records, not a newly invented universal RI.
- Large data must be lazy-loaded by exact CAS, not bundled into the main JavaScript. Version/hash/size/count metadata and a reproducible read-only builder are required. No single giant source/native binary is added to Git.
- Compressed payloads use the opaque suffix `.json.gz.bin`. Browser acceptance found that static hosts can attach `Content-Encoding: gzip` to `.gz` files, transparently changing fetch bytes before integrity verification. The opaque suffix preserves compressed-byte hashing without weakening verification or altering any scientific record.
- The supplied construction metadata's class/phase hash keys identify the adjudication JSON files, not CSV files. Verify those exact JSON bytes, verify each CSV against its delivery-ledger entry, and compare mapping content explicitly; do not conflate file-byte hashes and semantic hashes.

## UI and export contract

- Add a shared RI adapter and evidence component to the compound overview; preserve the eight existing dossier chapters.
- Provide accessible grouping controls: by source polarity class, or by stationary-phase/column group. Default selection is polar; retain original phase and class labels and show unknown values explicitly.
- Default polar summary lists real polar record values with phase/condition context; if none exist, state no polar records. Never fall back to nonpolar while labelling it polar.
- Group switching does not create/remove/average records and must not alter the original threshold results.
- Lookup states: loading, ready, no_data and failed remain distinct. Abort/stale ownership protects rapid candidate/query changes.
- Both existing compact and detailed CSV exports associate RI by exact compound CAS without a threshold × RI Cartesian product. Include an explicit RI status, polar summary and traceable detail or a separately downloadable one-record-per-row RI CSV. Export must fetch the requested CAS data rather than accidentally using another selected compound's stale data.
- RI filter controls affect the RI view only unless a separately labelled export-current-filter action is used. Clearly identify all-record vs filtered export.

## Acceptance and release

1. Pin labelled synthetic fixtures with valid/invalid/blank records, duplicate offsets, conflicting duplicates and known source checksum; verify immutable source hashes and full accepted/rejected lineage. Check invalid CAS, unknown classes/phase, missing/invalid RI and preservation of original values.
2. Validate real-source counts against the existing index, source overlap deduplication, exact-CAS examples, record/column class preservation, output hashes and no sensitive paths/fields. Fail on mismatch, missing records or conflicts.
3. Test shared model, default polar/no-polar state, two group dimensions and filters, exact-CAS isolation, asynchronous ownership, CSV round-trip and header alignment. Preserve existing threshold export row semantics.
4. Run affected platform/search/book/RI/shimadzu/analysis and Python checks, frozen install, dependency audit, lint/build. Document limitations and warnings separately from passes.
5. Real-browser acceptance at desktop/tablet/mobile, keyboard and overflow checks, candidate switching, data failure, downloading and parsing RI-linked exports. Re-run proxy-warmup browser acceptance in the combined build.
6. Independent read-only review; inspect final diff, staged file list, source and output hashes; retain release evidence/rollback references. A local pass is not remote CI or online acceptance.
7. The user explicitly authorizes the combined publication after acceptance. Push only the reviewed intended changes, monitor the exact commit's CI/Pages deployment, then verify the existing public URL, RI requests and representative exported records. No credentials or unrelated files are to be staged.
8. Rollback: retain the pre-release commit and local patch/source manifests. If release verification fails, redeploy the previous verified frontend; do not delete source data or alter its license labels. No Render paid upgrade, secret change or unrelated service deployment is authorized by this feature request.
