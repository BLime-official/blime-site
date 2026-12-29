import {ageText, difference, chartScale, gapText, hdMedian, sexLabel} from './card.js';

export const $ = id => document.getElementById('bio-' + id);

export function renderMetrics(result) {
  $('result').classList.toggle('bio-ready', Boolean(result));
  $('kdm-value').textContent = result ? ageText(result.kdm) : '—';
  $('phenoage-value').textContent = result ? ageText(result.phenoAge) : '—';
  $('hd-value').textContent = result ? result.hd.toFixed(2) : '—';
  for (const id of ['kdm-diff', 'phenoage-diff', 'age-label', 'age-gap', 'hd-comparison']) {
    $(id).textContent = '';
  }
  $('ticks').replaceChildren();
  $('kdm-bar').style.width = $('phenoage-bar').style.width = '0';
  $('age-line').style.left = '0';
  if (!result) return;
  const {kdm, phenoAge, chronologicalAge: age, sex} = result;
  $('kdm-diff').textContent = difference(kdm, age);
  $('phenoage-diff').textContent = difference(phenoAge, age);
  $('age-label').textContent = '만 ' + age + '세 · ' + sexLabel(sex);
  const scale = chartScale(kdm, phenoAge, age);
  $('kdm-bar').style.width = scale.at(kdm) + '%';
  $('phenoage-bar').style.width = scale.at(phenoAge) + '%';
  $('age-line').style.left = scale.at(age) + '%';
  for (const value of scale.ticks) {
    const tick = document.createElement('span');
    tick.textContent = value;
    $('ticks').append(tick);
  }
  $('age-gap').textContent = gapText(kdm, phenoAge);
  $('hd-comparison').textContent = '건강한 20~30세 ' + sexLabel(sex) + ' 참고값 ' + hdMedian(sex).toFixed(2);
}
