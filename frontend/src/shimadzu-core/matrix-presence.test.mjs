import assert from 'node:assert/strict';
import test from 'node:test';
import { splitV2Matrices } from './v2-matrix-split-stage.mjs';
import { processV2Statistics } from './v2-statistics-stage.mjs';

test('matrix export keeps local detections and zero, pairs the Mean rows, and filters CV outputs independently', () => {
  // Synthetic reference in μg/mL. A: mean 2 and mean 0 are valid;
  // incomplete triplicate has no mean; [1,1,10] has CV > 30%.
  // B contains a separate analyte. C has no detections.
  const groupOrder = ['A', 'B', 'C'];
  const sampleConfigs = groupOrder.flatMap(sampleGroup => [1, 2, 3].map(i => ({
    sampleGroup, matrixName: sampleGroup, sampleName: `${sampleGroup}_${i}`, internalStandardCas: '123-96-6',
  })));
  const sampleOrder = sampleConfigs.map(c => c.sampleName);
  const concentrationColumns = sampleOrder.map(n => `${n}（μg/mL）`);
  const na = 'NA';
  const rows = [
    ['64-19-7', [2, 2, 2, na, na, na], '酸类'],
    ['141-78-6', [na, na, na, 3, 3, 3], '酯类'],
    ['67-56-1', [0, 0, 0, na, na, na], '醇类'],
    ['71-43-2', [na, 1, na, na, na, na], '芳香烃'],
    ['67-64-1', [1, 1, 10, na, na, na], '酮类'],
    ['123-96-6', [na, na, na, na, na, na], '醇类'],
  ].map(([cas, values, category]) => ({
    'CAS #': cas, Name: cas, 化合物分类: category,
    ...Object.fromEntries(concentrationColumns.map((column, i) => [column, values[i] ?? na])),
  }));
  const stage5Data = {
    stage: '05_统计_CV_CAS与QC',
    ...processV2Statistics({ stage4Data: {
      stage: '04_跨样品合并与半定量', groupOrder, sampleOrder, sampleConfigs,
      table: { columns: ['CAS #', 'Name', '化合物分类', ...concentrationColumns], rows },
    } }),
  };
  const original = structuredClone(stage5Data);
  const metadataColumns = ['Mol.Form', 'Mol.Weight', 'Proc.To', 'Ret. Index', 'Retention Index'];
  const stage4Table = {
    columns: ['CAS #', 'Name', ...metadataColumns],
    rows: rows.map(row => ({
      'CAS #': row['CAS #'], Name: row.Name,
      ...(row['CAS #'] === '141-78-6' ? {
        Name: 'Ethyl acetate', 'Mol.Form': 'C4H8O2', 'Mol.Weight': 88.11, 'Proc.To': 6.93,
        'Ret. Index': 926, 'Retention Index': 887,
      } : {}),
    })).reverse(),
  };
  const result = splitV2Matrices({ stage5Data, stage4Table });
  const [a, b, c] = result.matrices;
  const ids = table => table.rows.map(row => row['CAS #']);
  assert.deepEqual(ids(a.beforeTriplicate), ['64-19-7', '67-56-1', '71-43-2', '67-64-1']);
  assert.deepEqual(ids(a.beforeMean), ['64-19-7', '67-56-1', '71-43-2', '67-64-1']);
  assert.deepEqual(a.beforeMean.rows.map(row => row['A Mean（μg/mL）']), [2, 0, na, 4]);
  assert.equal(a.beforeTriplicate.rows[2]['A_1（μg/mL）'], na);
  assert.equal(a.beforeTriplicate.rows[2]['A_2（μg/mL）'], 1);
  assert.equal(a.beforeMean.rows[0].化合物分类, '酸类');
  assert.deepEqual(ids(a.afterTriplicate), ['64-19-7', '67-56-1', '71-43-2']);
  assert.deepEqual(ids(a.afterMean), ['64-19-7', '67-56-1', '71-43-2']);
  assert.deepEqual(ids(b.beforeTriplicate), ['141-78-6']);
  assert.deepEqual(ids(b.afterMean), ['141-78-6']);
  for (const table of [b.beforeTriplicate, b.beforeMean, b.afterTriplicate, b.afterMean]) {
    assert.deepEqual(table.columns.slice(0, 7), ['CAS #', 'Name', ...metadataColumns]);
    assert.deepEqual(['Name', ...metadataColumns].map(column => table.rows[0][column]),
      ['Ethyl acetate', 'C4H8O2', 88.11, 6.93, 926, 887]);
  }
  assert.equal(a.beforeMean.rows[0]['Mol.Form'], na);
  assert.deepEqual(c.beforeTriplicate, {
    columns: ['CAS #', 'Name', ...metadataColumns, '化合物分类', 'C_1（μg/mL）', 'C_2（μg/mL）', 'C_3（μg/mL）'],
    rows: [],
  });
  assert.deepEqual(ids(c.afterMean), []);
  assert.deepEqual(a.rowCounts, { input: 6, before: 4, after: 3 });
  assert.equal(result.counts.casRows, 6);
  assert.deepEqual(stage5Data, original);
});
