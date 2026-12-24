import { concentrationColumn,commonResultUnit } from './v2-concentration-units.mjs';
import { STAGE4_BASE_COLUMNS } from './v2-semiquant-stage.mjs';
const fail = (code, details = {}) => Object.assign(new Error(code), { code, ...details });
const PEAK_METADATA_COLUMNS = STAGE4_BASE_COLUMNS.slice(1);

function requireTable(stage5Data, key) {
  const table = stage5Data?.[key];
  if (!table || !Array.isArray(table.columns) || !Array.isArray(table.rows)) throw fail("INVALID_STAGE5_TABLE", { key });
  if (table.columns[0] !== "CAS #" || table.columns[1] !== "Name") throw fail("INVALID_STAGE5_COLUMNS", { key });
  return table;
}

function projectTable(table, columns, rowIndices, peakMetadata) {
  for (const column of columns) {
    if (!table.columns.includes(column) && !(peakMetadata && PEAK_METADATA_COLUMNS.includes(column))) {
      throw fail("MISSING_STAGE5_COLUMN", { column });
    }
  }
  return {
    columns: [...columns],
    rows: rowIndices.map((index) => {
      const source = table.rows[index];
      const metadata = peakMetadata?.get(source["CAS #"]);
      return Object.fromEntries(columns.map((column) => [column, (metadata && PEAK_METADATA_COLUMNS.includes(column) ? metadata[column] : source[column]) ?? "NA"]));
    }),
  };
}

function indexPeakMetadata(stage4Table, beforeTriplicate) {
  if (stage4Table === undefined) return null;
  if (!Array.isArray(stage4Table?.rows) || !STAGE4_BASE_COLUMNS.every(column => stage4Table.columns?.includes(column))) {
    throw fail("INVALID_STAGE4_METADATA");
  }
  const byCas = new Map(stage4Table.rows.map(row => [row["CAS #"], row]));
  if (byCas.size !== stage4Table.rows.length || byCas.size !== beforeTriplicate.rows.length
    || beforeTriplicate.rows.some(row => !byCas.has(row["CAS #"]))) throw fail("MATRIX_METADATA_CAS_MISMATCH");
  return byCas;
}

function presentRowIndices(table, sampleColumns) {
  const indices = [];
  for (const [index, row] of table.rows.entries()) {
    if (sampleColumns.some((column) => Number.isFinite(row[column]))) indices.push(index);
  }
  return indices;
}

function assertSameCasOrder(tables) {
  const baseline = tables[0].rows.map((row) => String(row["CAS #"]));
  for (const table of tables.slice(1)) {
    const current = table.rows.map((row) => String(row["CAS #"]));
    if (current.length !== baseline.length || current.some((cas, index) => cas !== baseline[index])) throw fail("CAS_ORDER_MISMATCH");
  }
}

export function splitV2Matrices({ stage5Data, stage4Table }) {
  if (stage5Data?.stage !== "05_统计_CV_CAS与QC") throw fail("INVALID_STAGE5_DATA");
  const sampleOrder = stage5Data.sampleOrder;
  const groupOrder = stage5Data.groupOrder;
  const configs = stage5Data.sampleConfigs;
  if (!Array.isArray(sampleOrder) || !Array.isArray(groupOrder) || !Array.isArray(configs)) throw fail("INVALID_STAGE5_CONFIG");

  const configBySample = new Map();
  for (const config of configs) {
    const sampleName = String(config?.sampleName ?? "").trim();
    const sampleGroup = String(config?.sampleGroup ?? "").trim();
    const matrixName = String(config?.matrixName ?? "").trim();
    if (!sampleName || !sampleGroup || !matrixName || configBySample.has(sampleName)) throw fail("SAMPLE_CONFIG_MISMATCH", { sampleName });
    configBySample.set(sampleName, { ...config, sampleName, sampleGroup, matrixName });
  }
  if (configBySample.size !== sampleOrder.length || sampleOrder.some((sample) => !configBySample.has(sample))) throw fail("SAMPLE_CONFIG_MISMATCH");

  const beforeTriplicate = requireTable(stage5Data, "triplicateBefore");
  const beforeMean = requireTable(stage5Data, "meanSdBefore");
  const afterTriplicate = requireTable(stage5Data, "triplicateAfter");
  const afterMean = requireTable(stage5Data, "meanSdAfter");
  assertSameCasOrder([beforeTriplicate, beforeMean, afterTriplicate, afterMean]);
  const peakMetadata = indexPeakMetadata(stage4Table, beforeTriplicate);
  const identityColumns = V2_OPTIONAL_COMPOUND_METADATA_COLUMNS.filter(column => beforeTriplicate.columns.includes(column));
  const metadataColumns = ["CAS #", ...(peakMetadata ? PEAK_METADATA_COLUMNS : ["Name"]), ...identityColumns];

  const matrixOrder = [];
  for (const sample of sampleOrder) {
    const matrix = configBySample.get(sample).matrixName;
    if (!matrixOrder.includes(matrix)) matrixOrder.push(matrix);
  }

  const matrices = matrixOrder.map((matrixName) => {
    const sampleNames = sampleOrder.filter((sample) => configBySample.get(sample).matrixName === matrixName);
    const groupNames = groupOrder.filter((group) => sampleNames.some((sample) => configBySample.get(sample).sampleGroup === group));
    const unit=commonResultUnit(sampleNames.map(n=>configBySample.get(n)));
    if (sampleNames.length === 0 || groupNames.length === 0) throw fail("EMPTY_MATRIX", { matrixName });
    const sampleColumns = sampleNames.map((sample) => concentrationColumn(sample,configBySample.get(sample)));
    const triplicateColumns = [...metadataColumns, ...sampleColumns];
    const meanColumns = [...metadataColumns, ...groupNames.map((group) => `${group} Mean（${unit}）`)];
    // Use replicate evidence for both tables: an incomplete triplicate can lack a Mean
    // without being absent from the matrix. CAS order was validated across all tables.
    const beforeRows = presentRowIndices(beforeTriplicate, sampleColumns);
    const afterRows = presentRowIndices(afterTriplicate, sampleColumns);
    return {
      matrixName,
      sampleNames,
      groupNames,
      beforeTriplicate: projectTable(beforeTriplicate, triplicateColumns, beforeRows, peakMetadata),
      beforeMean: projectTable(beforeMean, meanColumns, beforeRows, peakMetadata),
      afterTriplicate: projectTable(afterTriplicate, triplicateColumns, afterRows, peakMetadata),
      afterMean: projectTable(afterMean, meanColumns, afterRows, peakMetadata),
      rowCounts: { input: beforeTriplicate.rows.length, before: beforeRows.length, after: afterRows.length },
    };
  });

  return {
    schemaVersion: "shimadzu-v2-stage6-split-1",
    matrixOrder,
    matrices,
    counts: {
      matrices: matrices.length,
      workbooks: matrices.length * (stage5Data.cvScreeningExecuted ? 4 : 2),
      casRows: beforeTriplicate.rows.length,
      samples: sampleOrder.length,
      groups: groupOrder.length,
    },
  };
}
import { V2_OPTIONAL_COMPOUND_METADATA_COLUMNS } from './v2-identity-columns.mjs';
