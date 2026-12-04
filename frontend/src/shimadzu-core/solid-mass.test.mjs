import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import { normalizeV2Sample } from './v2-sample-config.mjs';
import { processV2SemiquantBatch, STAGE4_BASE_COLUMNS } from './v2-semiquant-stage.mjs';
import { processV2Statistics } from './v2-statistics-stage.mjs';
import { splitV2Matrices } from './v2-matrix-split-stage.mjs';
import { internalStandardLevel } from './v2-concentration-units.mjs';

test('local computation provenance hashes are portable between Windows and Linux',async()=>{
  const manifest=JSON.parse(await readFile(new URL('./source-manifest.json',import.meta.url),'utf8'));
  for(const item of manifest.files.filter(f=>f.source.startsWith('frontend/'))){
    assert.equal(item.hashNormalization,'utf8-lf');
    const text=await readFile(new URL('./'+item.name,import.meta.url),'utf8');
    assert.equal(createHash('sha256').update(text.replace(/\r\n/g,'\n'),'utf8').digest('hex'),item.sha256,item.name);
  }
});

export function solidFixture(unit='μg/kg',form='固体') {
  const names=['S1','S2','S3'];
  const configs=names.map(sampleName=>normalizeV2Sample({sampleName,sampleGroup:'G',matrixName:'M',sampleForm:form,solidAmountG:form==='固体'?2:'NA',liquidAmountMl:form==='液体'?5:'NA',stockUgMl:100,spikeUl:10,systemMl:5,volumeBasis:'加内标前',includeSpikeVolume:true,internalStandardCas:'123-96-6',internalStandardName:'2-Octanol',resultUnit:unit}));
  const row={'CAS #':'141-78-6',Name:'synthetic analyte','Mol.Form':'C4H8O2','Mol.Weight':88,'Proc.To':'NA','Ret. Index':1000,'Retention Index':1001};
  for(const name of names){row[`${name} Area`]=800000;row[`${name} Area_Status`]='Original';}
  const group={sampleGroup:'G',sampleNames:names,groupTable:{columns:[...STAGE4_BASE_COLUMNS,...names.flatMap(n=>[`${n} Area`,`${n} Area_Status`])],rows:[row]},internalStandards:Object.fromEntries(names.map(n=>[n,{area:1000000,status:'Original',detectedCas:'123-96-6'}]))};
  return {stage3Data:{stage:'03_平行峰面积处理',sampleOrder:names,groupOrder:['G'],groups:{G:group}},sampleConfigs:configs};
}

test('independent literal reference: 1ug IS /2g gives500ugkg, ratio0.8 gives400',()=>{
  const fixture=solidFixture();const result=processV2SemiquantBatch(fixture);
  assert.equal(result.sampleCalculations.S1.internalStandardMassUg,1);
  assert.equal(result.sampleCalculations.S1.internalStandardLevel,500);
  assert.equal(result.table.rows[0]['S1（μg/kg）'],400);
  assert.equal(result.table.columns.some(c=>c.includes('μg/mL')),false);
  assert.equal(internalStandardLevel({...fixture.sampleConfigs[0],spikeUl:20}),1000);
});
test('mgkg is a numerical conversion, not relabeling liquid output',()=>{
  const result=processV2SemiquantBatch(solidFixture('mg/kg'));
  assert.equal(result.table.rows[0]['S1（mg/kg）'],0.4);
});
test('solid mass basis is independent of salt water and vial volume',()=>{
  const f=solidFixture();for(const c of f.sampleConfigs)c.systemMl=20;
  assert.equal(processV2SemiquantBatch(f).table.rows[0]['S1（μg/kg）'],400);
  for(const c of f.sampleConfigs)c.systemMl='NA';
  assert.equal(processV2SemiquantBatch(f).table.rows[0]['S1（μg/kg）'],400);
});
test('liquid behavior baseline remains0.1596806387225549ugmL',()=>{
  const r=processV2SemiquantBatch(solidFixture('μg/mL','液体'));
  assert.equal(r.table.rows[0]['S1（μg/mL）'],0.1596806387225549);
});
test('invalid solid mass, unit and reconciled user level fail closed',()=>{
  const c=solidFixture().sampleConfigs[0];
  assert.throws(()=>normalizeV2Sample({...c,solidAmountG:0}),/INVALID_SOLID_AMOUNT/);
  assert.throws(()=>normalizeV2Sample({...c,resultUnit:'μg/mL'}),/INVALID_RESULT_UNIT/);
  assert.throws(()=>internalStandardLevel({...c,userIsLevel:0.2}),/IS_LEVEL_MISMATCH/);
  assert.throws(()=>internalStandardLevel({...c,stockUgMl:0}),/INVALID_INTERNAL_STANDARD_PARAMETERS/);
  assert.throws(()=>internalStandardLevel({...c,spikeUl:0}),/INVALID_INTERNAL_STANDARD_PARAMETERS/);
});
test('zero internal standard area retains NA',()=>{
  const f=solidFixture();f.stage3Data.groups.G.internalStandards.S1.area=0;
  assert.equal(processV2SemiquantBatch(f).table.rows[0]['S1（μg/kg）'],'NA');
});
test('synthetic two valid ratios and zero-area third standard preserve separate outcomes',()=>{
  const f=solidFixture();
  f.stage3Data.groups.G.groupTable.rows[0]['S2 Area']=1200000;
  f.stage3Data.groups.G.internalStandards.S3.area=0;
  const r=processV2SemiquantBatch(f).table.rows[0];
  assert.equal(r['S1（μg/kg）'],400);assert.equal(r['S2（μg/kg）'],600);assert.equal(r['S3（μg/kg）'],'NA');
});
test('solid statistics and split matrices inherit units and values',()=>{
  const f=solidFixture();const four={...processV2SemiquantBatch(f),stage:'04_跨样品合并与半定量',sampleConfigs:f.sampleConfigs};
  const five={...processV2Statistics({stage4Data:four,enableCvScreening:false}),stage:'05_统计_CV_CAS与QC'};
  assert.equal(five.meanSdBefore.rows[0]['G Mean（μg/kg）'],400);
  const six=splitV2Matrices({stage5Data:five});
  assert.equal(six.matrices[0].beforeMean.rows[0]['G Mean（μg/kg）'],400);
});
test('mixed units in one group or matrix cannot be silently averaged',()=>{
  const f=solidFixture();f.sampleConfigs[1].resultUnit='mg/kg';
  const four={...processV2SemiquantBatch(f),stage:'04_跨样品合并与半定量',sampleConfigs:f.sampleConfigs};
  assert.throws(()=>processV2Statistics({stage4Data:four}),/MIXED_CONCENTRATION_UNITS/);
});
test('different internally consistent groups cannot share a mixed-unit matrix',()=>{
  const configs=['S1','S2','S3','T1','T2','T3'].map((sampleName,i)=>({sampleName,sampleGroup:i<3?'G':'H',matrixName:'M',sampleForm:'固体',resultUnit:i<3?'μg/kg':'mg/kg'}));
  const empty={columns:['CAS #','Name'],rows:[]};
  const data={stage:'05_统计_CV_CAS与QC',sampleOrder:configs.map(c=>c.sampleName),groupOrder:['G','H'],sampleConfigs:configs,triplicateBefore:empty,triplicateAfter:empty,meanSdBefore:empty,meanSdAfter:empty};
  assert.throws(()=>splitV2Matrices({stage5Data:data}),/MIXED_CONCENTRATION_UNITS/);
});
