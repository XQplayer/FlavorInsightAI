# Solid-sample semiquantitation

Solid samples use their weighed mass, not the added salt-water volume, as the denominator. The instrument response model remains fixed at RRF=1, so results are internal-standard semiquantitative estimates, not calibrated absolute concentrations.

For stock concentration in μg/mL, internal-standard addition in μL and sample mass in g:

```
internalStandardMassUg = stockUgMl * spikeUl / 1000
solidMgKg = analyteArea / internalStandardArea * internalStandardMassUg / sampleMassG
solidUgKg = solidMgKg * 1000
```

The solid default is μg/kg; mg/kg can be selected in the sample workbook. Liquid processing retains its existing μg/mL basis. Salt-water volume and vial volume remain experimental context, not the solid-content denominator. Nominal liquid IS concentration may still be retained in an explicitly labelled audit field; it does not replace solid mass-basis content.

The supplied sample template puts units in column headers and has a result-unit selector and calculated IS mass/level for checking. The importer accepts original parenthesized headers and newline unit-first/last variants. Formula/cache values in helper columns do not become authoritative raw inputs. Unsupported units, zero/missing solid mass, invalid IS area and inconsistent user-supplied IS levels fail closed or return the existing structured NA state.

Stage4 per-sample result columns, Stage5 mean/SD and Stage6 matrix workbooks retain the selected units. Different units cannot be silently averaged within a replicate group or combined in one concentration matrix. Solid μg/kg or mg/kg values cannot be divided directly by water thresholds in μg/L: estimated-reference OAV remains NA with the dimensional reason, without assuming density or transferring a threshold between matrices.

## Reference fixtures

All new reference rows are explicitly synthetic. 100μg/mL IS stock ×10μL gives1μg per vessel;2g sample gives500μg/kg or0.5mg/kg. Ratios0.8 and1.2 give400 and600μg/kg (0.4/0.6mg/kg). A zero-area standard givesNA. The prior liquid example remains0.1596806387225549μg/mL for a0.8 area ratio and5.01mL nominal final volume.

## Release boundary and rollback

This change is ported onto current main88a8ee83ed9b5aa4847c0183e47d171b169fda56, preserving public/on-demand authentication, task tracing and diagnostics. Application/release version remains1.1.0. No actual user research workbook, local cache, source literature or private outputs are included in the release; the public template contains only the existing synthetic examples.

Deployment uses the existing GitHub Pages workflow. If a regression is confirmed, revert the isolated release commit on a fresh branch based on main, run the affected tests/build, and redeploy. No production database migration is involved; a rollback must preserve user workbooks and task history. Earlier solid runs that were labelled μg/mL must not be relabelled by hand: rerun with the mass-basis calculation.
