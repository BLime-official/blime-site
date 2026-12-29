import {FIELDS, SAMPLE, analyze, convertUnit} from './calc.js';
import {ageText, cardHash, readCard, sexLabel} from './card.js';
import {$, renderMetrics} from './result_view.js';

const form = $('dataForm');
const dialog = $('share-dialog');
const ids = ['age', ...FIELDS.map(field => field.id)];
let sample = false;
let submitted = false;
let currentResult = null;
let shareUrl = '';
let dialogSequence = 0;

function readValues() {
  const values = Object.fromEntries(ids.map(id => [id, $(id).value]));
  values.sex = form.querySelector('[name="bio-sex"]:checked')?.value ?? '';
  return values;
}

function updateProgress() {
  const count = Object.values(readValues()).filter(value => value.trim()).length;
  $('count').textContent = count;
  form.querySelector('progress').value = count;
}

function errorField(id, message) {
  const controls = id === 'sex' ? [$('female'), $('male')] : [$(id)];
  const group = id === 'sex' ? $('sex') : $(id).closest('.bio-datum');
  group.classList.toggle('bio-invalid', Boolean(message));
  for (const control of controls) {
    if (message) control.setAttribute('aria-invalid', 'true');
    else control.removeAttribute('aria-invalid');
  }
  $('bad-' + id).textContent = message || '';
  $('bad-' + id).hidden = !message;
}

function showErrors(error = null) {
  const fields = error?.fields ?? {};
  for (const id of [...ids, 'sex']) errorField(id, fields[id]);
  const summary = !error ? '' : error.fields ?
    Object.keys(fields).length + '개 항목을 확인해 주세요.' : error.message;
  if ($('err').textContent !== summary) $('err').textContent = summary;
  $('err').hidden = !error;
}

function validate() {
  const units = Object.fromEntries(FIELDS.map(field => {
    const unit = $('unit-' + field.id);
    return [field.id, unit instanceof HTMLSelectElement ? unit.value : field.unit];
  }));
  try {
    const result = analyze(readValues(), units);
    showErrors();
    return {result};
  } catch (error) {
    showErrors(error);
    return {error};
  }
}

function clearShare() {
  dialogSequence++;
  shareUrl = '';
  if (dialog.open) dialog.close();
  $('manual-link').value = '';
  $('manual-link').hidden = true;
  $('share-status').textContent = '';
  for (const id of ['share-age', 'share-sex', 'share-kdm', 'share-phenoage', 'share-hd']) $(id).textContent = '';
}

function render(result) {
  currentResult = result;
  clearShare();
  renderMetrics(result);
  $('badge').textContent = result ? (sample ? '예시 결과' : '분석 완료') : '입력 중';
  $('caption').textContent = result ? '만 ' + result.chronologicalAge + '세 · ' + sexLabel(result.sex) + (sample ? ' · 가상 검진값' : '') :
    '모든 항목을 입력한 뒤 계산해 주세요.';
  $('share').hidden = !result || sample || !readCard(cardHash(result));
  const list = $('warnings').querySelector('ul');
  list.replaceChildren();
  for (const warning of result?.warnings ?? []) {
    const item = document.createElement('li');
    item.textContent = warning;
    list.append(item);
  }
  $('warnings').hidden = !list.childElementCount;
  $('result-status').textContent = result ? [
    $('badge').textContent, $('caption').textContent,
    'KDM-BA ' + ageText(result.kdm) + '세', 'PhenoAge ' + ageText(result.phenoAge) + '세',
    'HD ' + result.hd.toFixed(2), $('hd-comparison').textContent
  ].join('. ') : '';
}

function changed() {
  $('sampled').hidden = !sample;
  $('sample-status').textContent = '';
  updateProgress();
  render(null);
  if (submitted) validate();
}

function resetUnits() {
  for (const field of FIELDS) {
    const unit = $('unit-' + field.id);
    if (unit instanceof HTMLSelectElement) {
      unit.value = field.unit;
      unit.dataset.previous = field.unit;
      $(field.id).placeholder = '예: ' + field.example;
    }
  }
}

for (const field of FIELDS) {
  const unit = $('unit-' + field.id);
  if (!(unit instanceof HTMLSelectElement)) continue;
  unit.dataset.previous = field.unit;
  unit.addEventListener('change', () => {
    const input = $(field.id);
    const converted = convertUnit(field.id, input.value, unit.dataset.previous, unit.value);
    if (converted !== null) input.value = converted;
    unit.dataset.previous = unit.value;
    input.placeholder = '입력';
    changed();
  });
}

form.addEventListener('input', event => {
  if (!(event.target instanceof HTMLInputElement)) return;
  sample = false;
  $('fill').disabled = true;
  changed();
});

$('fill').addEventListener('click', () => {
  resetUnits();
  for (const id of ids) $(id).value = SAMPLE[id];
  $('female').checked = true;
  sample = true;
  submitted = false;
  showErrors();
  changed();
  $('sample-status').textContent = $('sampled').textContent;
  $('show').focus();
});

function reset() {
  form.reset();
  resetUnits();
  sample = false;
  submitted = false;
  $('fill').disabled = false;
  showErrors();
  changed();
}
document.querySelectorAll('.bio-reset').forEach(button => button.addEventListener('click', () => {
  reset();
  $('age').focus();
}));
window.addEventListener('pageshow', event => {
  if (event.persisted) reset();
});
$('edit').addEventListener('click', () => $('age').focus());

form.addEventListener('submit', event => {
  event.preventDefault();
  submitted = true;
  $('sample-status').textContent = '';
  const {result, error} = validate();
  if (error) {
    render(null);
    if (error.fields) {
      const first = ['age', 'sex', ...ids.slice(1)].find(id => error.fields[id]);
      $(first === 'sex' ? 'female' : first).focus();
    } else {
      $('show').focus();
    }
    return;
  }
  render(result);
  $('sampled').hidden = true;
  $('reportTitle').focus({preventScroll: true});
  const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'auto';
  $('reportTitle').scrollIntoView({block: 'start', behavior});
  if (!sample && typeof window.gtag === 'function') window.gtag('event', 'phenoage_calculate');
});

$('share').addEventListener('click', () => {
  if (!currentResult || sample) return;
  const hash = cardHash(currentResult);
  const card = readCard(hash);
  if (!card) return;
  shareUrl = new URL('card/' + hash, location.href).href;
  $('share-age').textContent = card.chronologicalAge;
  $('share-sex').textContent = sexLabel(card.sex);
  $('share-kdm').textContent = ageText(card.kdm) + '세';
  $('share-phenoage').textContent = ageText(card.phenoAge) + '세';
  $('share-hd').textContent = card.hd.toFixed(2);
  $('share-native').hidden = typeof navigator.share !== 'function' ||
    (typeof navigator.canShare === 'function' && !navigator.canShare({url: shareUrl}));
  dialog.showModal();
});

$('share-close').addEventListener('click', () => dialog.close());
dialog.addEventListener('click', event => {
  if (event.target !== dialog) return;
  const rect = dialog.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
});
dialog.addEventListener('close', () => {
  if (dialog.open) return;
  clearShare();
  if (!$('share').hidden) $('share').focus();
});

$('copy-link').addEventListener('click', async () => {
  const sequence = dialogSequence;
  try {
    await navigator.clipboard.writeText(shareUrl);
    if (sequence !== dialogSequence || !dialog.open) return;
    $('share-status').classList.remove('bio-fallback');
    $('share-status').textContent = '링크를 복사했습니다.';
    $('manual-link').hidden = true;
    $('manual-link').value = '';
  } catch {
    if (sequence !== dialogSequence || !dialog.open) return;
    $('share-status').classList.add('bio-fallback');
    $('share-status').textContent = '아래 링크를 직접 복사해 주세요.';
    $('manual-link').value = shareUrl;
    $('manual-link').hidden = false;
    $('manual-link').focus();
    $('manual-link').select();
  }
});

$('share-native').addEventListener('click', async () => {
  const sequence = dialogSequence;
  try {
    await navigator.share({title: '생체나이 분석 결과', url: shareUrl});
    if (sequence === dialogSequence && dialog.open) dialog.close();
  } catch (error) {
    if (sequence === dialogSequence && dialog.open && error.name !== 'AbortError') {
      $('share-status').textContent = '공유 메뉴를 열 수 없습니다. 링크 복사를 이용해 주세요.';
    }
  }
});
