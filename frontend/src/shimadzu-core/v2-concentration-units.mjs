import { finalIsConcentration } from './semiquant.mjs';

const fail=(code,details={})=>Object.assign(new Error(code),{code,...details});
export function resultUnit(config={}) {
  const unit=String(config.resultUnit || (config.sampleForm==='固体'?'μg/kg':'μg/mL')).replaceAll('µ','μ').replace(/^ug\//,'μg/');
  const allowed=config.sampleForm==='固体'?['μg/kg','mg/kg']:['μg/mL'];
  if(!allowed.includes(unit))throw fail('INVALID_RESULT_UNIT',{sampleName:config.sampleName,unit});
  return unit;
}
export const concentrationColumn=(name,config)=>`${name}（${resultUnit(config)}）`;
export function commonResultUnit(configs) {
  const units=[...new Set(configs.map(resultUnit))];
  if(units.length!==1)throw fail('MIXED_CONCENTRATION_UNITS',{units});
  return units[0];
}
export function internalStandardLevel(config,liquidAuditValue) {
  const unit=resultUnit(config);
  let level;
  if(config.sampleForm==='固体') {
    if(typeof config.solidAmountG!=='number'||!Number.isFinite(config.solidAmountG)||config.solidAmountG<=0)throw fail('INVALID_SOLID_AMOUNT');
    if(![config.stockUgMl,config.spikeUl].every(x=>typeof x==='number'&&Number.isFinite(x)&&x>0))throw fail('INVALID_INTERNAL_STANDARD_PARAMETERS');
    level=config.stockUgMl*config.spikeUl/1000/config.solidAmountG*(unit==='μg/kg'?1000:1);
  } else {
    level=liquidAuditValue ?? finalIsConcentration({stockUgMl:config.stockUgMl,spikeUl:config.spikeUl,systemMl:config.systemMl,basis:config.volumeBasis,method:config.includeSpikeVolume?'include':'ignore',userFinalUgMl:config.userFinalUgMl==='NA'?undefined:config.userFinalUgMl});
  }
  if(!Number.isFinite(level))throw fail('NON_FINITE_CALCULATION');
  if(config.userIsLevel!==undefined&&config.userIsLevel!==null&&config.userIsLevel!==''&&config.userIsLevel!=='NA') {
    const supplied=config.userIsLevel;
    if(typeof supplied!=='number'||!Number.isFinite(supplied)||supplied<0||Math.abs(supplied-level)>(Math.abs(level)*0.001+Number.EPSILON*8))throw fail('IS_LEVEL_MISMATCH',{calculated:level,supplied,unit});
    return supplied;
  }
  return level;
}
