import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import JSZip from 'jszip'

import { createPartialFailureArchive, createPartialCancellationArchive, runShimadzuBrowserPipeline as runPipeline } from './shimadzuPipeline.js'
import { createShimadzuWaterDetectionThresholdService } from '../lib/shimadzuWaterDetectionThreshold.js'
import { createShimadzuCompoundEnrichmentService } from '../lib/shimadzuCompoundEnrichment.js'

// Node has no browser origin: load the real public databases explicitly.
const waterThresholds = createShimadzuWaterDetectionThresholdService({
  loadThresholds: async () => JSON.parse(await readFile(new URL('../../public/aroma_data_merged.json', import.meta.url), 'utf8')),
  loadBookIndex: async () => JSON.parse(await readFile(new URL('../../public/book_flavor_chemistry_index.json', import.meta.url), 'utf8')),
})
const runShimadzuBrowserPipeline = options => runPipeline({ resolveWaterDetectionThreshold: waterThresholds.resolve, ...options })

const resource = name => new URL(`../../../resources/shimadzu/templates/${name}`, import.meta.url)

const traceIdentity = { taskId: '11111111-1111-4111-8111-111111111111', taskNumber: 'FI-20261112-153045-A7C92E', taskName: '溯源测试', taskCreatedAt: '2026-11-12T07:30:45.000Z', parentTaskId: null, parentTaskNumber: null }
const digest = async bytes => Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex')

test('complete archive carries one identity in names and hash-covered evidence without changing scientific tables', async () => {
  const rawBytes = await readFile(resource('Shimadzu_Raw_Workbook_Example.xlsx'))
  const sampleBytes = await readFile(resource('Shimadzu_Sample_Internal_Standard_Template.xlsx'))
  const originalHash = await digest(rawBytes)
  const common = { rawBytes, sampleBytes, name: '溯源测试', enableWaterDetectionThreshold: false }
  const baseline = await runShimadzuBrowserPipeline(common)
  const result = await runShimadzuBrowserPipeline({ ...common, taskIdentity: traceIdentity })
  assert.equal(result.fileName, 'FI-20261112-153045-A7C92E_溯源测试_分析结果.zip')
  assert.deepEqual(result.stages[4].table, baseline.stages[4].table)
  assert.deepEqual(result.stages.map(s => s.counts), baseline.stages.map(s => s.counts))
  assert.equal(await digest(rawBytes), originalHash)
  const zip = await JSZip.loadAsync(result.archiveBytes)
  assert.match(await zip.file('任务信息.txt').async('string'), /FI-20261112-153045-A7C92E/)
  for (const path of ['v2-run.json', '完整性验证/v2-completeness-verification.json', ...result.manifests.map(m => `${m.stage}/manifest.json`)]) {
    const bytes = await zip.file(path).async('uint8array')
    const json = JSON.parse(new TextDecoder().decode(bytes))
    assert.deepEqual(json.parameters.taskIdentity, traceIdentity)
    assert.equal((await zip.file(path.replace(/\.json$/, '.sha256')).async('string')).trim(), await digest(bytes))
  }
})

test('failure and cancellation archives retain identity before any stage has completed', async () => {
  for (const [make, suffix, path] of [[createPartialFailureArchive, '失败证据与部分结果', '失败任务/错误明细.json'], [createPartialCancellationArchive, '取消审计与部分结果', '取消任务/取消状态.json']]) {
    const result = await make({ zip: new JSZip(), name: '溯源测试', stage: 0, parameters: { taskIdentity: traceIdentity } })
    assert.equal(result.fileName, `FI-20261112-153045-A7C92E_溯源测试_${suffix}.zip`)
    const zip = await JSZip.loadAsync(result.archiveBytes)
    assert.match(await zip.file('任务信息.txt').async('string'), /溯源测试/)
    const audit = JSON.parse(await zip.file(path).async('string'))
    assert.deepEqual(audit.parameters.taskIdentity, traceIdentity)
    const run = JSON.parse(await zip.file('v2-run.json').async('string'))
    assert.deepEqual(run.parameters.taskIdentity, traceIdentity)
  }
})

test('failure evidence retains workbook, section rows and separate template reminders', async () => {
  const { default: XLSX } = await import('xlsx')
  const raw = XLSX.read(await readFile(resource('Shimadzu_Raw_Workbook_Example.xlsx')), { type: 'buffer' })
  raw.Sheets[raw.SheetNames[0]] = XLSX.utils.aoa_to_sheet([['[MC Peak Table]'], ['[MS Similarity Search Results for Spectrum Process Table]']])
  const samples = XLSX.read(await readFile(resource('Shimadzu_Sample_Internal_Standard_Template.xlsx')), { type: 'buffer' })
  const sheet = samples.Sheets[samples.SheetNames[0]]
  const headers = XLSX.utils.sheet_to_json(sheet, { header: 1 })[0]
  sheet[XLSX.utils.encode_cell({ r: 1, c: headers.indexOf('备注') })] = { t: 's', v: '虚构数据，仅用于验证模板结构' }
  let failure
  await assert.rejects(runShimadzuBrowserPipeline({
    rawBytes: XLSX.write(raw, { type: 'buffer', bookType: 'xlsx' }),
    sampleBytes: XLSX.write(samples, { type: 'buffer', bookType: 'xlsx' }),
    rawName: 'raw.xlsx', sampleName: 'config.xlsx',
  }), error => { failure = error; return error.code === 'STAGE_GATE_FAILED' })
  {
    const error = failure
    const issue = error.details.issues.find(issue => issue.severity === 'FAIL')
    assert.equal(issue.sourceWorkbook, 'raw.xlsx')
    assert.equal(issue.sourceRow, 1)
    assert.equal(issue.nextSectionRow, 2)
    assert.equal(error.details.contextWarnings[0].sourceWorkbook, 'config.xlsx')
    assert.ok(error.details.contextWarnings[0].count >= 1)
    const zip = await JSZip.loadAsync(error.archiveBytes)
    const archived = JSON.parse(await zip.file('失败任务/错误明细.json').async('string'))
    assert.deepEqual(archived.contextWarnings, error.details.contextWarnings)
  }
})

test('warns when identity lookup fails instead of marking an NA-only enrichment as passed', async () => {
  const [rawBytes, sampleBytes] = await Promise.all([
    readFile(resource('Shimadzu_Raw_Workbook_Example.xlsx')),
    readFile(resource('Shimadzu_Sample_Internal_Standard_Template.xlsx')),
  ])
  const result = await runShimadzuBrowserPipeline({
    rawBytes, sampleBytes, enableClassification: true, enableWaterDetectionThreshold: false,
    enrichCasValues: async values => new Map(values.map(cas => [cas, { identity: {}, audit: { '失败原因': 'PubChem: HTTP_503' } }])),
  })
  const zip = await JSZip.loadAsync(result.archiveBytes)
  const manifest = JSON.parse(await zip.file('04_跨样品合并与半定量/manifest.json').async('string'))
  const stage = JSON.parse(await zip.file('04_跨样品合并与半定量/data.json').async('string'))
  assert.equal(manifest.severity, 'WARN')
  assert.ok(stage.issues.some(issue => issue.code === 'COMPOUND_ENRICHMENT_INCOMPLETE'))
})

test('finishes the archive and retains concentrations and thresholds when both classification routes are down', async () => {
  const [rawBytes, sampleBytes] = await Promise.all([
    readFile(resource('Shimadzu_Raw_Workbook_Example.xlsx')),
    readFile(resource('Shimadzu_Sample_Internal_Standard_Template.xlsx')),
  ])
  const enrichment = createShimadzuCompoundEnrichmentService({
    proxyUrl: 'https://proxy.example.test',
    fetchImpl: async url => {
      if (url.endsWith('/health')) return { ok: false, status: 404 }
      if (url.endsWith('/aroma_data_merged.json')) return { ok: true, json: async () => [] }
      if (url.startsWith('https://pubchem.ncbi.nlm.nih.gov/')) return { ok: false, status: 503 }
      assert.fail(`Unexpected request: ${url}`)
    },
  })
  const common = { rawBytes, sampleBytes, enableWaterDetectionThreshold: true }
  const baseline = await runShimadzuBrowserPipeline(common)
  const result = await runShimadzuBrowserPipeline({ ...common, enableClassification: true, enrichCasValues: enrichment.enrichCasValues })
  assert.equal(result.status, 'PASS')
  assert.equal(result.manifests[4].severity, 'WARN')
  assert.deepEqual(result.stages[4].concentrationStatus, baseline.stages[4].concentrationStatus)
  for (const row of result.stages[4].table.rows) {
    assert.equal(row.化合物分类, 'NA')
    const reference = baseline.stages[4].table.rows.find(item => item['CAS #'] === row['CAS #'])
    assert.equal(row['水中觉察阈值（μg/L）'], reference['水中觉察阈值（μg/L）'])
  }
  const zip = await JSZip.loadAsync(result.archiveBytes)
  assert.ok(zip.file('04_跨样品合并与半定量/04_化合物信息审核表.xlsx'))
  assert.ok(Object.keys(zip.files).some(path => path.startsWith('06_按矩阵拆分/') && path.endsWith('.xlsx')))
  assert.ok(result.stages[4].compoundAudit.length > 0)
  assert.ok(result.stages[4].compoundAudit.every(entry => /HTTP_404.*HTTP_503/.test(entry.失败原因)))
})

test('builds a downloadable partial archive with structured gate details', async () => {
  const zip = new JSZip()
  zip.file('00_输入配置与清单/data.json', '{"status":"PASS"}\n')
  const failure = await createPartialFailureArchive({
    zip,
    name: '失败测试',
    stage: 4,
    issues: [{ severity: 'FAIL', code: 'INVALID_INTERNAL_STANDARD_AREA', sampleName: 'A-2', cas: '123-96-6' }],
    completedStages: [{ stage: 0, status: 'PASS' }],
  })

  assert.equal(failure.code, 'STAGE_GATE_FAILED')
  assert.equal(failure.details.stage, 4)
  assert.equal(failure.details.issues[0].sampleName, 'A-2')
  assert.ok(failure.archiveBytes.byteLength > 0)
  const partial = await JSZip.loadAsync(failure.archiveBytes)
  assert.ok(partial.file('失败任务/错误明细.json'))
  assert.ok(partial.file('失败任务/部分运行状态.json'))
})

test('runs the public example through browser stages 0-6 without OAV', async () => {
  const [rawBytes, sampleBytes] = await Promise.all([
    readFile(resource('Shimadzu_Raw_Workbook_Example.xlsx')),
    readFile(resource('Shimadzu_Sample_Internal_Standard_Template.xlsx')),
  ])
  const events = []
  const result = await runShimadzuBrowserPipeline({
    rawBytes,
    sampleBytes,
    rawName: 'Shimadzu_Raw_Workbook_Example.xlsx',
    sampleName: 'Shimadzu_Sample_Internal_Standard_Template.xlsx',
    name: '公开示例',
    onEvent: event => events.push(event),
  })

  assert.deepEqual(events.filter(event => event.type === 'stage-complete').map(event => event.stage), [0, 1, 2, 3, 4, 5, 6])
  assert.equal(result.stages[1].counts.input, 9)
  assert.equal(result.stages[2].counts.retained, 9)
  assert.equal(result.stages[3].counts.casRows, 3)
  assert.equal(result.stages[4].counts.concentrationCells, 9)
  assert.equal(result.stages[5].counts.finalAnalysisCas, 3)
  assert.equal(result.stages[6].counts.workbooks, 4)
  assert.equal(result.oavExecuted, false)

  const zip = await JSZip.loadAsync(result.archiveBytes)
  const paths = Object.keys(zip.files)
  assert.ok(paths.includes('00_输入配置与清单/data.json'))
  assert.ok(paths.includes('04_跨样品合并与半定量/04_全样品_峰面积与浓度.xlsx'))
  assert.ok(paths.some(path => path.endsWith('/05_04_CV30筛选后Mean浓度与SD.xlsx')))
  assert.ok(paths.includes('完整性验证/v2-completeness-verification.json'))
  assert.equal(paths.some(path => /OAV/i.test(path)), false)
})

test('records disabled CV screening without filtering the Stage 5 results', async () => {
  const [rawBytes, sampleBytes] = await Promise.all([
    readFile(resource('Shimadzu_Raw_Workbook_Example.xlsx')),
    readFile(resource('Shimadzu_Sample_Internal_Standard_Template.xlsx')),
  ])
  const result = await runShimadzuBrowserPipeline({
    rawBytes, sampleBytes, rawName: 'raw.xlsx', sampleName: 'samples.xlsx',
    name: 'CV optional', enableCvScreening: false, cvThreshold: 12.5,
  })
  const zip = await JSZip.loadAsync(result.archiveBytes)
  const stage5Path = Object.keys(zip.files).find(path => path.startsWith('05_') && path.endsWith('/data.json'))
  const stage5 = JSON.parse(await zip.file(stage5Path).async('string'))
  assert.equal(stage5.cvScreeningExecuted, false)
  assert.equal(stage5.cvThreshold, 12.5)
  assert.equal(stage5.counts.filteredGroups, 0)
  assert.equal(stage5.qcRows.some(row => row[0] === 'CV筛查' && row[2] === '未执行'), true)
  const paths = Object.keys(zip.files)
  assert.equal(paths.some(path => /05_0[345]_.*CV|CV筛查未执行/.test(path)), false)
  assert.equal(paths.some(path => path.startsWith('06_按矩阵拆分/') && path.endsWith('.xlsx') && /CV/.test(path)), false)
  assert.equal(result.stages[6].counts.workbooks, 2)
})

test('adds CAS-resolved identity fields to the enabled Stage 4 workbook export', async () => {
  const [rawBytes, sampleBytes] = await Promise.all([
    readFile(resource('Shimadzu_Raw_Workbook_Example.xlsx')),
    readFile(resource('Shimadzu_Sample_Internal_Standard_Template.xlsx')),
  ])
  const result = await runShimadzuBrowserPipeline({
    rawBytes, sampleBytes, rawName: 'raw.xlsx', sampleName: 'samples.xlsx', name: 'classification enabled',
    enableClassification: true,
    enrichCasValues: async casValues => new Map(casValues.map(cas => [cas, { 中文名: '乙酸乙酯', 常用英文名: 'Ethyl acetate', 主要官能团: 'carboxylic acid ester', 化合物分类: '酯类', FEMA编号: '2414', FEMA风味描述: 'Aromatic', 'FlavorDB2 CID': '8857', 'FlavorDB2风味描述': 'fruity' }])),
  })
  const zip = await JSZip.loadAsync(result.archiveBytes)
  const workbookBytes = await zip.file('04_跨样品合并与半定量/04_全样品_峰面积与浓度.xlsx').async('uint8array')
  const { readWorkbookSheets } = await import('./shimadzuWorkbook.js')
  const sheet = readWorkbookSheets(workbookBytes)[0]

  assert.equal(sheet.rows[0].cells.includes('CID'), false)
  assert.equal(sheet.rows[0].cells.includes('主要官能团'), true)
  assert.equal(sheet.rows[0].cells.includes('FlavorDB2风味描述'), true)
  assert.equal(sheet.rows[1].cells.includes('乙酸乙酯'), true)
})

test('only adds identity fields to the Stage 4 semi-quantification workbook', async () => {
  const [rawBytes, sampleBytes] = await Promise.all([
    readFile(resource('Shimadzu_Raw_Workbook_Example.xlsx')),
    readFile(resource('Shimadzu_Sample_Internal_Standard_Template.xlsx')),
  ])
  const result = await runShimadzuBrowserPipeline({
    rawBytes, sampleBytes, rawName: 'raw.xlsx', sampleName: 'samples.xlsx', name: 'Stage 4 only classification',
    enableClassification: true,
    enrichCasValues: async casValues => new Map(casValues.map(cas => [cas, { 中文名: '乙酸乙酯', 常用英文名: 'Ethyl acetate', 主要官能团: 'carboxylic acid ester', 化合物分类: '酯类', FEMA编号: '2414', FEMA风味描述: 'Aromatic', 'FlavorDB2 CID': '8857', 'FlavorDB2风味描述': 'fruity' }])),
  })
  const zip = await JSZip.loadAsync(result.archiveBytes)
  const { readWorkbookSheets } = await import('./shimadzuWorkbook.js')
  const stage3Path = Object.keys(zip.files).find(path => path.startsWith('03_平行峰面积处理/结果清单/') && path.endsWith('_平行峰面积处理.xlsx'))
  assert.ok(stage3Path)
  const stage3Bytes = await zip.file(stage3Path).async('uint8array')
  const stage4Bytes = await zip.file('04_跨样品合并与半定量/04_全样品_峰面积与浓度.xlsx').async('uint8array')
  const stage3Sheet = readWorkbookSheets(stage3Bytes)[0]
  const stage4Sheet = readWorkbookSheets(stage4Bytes)[0]
  assert.equal(stage3Sheet.rows[0].cells.includes('FlavorDB2 CID'), false)
  assert.equal(stage4Sheet.rows[0].cells.includes('FlavorDB2 CID'), true)
})

test('enriches Stage 4 identities and preserves them through Stage 5 and Stage 6', async () => {
  const [rawBytes, sampleBytes] = await Promise.all([
    readFile(resource('Shimadzu_Raw_Workbook_Example.xlsx')),
    readFile(resource('Shimadzu_Sample_Internal_Standard_Template.xlsx')),
  ])
  const expectedColumns = ['中文名', '常用英文名', '主要官能团', '化合物分类', 'FEMA编号', 'FEMA风味描述', 'FlavorDB2 CID', 'FlavorDB2风味描述']
  const result = await runShimadzuBrowserPipeline({
    rawBytes, sampleBytes, rawName: 'raw.xlsx', sampleName: 'samples.xlsx', name: 'identity enrichment',
    enableClassification: true,
    enrichCasValues: async casValues => new Map(casValues.map(cas => [cas, {
      中文名: '乙酸乙酯', 常用英文名: 'Ethyl acetate', 主要官能团: 'carboxylic acid ester', 化合物分类: '酯类',
      FEMA编号: '2414', FEMA风味描述: 'Aromatic', 'FlavorDB2 CID': '8857', 'FlavorDB2风味描述': 'fruity',
    }])),
  })
  const zip = await JSZip.loadAsync(result.archiveBytes)
  const { readWorkbookSheets } = await import('./shimadzuWorkbook.js')
  const paths = [
    '04_跨样品合并与半定量/04_全样品_峰面积与浓度.xlsx',
    '05_统计_CV_CAS与QC/05_02_Mean浓度与SD.xlsx',
    Object.keys(zip.files).find(path => path.startsWith('06_按矩阵拆分/') && path.endsWith('Mean浓度.xlsx')),
  ]
  for (const path of paths) {
    assert.ok(path)
    const bytes = await zip.file(path).async('uint8array')
    const header = readWorkbookSheets(bytes)[0].rows[0].cells
    assert.deepEqual(expectedColumns.map(column => header.includes(column)), expectedColumns.map(() => true))
  }
})

test('does not add identity columns to later stages when classification is disabled', async () => {
  const [rawBytes, sampleBytes] = await Promise.all([
    readFile(resource('Shimadzu_Raw_Workbook_Example.xlsx')),
    readFile(resource('Shimadzu_Sample_Internal_Standard_Template.xlsx')),
  ])
  const result = await runShimadzuBrowserPipeline({ rawBytes, sampleBytes, enableClassification: false })
  const zip = await JSZip.loadAsync(result.archiveBytes)
  const { readWorkbookSheets } = await import('./shimadzuWorkbook.js')
  const bytes = await zip.file('05_统计_CV_CAS与QC/05_02_Mean浓度与SD.xlsx').async('uint8array')
  assert.equal(readWorkbookSheets(bytes)[0].rows[0].cells.includes('FlavorDB2 CID'), false)
})

test('exports a Stage 4 compound-information audit workbook with one row per CAS', async () => {
  const [rawBytes, sampleBytes] = await Promise.all([
    readFile(resource('Shimadzu_Raw_Workbook_Example.xlsx')),
    readFile(resource('Shimadzu_Sample_Internal_Standard_Template.xlsx')),
  ])
  const result = await runShimadzuBrowserPipeline({
    rawBytes, sampleBytes, enableClassification: true,
    enrichCasValues: async casValues => new Map(casValues.map(cas => [cas, {
      identity: { 中文名: '乙酸乙酯', 常用英文名: 'Ethyl acetate', 主要官能团: 'carboxylic acid ester', 化合物分类: '酯类', FEMA编号: 'NA', FEMA风味描述: 'NA', 'FlavorDB2 CID': 'NA', 'FlavorDB2风味描述': 'NA' },
      audit: { CAS: cas, SMILES: 'CCOC(C)=O', '结构来源': 'PubChem', 'SMARTS 命中规则': 'ester', '分类方法': 'SMARTS', '可靠性': '高', '失败原因': 'NA', '查询时间': '2026-09-21T00:00:00.000Z' },
    }])),
  })
  const zip = await JSZip.loadAsync(result.archiveBytes)
  const auditPath = '04_跨样品合并与半定量/04_化合物信息审核表.xlsx'
  assert.ok(zip.file(auditPath))
  const { readWorkbookSheets } = await import('./shimadzuWorkbook.js')
  const sheet = readWorkbookSheets(await zip.file(auditPath).async('uint8array'))[0]
  assert.deepEqual(sheet.rows[0].cells, ['CAS', 'SMILES', '结构来源', 'SMARTS 命中规则', '分类方法', '可靠性', '失败原因', '查询时间'])
  assert.equal(sheet.rows.length, 4)
})

test('adds independently enabled water thresholds at Stage 4 and preserves them through Stages 5 and 6', async () => {
  const [rawBytes, sampleBytes] = await Promise.all([
    readFile(resource('Shimadzu_Raw_Workbook_Example.xlsx')),
    readFile(resource('Shimadzu_Sample_Internal_Standard_Template.xlsx')),
  ])
  const expectedColumns = ['水中觉察阈值原始数据', '水中觉察阈值来源', '水中觉察阈值（μg/L）']
  const result = await runShimadzuBrowserPipeline({
    rawBytes, sampleBytes, enableClassification: false, enableWaterDetectionThreshold: true,
    resolveWaterDetectionThreshold: async cas => ({
      '水中觉察阈值原始数据': `${cas} raw`, '水中觉察阈值来源': 'test source', '水中觉察阈值（μg/L）': 1.25,
    }),
  })
  const zip = await JSZip.loadAsync(result.archiveBytes)
  const { readWorkbookSheets } = await import('./shimadzuWorkbook.js')
  const paths = [
    '04_跨样品合并与半定量/04_全样品_峰面积与浓度.xlsx',
    '05_统计_CV_CAS与QC/05_02_Mean浓度与SD.xlsx',
    Object.keys(zip.files).find(path => path.startsWith('06_按矩阵拆分/') && path.endsWith('Mean浓度.xlsx')),
  ]
  for (const path of paths) {
    const header = readWorkbookSheets(await zip.file(path).async('uint8array'))[0].rows[0].cells
    assert.deepEqual(expectedColumns.map(column => header.includes(column)), [true, true, true])
  }
  const run = JSON.parse(await zip.file('v2-run.json').async('string'))
  const stageManifest = JSON.parse(await zip.file('04_跨样品合并与半定量/manifest.json').async('string'))
  const completeness = JSON.parse(await zip.file('完整性验证/v2-completeness-verification.json').async('string'))
  assert.deepEqual(run.parameters, {
    enableClassification: false, enableWaterDetectionThreshold: true,
    enableEstimatedReferenceOav: false,
    enableCvScreening: true, cvThreshold: 30,
  })
  assert.equal(stageManifest.parameters.enableWaterDetectionThreshold, true)
  assert.equal(completeness.parameters.enableWaterDetectionThreshold, true)
})

test('does not resolve or export water threshold columns when the independent setting is disabled', async () => {
  const [rawBytes, sampleBytes] = await Promise.all([
    readFile(resource('Shimadzu_Raw_Workbook_Example.xlsx')),
    readFile(resource('Shimadzu_Sample_Internal_Standard_Template.xlsx')),
  ])
  const result = await runShimadzuBrowserPipeline({
    rawBytes, sampleBytes, enableClassification: false, enableWaterDetectionThreshold: false,
    resolveWaterDetectionThreshold: async () => { throw new Error('threshold resolver must not run') },
  })
  const zip = await JSZip.loadAsync(result.archiveBytes)
  const { readWorkbookSheets } = await import('./shimadzuWorkbook.js')
  const header = readWorkbookSheets(await zip.file('04_跨样品合并与半定量/04_全样品_峰面积与浓度.xlsx').async('uint8array'))[0].rows[0].cells
  assert.equal(header.includes('水中觉察阈值（μg/L）'), false)
})

test('exports estimated reference OAV after Stage 6 and forces water thresholds when enabled', async () => {
  const [rawBytes, sampleBytes] = await Promise.all([
    readFile(resource('Shimadzu_Raw_Workbook_Example.xlsx')),
    readFile(resource('Shimadzu_Sample_Internal_Standard_Template.xlsx')),
  ])
  let thresholdCalls = 0
  const result = await runShimadzuBrowserPipeline({
    rawBytes, sampleBytes, enableWaterDetectionThreshold: false, enableEstimatedReferenceOav: true,
    resolveWaterDetectionThreshold: async () => {
      thresholdCalls += 1
      return { '水中觉察阈值原始数据': '1 μg/L', '水中觉察阈值来源': 'test', '水中觉察阈值（μg/L）': 1 }
    },
  })
  assert.equal(thresholdCalls > 0, true)
  assert.equal(result.oavExecuted, true)
  const zip = await JSZip.loadAsync(result.archiveBytes)
  const path = '07_估算参考OAV/07_估算参考OAV.xlsx'
  assert.ok(zip.file(path))
  const { readWorkbookSheets } = await import('./shimadzuWorkbook.js')
  const sheets = readWorkbookSheets(await zip.file(path).async('uint8array'))
  assert.equal(sheets[0].rows[0].cells.includes('估算参考 OAV'), true)
  assert.equal(sheets[0].rows[0].cells.includes('OAV说明'), true)
  const run = JSON.parse(await zip.file('v2-run.json').async('string'))
  assert.equal(run.parameters.enableEstimatedReferenceOav, true)
  assert.equal(run.parameters.enableWaterDetectionThreshold, true)
})

test('turns cancellation into a downloadable audit and partial-result archive', async () => {
  const [rawBytes, sampleBytes] = await Promise.all([
    readFile(resource('Shimadzu_Raw_Workbook_Example.xlsx')),
    readFile(resource('Shimadzu_Sample_Internal_Standard_Template.xlsx')),
  ])
  const controller = new AbortController()
  let error
  try {
    await runShimadzuBrowserPipeline({
      rawBytes, sampleBytes, name: 'cancel audit', signal: controller.signal,
      enableClassification: false, enableWaterDetectionThreshold: false,
      onEvent(event) { if (event.type === 'stage-complete' && event.stage === 0) controller.abort() },
    })
  } catch (value) {
    error = value
  }
  assert.equal(error?.code, 'ANALYSIS_CANCELLED')
  assert.ok(error?.archiveBytes?.byteLength > 0)
  assert.match(error?.fileName || '', /部分结果\.zip$/)
  const zip = await JSZip.loadAsync(error.archiveBytes)
  const state = JSON.parse(await zip.file('取消任务/取消状态.json').async('string'))
  const run = JSON.parse(await zip.file('v2-run.json').async('string'))
  assert.equal(state.status, 'CANCELLED')
  assert.equal(state.errorCode, 'ANALYSIS_CANCELLED')
  assert.equal(state.completedStages.length, 1)
  assert.equal(run.status, 'CANCELLED')
  assert.equal(run.oavExecuted, false)
  assert.deepEqual(run.parameters, {
    enableClassification: false, enableWaterDetectionThreshold: false,
    enableEstimatedReferenceOav: false,
    enableCvScreening: true, cvThreshold: 30,
  })
})

test('cancels promptly while Stage 4 enrichment is awaiting a network result', async () => {
  const [rawBytes, sampleBytes] = await Promise.all([
    readFile(resource('Shimadzu_Raw_Workbook_Example.xlsx')),
    readFile(resource('Shimadzu_Sample_Internal_Standard_Template.xlsx')),
  ])
  const controller = new AbortController()
  const pending = runShimadzuBrowserPipeline({
    rawBytes, sampleBytes, signal: controller.signal, enableClassification: true,
    enrichCasValues: () => new Promise(() => {}),
    onEvent(event) { if (event.type === 'stage-start' && event.stage === 4) controller.abort() },
  })
  const outcome = await Promise.race([
    pending.then(() => null, error => error),
    new Promise(resolve => setTimeout(() => resolve('timeout'), 250)),
  ])
  assert.notEqual(outcome, 'timeout')
  assert.equal(outcome?.code, 'ANALYSIS_CANCELLED')
})

test('honors cancellation at the final coherent stage boundary before sealing a PASS archive', async () => {
  const [rawBytes, sampleBytes] = await Promise.all([
    readFile(resource('Shimadzu_Raw_Workbook_Example.xlsx')),
    readFile(resource('Shimadzu_Sample_Internal_Standard_Template.xlsx')),
  ])
  const controller = new AbortController()
  let error
  try {
    await runShimadzuBrowserPipeline({
      rawBytes, sampleBytes, signal: controller.signal, enableWaterDetectionThreshold: false,
      onEvent(event) { if (event.type === 'stage-complete' && event.stage === 6) controller.abort() },
    })
  } catch (value) {
    error = value
  }
  assert.equal(error?.code, 'ANALYSIS_CANCELLED')
  const zip = await JSZip.loadAsync(error.archiveBytes)
  const state = JSON.parse(await zip.file('取消任务/取消状态.json').async('string'))
  assert.equal(state.completedStages.length, 7)
  assert.equal(state.cancelledBeforeStage, 7)
})

test('exports CAS recovery audit rows without adding unresolved records to CAS analysis', async () => {
  const [rawBytes, sampleBytes] = await Promise.all([
    readFile(resource('Shimadzu_Raw_Workbook_Example.xlsx')),
    readFile(resource('Shimadzu_Sample_Internal_Standard_Template.xlsx')),
  ])
  let invoked = false
  const result = await runShimadzuBrowserPipeline({
    rawBytes, sampleBytes,
    recoverCasRecord: async record => {
      if (!invoked) {
        invoked = true
        return { record, review: { 'CAS 原始值': '0-00-0', 'CAS 来源': '待人工确认', 'PubChem CID': '527299', 'CAS 补全状态': '待人工确认' } }
      }
      return { record, audit: { 'CAS 原始值': record['CAS #'], 'CAS 来源': '岛津原始值', 'PubChem CID': 'NA', 'CAS 补全状态': '无需补全' } }
    },
  })
  assert.equal(result.stages[1].identityReviews.length, 1)
  const zip = await JSZip.loadAsync(result.archiveBytes)
  const reviewBytes = await zip.file('01_Hit1整理/01_CAS恢复与审核.xlsx').async('uint8array')
  const { readWorkbookSheets } = await import('./shimadzuWorkbook.js')
  const sheets = readWorkbookSheets(reviewBytes)
  assert.equal(sheets.find(sheet => sheet.name === '待人工确认').rows[1].cells.includes('527299'), true)
})
