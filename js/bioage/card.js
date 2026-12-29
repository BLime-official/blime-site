import {models} from './models.js';

export function ageText(value) {
  const text = value.toFixed(1);
  return text === '-0.0' ? '0.0' : text;
}

export function cardHash({kdm, phenoAge, hd, chronologicalAge, sex}) {
  const values = [ageText(kdm), ageText(phenoAge), hd.toFixed(2), chronologicalAge, sex];
  return '#v3-' + btoa(values.join(',')).replace(/=+$/, '');
}

export function readCard(hash) {
  if (!/^#v3-[A-Za-z0-9]{1,100}$/.test(hash)) return null;
  let values;
  try { values = atob(hash.slice(4)); } catch { return null; }
  if (!/^-?\d+\.\d,-?\d+\.\d,\d+\.\d{2},\d+(\.\d+)?,(male|female)$/.test(values)) return null;
  const [kdm, phenoAge, hd, age, sex] = values.split(',');
  const card = {kdm: Number(kdm), phenoAge: Number(phenoAge), hd: Number(hd), chronologicalAge: Number(age), sex};
  if (!(card.chronologicalAge >= 18 && card.chronologicalAge <= 120)) return null;
  if (![card.kdm, card.phenoAge, card.hd].every(Number.isFinite)) return null;
  return cardHash(card) === hash ? card : null;
}

export function sexLabel(sex) {
  return sex === 'female' ? '여성' : '남성';
}

export function hdMedian(sex) {
  return models[sex].median;
}

export function difference(value, age) {
  const diff = Number((Number(ageText(value)) - age).toFixed(1));
  return (diff > 0 ? '+' : '') + diff.toFixed(1).replace('-', '−') + '살';
}

export function chartScale(kdm, pheno, age) {
  const min = Math.min(kdm, pheno, age), max = Math.max(kdm, pheno, age);
  const step = Math.max(5, 5 * Math.ceil((max - min) / 15));
  const low = Math.floor(min / step - .28) * step, high = Math.ceil(max / step + .28) * step;
  const ticks = Array.from({length: Math.round((high - low) / step) + 1}, (_, i) => low + i * step);
  return {low, high, step, ticks, at: x => (x - low) / (high - low) * 100};
}

export function gapText(kdm, pheno) {
  const first = Number(ageText(kdm)), second = Number(ageText(pheno));
  const gap = Math.abs(first - second).toFixed(1);
  return +gap === 0 ? '두 생체나이 결과가 같습니다.' :
    (first > second ? 'KDM-BA가 PhenoAge보다 ' : 'PhenoAge가 KDM-BA보다 ') + gap + '살 높게 나왔습니다.';
}
