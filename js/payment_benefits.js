// 홈과 혜택 페이지가 같은 공개 결제 피드를 읽고 표시할 때 쓰는 규칙.
(() => {
    const formatNumber = (n) => n.toLocaleString('ko-KR', { maximumFractionDigits: 20 });
    const formatPercent = (n) => `${formatNumber(n)}%`;
    const formatKrw = (n) => {
        if (n >= 10000 && n % 1000 === 0) {
            const thousands = n % 10000 / 1000;
            return `${formatNumber(Math.floor(n / 10000))}만 ${thousands ? thousands + '천 ' : ''}원`;
        }
        if (n >= 1000 && n < 10000 && n % 1000 === 0) return `${n / 1000}천 원`;
        return `${formatNumber(n)}원`;
    };
    const formatPoints = (n) => `${formatNumber(n)}P`;
    const positive = (n) => Number.isFinite(n) && n > 0;

    const valueText = (benefit) => {
        const { discount_type, discount_value, reward_rate, reward_amount, reward_unit } = benefit;
        let discount = null;
        let reward = null;
        if (positive(discount_value)) {
            if (discount_type === 'percent' && discount_value <= 100) discount = `${formatPercent(discount_value)} 할인`;
            if (discount_type === 'fixed_krw' && Number.isInteger(discount_value)) discount = `${formatKrw(discount_value)} 할인`;
        }
        if (reward_unit === 'KRW' || reward_unit === 'P') {
            if (positive(reward_rate) && reward_rate <= 100) reward = `${formatPercent(reward_rate)} 적립`;
            else if (positive(reward_amount) && Number.isInteger(reward_amount)) {
                reward = `${reward_unit === 'P' ? formatPoints(reward_amount) : formatKrw(reward_amount)} 적립`;
            }
        }
        return { discount, reward };
    };
    const audienceText = (benefit) => ({
        all: '모든 고객',
        first_payment: '첫 결제 고객',
        dormant: positive(benefit.dormant_days) ? `${benefit.dormant_days}일 휴면 고객` : '휴면 고객',
    }[benefit.audience] || '대상 조건 있음');
    const methodText = (benefit) => ({
        general: '일반 결제',
        points_full: 'PAYCO 포인트 전액 결제',
    }[benefit.payment_method] || '지정 결제수단');

    // URL 파서가 포트, 점 경로, 공백 등을 정규화하기 전에 원문을 검사한다.
    // Python is_official_event_url과 동일하게 행사 상세 주소만 허용한다.
    const isOfficialUrl = (url) => {
        if (typeof url !== 'string' || /[\x00-\x20\x7f\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\\]/u.test(url)) return false;
        const match = /^https:\/\/([^/?#]+)(\/[^?#]*)(?:[?#].*)?$/i.exec(url);
        return Boolean(match && match[1].toLowerCase() === 'coupons.payco.com'
            && /^\/event-detail\/[A-Za-z0-9_-]{1,64}$/.test(match[2]));
    };

    const loadFeed = async (url) => {
        const feed = await window.BLIME_LOAD.fetchJson(url);
        if (feed?.schema_version !== 1 || !Array.isArray(feed.events)) throw new Error('지원하지 않는 결제 혜택 피드');
        return feed;
    };

    const inPeriod = (row, now) => (row.starts_at == null || Date.parse(row.starts_at) <= now)
        && (row.ends_at == null || Date.parse(row.ends_at) > now);
    const verified = (row, now) => Date.parse(row.verified_at) <= now;
    const validBenefit = (row, now) => {
        if (!row || row.status !== 'active' || !inPeriod(row, now) || !verified(row, now)
            || typeof row.benefit_key !== 'string' || !row.benefit_key.trim()
            || !['all', 'first_payment', 'dormant', 'other'].includes(row.audience)
            || !['general', 'points_full', 'other'].includes(row.payment_method)) return false;
        if ((row.audience === 'other' || row.payment_method === 'other') && !row.terms?.trim?.()) return false;
        const value = valueText(row);
        return Boolean(value.discount || value.reward);
    };

    const uniqueBenefits = (benefits) => {
        const seen = new Set();
        return benefits.filter((row) => {
            if (seen.has(row.benefit_key)) return false;
            seen.add(row.benefit_key);
            return true;
        });
    };

    const liveEvents = (feed, nowMs) => (feed?.schema_version === 1 && Array.isArray(feed.events) ? feed.events : [])
        .filter((event) => event?.provider === 'payco' && event.merchant === 'iherb' && event.status === 'active'
            && isOfficialUrl(event.source_url)
            && event.source_url.split(/[?#]/)[0].split('/').pop() === event.event_id
            && typeof event.title === 'string' && event.title.trim()
            && inPeriod(event, nowMs) && verified(event, nowMs) && Date.parse(event.valid_until) > nowMs
            && Array.isArray(event.benefits))
        .map((event) => ({ ...event, benefits: uniqueBenefits(event.benefits.filter((row) => validBenefit(row, nowMs))) }))
        .filter((event) => event.benefits.length);

    const nextChange = (events, nowMs) => {
        const times = events.filter(Boolean).flatMap((event) => [
            event.starts_at, event.ends_at, event.valid_until,
            ...(Array.isArray(event.benefits) ? event.benefits.filter(Boolean).flatMap((row) => [row.starts_at, row.ends_at]) : []),
        ]).map((time) => Date.parse(time)).filter((time) => time > nowMs);
        return times.length ? Math.min(...times) : null;
    };

    const summarize = (events) => {
        const rows = events.flatMap((event) => uniqueBenefits(event.benefits));
        const values = rows.map(valueText);
        const count = rows.length;
        const both = values.some(({ discount, reward }) => discount && reward);
        const discounts = values.filter(({ discount }) => discount).length;
        const rewards = values.filter(({ reward }) => reward).length;
        if (count === 1 && rows[0].audience === 'all') {
            const row = rows[0];
            const value = [values[0].discount, values[0].reward].filter(Boolean).join(' · ');
            const minimum = positive(row.min_amount) ? ` · ${formatKrw(row.min_amount)} 이상` : '';
            return { count, title: `${methodText(row)} ${value}`, subline: audienceText(row) + minimum };
        }
        const subline = both ? '할인 및 적립' : [
            discounts ? `할인 ${discounts}개` : '', rewards ? `적립 ${rewards}개` : '',
        ].filter(Boolean).join(' · ');
        return { count, title: `결제 추가 혜택 · 조건 ${count}개`, subline };
    };

    // 행사와 행의 확인된 조건만 화면에 표기한다. 종료 시각은 제외 경계다.
    const formatKst = (value) => {
        const date = new Date(value);
        return new Intl.DateTimeFormat('ko-KR', {
            timeZone: 'Asia/Seoul', year: 'numeric', month: 'numeric', day: 'numeric',
            hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
            ...(date.getUTCSeconds() ? { second: '2-digit' } : {}),
        }).format(date);
    };
    const periodText = (row) => [
        Number.isFinite(Date.parse(row.starts_at)) ? formatKst(row.starts_at) + '부터' : '',
        Number.isFinite(Date.parse(row.ends_at)) ? formatKst(row.ends_at) + ' 이전' : '',
    ].filter(Boolean).join(' · ');
    const limitText = (row) => positive(row.usage_limit)
        ? [row.usage_scope, row.usage_limit + '회'].filter(Boolean).join(' ') : row.usage_scope || '';
    const rowConditions = (row) => [
        methodText(row),
        positive(row.min_amount) ? formatKrw(row.min_amount) + ' 이상' : '',
        positive(row.max_discount) ? '최대 할인 ' + formatKrw(row.max_discount) : '',
        positive(row.max_reward) && ['KRW', 'P'].includes(row.reward_unit)
            ? '최대 적립 ' + (row.reward_unit === 'P' ? formatPoints(row.max_reward) : formatKrw(row.max_reward)) : '',
        limitText(row),
        periodText(row),
        Number.isFinite(Date.parse(row.reward_at)) ? '지급일 ' + formatKst(row.reward_at) : '',
        row.first_come === true ? '선착순 · 조기 종료 가능' : '',
        { confirmed: '중복 적용 가능', prohibited: '중복 적용 불가' }[row.stacking] || '',
    ];

    const dialog = document.getElementById('payco-dialog');
    let opener = null;
    let reevaluate = null;
    let displayedEvents = [];
    let signature = '';
    const root = document.documentElement;
    const byKey = (a, b) => a < b ? -1 : a > b ? 1 : 0;
    const orderedEvents = (events) => liveEvents({ schema_version: 1, events }, Date.now())
        .sort((a, b) => {
            const endA = a.ends_at == null ? Infinity : Date.parse(a.ends_at);
            const endB = b.ends_at == null ? Infinity : Date.parse(b.ends_at);
            return endA === endB ? byKey(a.event_id, b.event_id) : endA - endB;
        })
        .map((event) => ({ ...event, benefits: event.benefits.slice().sort((a, b) => byKey(a.benefit_key, b.benefit_key)) }));

    const element = (tag, text, className) => {
        const node = document.createElement(tag);
        if (text) node.textContent = text;
        if (className) node.className = className;
        return node;
    };

    function eventPanel(event, index, expanded) {
        const section = dialog.querySelector('.pc-event-template').content.firstElementChild.cloneNode(true);
        section.dataset.eventId = event.event_id;
        const id = 'pc-event-' + index;
        const heading = section.querySelector('h3');
        heading.id = id + '-title';
        heading.textContent = event.title;
        section.setAttribute('aria-labelledby', heading.id);
        const rows = event.benefits;
        const conditions = rows.map(rowConditions);
        const common = conditions[0].map((value, i) => value && conditions.every((row) => row[i] === value) ? value : '');
        const commonLine = section.querySelector('.pc-common');
        const sharedBoundary = (key) => rows.every((row) => Date.parse(row[key]) === Date.parse(event[key]));
        const eventPeriod = periodText({
            starts_at: sharedBoundary('starts_at') ? null : event.starts_at,
            ends_at: sharedBoundary('ends_at') ? null : event.ends_at,
        });
        const commonParts = common.filter(Boolean);
        if (eventPeriod) commonParts.push('행사 기간: ' + eventPeriod);
        commonLine.textContent = commonParts.join(' · ');
        commonLine.hidden = !commonLine.textContent;
        const table = section.querySelector('.pc-rates');
        table.setAttribute('aria-label', event.title + ' 대상별 혜택');
        rows.forEach((row, i) => {
            const tr = element('tr');
            const who = element('th', audienceText(row));
            who.scope = 'row';
            const restrictions = conditions[i].filter((value, j) => value && !common[j]);
            if ((row.audience === 'other' || row.payment_method === 'other') && row.terms) restrictions.push(row.terms);
            if (restrictions.length) who.append(element('span', restrictions.join(' · '), 'pc-row-conditions'));
            const value = element('td');
            const values = valueText(row);
            for (const kind of ['discount', 'reward']) {
                if (!values[kind]) continue;
                const [amount, label] = values[kind].split(/ (?=[^ ]+$)/);
                const span = element('span', '', 'pc-' + kind);
                span.append(element('b', amount), element('span', ' ' + label));
                value.append(span);
            }
            tr.append(who, value);
            table.tBodies[0].append(tr);
        });

        const coupon = rows.some((row) => row.requires_coupon === true);
        const link = section.querySelector('.pc-link');
        link.href = event.source_url;
        link.querySelector('span').textContent = coupon ? '페이코 쿠폰 받으러 가기' : '공식 행사 확인';
        const methods = [];
        if (coupon) methods.push('PAYCO 공식 행사에서 쿠폰을 받은 뒤 아이허브 결제 화면에서 적용 여부를 확인하세요.');
        if (rows.some((row) => row.requires_coupon === false)) methods.push('공식 행사에서 이용 조건을 확인하고 해당 결제수단으로 결제하세요.');
        if (!methods.length) methods.push('공식 행사에서 이용 방법을 확인하세요.');
        const terms = [...new Set([event.terms, ...rows.map((row) => row.terms)].filter((term) => typeof term === 'string' && term.trim()))];
        for (const [name, text] of [['method', methods.join('\n')], ['terms', terms.join('\n') || '자세한 조건은 공식 행사에서 확인하세요.']]) {
            const button = section.querySelector('[data-pc-panel="' + name + '"]');
            const panel = section.querySelector('[data-pc-extra="' + name + '"]');
            panel.id = id + '-' + name;
            button.setAttribute('aria-controls', panel.id);
            panel.hidden = !expanded.has(event.event_id + ':' + name);
            button.setAttribute('aria-expanded', String(!panel.hidden));
            panel.textContent = text;
        }
        return section;
    }

    function restoreFocus() {
        const available = (node) => node?.isConnected && node.getClientRects().length && !node.closest('[hidden]');
        let target = available(opener) ? opener : null;
        if (!target) {
            const area = document.querySelector('[data-home-benefits]');
            target = area ? [...area.querySelectorAll('h2')].find(available) || area
                : document.querySelector('[data-coupon-page] h1');
        }
        if (target) {
            if (!target.matches('button, a, [tabindex]')) target.tabIndex = -1;
            target.focus({ preventScroll: true });
        }
        opener = null;
        reevaluate = null;
        displayedEvents = [];
        signature = '';
    }

    function closeDialog() {
        if (dialog?.open) dialog.close();
        root.classList.remove('payment-dialog-open');
        if (opener) restoreFocus();
    }

    function renderDialog(events) {
        const body = dialog.querySelector('.pc-body');
        const expanded = new Set([...dialog.querySelectorAll('.pc-expander[aria-expanded="true"]')]
            .map((button) => button.closest('.pc-event').dataset.eventId + ':' + button.dataset.pcPanel));
        const active = document.activeElement;
        const focusedEvent = active.closest('.pc-event')?.dataset.eventId;
        const focusedPanel = active.dataset.pcPanel;
        const focusedLink = active.matches('.pc-link');
        const scroll = body.scrollTop;
        const count = '조건 ' + summarize(events).count + '개';
        dialog.querySelector('.pc-count').textContent = count;
        dialog.querySelector('[role="status"]').textContent = count;
        const panels = events.map((event, i) => eventPanel(event, i, expanded));
        dialog.querySelector('.pc-events').replaceChildren(...panels);
        if (focusedEvent) {
            const section = panels.find((panel) => panel.dataset.eventId === focusedEvent);
            const focus = focusedLink ? section?.querySelector('.pc-link')
                : section?.querySelector('[data-pc-panel="' + focusedPanel + '"]');
            (focus || dialog.querySelector('h2')).focus({ preventScroll: true });
        }
        body.scrollTop = scroll;
    }

    function refreshDialog(events) {
        if (!dialog?.open) return;
        const current = orderedEvents(events);
        if (!current.length) {
            closeDialog();
            return;
        }
        const next = JSON.stringify(current);
        if (signature === next) return;
        signature = next;
        displayedEvents = current;
        renderDialog(current);
    }

    function openDialog(events, source) {
        if (!dialog || dialog.open) return;
        const current = orderedEvents(events);
        if (!current.length) return;
        opener = source;
        displayedEvents = current;
        signature = JSON.stringify(current);
        dialog.querySelector('.pc-events').replaceChildren();
        renderDialog(current);
        dialog.querySelector('.pc-body').scrollTop = 0;
        dialog.showModal();
        root.classList.add('payment-dialog-open');
        dialog.querySelector('h2').focus({ preventScroll: true });
    }

    if (dialog) {
        document.addEventListener('blime:payment-conditions', (event) => {
            if (dialog.open) return;
            openDialog(event.detail.events, event.target);
            if (dialog.open) reevaluate = event.detail.reevaluate;
        });
        document.addEventListener('blime:payment-events-changed', (event) => refreshDialog(event.detail.events));
        dialog.querySelector('.pc-close').addEventListener('click', closeDialog);
        dialog.addEventListener('cancel', (event) => {
            event.preventDefault();
            closeDialog();
        });
        dialog.addEventListener('close', () => {
            if (!dialog.open) closeDialog();
        });
        let outsidePress = false;
        const outside = (event) => {
            const rect = dialog.getBoundingClientRect();
            return event.target === dialog && (event.clientX < rect.left || event.clientX > rect.right
                || event.clientY < rect.top || event.clientY > rect.bottom);
        };
        dialog.addEventListener('pointerdown', (event) => { outsidePress = outside(event); });
        dialog.addEventListener('click', (event) => {
            if (outsidePress && outside(event)) closeDialog();
            outsidePress = false;
            const button = event.target.closest('.pc-expander');
            if (!button) return;
            const panel = document.getElementById(button.getAttribute('aria-controls'));
            panel.hidden = !panel.hidden;
            button.setAttribute('aria-expanded', String(!panel.hidden));
            if (!panel.hidden) panel.scrollIntoView({ block: 'nearest' });
        });
        // 링크는 브라우저 기본 이동을 사용하되, 클릭·중간 클릭 직전에 같은 피드를 재평가한다.
        const recheckLink = (event) => {
            const link = event.target.closest('.pc-link');
            if (!link) return;
            const id = link.closest('.pc-event').dataset.eventId;
            const href = link.getAttribute('href');
            const events = reevaluate ? reevaluate().events : displayedEvents;
            const current = orderedEvents(events);
            refreshDialog(current);
            if (!dialog.open || !current.some((row) => row.event_id === id && row.source_url === href)) event.preventDefault();
        };
        dialog.addEventListener('click', recheckLink);
        dialog.addEventListener('auxclick', recheckLink);
        dialog.addEventListener('contextmenu', recheckLink);
        dialog.addEventListener('keydown', (event) => {
            if (event.key !== 'Tab') return;
            const items = [...dialog.querySelectorAll('button, a[href], [tabindex="0"]')];
            const active = document.activeElement;
            if (event.shiftKey && (active === items[0] || active === dialog.querySelector('h2'))) {
                event.preventDefault();
                items.at(-1).focus();
            } else if (!event.shiftKey && active === items.at(-1)) {
                event.preventDefault();
                items[0].focus();
                dialog.querySelector('.pc-body').scrollTop = 0;
            }
        });
        window.addEventListener('pagehide', closeDialog);
        window.addEventListener('pageshow', (event) => { if (event.persisted) closeDialog(); });
    }

    window.BLIME_PAYMENT = {
        loadFeed, liveEvents, nextChange, summarize, formatPercent, formatKrw, formatPoints,
        valueText, audienceText, methodText, isOfficialUrl,
        openDialog, refreshDialog, closeDialog,
    };
})();
