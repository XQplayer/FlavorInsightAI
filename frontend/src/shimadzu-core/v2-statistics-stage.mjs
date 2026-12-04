import { concentrationColumn,commonResultUnit } from './v2-concentration-units.mjs';
function fail(code, details = {}) {
  return Object.assign(new Error(code), { code, ...details });
}

function same(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function numeric(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function sampleSd(values, mean) {
  return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1));
}

function aboveThreshold(value, threshold) {
  const tolerance = Number.EPSILON * Math.max(1, Math.abs(value), Math.abs(threshold)) * 16;
  return value - threshold > tolerance;
}

function table(columns, rows) {
  return { columns, rows };
}

function groupSamples(stage4Data) {
  const byGroup = new Map(stage4Data.groupOrder.map((group) => [group, []]));
  for (const sampleName of stage4Data.sampleOrder) {
    const config = stage4Data.sampleConfigs.find((entry) => entry.sampleName === sampleName);
    if (!config || !byGroup.has(config.sampleGroup)) throw fail("SAMPLE_GROUP_CONFIGURATION_MISMATCH", { sampleName });
    byGroup.get(config.sampleGroup).push(sampleName);
  }
  for (const [sampleGroup, names] of byGroup) if (names.length !== 3) throw fail("STATISTICS_REQUIRE_THREE_REPLICATES", { sampleGroup, count: names.length });
  return byGroup;
}

function imputationText(stage4Data, sampleGroup, cas) {
  const logs = stage4Data.inheritedLogs?.imputedTwoOfThree ?? [];
  const matches = logs.filter((entry) => entry.sampleGroup === sampleGroup && entry.cas === cas);
  return matches.length ? matches.map((entry) => `${entry.targetSample}=${entry.imputedArea}`).join("; ") : "NA";
}

function configuredStandards(stage4Data) {
  const seen = new Set();
  const output = [];
  for (const config of stage4Data.sampleConfigs) {
    if (!seen.has(config.internalStandardCas)) {
      seen.add(config.internalStandardCas);
      output.push(config.internalStandardCas);
    }
  }
  return output;
}

export function processV2Statistics({ stage4Data, cvThreshold = 30, enableCvScreening = true }) {
  const source = structuredClone(stage4Data);
  if (source.stage !== "04_跨样品合并与半定量") throw fail("WRONG_STAGE4_INPUT");
  if (!(typeof cvThreshold === "number" && Number.isFinite(cvThreshold) && cvThreshold >= 0)) throw fail("INVALID_CV_THRESHOLD");
  if (typeof enableCvScreening !== "boolean") throw fail("INVALID_CV_SCREENING_FLAG");
  if (!Array.isArray(source.sampleOrder) || !Array.isArray(source.groupOrder) || !Array.isArray(source.sampleConfigs)) throw fail("INVALID_STAGE4_STRUCTURE");
  const samplesByGroup = groupSamples(source);
  const configsByName=new Map(source.sampleConfigs.map(c=>[c.sampleName,c]));
  const sampleColumn=name=>concentrationColumn(name,configsByName.get(name));
  const unitsByGroup=new Map([...samplesByGroup].map(([g,names])=>[g,commonResultUnit(names.map(n=>configsByName.get(n)))]));
  const meanColumn=(g,label)=>`${g} ${label}（${unitsByGroup.get(g)}）`;
  const identityColumns = V2_OPTIONAL_COMPOUND_METADATA_COLUMNS.filter(column => source.table.columns.includes(column));
  const expectedColumns = ["CAS #", "Name", ...identityColumns];
  for (const sampleName of source.sampleOrder) expectedColumns.push(sampleColumn(sampleName));
  for(const column of expectedColumns)if(!source.table.columns.includes(column))throw fail('MISSING_CONCENTRATION_COLUMN',{column});
  const meanColumns = ["CAS #", "Name", ...identityColumns];
  for (const sampleGroup of source.groupOrder) meanColumns.push(meanColumn(sampleGroup,'Mean'),meanColumn(sampleGroup,'SD'));

  const triplicateBeforeRows = [];
  const triplicateAfterRows = [];
  const meanSdBeforeRows = [];
  const meanSdAfterRows = [];
  const groupStatistics = [];
  const cvReport = [];
  const seenCas = new Set();

  for (const sourceRow of source.table.rows) {
    const cas = sourceRow["CAS #"];
    if (seenCas.has(cas)) throw fail("DUPLICATE_CAS_IN_STAGE4_TABLE", { cas });
    seenCas.add(cas);
    const identity = Object.fromEntries(identityColumns.map(column => [column, sourceRow[column] ?? "NA"]));
    const pre = { "CAS #": cas, Name: sourceRow.Name, ...identity };
    const post = { "CAS #": cas, Name: sourceRow.Name, ...identity };
    const meanPre = { "CAS #": cas, Name: sourceRow.Name, ...identity };
    const meanPost = { "CAS #": cas, Name: sourceRow.Name, ...identity };
    for (const sampleName of source.sampleOrder) {
      const value = sourceRow[sampleColumn(sampleName)] ?? "NA";
      if (!(value === "NA" || numeric(value))) throw fail("INVALID_STAGE4_CONCENTRATION", { cas, sampleName, value });
      pre[sampleColumn(sampleName)] = value;
      post[sampleColumn(sampleName)] = value;
    }
    for (const sampleGroup of source.groupOrder) {
      const names = samplesByGroup.get(sampleGroup);
      const values = names.map((name) => pre[sampleColumn(name)]);
      const valid = values.filter(numeric);
      let mean = "NA";
      let sd = "NA";
      let cv = "NA";
      let status = "All_NA";
      if (valid.length === 3) {
        mean = valid.reduce((sum, value) => sum + value, 0) / 3;
        sd = sampleSd(valid, mean);
        cv = mean === 0 ? "NA" : sd / Math.abs(mean) * 100;
        status = !enableCvScreening
          ? "CV_Screening_Not_Executed"
          : numeric(cv) && aboveThreshold(cv, cvThreshold)
            ? "Filtered_CV_Above_Threshold"
            : numeric(cv) ? "Retained_CV_At_Or_Below_Threshold" : "Retained_CV_Undefined_Zero_Mean";
      } else if (valid.length !== 0) {
        status = "Incomplete_Triplicate";
      }
      const imputationInfo = imputationText(source, sampleGroup, cas);
      const stats = { cas, name: sourceRow.Name, sampleGroup, resultUnit:unitsByGroup.get(sampleGroup), sampleNames: [...names], concentrations: [...values], mean, sd, cv, cvThreshold, imputationInfo, status };
      groupStatistics.push(stats);
      meanPre[meanColumn(sampleGroup,'Mean')] = mean;
      meanPre[meanColumn(sampleGroup,'SD')] = sd;
      if (enableCvScreening && status === "Filtered_CV_Above_Threshold") {
        for (const name of names) post[sampleColumn(name)] = "NA";
        meanPost[meanColumn(sampleGroup,'Mean')] = "NA";
        meanPost[meanColumn(sampleGroup,'SD')] = "NA";
        cvReport.push({
          ...stats,
          filteredColumns: names.map(sampleColumn),
          reason: `CV ${cv} > ${cvThreshold}%`,
        });
      } else {
        meanPost[meanColumn(sampleGroup,'Mean')] = mean;
        meanPost[meanColumn(sampleGroup,'SD')] = sd;
      }
    }
    triplicateBeforeRows.push(pre);
    triplicateAfterRows.push(post);
    meanSdBeforeRows.push(meanPre);
    meanSdAfterRows.push(meanPost);
  }

  const allScreenedRows = source.table.rows.map((row) => ({ "CAS #": row["CAS #"], Name: row.Name, ...Object.fromEntries(identityColumns.map(column => [column, row[column] ?? "NA"])) }));
  const finalRowsInSourceOrder = triplicateAfterRows
    .filter((row) => source.sampleOrder.some((name) => numeric(row[sampleColumn(name)])))
    .map((row) => ({ "CAS #": row["CAS #"], Name: row.Name, ...Object.fromEntries(identityColumns.map(column => [column, row[column] ?? "NA"])) }));
  const standards = configuredStandards(source);
  const finalAnalysisRows = [
    ...standards.flatMap((cas) => finalRowsInSourceOrder.filter((row) => row["CAS #"] === cas)),
    ...finalRowsInSourceOrder.filter((row) => !standards.includes(row["CAS #"])),
  ];
  const counts = {
    samples: source.sampleOrder.length,
    groups: source.groupOrder.length,
    casRows: source.table.rows.length,
    groupStatistics: groupStatistics.length,
    numericGroups: groupStatistics.filter((entry) => numeric(entry.mean)).length,
    allNaGroups: groupStatistics.filter((entry) => entry.status === "All_NA").length,
    incompleteGroups: groupStatistics.filter((entry) => entry.status === "Incomplete_Triplicate").length,
    filteredGroups: cvReport.length,
    allScreenedCas: allScreenedRows.length,
    finalAnalysisCas: finalAnalysisRows.length,
  };
  if (counts.groupStatistics !== counts.casRows * counts.groups) throw fail("STATISTICS_COUNT_RECONCILIATION_FAILED");

  return {
    cvScreeningExecuted: enableCvScreening,
    cvThreshold,
    sampleOrder: [...source.sampleOrder],
    groupOrder: [...source.groupOrder],
    sampleConfigs: structuredClone(source.sampleConfigs),
    triplicateBefore: table(expectedColumns, triplicateBeforeRows),
    meanSdBefore: table(meanColumns, meanSdBeforeRows),
    triplicateAfter: table(expectedColumns, triplicateAfterRows),
    meanSdAfter: table(meanColumns, meanSdAfterRows),
    groupStatistics,
    cvReport,
    allScreenedCas: table(["CAS #", "Name", ...identityColumns], allScreenedRows),
    finalAnalysisCas: table(["CAS #", "Name", ...identityColumns], finalAnalysisRows),
    counts,
  };
}
import { V2_OPTIONAL_COMPOUND_METADATA_COLUMNS } from './v2-identity-columns.mjs';
