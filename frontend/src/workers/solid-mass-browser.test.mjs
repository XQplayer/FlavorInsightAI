import assert from 'node:assert/strict';
import test from 'node:test';
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import {readFile} from 'node:fs/promises';
import {readSampleConfiguration,readWorkbookSheets} from './shimadzuWorkbook.js';
import {runShimadzuBrowserPipeline,estimatedReferenceOavTable} from './shimadzuPipeline.js';
import {validateV2Samples} from '../shimadzu-core/v2-sample-config.mjs';
function bytes(rows){const w=XLSX.utils.book_new();XLSX.utils.book_append_sheet(w,XLSX.utils.aoa_to_sheet(rows),'样品与内标信息');return new Uint8Array(XLSX.write(w,{type:'array',bookType:'xlsx'}));}
test('unit-first/last newline headers remain numeric and a g sample is not read as mL',()=>{
  const input=bytes([['样品名称','样品形态','样品添加量\ng','μg/mL\n内标储备液浓度','内标添加量\nμL','内标','体系液相体积','结果单位','用户提供的内标添加水平\nμg/kg'],['X1','固体',2,100,10,'123-96-6',5,'μg/kg',500]]);
  const r=readSampleConfiguration(input).samples[0];
  assert.equal(r.solidAmountG,2);assert.equal(r.liquidAmountMl,'NA');assert.equal(r.stockUgMl,100);assert.equal(r.spikeUl,10);assert.equal(r.userIsLevel,500);
});
test('unsupported stock header units do not silently become ugmL',()=>{
  assert.throws(()=>readSampleConfiguration(bytes([['样品名称','内标储备液浓度\nmg/mL'],['X1',100]])),/UNSUPPORTED_SAMPLE_HEADER_UNIT/);
});
test('micro sign and ASCII unit aliases reconcile with unit-bearing headers',()=>{
  for(const alias of ['µg/kg','ug/kg']){
    const input=bytes([['样品名称','样品形态','样品添加量\ng','结果单位','μg/kg\n用户提供的内标添加水平'],['X','固体',2,alias,500]]);
    assert.equal(readSampleConfiguration(input).samples[0].resultUnit,'μg/kg');
  }
});
test('mass-based OAV cannot be divided by water volume threshold',()=>{
  const r=estimatedReferenceOavTable({sampleConfigs:[{sampleName:'X',sampleForm:'固体',resultUnit:'μg/kg'}],table:{rows:[{'CAS #':'141-78-6','水中觉察阈值（μg/L）':10}]},concentrationStatus:[{cas:'141-78-6',sampleName:'X',concentration:400}]}).rows[0];
  assert.equal(r['估算参考 OAV'],'NA');assert.equal(r['浓度单位'],'μg/kg');assert.match(r['OAV说明'],/不兼容/);
});
test('synthetic solid pipeline ZIP preserves mass units through Stage4-6 and OAV',async()=>{
  const raw=await readFile(new URL('../../../resources/shimadzu/templates/Shimadzu_Raw_Workbook_Example.xlsx',import.meta.url));
  const sample=bytes([['样品名称','样品分组','矩阵名称','样品形态','g\n固体样品添加量','内标','内标储备液浓度\nμg/mL','μL\n内标添加量','体系液相体积','结果单位'],...['SampleA-1','SampleA-2','SampleA-3'].map(n=>[n,'SampleA','M','固体',2,'123-96-6',100,10,5,'μg/kg'])]);
  const conf=validateV2Samples(readSampleConfiguration(sample).samples);assert.equal(conf[0].solidAmountG,2);
  const result=await runShimadzuBrowserPipeline({rawBytes:raw,sampleBytes:sample,enableClassification:false,enableWaterDetectionThreshold:false,enableEstimatedReferenceOav:true,resolveWaterDetectionThreshold:async()=>({'水中觉察阈值（μg/L）':10})});
  const zip=await JSZip.loadAsync(result.archiveBytes);
  const stage4=Object.keys(zip.files).find(n=>n.endsWith('04_全样品_峰面积与浓度.xlsx'));
  const sheets=readWorkbookSheets(await zip.file(stage4).async('uint8array'));
  assert.ok(sheets[0].rows[0].cells.includes('SampleA-1（μg/kg）'));assert.ok(!sheets[0].rows[0].cells.includes('SampleA-1（μg/mL）'));
  const sixth=Object.keys(zip.files).find(n=>n.includes('06_按矩阵拆分')&&n.endsWith('Mean浓度.xlsx'));
  assert.ok(readWorkbookSheets(await zip.file(sixth).async('uint8array'))[0].rows[0].cells.includes('SampleA Mean（μg/kg）'));
  const columns=['Name','Mol.Form','Mol.Weight','Proc.To','Ret. Index','Retention Index'];
  const stage4Data=JSON.parse(await zip.file('04_跨样品合并与半定量/data.json').async('string'));
  const reference=stage4Data.table.rows.find(row=>row['CAS #']==='141-78-6');
  assert.equal(reference['Mol.Form'],'C4H8O2');
  for(const filename of Object.keys(zip.files).filter(n=>n.includes('06_按矩阵拆分')&&n.endsWith('.xlsx'))){
    const matrices=XLSX.read(await zip.file(filename).async('uint8array'));
    const row=XLSX.utils.sheet_to_json(matrices.Sheets[matrices.SheetNames[0]]).find(row=>row['CAS #']==='141-78-6');
    assert.deepEqual(columns.map(column=>row[column]),columns.map(column=>reference[column]));
  }
});
