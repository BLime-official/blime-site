import {readCard, sexLabel} from './card.js';
import {$, renderMetrics} from './result_view.js';

function renderCard() {
  const card = readCard(location.hash);
  renderMetrics(card);
  $('link-error').hidden = Boolean(card);
  $('shared-values').hidden = !card;
  $('shared-profile').textContent = card ? '만 ' + card.chronologicalAge + '세 · ' + sexLabel(card.sex) : '';
  $('shared-profile').hidden = !card;
  document.querySelectorAll('.bio-invitation p').forEach(note => { note.hidden = !card; });
  $('sharedTitle').focus();
}

window.addEventListener('hashchange', renderCard);
renderCard();
