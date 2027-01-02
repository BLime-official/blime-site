(function initCouponPage() {
    const page = document.querySelector("[data-coupon-page]");
    if (!page) return;

    // 종류 구분(쿠폰 코드·자동 할인)은 탭 역할의 버튼이고, 구분마다 패널이 하나다. 한 번에 한 패널만 보인다.
    // 이 이름들(data-coupon-segment, data-coupon-panel)은 옛 HTML에 없다. 옛 HTML을 만나면 둘 다 빈 목록이라 아무것도 하지 않는다
    // (동기화가 JS를 템플릿보다 먼저 보낸다). 반대로 옛 스크립트가 아는 이름(data-coupon-type-tab, data-promotion-type·status)은 새 HTML에 쓰지 않는다.
    const segments = Array.from(page.querySelectorAll("[data-coupon-segment]"));
    const panels = Array.from(page.querySelectorAll("[data-coupon-panel]"));
    let selectedType = segments.find((segment) => segment.getAttribute("aria-selected") === "true")?.dataset.couponSegment;

    function renderSelection() {
        segments.forEach((segment) => {
            const isSelected = segment.dataset.couponSegment === selectedType;
            segment.setAttribute("aria-selected", String(isSelected));
            segment.tabIndex = isSelected ? 0 : -1;
        });
        panels.forEach((panel) => {
            panel.hidden = panel.dataset.couponPanel !== selectedType;
        });
    }

    function setupTabGroup(tabs, dataKey, selectTab) {
        tabs.forEach((tab) => {
            tab.addEventListener("click", () => {
                selectTab(tab.dataset[dataKey]);
                tab.focus();
            });
            tab.addEventListener("keydown", (event) => {
                const currentIndex = tabs.indexOf(event.currentTarget);
                let nextIndex;
                if (event.key === "ArrowLeft") nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
                if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % tabs.length;
                if (event.key === "Home") nextIndex = 0;
                if (event.key === "End") nextIndex = tabs.length - 1;
                if (nextIndex === undefined) return;

                event.preventDefault();
                const nextTab = tabs[nextIndex];
                selectTab(nextTab.dataset[dataKey]);
                nextTab.focus();
            });
        });
    }

    function selectType(value) {
        selectedType = value;
        renderSelection();
    }

    setupTabGroup(segments, "couponSegment", selectType);

    // 만료된 쿠폰: 목록 끝의 단추가 같은 자리에서 접힌 만료 목록을 열고 닫는다. aria-expanded가 상태를 알리고, 단추 글자는 열려 있는 동안
    // '만료된 쿠폰 접기', 접히면 '만료된 쿠폰 N개 보기'다. 두 글자는 템플릿이 data 속성(data-expanded-label, data-collapsed-label)으로 준다.
    // 속성이 없는 HTML이면(동기화는 JS를 템플릿보다 먼저 보낸다) 글자를 그대로 둔다.
    function toggleExpired(button) {
        const list = document.getElementById(button.getAttribute("aria-controls"));
        if (!list) return;
        const expand = button.getAttribute("aria-expanded") !== "true";
        button.setAttribute("aria-expanded", String(expand));
        list.hidden = !expand;
        const { expandedLabel, collapsedLabel } = button.dataset;
        if (expandedLabel && collapsedLabel) button.textContent = expand ? expandedLabel : collapsedLabel;
    }

    const payment = window.BLIME_PAYMENT;
    const paymentSlot = page.querySelector("[data-payment-slot]");
    const paymentButton = paymentSlot?.querySelector("[data-payment-open]");
    const activeCards = Array.from(page.querySelectorAll("[data-coupon-active-list] .coupon-card"));
    // 저장 시각의 시간대 표기가 없는 오래된 값도 UTC로 읽는다.
    activeCards.forEach((card) => {
        if (!card.dataset.endsAt) return;
        const end = card.dataset.endsAt.replace(" ", "T");
        const time = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(end) ? end : end + "Z");
        if (Number.isFinite(time)) card.dataset.endsAt = new Date(time).toISOString();
        else delete card.dataset.endsAt;
    });
    let paymentFeed = null;
    let paymentPending = false;
    let firstPaymentRequest = true;
    let paymentSignature = "";
    let timer;
    const refreshedExpiries = new Set();

    function expireCard(card, now) {
        const focused = card.contains(document.activeElement);
        const panel = card.closest("[data-coupon-panel]");
        const end = Date.parse(card.dataset.endsAt);
        card.classList.add("is-expired");
        card.querySelector("[data-copy-coupon]")?.remove();
        card.querySelector(".automatic-offer-label")?.remove();
        card.querySelector(".coupon-uncertain")?.remove();
        card.querySelector(".coupon-expired-badge")?.removeAttribute("hidden");
        card.querySelector(".coupon-expired-label")?.removeAttribute("hidden");

        // 서버가 보여 주는 최근 90일 만료 목록에 맞추고, 이미 펼쳐 둔 목록의 상태를 보존한다.
        if (now - end <= 90 * 24 * 60 * 60 * 1000) {
            let list = panel.querySelector(".coupon-list--expired");
            let toggle = panel.querySelector("[data-coupon-expired-toggle]");
            if (!list) {
                list = document.createElement("div");
                list.className = "coupon-list coupon-list--expired";
                list.id = "coupon-expired-" + panel.dataset.couponPanel.replace("_", "-");
                list.hidden = true;
                const more = document.createElement("div");
                more.className = "benefit-more";
                toggle = document.createElement("button");
                toggle.type = "button";
                toggle.dataset.couponExpiredToggle = "";
                toggle.dataset.expandedLabel = "만료된 쿠폰 접기";
                toggle.setAttribute("aria-expanded", "false");
                toggle.setAttribute("aria-controls", list.id);
                more.append(toggle);
                panel.append(more, list);
            }
            const older = Array.from(list.children).find((item) => Date.parse(item.dataset.endsAt) < end);
            list.insertBefore(card, older ?? null);
            toggle.dataset.collapsedLabel = `만료된 쿠폰 ${list.children.length}개 보기`;
            if (toggle.getAttribute("aria-expanded") !== "true") {
                toggle.textContent = toggle.dataset.collapsedLabel;
            }
        } else {
            card.remove();
        }
        if (focused) segments.find((tab) => tab.dataset.couponSegment === selectedType)?.focus();
    }

    function updateCoupons(now) {
        activeCards.forEach((card) => {
            if (card.hidden || card.classList.contains("is-expired") || !card.dataset.endsAt
                || Date.parse(card.dataset.endsAt) > now) return;
            expireCard(card, now);
        });
        const counts = {};
        panels.forEach((panel) => {
            const empty = panel.querySelector("[data-coupon-empty]");
            if (!empty) return; // 이전 HTML의 정적 목록은 그대로 둔다.
            const list = panel.querySelector("[data-coupon-active-list]");
            const count = list?.querySelectorAll(".coupon-card:not([hidden])").length ?? 0;
            counts[panel.dataset.couponPanel] = count;
            if (list) list.hidden = !count;
            empty.hidden = Boolean(count);
            const segment = segments.find((tab) => tab.dataset.couponSegment === panel.dataset.couponPanel);
            const countLabel = segment?.querySelector("b");
            if (countLabel && countLabel.textContent !== String(count)) countLabel.textContent = count;
        });
        page.querySelectorAll("[data-coupon-empty] [data-coupon-go]").forEach((button) => {
            const count = counts[button.dataset.couponGo];
            if (!count && document.activeElement === button) {
                segments.find((tab) => tab.dataset.couponSegment === selectedType)?.focus();
            }
            button.hidden = !count;
            if (count) {
                const segment = segments.find((tab) => tab.dataset.couponSegment === button.dataset.couponGo);
                button.textContent = segment.textContent.trim() + "개 보기 →";
            }
        });
        return counts;
    }

    function reevaluate() {
        clearTimeout(timer);
        const now = Date.now();
        const counts = updateCoupons(now);
        const events = paymentSlot && payment ? payment.liveEvents(paymentFeed, now) : [];
        if (paymentSlot && payment) {
            const visible = events.length > 0;
            const focused = paymentSlot.contains(document.activeElement);
            paymentSlot.hidden = !visible;
            paymentSlot.querySelector(".coupon-payment-hint").hidden = !(visible && (counts.coupon_code || counts.automatic_offer));
            if (visible) {
                const summary = payment.summarize(events);
                paymentSlot.querySelector("[data-payment-title]").textContent = summary.title;
                paymentSlot.querySelector("[data-payment-subline]").textContent = summary.subline;
            } else if (focused) {
                const heading = page.querySelector("h1");
                heading.tabIndex = -1;
                heading.focus({ preventScroll: true });
            }
            const signature = JSON.stringify(events);
            if (signature !== paymentSignature) {
                paymentSignature = signature;
                paymentSlot.dispatchEvent(new CustomEvent("blime:payment-events-changed", {
                    bubbles: true, detail: { events },
                }));
            }
        }

        const rawEvents = paymentFeed?.events || [];
        const couponDates = activeCards.filter((card) => !card.hidden && !card.classList.contains("is-expired"))
            .map((card) => Date.parse(card.dataset.endsAt)).filter((date) => date > now);
        const next = Math.min(...couponDates, payment?.nextChange(rawEvents, now) ?? Infinity);
        if (Number.isFinite(next)) timer = setTimeout(reevaluate, Math.min(next - now, 2147483647));

        // 신선도 경계에서 같은 파일이 응답되어도 반복 요청하지 않는다.
        const stale = rawEvents.filter((event) => event && Date.parse(event.valid_until) <= now)
            .map((event) => `${event.event_id}:${event.valid_until}`)
            .filter((key) => !refreshedExpiries.has(key));
        if (stale.length && !paymentPending) {
            stale.forEach((key) => refreshedExpiries.add(key));
            refreshPayment();
        }
        return { events };
    }

    async function refreshPayment() {
        if (!paymentSlot || !payment || paymentPending) return;
        paymentPending = true;
        // 첫 응답을 기다리는 동안 작은 여백을 예약해 좁은 화면의 목록 이동을 줄인다.
        if (firstPaymentRequest) {
            page.dataset.paymentLoading = "";
            firstPaymentRequest = false;
        }
        paymentSlot.setAttribute("aria-busy", "true");
        try {
            paymentFeed = await payment.loadFeed(`${document.body.dataset.siteRoot ?? "../"}payment-benefits/active.json`);
        } catch (error) {
            paymentFeed = null;
        } finally {
            paymentPending = false;
            delete page.dataset.paymentLoading;
            document.documentElement.classList.remove("coupon-payment-pending");
            paymentSlot.setAttribute("aria-busy", "false");
            reevaluate();
        }
    }

    function refreshVisible() {
        reevaluate();
        refreshPayment();
    }

    paymentButton?.addEventListener("click", () => {
        const { events } = reevaluate();
        if (events.length) paymentButton.dispatchEvent(new CustomEvent("blime:payment-conditions", {
            bubbles: true, detail: { events, reevaluate },
        }));
    });
    window.addEventListener("pageshow", (event) => {
        if (event.persisted) refreshVisible();
        else reevaluate();
    });
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") refreshVisible();
    });
    reevaluate();
    refreshPayment();

    page.addEventListener("click", async (event) => {
        const expiredToggle = event.target.closest("[data-coupon-expired-toggle]");
        if (expiredToggle) {
            toggleExpired(expiredToggle);
            return;
        }

        // 빈 화면의 링크("자동 할인 N개 보기 →")는 다른 구분으로 간다. 눌렀던 링크가 숨은 패널에 들어가므로 초점은 고른 구분이 받는다.
        const goTo = event.target.closest("[data-coupon-go]");
        if (goTo) {
            const target = segments.find((segment) => segment.dataset.couponSegment === goTo.dataset.couponGo);
            if (target) {
                selectType(goTo.dataset.couponGo);
                target.focus();
            }
            return;
        }

        const button = event.target.closest("[data-copy-coupon]");
        if (!button) return;
        reevaluate();
        if (!button.isConnected || button.closest("[hidden], .is-expired")) return;
        try {
            await navigator.clipboard.writeText(button.dataset.copyCoupon);
            window.BLIME_AUTH?.showFlash?.("쿠폰 코드가 복사되었습니다.");
        } catch (error) {
            reevaluate();
            if (!button.isConnected || button.closest("[hidden], .is-expired")) return;
            const code = button.closest(".coupon-code-row")?.querySelector("code");
            if (code) {
                const range = document.createRange();
                range.selectNodeContents(code);
                const selection = window.getSelection();
                selection.removeAllRanges();
                selection.addRange(range);
            }
            window.BLIME_AUTH?.showFlash?.("자동 복사가 막혀 있어요. 코드를 길게 누르거나 드래그해 복사하세요.");
        }
    });
})();
