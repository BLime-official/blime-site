// 스크래핑 대시보드: 아이허브·쿠팡 탭, 신규 상품 차트, 운영자 실시간 검토.
// 차트 값은 페이지가 심은 window.BLIME_NEW_PRODUCTS_DAILY다.
(() => {
    let chart = null;
    const DASH_TAB_KEY = 'blime:dash-tab';

    // 탭. 고른 탭은 주소의 #coupang으로 남아 새로고침해도 유지된다(아이허브는 해시 없음).
    // 좌우 화살표·Home·End로 탭 사이를 옮긴다(WAI-ARIA 탭 패턴, 고르면 바로 바뀐다).
    const initTabs = () => {
        const tabs = [...document.querySelectorAll('.dash-tabs [role="tab"]')];
        if (tabs.length === 0) return;

        let returnTab = null;
        const select = (tab, { focus = false, remember = false } = {}) => {
            tabs.forEach((other) => {
                const selected = other === tab;
                other.setAttribute('aria-selected', String(selected));
                if (selected) {
                    other.removeAttribute('tabindex');
                } else {
                    other.setAttribute('tabindex', '-1');
                }
                const panel = document.getElementById(other.getAttribute('aria-controls'));
                if (panel) panel.hidden = !selected;
            });
            if (focus) tab.focus();
            if (remember) {
                returnTab = null;
                const hash = tab === tabs[0] ? '' : `#${tab.dataset.tab}`;
                history.replaceState(null, '', `${location.pathname}${location.search}${hash}`);
            }
            // 쿠팡 탭으로 연 페이지에서는 차트가 숨은 패널 안에서 만들어져 크기가 없다. 보일 때 다시 잰다.
            if (chart && tab.dataset.tab === 'iherb') chart.resize();
        };

        const fromHash = () => tabs.find((tab) => `#${tab.dataset.tab}` === location.hash) || tabs[0];

        tabs.forEach((tab, index) => {
            tab.addEventListener('click', () => select(tab, { remember: true }));
            tab.addEventListener('keydown', (event) => {
                const next = {
                    ArrowRight: tabs[(index + 1) % tabs.length],
                    ArrowLeft: tabs[(index - 1 + tabs.length) % tabs.length],
                    Home: tabs[0],
                    End: tabs[tabs.length - 1],
                }[event.key];
                if (!next) return;
                event.preventDefault();
                select(next, { focus: true, remember: true });
            });
        });
        const explicit = tabs.find((tab) => `#${tab.dataset.tab}` === location.hash);
        try {
            const saved = sessionStorage.getItem(DASH_TAB_KEY);
            sessionStorage.removeItem(DASH_TAB_KEY);
            if (!explicit) returnTab = tabs.find((tab) => tab.dataset.tab === saved) || null;
        } catch (error) {
            // 저장소를 사용할 수 없어도 탭과 로그인은 동작한다.
        }
        const restoreReturnHash = () => {
            if (!returnTab || location.hash) return false;
            select(returnTab, { remember: true });
            return true;
        };
        // OAuth 복귀 해시가 아직 토큰을 담고 있으면 SDK가 읽을 때까지 건드리지 않는다.
        window.addEventListener('hashchange', () => {
            if (!restoreReturnHash()) select(fromHash());
        });
        window.addEventListener('blime:auth-state-changed', restoreReturnHash);
        if (!restoreReturnHash()) select(explicit || returnTab || tabs[0]);
    };

    const element = (tag, className = '', text = null) => {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== null) node.textContent = text;
        return node;
    };

    const button = (text, onClick) => {
        const node = element('button', 'btn-ghost', text);
        node.type = 'button';
        node.addEventListener('click', onClick);
        return node;
    };

    // 공개 실패 표와 같은 사유·KST 표시, 단 48시간 기준은 빌드 시각이 아니라 GET의 server_time이다.
    const REASONS = new Map([
        ['option_changed', ['규격 변경', 'warn']],
        ['unknown_delivery', ['배송 확인 필요', 'warn']],
        ['http_404', ['상품 없음(404)', 'danger']],
        ['http_401', ['인증 거절', 'danger']],
        ['http_403', ['인증 거절', 'danger']],
        ['http_429', ['호출 제한', 'danger']],
        ['http_5xx', ['서버 오류(5xx)', '']],
        ['network', ['네트워크', '']],
        ['shape_error', ['응답 형식', '']],
    ]);
    const ACTION_LABELS = new Map([
        ['approve_option', '로켓직구 컨펌 (새 규격 반영)'],
        ['confirm_seller', '판매자 배송으로 확인'],
        ['confirm_rocket', '로켓직구 컨펌'],
        ['deactivate', '연결 끄기'],
    ]);
    const ACTION_TONES = new Map([
        ['approve_option', 'approve'],
        ['confirm_seller', 'seller'],
        ['confirm_rocket', 'rocket'],
        ['deactivate', 'danger'],
    ]);
    const ACTIONS_BY_ERROR = new Map([
        ['option_changed', ['approve_option', 'confirm_seller', 'deactivate']],
        ['unknown_delivery', ['confirm_seller', 'confirm_rocket', 'deactivate']],
    ]);
    const actionsFor = (item) => ACTIONS_BY_ERROR.get(item.last_error) || ['deactivate'];
    const canReview = (item, action) => {
        if (!actionsFor(item).includes(action)) return false;
        if (action === 'deactivate') return true;
        const seen = item.last_seen;
        if (!seen) return false;
        // SQL RPC와 동일하게 null만 미관찰이다(빈 배송 문자열이나 로켓 false도 관찰값).
        if (action === 'approve_option') return seen.option != null;
        return seen.delivery_type != null && seen.is_rocket != null
            && (item.last_error !== 'option_changed' || seen.option != null);
    };
    const CONFLICT_MESSAGES = new Map([
        ['state_changed', '수집 상태가 방금 변경되어 조치를 저장하지 못했습니다(409).'],
        ['snapshot_missing', '필수 감지 상세가 없어 조치를 저장하지 못했습니다(409).'],
        ['already_pending', '이미 반영 예정인 조치가 있습니다(409).'],
        ['not_pending', '이미 적용되었거나 취소된 조치입니다(409).'],
    ]);
    const REFRESH_HINT = ' 새로고침 후 다시 확인해 주세요.';
    const kstMinutes = (value) => {
        const time = Date.parse(value);
        return Number.isFinite(time)
            ? new Date(time + 9 * 60 * 60 * 1000).toISOString().slice(5, 16).replace('T', ' ')
            : '-';
    };

    const safeReviewUrl = (value, coupang) => {
        if (typeof value !== 'string') return null;
        if (!coupang) value = value.trim();
        if (!/^https?:\/\//i.test(value)) return null;
        try {
            const url = new URL(value);
            if (url.username || url.password || url.port) return null;
            const host = url.hostname;
            if (coupang) {
                if (url.protocol !== 'https:' || !host.split('.').every(Boolean)) return null;
                return host === 'coupang.com' || host.endsWith('.coupang.com') ? url.href : null;
            }
            if (!['https:', 'http:'].includes(url.protocol) || !host.split('.').every(Boolean)) return null;
            if (host === 'fcnt.link') return url.href;
            if (host !== 'fallcent.com' && !host.endsWith('.fallcent.com')) return null;
            // 이전 목록 API가 숫자 ID를 웹 주소로 바꿔 보낸 경우에도 링크를 숨긴다.
            if (/^\/product\/(?:detail\/)?(?:[0-9]|%3[0-9])+(?:\/|$)/i.test(url.pathname)) return null;
            return url.href;
        } catch (error) {
            return null;
        }
    };

    const renderVerifyLinks = (item) => {
        const links = element('div', 'verify-links');
        const fallcent = safeReviewUrl(item.fallcent_url, false);
        const partners = safeReviewUrl(item.partners_url, true);
        if (fallcent) {
            const link = element('a', 'ext-link', '폴센트 확인 ↗');
            link.href = fallcent;
            links.append(link);
        } else {
            links.append(element('span', 'verify-link-missing', '폴센트 웹 링크 미확인'));
        }
        if (partners) {
            const link = element('a', 'ext-link coupang', '쿠팡 확인 ↗ ');
            link.href = partners;
            link.title = '쿠팡 파트너스 링크 (자가 클릭 주의)';
            link.append(element('span', 'partner-tag', '파트너스'));
            links.append(link);
        }
        for (const link of links.children) {
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
        }
        return links;
    };

    const renderSnapshot = (item) => {
        const box = element('div', 'snapshot-box');
        const seen = item.last_seen;
        const option = item.option_label ?? '-';
        if (!['option_changed', 'unknown_delivery'].includes(item.last_error)) {
            box.append(element('div', 'snapshot-line snap-sub',
                `기존 연결 규격: ${option} (응답 본문 없음 — 링크에서 상품 존재 여부 확인)`));
            return box;
        }
        if (!seen) {
            box.append(element('div', 'snapshot-line snap-sub', `기존 연결 규격: ${option}`),
                element('div', 'snapshot-line snap-sub', '감지 상세는 다음 수집(07:05·13:05) 이후 표시됩니다'));
            return box;
        }
        const stock = seen.out_of_stock === true ? '품절' : seen.out_of_stock === false ? '판매 중' : '-';
        const price = seen.price == null
            ? (seen.out_of_stock === true ? '가격 없음(품절)' : '가격 없음')
            : `${window.BLIME_FORMAT.price(seen.price)}원`;
        const line = element('div', 'snapshot-line');
        if (item.last_error === 'option_changed') {
            line.append(element('span', 'snap-label', '규격'), element('span', 'snap-old', option),
                element('span', 'snap-arrow', '→'), element('span', 'snap-new', seen.option ?? '-'));
            box.append(line, element('div', 'snapshot-line snap-sub', `감지 시점: ${price} · ${stock}`));
        } else {
            const delivery = seen.delivery_type === '' ? '(빈 값)' : seen.delivery_type ?? '-';
            const rocket = seen.is_rocket == null ? '-' : String(seen.is_rocket);
            line.append(element('span', 'snap-label', '감지 배송'), element('span', 'snap-code', delivery),
                element('span', 'snap-code', `로켓 ${rocket}`));
            box.append(line, element('div', 'snapshot-line snap-sub', `감지 규격: ${seen.option ?? '-'} · ${price} · ${stock}`));
        }
        return box;
    };

    const renderReviewCard = (item, serverTime, state, onAction) => {
        const card = element('article', `review-card${item.pending_review ? ' is-pending' : ''}`);
        card.dataset.offerId = item.offer_id;
        const top = element('div', 'review-card-top');
        const title = element('div', 'review-title-wrap');
        const code = item.last_error || '-';
        const [reason, tone] = REASONS.get(code) || [code.replace(/^http_(\d{3})$/, 'HTTP $1'), ''];
        const linked = item.listed === true && Number.isSafeInteger(item.product_id) && item.product_id > 0;
        const name = element(linked ? 'a' : 'span', 'review-name', item.name || `상품 ${item.product_id}`);
        if (linked) name.href = `products/product_${item.product_id}.html`;
        title.append(element('span', `reason${tone ? ' ' + tone : ''}`, reason), name);
        const meta = element('div', 'review-meta');
        meta.append(element('span', 'fail-cnt', `연속 ${item.consecutive_failures}회`),
            element('span', '', `마지막 성공 ${kstMinutes(item.last_fetched_at)}`));
        const lastSuccess = Date.parse(item.last_fetched_at);
        if (!Number.isFinite(lastSuccess) || Date.parse(serverTime) - lastSuccess > 48 * 60 * 60 * 1000) {
            meta.append(element('span', 'hidden-flag', '비교 숨김'));
        }
        top.append(title, meta);
        const detail = element('div', 'review-detail-row');
        const links = renderVerifyLinks(item);
        detail.append(renderSnapshot(item));
        if (links.childElementCount) detail.append(links);
        card.append(top, detail);
        const row = element('div', 'review-actions-row');
        const buttons = element('div', 'action-buttons');
        const addAction = (label, action, tone = '', enabled = true) => {
            const node = button(label, () => onAction(action));
            node.className = `act-btn${tone ? ' ' + tone : ''}`;
            node.disabled = Boolean(state.busy) || !enabled;
            buttons.append(node);
        };
        if (item.pending_review) {
            const pending = item.pending_review;
            const badge = element('div', 'pending-badge');
            badge.append(element('span', 'pending-chip', '반영 예정'),
                element('span', '', `${ACTION_LABELS.get(pending.action) || pending.action} · ${kstMinutes(pending.created_at)} 등록 (다음 07:05 / 13:05 수집 시작 시 적용)`));
            row.append(badge);
            buttons.classList.add('cols-1');
            addAction('조치 취소', 'cancel');
        } else if (state.confirming) {
            row.append(element('div', 'confirm-inline',
                '정말 연결을 끌까요? 다음 수집부터 제외되고 상품 상세의 쿠팡 비교가 사라집니다.'));
            addAction('연결 끄기 확정', 'deactivate', 'danger-solid');
            addAction('돌아가기', 'back');
        } else {
            row.classList.add('is-idle');
            buttons.classList.add(item.last_error === 'option_changed' ? 'cols-option'
                : item.last_error === 'unknown_delivery' ? 'cols-3' : 'cols-1');
            for (const action of actionsFor(item)) {
                addAction(ACTION_LABELS.get(action), action === 'deactivate' ? 'ask-deactivate' : action,
                    ACTION_TONES.get(action), canReview(item, action));
            }
        }
        row.append(buttons);
        card.append(row);
        if (state.error) {
            const error = element('div', 'row-error');
            error.setAttribute('role', 'alert');
            const close = button('닫기', () => onAction('dismiss'));
            close.disabled = Boolean(state.busy);
            error.append(element('span', '', state.error), close);
            card.append(error);
        }
        return card;
    };

    const initReviews = () => {
        const auth = window.BLIME_AUTH;
        const url = window.BLIME_COUPANG_REVIEW_URL;
        const anonKey = window.BLIME_SUPABASE_CONFIG?.anonKey;
        const bar = document.getElementById('adminBar');
        const panel = document.getElementById('coupangFailurePanel');
        if (!auth || !url || !anonKey || !bar || !panel) return;

        const client = auth.getClient();
        const publicNodes = [...panel.childNodes];
        const publicHidden = panel.hidden;
        let reviewItems = [];
        let reviewServerTime = null;
        const cardStates = new Map();
        let reviewSession = null;
        let authorized = false;
        let sessionGeneration = 0;
        let sessionCheckGeneration = 0;
        let readGeneration = 0;
        let renderedReadGeneration = 0;
        let writeGeneration = 0;
        let signingOut = false;
        let logoutFailed = false;
        let refreshRequested = false;

        const restorePublic = () => {
            reviewItems = [];
            reviewServerTime = null;
            cardStates.clear();
            panel.replaceChildren(...publicNodes);
            panel.hidden = publicHidden;
        };

        const clearSession = () => {
            ++sessionGeneration;
            ++sessionCheckGeneration;
            reviewSession = null;
            authorized = false;
            refreshRequested = false;
            restorePublic();
            bar.replaceChildren();
        };

        const showLogin = () => {
            try {
                sessionStorage.setItem(DASH_TAB_KEY, 'coupang');
            } catch (error) {
                // OAuth 자체는 저장소 없이도 시작한다.
            }
            auth.showLogin();
        };
        const renderLoginBar = () => bar.replaceChildren(button('운영자 로그인', showLogin));

        const logout = async () => {
            if (signingOut) return;
            signingOut = true;
            clearSession();
            let signedOut = false;
            try {
                signedOut = await auth.signOut() === true;
            } catch (error) {
                // 로컬 세션이 남았을 수 있으므로 사적 조회를 재개하지 않는다.
            }
            signingOut = false;
            logoutFailed = !signedOut;
            if (logoutFailed) {
                const message = element('span', 'reason danger', '로그아웃에 실패했습니다.');
                message.setAttribute('role', 'alert');
                bar.replaceChildren(message, button('로그아웃 다시 시도', logout));
                return;
            }
            syncSession();
        };

        const renderAdminBar = () => {
            const mode = element('span', 'admin-pill');
            mode.append(element('span', 'dot'), document.createTextNode('운영자 모드'));
            bar.replaceChildren(mode);
            const pendingCount = reviewItems.filter((item) => item.pending_review).length;
            if (pendingCount) bar.append(element('span', 'admin-pill pending-count', `반영 예정 ${pendingCount}건`));
            bar.append(button('새로고침', () => syncSession(true)), button('로그아웃', logout));
        };

        const renderCard = (item) => renderReviewCard(item, reviewServerTime,
            cardStates.get(item.offer_id) || {}, (action) => handleCardAction(item, action));

        const redrawCard = (offerId) => {
            const item = reviewItems.find((entry) => entry.offer_id === offerId);
            const card = panel.querySelector(`.review-card[data-offer-id="${offerId}"]`);
            if (item && card) card.replaceWith(renderCard(item));
        };

        const handleCardAction = (item, action) => {
            const offerId = item.offer_id;
            if (!authorized || !reviewItems.includes(item)) return;
            const state = cardStates.get(offerId) || {};
            if (state.busy) return;
            cardStates.set(offerId, state);
            if (action === 'ask-deactivate' || action === 'back' || action === 'dismiss') {
                if (action === 'dismiss') state.error = null;
                else state.confirming = action === 'ask-deactivate';
                redrawCard(offerId);
                return;
            }
            const cancel = action === 'cancel';
            if (cancel ? !item.pending_review : (item.pending_review || !canReview(item, action)
                || (action === 'deactivate' && !state.confirming))) return;
            writeReview(item, action, state);
        };

        const writeReview = async (item, action, state) => {
            const offerId = item.offer_id;
            const cancel = action === 'cancel';
            const reviewId = item.pending_review?.id;
            const expectedError = item.last_error;
            const expectedAttemptAt = item.last_attempt_at ?? null;
            const session = reviewSession;
            const generation = sessionGeneration;
            const readAtStart = readGeneration;
            const renderedReadAtStart = renderedReadGeneration;
            state.busy = true;
            state.error = null;
            redrawCard(offerId);
            // 로그아웃/권한 상실/계정 변경에서 Map을 비운다. 같은 계정의 새로고침은 잠금을 유지한다.
            const isCurrent = () => generation === sessionGeneration && authorized && cardStates.get(offerId) === state
                && reviewSession?.userId === session.userId;
            let pending = null;
            let message = null;
            try {
                const headers = { Authorization: `Bearer ${session.token}`, apikey: anonKey };
                const options = { method: cancel ? 'DELETE' : 'POST', headers, cache: 'no-store' };
                if (!cancel) {
                    headers['Content-Type'] = 'application/json';
                    options.body = JSON.stringify({
                        offer_id: offerId,
                        action,
                        expected_error: expectedError,
                        expected_attempt_at: expectedAttemptAt,
                    });
                }
                const response = await fetch(cancel ? `${url}?review_id=${reviewId}` : url, options);
                if (!isCurrent()) return;
                if (response.status === 401 && reviewSession.token !== session.token) {
                    // 갱신 전 토큰의 인증 실패는 현재 세션의 권한 상실이 아니다.
                    cardStates.delete(offerId);
                    redrawCard(offerId);
                    return;
                }
                if (response.status === 401 || response.status === 403) {
                    loseAuthorization(response.status);
                    return;
                }
                if (response.status === 409) {
                    const payload = await response.json();
                    message = (CONFLICT_MESSAGES.get(payload.code) || '조치 상태가 변경되었습니다(409).') + REFRESH_HINT;
                } else {
                    if (response.status !== (cancel ? 200 : 201)) throw new Error('Review write failed');
                    const payload = await response.json();
                    if (payload.ok !== true) throw new Error('Invalid review response');
                    if (cancel) {
                        if (payload.review_id !== reviewId || payload.status !== 'canceled') throw new Error('Invalid cancel response');
                    } else {
                        const review = payload.review;
                        if (!review || review.offer_id !== offerId || review.status !== 'pending'
                            || !Number.isSafeInteger(review.id) || review.id <= 0 || !ACTION_LABELS.has(review.action)
                            || !Number.isFinite(Date.parse(review.created_at))) throw new Error('Invalid submit response');
                        pending = { id: review.id, action: review.action, created_at: review.created_at };
                    }
                }
            } catch (error) {
                message = '조치 요청에 실패했습니다. 저장 여부가 확실하지 않습니다.' + REFRESH_HINT;
            }
            if (!isCurrent()) return;
            state.busy = false;
            state.confirming = false;
            state.error = message;
            if (!message) {
                cardStates.delete(offerId);
                ++writeGeneration;
                // 중간 GET이 쓰기 전 상태를 읽었더라도 확정 결과를 반영한다.
                // 단, 이미 사라진 행, 다른 예약 ID나 새 수집 시도를 과거 응답으로 덮어쓰지 않는다.
                reviewItems = reviewItems.map((entry) => {
                    if (entry.offer_id !== offerId) return entry;
                    const canMerge = cancel ? entry.pending_review?.id === reviewId
                        : !entry.pending_review && entry.last_error === expectedError
                            && (entry.last_attempt_at ?? null) === expectedAttemptAt;
                    return canMerge ? { ...entry, pending_review: pending } : entry;
                });
                renderAdminBar();
            }
            redrawCard(offerId);
            // 실패한 쓰기는 조회를 무효화하지 않는다. 성공 시에는 겹친 조회의
            // 스냅샷을 확정 결과와 병합한 뒤 다시 조회해 최신 DB 상태를 확인한다.
            if (!message && (readGeneration > readAtStart || renderedReadGeneration > renderedReadAtStart)) syncSession(true);
        };

        // 서버 문자열은 텍스트 노드로만 추가한다.
        function renderReviews(items, serverTime) {
            reviewItems = items;
            reviewServerTime = serverTime;
            // 새 조회로 오류/확인 상태는 초기화하되, 응답 대기 중인 행의 잠금은 유지한다.
            for (const [offerId, state] of cardStates) {
                if (!state.busy) cardStates.delete(offerId);
            }
            renderAdminBar();
            const head = element('div', 'panel-head');
            const meta = element('span', 'panel-meta', '실시간 DB 조회');
            if (items.length) meta.append(document.createTextNode(' · '), element('strong', '', `${items.length}건`));
            head.append(element('h2', '', '연속 실패 링크 · 수동 검토'), meta);
            panel.replaceChildren(head);
            panel.hidden = false;
            if (!items.length) {
                const empty = element('div', 'empty-state');
                empty.append(element('strong', '', '수동 검토가 필요한 쿠팡 실패 건이 없습니다'),
                    document.createTextNode('모든 활성 쿠팡 연결이 정상 수집 중입니다.'));
                panel.append(empty);
                return;
            }
            const note = element('div', 'review-banner');
            const message = element('span', '', '확인 링크에서 규격·배송을 확인한 뒤 조치를 누르면 ');
            message.append(element('strong', '', '다음 수집(07:05·13:05) 시작 시 자동 반영'),
                document.createTextNode('됩니다. 쿠팡 링크는 파트너스 주소이므로 자가 클릭에 주의하세요.'));
            note.append(message);
            const list = element('div', 'review-list');
            for (const item of items) list.append(renderCard(item));
            panel.append(note, list);
        }

        const renderReadError = (relogin) => {
            // 계정 변경에서는 clearSession()이 authorized를 초기화한다.
            // 동일 운영자의 일시적인 조회 실패만 마지막으로 성공한 목록을 유지한다.
            const keepReviews = !relogin && authorized;
            if (!keepReviews) restorePublic();
            if (relogin) renderLoginBar();
            const banner = element('div', 'review-banner error');
            banner.setAttribute('role', 'alert');
            const message = element('span');
            message.append(element('strong', '', '실시간 목록을 불러오지 못했습니다'),
                document.createTextNode('. 네트워크 연결이나 로그인 세션을 확인한 뒤 다시 시도해 주세요.'));
            banner.append(message, relogin ? button('다시 로그인', showLogin) : button('다시 시도', () => syncSession(true)));
            if (keepReviews) {
                const previous = panel.querySelector('.review-banner');
                if (previous) previous.replaceWith(banner);
                else panel.querySelector('.panel-head').after(banner);
            } else {
                panel.prepend(banner);
            }
            panel.hidden = false;
        };

        const loseAuthorization = (status) => {
            const wasAuthorized = authorized;
            authorized = false;
            ++sessionGeneration;
            // 401이면 진행 중인 세션 확인은 새 토큰을 반환할 수 있다.
            // 실패 토큰은 reviewSession에 남기고 강제 조회 플래그를 지워 동일 토큰 재시도를 막는다.
            // 403과 명시적 로그아웃(clearSession)은 진행 중인 확인도 무효화한다.
            if (status !== 401) ++sessionCheckGeneration;
            refreshRequested = false;
            restorePublic();
            if (status === 403) bar.replaceChildren();
            else if (wasAuthorized) renderReadError(true);
            else renderLoginBar();
        };

        const fetchReviews = async (session) => {
            const generation = sessionGeneration;
            const request = ++readGeneration;
            const writes = writeGeneration;
            const isCurrent = () => generation === sessionGeneration && request === readGeneration;
            try {
                const response = await fetch(url, {
                    method: 'GET',
                    cache: 'no-store',
                    headers: { Authorization: `Bearer ${session.token}`, apikey: anonKey },
                });
                if (!isCurrent()) return;
                if (response.status === 401 || response.status === 403) {
                    loseAuthorization(response.status);
                    return;
                }
                if (!response.ok) throw new Error('Review GET failed');
                const payload = await response.json();
                // 조회 중 확정된 쓰기가 있으면 과거 목록만 폐기한다.
                // 권한 상실 응답은 목록의 최신성과 별개로 위에서 처리한다.
                if (!isCurrent() || writes !== writeGeneration) return;
                if (payload.ok !== true || !Array.isArray(payload.items) || !Number.isFinite(Date.parse(payload.server_time))) {
                    throw new Error('Invalid review response');
                }
                renderReviews(payload.items, payload.server_time);
                renderedReadGeneration = request;
                authorized = true;
            } catch (error) {
                if (isCurrent()) renderReadError(false);
            }
        };

        async function syncSession(force = false) {
            if (signingOut || logoutFailed) return;
            // 새로고침의 세션 확인 중 같은 계정 auth 이벤트가 오더라도 조회 요청은 잃지 않는다.
            if (force) refreshRequested = true;
            const check = ++sessionCheckGeneration;
            let session;
            try {
                const { data, error } = await client.auth.getSession();
                if (!error) session = data?.session;
            } catch (error) {
                // 세션을 확인하지 못하면 사적 목록을 남기지 않는다.
            }
            if (check !== sessionCheckGeneration) return;
            if (!session?.access_token || !session.user?.id) {
                clearSession();
                renderLoginBar();
                return;
            }
            const userId = session.user.id;
            const token = session.access_token;
            if (reviewSession?.userId !== userId) clearSession();
            // auth.js의 최초 이벤트와 직접 확인이 겹쳐도 같은 세션으로는 한 번만 조회한다.
            if (!refreshRequested && reviewSession?.token === token) return;
            refreshRequested = false;
            reviewSession = { userId, token };
            await fetchReviews(reviewSession);
        }

        if (!client) {
            renderLoginBar();
            return;
        }
        const observeIdentity = (userId) => {
            if (!userId || reviewSession?.userId !== userId) {
                // getSession()이 끝나기 전에도 이전 계정의 카드와 대기 상태를 떼어낸다.
                clearSession();
                if (!userId) renderLoginBar();
            }
        };

        window.addEventListener('blime:auth-state-changed', (event) => {
            if (signingOut || logoutFailed) return;
            if (event.detail) observeIdentity(event.detail.isLoggedIn ? event.detail.user?.id : null);
            syncSession();
        });
        // auth.js의 이벤트에 더해 SDK의 다른 탭 세션 변경도 감지한다.
        // SDK는 콜백 중 세션 잠금을 쥐므로 getSession()을 다음 태스크에서 부른다.
        client.auth.onAuthStateChange?.((event, session) => {
            if (signingOut || logoutFailed || event === 'INITIAL_SESSION') return;
            observeIdentity(session?.user?.id);
            setTimeout(() => syncSession(), 0);
        });
        syncSession();
    };

    const initNewProductsChart = async () => {
        const canvas = document.getElementById('newProductsChart');
        if (!canvas || typeof Chart === 'undefined') return;

        let rows = Array.isArray(window.BLIME_NEW_PRODUCTS_DAILY)
            ? window.BLIME_NEW_PRODUCTS_DAILY
            : [];
        if (rows.length === 0) {
            try {
                const response = await fetch('dashboard_data.json');
                const payload = await response.json();
                rows = Array.isArray(payload.new_products_daily)
                    ? payload.new_products_daily
                    : [];
            } catch (error) {
                rows = [];
            }
        }

        const labels = rows.map(row => row.date);
        const counts = rows.map(row => row.count);

        // 상품 상세 가격 차트와 같은 모바일 기준. 좁은 화면의 X축은 연도까지 쓰면 라벨이 서로 붙어
        // 'M/D'로 줄인다(툴팁 제목은 원래 날짜 그대로).
        const mobileQuery = window.matchMedia('(max-width: 768px)');
        const buildXTicks = (mobile) => ({
            maxRotation: 0,
            autoSkip: true,
            autoSkipPadding: 16,
            maxTicksLimit: mobile ? 4 : 8,
            callback: function (value) {
                const label = this.getLabelForValue(value);
                return mobile ? window.BLIME_FORMAT.compactDate(label) : label;
            }
        });

        chart = new Chart(canvas, {
            type: 'line',
            data: {
                labels,
                datasets: [{
                    label: '신규 상품',
                    data: counts,
                    borderColor: '#004E89',
                    backgroundColor: 'rgba(0, 78, 137, 0.12)',
                    borderWidth: 2,
                    // 점은 숨기고 터치/호버 때만 보여 준다. 30개 점을 좁은 폭에 다 그리면 서로 겹쳐 선이 가려진다.
                    pointRadius: 0,
                    pointHoverRadius: 5,
                    pointHitRadius: 16,
                    pointBackgroundColor: '#004E89',
                    pointBorderColor: '#FFFFFF',
                    pointBorderWidth: 2,
                    tension: 0.35,
                    fill: true
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                // 점이 없으니 가장 가까운 날짜를 잡는다. 손가락이 선에 정확히 닿지 않아도 툴팁이 뜬다.
                interaction: {
                    mode: 'index',
                    intersect: false
                },
                plugins: {
                    legend: {
                        display: false
                    },
                    tooltip: {
                        callbacks: {
                            label: context => `신규 상품 ${context.parsed.y}개`
                        }
                    }
                },
                scales: {
                    x: {
                        ticks: buildXTicks(mobileQuery.matches),
                        grid: {
                            display: false
                        }
                    },
                    y: {
                        beginAtZero: true,
                        ticks: {
                            precision: 0,
                            // 차트가 낮아(휴대폰 120px) 눈금이 많으면 글자가 붙는다.
                            maxTicksLimit: 4
                        }
                    }
                }
            }
        });

        // 태블릿을 돌리거나 창 폭을 바꿔 768px 경계를 넘으면 X축 표기를 다시 만든다.
        const refreshXTicks = (event) => {
            chart.options.scales.x.ticks = buildXTicks(event.matches);
            chart.update('none');
        };
        if (typeof mobileQuery.addEventListener === 'function') {
            mobileQuery.addEventListener('change', refreshXTicks);
        } else if (typeof mobileQuery.addListener === 'function') {
            mobileQuery.addListener(refreshXTicks);
        }
    };

    document.addEventListener('DOMContentLoaded', () => {
        initTabs();
        initReviews();
        initNewProductsChart();
    });
})();
