import {models} from './models.js';

// Clinical Phenotypic Age, 2018 published rounded coefficients.
// CRP uses ln(mg/dL). NOT log1p, and NOT DNAm PhenoAge.
export const FIELDS = [
  {id:'albumin',name:'알부민',english:'Albumin',unit:'g/dL',units:['g/dL','g/L'],example:'4.5',hint:'검진표의 혈청 알부민 수치',range:[2.5,5.5]},
  {id:'creatinine',name:'크레아티닌',english:'Creatinine',unit:'mg/dL',units:['mg/dL','µmol/L'],example:'0.9',hint:'eGFR 대신 크레아티닌을 입력하세요.',range:[0.3,3]},
  {id:'glucose',name:'혈당',english:'Glucose',unit:'mg/dL',units:['mg/dL','mmol/L'],example:'90',hint:'혈당 수치 · 당화혈색소(HbA1c)가 아닙니다.',range:[40,300]},
  {id:'crp',name:'C-반응성 단백',english:'CRP / hs-CRP',unit:'mg/dL',units:['mg/dL','mg/L'],example:'0.1',hint:"염증 수치입니다. 0이나 '<0.1' 같은 미만 표기는 사용할 수 없습니다. 정확한 숫자와 단위를 확인해 주세요.",range:[0.001,1]},
  {id:'lymphocytes',name:'림프구 비율',english:'Lymphocyte %',unit:'%',units:['%'],example:'32',hint:'개수가 아닌 비율(%)을 입력해 주세요.',range:[5,70]},
  {id:'mcv',name:'평균 적혈구 용적',english:'MCV',unit:'fL',units:['fL'],example:'90',hint:'일반 혈액검사(빈혈·혈구 항목)의 MCV 수치',range:[60,120]},
  {id:'rdw',name:'적혈구 분포 폭',english:'RDW-CV',unit:'%',units:['%'],example:'12.8',hint:'RDW-CV(%)만 사용 · RDW-SD(fL)는 사용할 수 없습니다.',range:[8,25]},
  {id:'alp',name:'알칼리 인산분해효소',english:'ALP',unit:'U/L',units:['U/L','IU/L'],example:'65',hint:'AST·ALT·감마지티피와 다른 항목입니다.',range:[10,500]},
  {id:'wbc',name:'백혈구 수',english:'WBC',unit:'10³/µL',units:['10³/µL','10⁹/L','/µL'],example:'5.5',hint:'5.5 × 10³/µL = 5,500 /µL · 단위를 꼭 확인하세요.',range:[1,30]},
];
export const SAMPLE = {age:45,albumin:4.5,creatinine:0.9,glucose:90,crp:0.1,lymphocytes:32,mcv:90,rdw:12.8,alp:65,wbc:5.5};
export function numeric(value) {
  if (typeof value==='number') return value;
  if (typeof value!=='string' || !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(plainNumberText(value))) return NaN;
  return Number(plainNumberText(value));
}
export function normalize(values, units={}) {
  const n={}; const errors={};
  n.age=numeric(values.age);
  if(!Number.isFinite(n.age)||n.age<18||n.age>120) errors.age='검사 당시 만 나이를 18~120세로 입력하세요.';
  for(const f of FIELDS){
    const unit=units[f.id]??f.unit;
    let value=numeric(values[f.id]);
    if(!f.units.includes(unit)){errors[f.id]='지원하는 검사 단위를 선택하세요.';continue;}
    if(!Number.isFinite(value)||value<=0){errors[f.id]=f.id==='crp'?"0보다 큰 정확한 숫자를 입력해 주세요. 0 또는 '미만' 표기는 계산할 수 없습니다.":'0보다 큰 정확한 숫자를 입력하세요.';continue;}
    if(f.id==='albumin'&&unit==='g/L') value/=10;
    if(f.id==='creatinine'&&unit==='µmol/L') value/=88.4;
    if(f.id==='glucose'&&unit==='mmol/L') value/=.0555;
    if(f.id==='crp'&&unit==='mg/L') value/=10;
    if(f.id==='wbc'&&unit==='/µL') value/=1000;
    if(f.id==='lymphocytes'&&value>100) errors[f.id]='림프구 비율은 100% 이하로 입력하세요.';
    if(f.id==='rdw'&&value>100) errors[f.id]='RDW-CV(%) 수치와 단위를 확인하세요.';
    n[f.id]=value;
  }
  return {values:n,errors};
}
export function calculatePhenoAge(values,units={}){
  const checked=normalize(values,units);
  if(Object.keys(checked.errors).length){const e=new Error('입력값을 확인하세요.');e.fields=checked.errors;throw e;}
  const n=checked.values;
  const xb=-19.907-.0336*(n.albumin*10)+.0095*(n.creatinine*88.4)
    +.1953*(n.glucose*.0555)+.0954*Math.log(n.crp)-.012*n.lymphocytes
    +.0268*n.mcv+.3306*n.rdw+.00188*n.alp+.0554*n.wbc+.0804*n.age;
  // Log-domain equivalent: avoids loss of precision for extreme mortality scores.
  const logH=xb+Math.log(Math.expm1(120*.0076927)/.0076927);
  const phenoAge=141.50225+(Math.log(.00553)+logH)/.090165;
  if(!Number.isFinite(phenoAge)) throw new Error('입력 수치가 너무 큽니다. 검사 단위를 다시 확인하세요.');
  const warnings=FIELDS.filter(f=>n[f.id]<f.range[0]||n[f.id]>f.range[1]).map(f=>f.name+': 수치와 검사 단위를 다시 확인하세요.');
  if(n.age<20||n.age>84)warnings.push('PhenoAge 연구 참여자의 나이 범위(20~84세)를 벗어나므로 결과 해석에 주의하세요.');
  if(phenoAge<0||phenoAge>120)warnings.push('PhenoAge가 일반적인 나이 범위를 벗어났습니다. 수치와 단위를 확인해 주세요.');
  return {phenoAge,difference:phenoAge-n.age,chronologicalAge:n.age,warnings,normalized:n};
}



export function analyze(values, units={}){
  const sexError = !['male','female'].includes(values.sex);
  let result;
  try{
    result = calculatePhenoAge(values,units);
  }catch(error){
    if(error.fields && sexError) error.fields.sex='성별을 선택하세요.';
    throw error;
  }
  if(sexError) throw Object.assign(new Error('성별을 선택하세요.'),{fields:{sex:'성별을 선택하세요.'}});

  const n=result.normalized;
  const model=models[values.sex];
  // BioAge's lncrp column is ln(1 + mg/dL), distinct from Clinical PhenoAge.
  const x=[n.albumin,n.creatinine,n.glucose,Math.log1p(n.crp),n.lymphocytes,n.mcv,n.rdw,n.alp,n.wbc];
  let numerator=n.age/model.variance, denominator=1/model.variance;
  for(let i=0;i<x.length;i++){
    const weight=model.k[i]/model.s[i]**2;
    numerator+=(x[i]-model.q[i])*weight;
    denominator+=model.k[i]*weight;
  }
  const kdm=numerator/denominator;
  // Distance from the young reference group, scaled by the fixed NHANES IV SD.
  const delta=x.map((value,i)=>value-model.mean[i]);
  const d2=model.precision.reduce((sum,row,i)=>
    sum+delta[i]*row.reduce((product,v,j)=>product+v*delta[j],0),0);
  const hd=Math.sqrt(d2)/model.scale;
  if(!Number.isFinite(hd)||!Number.isFinite(kdm)) throw new Error('입력 수치와 검사 단위를 다시 확인하세요.');
  if(n.age<30||n.age>75)result.warnings.push('KDM-BA 계산에 사용한 자료의 나이 범위(30~75세)를 벗어나므로 결과 해석에 주의하세요.');
  if(kdm<0||kdm>120)result.warnings.push('KDM-BA가 일반적인 나이 범위를 벗어났습니다. 수치와 단위를 확인해 주세요.');
  return {...result,kdm,hd,hdMedian:model.median,sex:values.sex};
}

export function plainNumberText(raw) {
  const text = raw.normalize('NFKC').trim();
  return /^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(text) ? text.replaceAll(',', '') : text;
}

const factors = {
  albumin: {'g/dL': 1, 'g/L': 10},
  creatinine: {'mg/dL': 1, 'µmol/L': 88.4},
  glucose: {'mg/dL': 1, 'mmol/L': .0555},
  crp: {'mg/dL': 1, 'mg/L': 10},
  wbc: {'10³/µL': 1, '10⁹/L': 1, '/µL': 1000},
  alp: {'U/L': 1, 'IU/L': 1}
};

export function convertUnit(id, text, from, to) {
  const value = numeric(text);
  const units = factors[id];
  if (!Number.isFinite(value) || value <= 0 || !units || !Object.hasOwn(units, from) || !Object.hasOwn(units, to)) return null;
  const converted = Number((value / units[from] * units[to]).toPrecision(12));
  if (!Number.isFinite(converted) || converted <= 0) return null;
  // Use decimal notation so even very small converted numbers remain valid input.
  return converted.toLocaleString('en-US', {useGrouping: false, maximumSignificantDigits: 12});
}
