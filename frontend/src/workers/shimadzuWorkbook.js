import * as XLSX from 'xlsx'

import { recoverExcelDateCas } from '../shimadzu-core/cas-identity-recovery.mjs'
import { resultUnit as sampleResultUnit } from '../shimadzu-core/v2-concentration-units.mjs'

const clean = value => String(value ?? '').trim()
const headerKey=value=>clean(value).replaceAll('µ','μ').replace(/\s+/g,'').replace(/(?:[μu]g|mg|ng)\/(?:mL|kg)|mL|[μu]L|g/g,'').replace(/按结果单位/g,'').replace(/[（()）]/g,'')
const headerUnit=value=>clean(value).replaceAll('µ','μ').match(/(?:[μu]g|mg|ng)\/(?:mL|kg)|μL|mL|kg|mg|μg|g/)?.[0]?.replace(/^ug\//,'μg/')
const valueOf = (row, headers, ...names) => {
  for (const name of names) if (headers.has(headerKey(name))) return row[headers.get(headerKey(name))]
  return ''
}
const inferGroup = sampleName => clean(sampleName).match(/^(.*?)(?:[-_]?)([123])$/)?.[1] || clean(sampleName)
const standardName = cas => cas === '123-96-6' ? '2-Octanol' : cas === '589-62-8' ? '4-Octanol' : 'Internal Standard'

export function safeSheetName(value) {
  const invalid = new Set('\\/:*?[]')
  const cleaned = [...clean(value)].map(character => invalid.has(character) ? '_' : character).join('').slice(0, 31)
  return cleaned || 'Sheet1'
}

export function readWorkbookSheets(bytes) {
  const workbook = XLSX.read(bytes, { type: 'array', raw: true, cellDates: false, cellNF: true })
  return workbook.SheetNames.map(name => {
    const sheet = workbook.Sheets[name]
    const casRecoveryEvents = recoverExcelDateCasCells(sheet)
    return {
      name,
      casRecoveryEvents,
      rows: XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: null })
      .map((cells, index) => ({ sourceRow: index + 1, cells })),
    }
  })
}

const SEARCH_SECTION = '[ms similarity search results for spectrum process table]'
const sectionLabel = value => clean(value).toLowerCase()
const sheetCell = (sheet, row, column) => sheet[XLSX.utils.encode_cell({ r: row, c: column })]
const isDateNumberFormat = format => /[ymd]/i.test(String(format || '').replace(/\[[^\]]*\]/g, ''))

function excelDateParts(serial) {
  if (!Number.isFinite(serial)) return null
  const date = new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86_400_000)
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() }
}

function rowStartsSection(sheet, row, range) {
  for (let column = range.s.c; column <= range.e.c; column += 1) {
    if (/^\[[^\]]+\]$/.test(clean(sheetCell(sheet, row, column)?.v))) return true
  }
  return false
}

function recoverExcelDateCasCells(sheet) {
  if (!sheet?.['!ref']) return []
  const range = XLSX.utils.decode_range(sheet['!ref'])
  const events = []
  for (let row = range.s.r; row <= range.e.r; row += 1) {
    const isSearchSection = Array.from({ length: range.e.c - range.s.c + 1 }, (_, offset) => (
      sectionLabel(sheetCell(sheet, row, range.s.c + offset)?.v) === SEARCH_SECTION
    )).some(Boolean)
    if (!isSearchSection) continue
    let headerRow = null
    let casColumn = null
    for (let candidateRow = row + 1; candidateRow <= range.e.r && !rowStartsSection(sheet, candidateRow, range); candidateRow += 1) {
      for (let column = range.s.c; column <= range.e.c; column += 1) {
        if (sectionLabel(sheetCell(sheet, candidateRow, column)?.v) === 'cas #') {
          headerRow = candidateRow
          casColumn = column
          break
        }
      }
      if (headerRow !== null) break
    }
    if (headerRow === null) continue
    for (let dataRow = headerRow + 1; dataRow <= range.e.r && !rowStartsSection(sheet, dataRow, range); dataRow += 1) {
      const cell = sheetCell(sheet, dataRow, casColumn)
      if (cell?.t !== 'n' || !isDateNumberFormat(cell.z)) continue
      const originalValue = cell.v
      const date = excelDateParts(originalValue)
      if (!date) continue
      const recovered = recoverExcelDateCas(date)
      if (recovered.status !== 'recovered') {
        events.push({ sourceRow: dataRow + 1, originalValue, recoveredCas: null, source: '待人工确认', status: '未恢复' })
        continue
      }
      cell.v = recovered.cas
      cell.t = 's'
      // The recovered CAS is text. A leftover Excel date format causes newer
      // SheetJS releases to coerce this string to Invalid Date on JSON export.
      cell.z = '@'
      cell.w = recovered.cas
      events.push({ sourceRow: dataRow + 1, originalValue, recoveredCas: recovered.cas, source: 'Excel 日期恢复', status: '已恢复' })
    }
  }
  return events
}

export function readSampleConfiguration(bytes) {
  const sheets = readWorkbookSheets(bytes)
  const sheet = sheets.find(entry => entry.rows.some(row => row.cells.includes('样品名称')))
  if (!sheet) throw Object.assign(new Error('SAMPLE_CONFIGURATION_SHEET_MISSING'), { code: 'SAMPLE_CONFIGURATION_SHEET_MISSING' })
  const headerIndex = sheet.rows.findIndex(row => row.cells.includes('样品名称'))
  const headerCells=sheet.rows[headerIndex].cells
  const headers = new Map()
  for(const [index,value] of headerCells.entries()) {
    const key=headerKey(value)
    if(!key)continue
    if(headers.has(key))throw Object.assign(new Error('DUPLICATE_SAMPLE_HEADER'),{code:'DUPLICATE_SAMPLE_HEADER',header:value})
    headers.set(key,index)
    const unit=headerUnit(value)
    if(unit&&/内标(?:添加|储备液)浓度|用户提供的内标终浓度/.test(key)&&unit!=='μg/mL'&&unit!=='ug/mL')throw Object.assign(new Error('UNSUPPORTED_SAMPLE_HEADER_UNIT'),{code:'UNSUPPORTED_SAMPLE_HEADER_UNIT',header:value})
    const expectedUnit={'固体样品添加量':'g','液体样品添加量':'mL','内标添加量':'μL','体系液相体积':'mL'}[key]
    if(unit&&expectedUnit&&unit!==expectedUnit)throw Object.assign(new Error('UNSUPPORTED_SAMPLE_HEADER_UNIT'),{code:'UNSUPPORTED_SAMPLE_HEADER_UNIT',header:value})
  }
  const samples = []
  for (const source of sheet.rows.slice(headerIndex + 1)) {
    const row = source.cells
    const sampleName = clean(valueOf(row, headers, '样品名称'))
    if (!sampleName) continue
    const sampleForm = clean(valueOf(row, headers, '样品形态')) || '液体'
    const amountUnit=headerUnit(headerCells[headers.get('样品添加量')])
    if(amountUnit&&amountUnit!==(sampleForm==='固体'?'g':'mL'))throw Object.assign(new Error('SAMPLE_AMOUNT_UNIT_MISMATCH'),{code:'SAMPLE_AMOUNT_UNIT_MISMATCH',sampleName,sourceRow:source.sourceRow})
    const levelUnit=headerUnit(headerCells[headers.get('用户提供的内标添加水平')])
    const selectedUnit=sampleResultUnit({sampleForm,resultUnit:clean(valueOf(row,headers,'结果单位'))})
    if(levelUnit&&levelUnit!==selectedUnit)throw Object.assign(new Error('IS_LEVEL_HEADER_UNIT_MISMATCH'),{code:'IS_LEVEL_HEADER_UNIT_MISMATCH',sampleName})
    const legacyAmount = valueOf(row, headers, '样品添加量')
    const liquidAmountMl = headers.has(headerKey('液体样品添加量（mL）'))
      ? valueOf(row, headers, '液体样品添加量（mL）')
      : sampleForm === '液体' ? legacyAmount : 'NA'
    const solidAmountG = headers.has(headerKey('固体样品添加量（g）'))
      ? valueOf(row, headers, '固体样品添加量（g）')
      : sampleForm === '固体' ? legacyAmount : 'NA'
    const rawStandard = clean(valueOf(row, headers, '内标', '内标 CAS', '内标CAS'))
    const internalStandardCas = rawStandard.match(/\d{1,7}-\d{2}-\d/)?.[0] ?? rawStandard
    const systemCell = valueOf(row, headers, '体系液相体积', '体系液相体积（mL）')
    samples.push({
      sampleName,
      sampleGroup: clean(valueOf(row, headers, '样品分组')) || inferGroup(sampleName),
      matrixName: clean(valueOf(row, headers, '矩阵名称')) || '浓度矩阵',
      sampleType: clean(valueOf(row, headers, '样品类型', '样品类别')),
      sampleForm,
      liquidAmountMl,
      solidAmountG,
      internalStandardCas,
      internalStandardName: clean(valueOf(row, headers, '内标名称')) || standardName(internalStandardCas),
      stockUgMl: valueOf(row, headers, '内标添加浓度（μg/mL）', '内标储备液浓度'),
      spikeUl: valueOf(row, headers, '内标添加量（μL）', '内标添加量'),
      systemMl: clean(systemCell) ? systemCell : (sampleForm === '液体' ? liquidAmountMl : systemCell),
      volumeBasis: valueOf(row, headers, '体系体积口径') || '加内标前',
      headspaceSystem: valueOf(row, headers, '顶空体系', '顶空体系说明'),
      includeSpikeVolume: valueOf(row, headers, '是否纳入内标体积', '计算方法') || '是',
      userFinalUgMl: clean(valueOf(row, headers, '用户提供的内标终浓度（μg/mL）', '用户提供的内标终浓度'))===''?'NA':valueOf(row, headers, '用户提供的内标终浓度（μg/mL）', '用户提供的内标终浓度'),
      resultUnit: selectedUnit,
      userIsLevel: clean(valueOf(row,headers,'用户提供的内标添加水平'))===''?'NA':valueOf(row,headers,'用户提供的内标添加水平'),
      includeInAnalysis: valueOf(row, headers, '是否纳入分析') || '是',
      notes: clean(valueOf(row, headers, '备注')),
      sourceRow: source.sourceRow,
    })
  }
  return { samples, sheetName: sheet.name }
}

const calculatedColumn = name => /（(?:μg\/mL|μg\/kg|mg\/kg)）|\b(?:Mean|SD|CV)\b/i.test(name)

export function writeTableWorkbook(sheets) {
  const workbook = XLSX.utils.book_new()
  const usedNames = new Set()
  for (const table of sheets) {
    const columns = [...table.columns]
    const rows = table.rows.map(row => columns.map(column => row?.[column] ?? 'NA'))
    const sheet = XLSX.utils.aoa_to_sheet([columns, ...rows])
    for (const [columnIndex, column] of columns.entries()) {
      if (!calculatedColumn(column)) continue
      for (let rowIndex = 1; rowIndex <= rows.length; rowIndex += 1) {
        const address = XLSX.utils.encode_cell({ r: rowIndex, c: columnIndex })
        if (sheet[address]?.t === 'n') sheet[address].z = '0.0000'
      }
    }
    sheet['!cols'] = columns.map(column => ({ wch: Math.min(36, Math.max(12, clean(column).length + 4)) }))
    let name = safeSheetName(table.name)
    for (let suffix = 2; usedNames.has(name); suffix += 1) name = safeSheetName(`${table.name}-${suffix}`)
    usedNames.add(name)
    XLSX.utils.book_append_sheet(workbook, sheet, name)
  }
  return new Uint8Array(XLSX.write(workbook, { type: 'array', bookType: 'xlsx', cellStyles: true }))
}
