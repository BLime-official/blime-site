// 상품 검색. BLIME_SEARCH.rank는 일치한 원래 상품 객체를 의미 관련도 순으로 돌려준다.
// 동의어 사전은 admin/build_synonyms.py가 만드는 synonyms.js에 있다. score는 구 목록 스크립트도 호출할 수 있다.
//
// 정규화: NFKC, 소문자, μg와 아포스트로피·천 단위 구분 처리, 숫자 사이 소수점 보존, 나머지 구두점은 공백.
// app/site_builder/view_models/search.py와 같은 규칙이며 tests/site/search_normalization.json의 같은 예로 검사한다.
(() => {
    const NON_WORD = /[^0-9a-z가-힣.]+/g;

    function normalize(value) {
        return String(value || "").normalize("NFKC").toLowerCase()
            .replace(/[µμ]g/g, "mcg")
            .replace(/['’‘ʼ`´]| \u0301/g, "")
            .replace(/(\d),(?=\d{3}(?!\d))/g, "$1")
            .replace(/\.(?![0-9])/g, " ")
            .replace(/(^|[^0-9])\./g, "$1 ")
            .replace(NON_WORD, " ").trim();
    }

    const compact = (text) => text.replace(/ /g, "");
    const typed = Array.isArray(window.BLIME_SEARCH_DICTIONARY?.concepts);
    const concepts = typed ? window.BLIME_SEARCH_DICTIONARY.concepts : Object.entries(window.BLIME_SYNONYMS || {})
        .map(([id, synonyms]) => ({id, terms: [id, ...synonyms], expands_to: []}));
    const byTerm = new Map();
    const byCompact = new Map();
    const splitTerms = new Map();
    const correctionTerms = [];
    const ingredients = [];
    const knownTerms = new Set();
    const numericIdentifiers = new Map();

    function normalizedTerms(terms) {
        const result = new Set(terms.map(normalize).filter(Boolean));
        // 검토된 짧은 성분 식별자는 B-12, D-3처럼 구두점으로 나뉘기도 한다.
        if (typed) {
            for (const term of result) {
                if (/^[a-z]\d+$/.test(term)) result.add(term[0] + " " + term.slice(1));
            }
        }
        return result;
    }

    for (const concept of concepts) {
        for (const term of normalizedTerms(concept.terms)) {
            knownTerms.add(term);
            const identifier = compact(term).match(/^([a-z]+)(\d+)/);
            if (identifier) {
                if (!numericIdentifiers.has(identifier[1])) numericIdentifiers.set(identifier[1], new Set());
                numericIdentifiers.get(identifier[1]).add(identifier[2]);
            }
            if (!byTerm.has(term)) byTerm.set(term, []);
            byTerm.get(term).push(concept);
            if (typed) {
                const joined = compact(term);
                if (!byCompact.has(joined)) byCompact.set(joined, []);
                byCompact.get(joined).push(concept);
                if (concept.kind === "brand" || concept.kind === "ingredient" || concept.kind === "form") {
                    if (!splitTerms.has(joined)) splitTerms.set(joined, {concept, spaces: new Set()});
                    const {spaces} = splitTerms.get(joined);
                    let offset = 0;
                    for (const char of term) {
                        if (char === " ") spaces.add(offset);
                        else offset++;
                    }
                    if (concept.kind !== "form" && /^(?:[a-z]+|[가-힣]+)$/.test(term)) correctionTerms.push({term, concept});
                }
                if (concept.kind === "ingredient") ingredients.push({term, concept});
            }
        }
    }

    function isWholeWordTerm(term) {
        return /^[a-z]{1,2}$/.test(term) || (/^[a-z]{3}$/.test(term) && knownTerms.has(term));
    }

    function termRule(term) {
        const whole = isWholeWordTerm(term);
        const compactTerm = compact(term);
        return {term, whole, numericEnd: /[0-9]$/.test(term), compactTerm,
            identifier: /^[a-z]+(?: [a-z]+)* ?[0-9]+$/.test(term),
            joined: !whole && term.length >= 4 ? compactTerm : ""};
    }

    function conceptUnit(owners) {
        const terms = normalizedTerms(owners.flatMap((c) => [...c.terms, ...(c.expands_to || [])]));
        return {kind: owners[0].kind, id: owners[0].id, terms: Array.from(terms, termRule)};
    }

    function rawUnit(word) {
        return {kind: "raw", word, terms: [termRule(word)]};
    }

    function lookup(phrase) {
        return byTerm.get(phrase) || (typed && byCompact.get(compact(phrase)));
    }

    // 붙여 쓴 경계 양쪽에 공백이 남아 있어도 구 전체를 세 조각 이내로 설명해야 한다.
    function splitPhrase(phrase) {
        if (!typed || phrase.length > 33) return null;
        const word = compact(phrase);
        if (word.length > 30) return null;
        const spaces = Array.from(phrase.matchAll(/ /g), (match, i) => match.index - i);
        function cover(offset, remaining, previous) {
            if (offset === word.length) return [];
            if (!remaining) return null;
            let best = null;
            for (let end = word.length; end > offset; end--) {
                const piece = word.slice(offset, end);
                const entry = splitTerms.get(piece);
                if (!entry) continue;
                const {concept} = entry;
                if (concept.kind === "form" && (previous !== "ingredient" || end !== word.length)) continue;
                // 영문 낱말과 숫자는 사전에 없는 위치에서 끊지 않는다. 한글 뒤 공백은 붙임 표기도 허용한다.
                if (spaces.some((at) => at > offset && at < end && !entry.spaces.has(at - offset) &&
                    !/[가-힣]/.test(word[at - 1]))) continue;
                // 이미 띄어 쓴 경계는 평소대로 따로 읽되, 긴 브랜드 별칭이 다음 성분의 앞말을 차지하면 다시 나눈다.
                if (spaces.includes(end) && !(concept.kind === "brand" &&
                    spaces.some((at) => at > end && splitTerms.get(word.slice(offset, at))?.concept === concept))) continue;
                const tail = cover(end, remaining - 1, concept.kind);
                if (spaces.includes(end) && tail?.[0]?.concept.kind !== "ingredient") continue;
                if (tail && (!best || tail.length + 1 < best.length)) best = [{concept, piece}, ...tail];
            }
            return best;
        }
        const pieces = cover(0, 3);
        if (!pieces || pieces.every(({piece}) => /^[a-z]{1,2}$/.test(piece))) return null;
        return pieces.map(({concept, piece}) => {
            const unit = conceptUnit([concept]);
            if (!unit.terms.some((rule) => rule.term === piece)) unit.terms.push(termRule(piece));
            return unit;
        });
    }

    function wordUnits(text) {
        const words = text.split(" ").filter(Boolean);
        const units = [];
        for (let i = 0; i < words.length;) {
            let matched;
            let length = Math.min(4, words.length - i);
            for (; length > 0; length--) {
                const phrase = words.slice(i, i + length).join(" ");
                const owners = lookup(phrase);
                matched = owners ? [conceptUnit(owners)] : splitPhrase(phrase);
                if (matched) break;
            }
            if (matched) units.push(...matched);
            else units.push(rawUnit(words[i]));
            i += length || 1;
        }
        return units;
    }

    const COUNT_UNITS = new Set("정 개 포 알 캡슐 소프트젤 구미 스틱 ct count capsules tablets softgels".split(" "));
    const DOSE_UNITS = new Set(["mg", "mcg", "iu", "g"]);
    const QUANTITY_FORM = {
        캡슐: "capsule", capsules: "capsule", tablets: "tablet",
        소프트젤: "softgel", softgels: "softgel", 구미: "gummy",
    };
    const QUANTITY_PATTERN = /(^|[^0-9.])(\d+(?:\.\d+)?)\s*(softgels|capsules|tablets|count|mcg|mg|iu|kg|ml|oz|lb|ct|g|l|소프트젤|캡슐|구미|스틱|정|개|포|알)(?![a-z0-9]|\.(?=\d)|당)/g;
    const TOTAL_WEIGHT = /(?:총\s*중량|순\s*중량|(?:net|total)\s+weight)/g;

    // 일반 정규화가 소수점 앞의 0 없는 표기(.5)나 잘못된 쉼표를 버리기 전에 수량의 원문을 보존한다.
    function numericSource(value) {
        let invalid = false;
        const text = String(value || "").normalize("NFKC").toLowerCase()
            .replace(/[µμ]g/g, "mcg")
            .replace(/\d+(?:[.,]+\d+)*/g, (number, offset, source) => {
                if (!number.includes(",")) return number;
                if (source[offset - 1] !== "." && /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(number)) {
                    return number.replace(/,/g, "");
                }
                invalid = true;
                return "invalidquantity";
            })
            .replace(/(^|[^0-9.])\.(?=\d)/g, (_, prefix) => prefix + "0.");
        return {text, invalid};
    }

    function quantityKey(number, unit) {
        // 소수의 불필요한 0만 없애며 다른 단위로 환산하지 않는다.
        let end = number.length;
        if (number.includes(".")) {
            while (number[end - 1] === "0") end--;
            if (number[end - 1] === ".") end--;
        }
        const canonical = number.slice(0, end).replace(/^0+(?=\d)/, "");
        return canonical + ":" + (COUNT_UNITS.has(unit) ? "count" : unit);
    }

    function attachedQuantityAllowed(text, start) {
        if (!/[a-z]/.test(text[start - 1] || "")) return true;
        let beginning = start - 1;
        while (beginning > 0 && /[a-z]/.test(text[beginning - 1])) beginning--;
        const word = text.slice(beginning, start);
        // B12, D3, CoQ10처럼 성분 식별자 안의 숫자를 함량으로 분리하지 않는다.
        if (word.length < 4 && !lookup(word)) return false;
        return !Array.from(numericIdentifiers.get(word) || []).some((digits) => text.startsWith(digits, start));
    }

    function quantityParts(text) {
        const quantities = [];
        for (const match of text.matchAll(QUANTITY_PATTERN)) {
            const start = match.index + match[1].length;
            const end = match.index + match[0].length;
            if (!attachedQuantityAllowed(text, start)) continue;
            if (COUNT_UNITS.has(match[3]) && /^(?:[가-힣]|\s*당|\s+per\b)/.test(text.slice(end))) continue;
            quantities.push({start, end, key: quantityKey(match[2], match[3]), unit: match[3]});
        }
        return quantities;
    }

    let lastQuery;
    let lastAnalysis;

    function analyze(query) {
        if (lastAnalysis && query === lastQuery) return lastAnalysis;
        const source = numericSource(query);
        const text = source.text;
        const units = [];
        let offset = 0;
        for (const part of quantityParts(text)) {
            const prefix = text.slice(offset, part.start);
            const totalWeight = Array.from(prefix.matchAll(TOTAL_WEIGHT)).length > 0;
            units.push(...wordUnits(normalize(prefix.replace(TOTAL_WEIGHT, " "))));
            units.push({kind: "quantity", key: part.key, unit: part.unit, totalWeight});
            const dosage = lookup(QUANTITY_FORM[part.unit] || part.unit);
            if (COUNT_UNITS.has(part.unit) && dosage) units.push(conceptUnit(dosage));
            else if (QUANTITY_FORM[part.unit]) units.push(rawUnit(part.unit));
            offset = part.end;
        }
        units.push(...wordUnits(normalize(text.slice(offset))));

        lastQuery = query;
        lastAnalysis = associate(units, source.invalid);
        return lastAnalysis;
    }

    function associate(units, invalid) {
        const descriptions = typed ? queryDescriptions(units) : new Set();
        const isIngredient = (unit, index) => unit.kind === "ingredient" ||
            (typed && unit.kind === "raw" && !descriptions.has(index) && /[a-z가-힣]/.test(unit.word));
        const candidates = [];
        const associated = units.map((unit, index) => {
            if (isIngredient(unit, index)) candidates.push(unit);
            if (unit.kind === "form" || (unit.kind === "quantity" && DOSE_UNITS.has(unit.unit) && !unit.totalWeight)) {
                // 미등록 말의 브랜드 여부는 상품마다 달라지므로 여기서는 후보와 위치만 보존한다.
                return {...unit, candidateIndex: candidates.length - 1};
            }
            return unit;
        });
        return {units: associated, quantities: associated.filter((unit) => unit.kind === "quantity"), candidates, invalid};
    }

    function field(value) {
        const raw = numericSource(value).text;
        const text = normalize(raw);
        const joined = compact(text);
        const starts = new Set();
        let offset = 0;
        for (const word of text.split(" ")) {
            starts.add(offset);
            offset += word.length;
        }
        return {text, joined, starts, quantities: new Set(quantityParts(raw).map((part) => part.key))};
    }

    // 2: 낱말 시작, 1: 낱말 중간, 0: 불일치. 공백 제거 비교는 필드 밖으로 넘어가지 않는다.
    function termMatch(document, rule) {
        const {text, joined, starts} = document;
        // 원문에서 일치하면 공백 제거 문자열에도 반드시 같은 구절이 존재한다.
        // 불일치가 확실한 단어는 아래 경계 비교를 건너뛴다.
        if (!joined.includes(rule.compactTerm)) return 0;
        // 리시네이트가 글리시네이트의 뒷부분에 나타난 경우는 별개 형태다.
        const lysinate = rule.term === "리시네이트";
        let partial = 0;
        let at = text.indexOf(rule.term);
        while (at !== -1) {
            const start = at === 0 || text[at - 1] === " ";
            const end = at + rule.term.length;
            const identifierStart = !rule.identifier || !/[a-z]/.test(text[at - 1] || "");
            if (identifierStart && (!lysinate || text[at - 1] !== "글") &&
                (!rule.numericEnd || !/[0-9]/.test(text[end] || ""))) {
                if (start && (!rule.whole || end === text.length || text[end] === " ")) return 2;
                if (!rule.whole) partial = 1;
            }
            at = text.indexOf(rule.term, at + 1);
        }
        if (rule.joined) {
            at = joined.indexOf(rule.joined);
            while (at !== -1) {
                const end = at + rule.joined.length;
                const identifierStart = !rule.identifier || starts.has(at) || !/[a-z]/.test(joined[at - 1] || "");
                if (identifierStart && (!lysinate || joined[at - 1] !== "글") &&
                    (!rule.numericEnd || starts.has(end) || !/[0-9]/.test(joined[end] || ""))) {
                    if (starts.has(at)) return 2;
                    partial = 1;
                }
                at = joined.indexOf(rule.joined, at + 1);
            }
        }
        return partial;
    }

    function unitMatch(document, unit) {
        if (unit.kind === "quantity") return document.quantities.has(unit.key) ? 2 : 0;
        let best = 0;
        for (const rule of unit.terms) {
            best = Math.max(best, termMatch(document, rule));
            if (best === 2) break;
        }
        return best;
    }

    // 성분의 긴 표기를 먼저 소비해 비타민D3에서 비타민·비타민D를 중복 집계하지 않는다.
    // 전체 문구에서 공백을 지운 글을 탐색하되 짧은 영문 별칭의 낱말 경계는 보존한다.
    function mentionTrie(entries) {
        const trie = new Map();
        for (const {term, concept} of entries) {
            let node = trie;
            for (const character of compact(term)) {
                if (!node.has(character)) node.set(character, new Map());
                node = node.get(character);
            }
            if (!node.matches) node.matches = [];
            node.matches.push({concept, ...termRule(term)});
        }
        return trie;
    }

    const ingredientTrie = mentionTrie(ingredients);

    function ingredientMentions(document, trie = ingredientTrie, title = false) {
        const mentions = [];
        const offsets = [];
        for (let i = 0; i < document.text.length; i++) {
            if (document.text[i] !== " ") offsets.push(i);
        }
        for (let i = 0; i < document.joined.length;) {
            let node = trie;
            let longest = null;
            for (let end = i; end < document.joined.length; end++) {
                node = node.get(document.joined[end]);
                if (!node) break;
                const match = node.matches?.find(({whole, term, numericEnd, identifier}) => {
                    const boundary = document.starts.has(end + 1) || end + 1 === document.joined.length;
                    if (identifier && !document.starts.has(i) && /[a-z]/.test(document.joined[i - 1] || "")) return false;
                    if (numericEnd && !boundary && /[0-9]/.test(document.joined[end + 1] || "")) return false;
                    return whole ? document.starts.has(i) && boundary : term.length >= 4 ||
                        (title && term.includes(" ") && document.starts.has(i) && boundary) ||
                        document.text.slice(offsets[i], offsets[end] + 1) === term;
                });
                if (match) longest = {id: match.concept.id, end: end + 1};
            }
            if (longest) {
                mentions.push({id: longest.id, start: offsets[i], end: offsets[longest.end - 1] + 1});
                i = longest.end;
            } else {
                i++;
            }
        }
        return mentions;
    }

    // 강도는 배수/강도 표현, 식물 부위와 추출물은 부위·가공 형태의 조합으로 인식한다.
    // 문구 전체가 설명일 때만 허용하여 '글리신 추출물'처럼 미등록 성분명이 붙은 구는 남긴다.
    const STRENGTH_DESCRIPTION = /^(?:(?:엑스트라|더블|트리플|최대|최고|고|초고|일반|extra|double|triple|maximum|max|high|ultra|regular|super|full|[0-9]+(?:\.[0-9]+)?\s*(?:배|x|fold))\s*)*(?:강도|효능|스트렝스|포텐시|함량|strength|potency|efficacy)$/;
    const KOREAN_BOTANICAL_DESCRIPTION = /^(?:(?:표준화|농축|고농축|유기농|건조|전체)\s*)*(?:(?:뿌리줄기|뿌리|잎|줄기|씨앗|씨|열매|꽃|껍질|수피|전초|지상부|싹|배아|추출물|농축물|분말)\s*)+$/;
    const ENGLISH_BOTANICAL_DESCRIPTION = /^(?:(?:standardized|concentrated|organic|dried|whole)\s+)*(?:(?:roots?|leaf|leaves|stems?|seeds?|fruits?|flowers?|bark|herb|aerial parts?|rhizomes?|sprouts?|germ|extracts?|concentrates?|powder)(?:\s+|$))+$/;
    const PRODUCT_LINE_DESCRIPTION = /^(?:(?:premium|advanced|professional|signature|pro|natural|프리미엄|어드밴스드|프로페셔널)\s+)*(?:nutrition|health|wellness|naturals|formula|line|series|collection|뉴트리션|헬스|건강|영양|포뮬라|라인|시리즈)$/;

    function descriptionPhrase(text) {
        return STRENGTH_DESCRIPTION.test(text) || KOREAN_BOTANICAL_DESCRIPTION.test(text) ||
            ENGLISH_BOTANICAL_DESCRIPTION.test(text) ||
            /^(?:표준화(?:된)?|standardized|standardised|standardization|standardisation)$/.test(text) ||
            /^(?:식물성(?: 성분)?|서방형|속방형|무맛|extended release|sustained release|unflavored|vegetarian|vegan)$/.test(text);
    }

    // 질의에서도 설명의 원문 조건은 유지하되 함량의 성분 후보에서는 제외한다.
    function queryDescriptions(units) {
        const result = new Set();
        for (let i = 0; i < units.length; i++) {
            if (units[i].kind !== "raw") continue;
            let end = i + 1;
            while (end < units.length && end - i < 4 && units[end].kind === "raw") end++;
            for (let stop = end; stop > i; stop--) {
                const phrase = units.slice(i, stop).map((unit) => unit.word).join(" ");
                if (!/[a-z가-힣]/.test(phrase) || (!descriptionPhrase(phrase) && !PRODUCT_LINE_DESCRIPTION.test(phrase))) continue;
                for (let j = i; j < stop; j++) result.add(j);
                i = stop - 1;
                break;
            }
        }
        return result;
    }

    function productHeading(label, brand) {
        return label.text && (brand.joined === label.joined ||
            (" " + brand.text + " ").includes(" " + label.text + " ") ||
            PRODUCT_LINE_DESCRIPTION.test(label.text));
    }

    // 수량과 직접 연결되지 않는 제형·포장 및 설명 문구는 새로운 성분으로 세지 않는다.
    // 사전에 없는 명시적 성분명은 원문 표기로 별도 소유자를 유지한다.
    function descriptor(document, raw, beforeDose) {
        if (!document.text) return true;
        // 직접 함량 앞에 붙은 미등록 이름은 설명으로 지우지 않는다.
        const counts = quantityParts(raw).filter((part) => COUNT_UNITS.has(part.unit));
        let label = raw;
        for (let i = counts.length - 1; i >= 0; i--) {
            label = label.slice(0, counts[i].start) + " " + label.slice(counts[i].end);
        }
        const text = normalize(label.replace(/(?:\d+\s*)?(?:캡슐|소프트젤|구미젤리|구미|스틱|정|개|포|알)\s*당|per (?:capsule|tablet|softgel|serving)/g, " "));
        if (!text) return true;
        if (!beforeDose && /(?:함유|유래|첨가)/.test(text)) return true;
        if (descriptionPhrase(text)) return true;
        if (/(?:맛|flavou?r(?:ed)?)$/.test(text)) return true;
        const units = wordUnits(text);
        return units.length > 0 && units.every((unit) =>
            unit.kind === "form" || unit.kind === "dosage" ||
            (unit.kind === "raw" && /^(?:[0-9.]+|함량|복합체|킬레이트|베지|complex|chelate|veggie)$/.test(unit.word)));
    }

    function targetsFor(raw, beforeDose = false) {
        const document = field(raw);
        const mentions = ingredientMentions(document);
        if (!mentions.length) {
            return descriptor(document, raw, beforeDose) ? [] : [{id: null, labels: [document], quantities: new Set()}];
        }
        const targets = new Map();
        mentions.forEach((mention, index) => {
            const label = field(document.text.slice(index === 0 ? 0 : mention.start, mentions[index + 1]?.start));
            if (!targets.has(mention.id)) targets.set(mention.id, {id: mention.id, labels: [], quantities: new Set()});
            targets.get(mention.id).labels.push(label);
        });
        const result = Array.from(targets.values());
        const suffix = document.text.slice(mentions[mentions.length - 1].end);
        if (suffix.startsWith(" ") && suffix.trim() && !descriptor(field(suffix), suffix, beforeDose)) {
            // 알려진 성분 뒤에 별도로 쓰인 미등록 이름이면 함량의 소유자가 하나로 확정되지 않는다.
            result.push({id: null, labels: [field(suffix)], quantities: new Set()});
        }
        return result;
    }

    // 구두점의 위치를 보존한다. 괄호 속 단독 함량은 바로 앞 함량의 명시적 등가 표기다.
    // '... 및 ... 함유'처럼 보조 설명만 있는 구는 성분 나열로 취급하지 않는다.
    function detailPieces(detail) {
        const pieces = [];
        const parts = detail.split(/([,()\[\]+/&·;])/);
        for (let i = 0; i < parts.length; i += 2) {
            const raw = parts[i];
            const combined = /(?:함유|유래|첨가)/.test(raw) && !quantityParts(raw).some((part) => DOSE_UNITS.has(part.unit));
            const inner = combined ? [raw] : raw.split(/(\s+(?:및|and|with|plus)\s+)/);
            for (let j = 0; j < inner.length; j += 2) {
                if (inner[j].trim()) pieces.push({
                    raw: inner[j], before: j ? inner[j - 1] : parts[i - 1],
                    after: inner[j + 1] || parts[i + 1],
                });
            }
        }
        // 마지막 항목에 맛이 명시된 과일 맛 나열은 그 앞의 맛 표기까지 하나의 설명이다.
        const fruitFlavor = /^(?:레몬|오렌지|딸기|베리|블루베리|라즈베리|사과|포도|체리|복숭아|망고|파인애플|lemon|orange|strawberry|berry|blueberry|raspberry|apple|grape|cherry|peach|mango|pineapple)$/;
        for (let i = 0; i < pieces.length; i++) {
            if (!/(?:맛|flavou?r(?:ed)?)$/.test(normalize(pieces[i].raw))) continue;
            for (let j = i - 1; j >= 0 && pieces[j + 1].before === "," && fruitFlavor.test(normalize(pieces[j].raw)); j--) {
                pieces[j].flavor = true;
            }
        }
        return pieces;
    }

    function standaloneDose(piece) {
        const doses = quantityParts(piece.raw).filter((part) => DOSE_UNITS.has(part.unit));
        return doses.length === 1 && !piece.raw.slice(0, doses[0].start).trim() &&
            !piece.raw.slice(doses[0].end).trim();
    }

    // 성분 나열 바로 뒤에 첫 함량이 붙어 있어도 /, +, &로 이어지는
    // 단독 함량 나열이면 구분자가 명확하다. 괄호 속 등가 표기는 하나의 그룹이다.
    function followedByDoseList(pieces, index) {
        let next = pieces[index + 1];
        if (next?.before === "(" && next.after === ")" && standaloneDose(next)) next = pieces[index + 2];
        return next && /^[+/&]$/.test(next.before || "") && standaloneDose(next);
    }

    function doseEvidence(detail, extra, brand) {
        const evidence = [];
        let pending = [];
        let groups = [];
        let lastTarget = null;
        let lastGroup = null;
        let lastWasDose = false;

        function bind(target, group) {
            group.owner = target;
            group.keys.forEach((key) => target.quantities.add(key));
        }

        function flush(final = false) {
            // 다음 성분이 나오거나 글이 끝나면 함량 뒤에 미뤄 둔 설명구만 후보에서 뺀다.
            pending = pending.filter((target) => !target.trailingDescription);
            // 알려진 성분 다음 쉼표로만 독립된 미등록 구는 다른 함량이나 복합 나열의
            // 근거가 없고 마지막 단독 함량 그룹 하나만 있을 때 경쟁 성분으로 확정하지 않는다.
            // 이때 해당 구 자체에는 함량을 부여하지 않는다.
            const owner = pending.find((target) => target.id);
            const descriptionOnly = final && groups.length === 1 && pending.length > 1 && owner &&
                pending.every((target) => target === owner || target.commaOnly) &&
                evidence.every((target) => target.trailingDescription || pending.includes(target) || target.id === owner.id);
            if (descriptionOnly) {
                bind(owner, groups[0]);
                lastTarget = owner;
            } else if (pending.length === 1) {
                groups.forEach((group) => bind(pending[0], group));
                lastTarget = pending[0];
            } else if (pending.length > 1 && pending.length === groups.length) {
                pending.forEach((target, i) => bind(target, groups[i]));
                lastTarget = null;
            } else if (pending.length > 1) {
                lastTarget = null;
            }
            pending = [];
            groups = [];
        }

        function addPending(target) {
            const existing = pending.find((other) => target.id ? target.id === other.id :
                !other.id && target.labels[0].text === other.labels[0].text);
            if (existing) {
                existing.labels.push(...target.labels);
                if (!target.commaOnly) existing.commaOnly = false;
            } else {
                pending.push(target);
                evidence.push(target);
            }
        }

        // 단독 수량의 소유자는 성분 나열과 수량 나열의 순서가 충분할 때만 확정한다.
        // 바로 앞에 원문 성분명이 있는 수량은 그 구에 귀속시키며 다른 구로 전파하지 않는다.
        const pieces = detailPieces(detail);
        if (extra && !detail.includes(extra) && quantityParts(extra).some((part) => DOSE_UNITS.has(part.unit))) {
            pieces.push(...detailPieces(extra));
        }
        let lastDosePiece = -1;
        pieces.forEach((piece, index) => {
            piece.doses = quantityParts(piece.raw).filter((part) => DOSE_UNITS.has(part.unit));
            if (piece.doses.length) lastDosePiece = index;
        });
        for (let pieceIndex = 0; pieceIndex < pieces.length; pieceIndex++) {
            const piece = pieces[pieceIndex];
            const doses = piece.doses;
            if (doses.length === 1 && piece.before === "(" && piece.after === ")" &&
                !piece.raw.slice(0, doses[0].start).trim() && !piece.raw.slice(doses[0].end).trim() &&
                lastWasDose && lastGroup) {
                lastGroup.keys.add(doses[0].key);
                // 직접 연결된 그룹이면 그 정확한 소유자에게 등가 표기를 추가한다.
                if (lastGroup.owner) lastGroup.owner.quantities.add(doses[0].key);
                continue;
            }
            let offset = 0;
            for (const dose of doses) {
                const prefix = piece.raw.slice(offset, dose.start);
                const withoutTotal = prefix.replace(TOTAL_WEIGHT, " ");
                if (withoutTotal !== prefix) {
                    // 명시된 총중량은 상품 단위로만 비교한다.
                    targetsFor(withoutTotal).forEach(addPending);
                    lastGroup = null;
                    lastWasDose = false;
                    offset = dose.end;
                    continue;
                }
                const targets = targetsFor(prefix, true);
                const group = {keys: new Set([dose.key]), owner: null};
                const orderedList = pending.length && !groups.length && targets.length === 1 &&
                    dose === doses[doses.length - 1] && !piece.raw.slice(dose.end).trim() &&
                    followedByDoseList(pieces, pieceIndex);
                if (orderedList) {
                    addPending(targets[0]);
                    groups.push(group);
                    lastTarget = null;
                } else if (targets.length) {
                    flush();
                    evidence.push(...targets);
                    lastTarget = targets.length === 1 ? targets[0] : null;
                    if (lastTarget) bind(lastTarget, group);
                } else {
                    groups.push(group);
                }
                lastGroup = group;
                lastWasDose = true;
                offset = dose.end;
            }
            const tail = piece.raw.slice(offset);
            if (tail.trim()) {
                const targets = piece.flavor ? [] : targetsFor(tail);
                // 브랜드 구성어나 명확한 제품군 명칭이 성분명보다 앞에 홀로 나오면 설명이다.
                // 직접 함량이 있는 미등록 이름이나 이미 등장한 성분 뒤의 이름에는 적용하지 않는다.
                const heading = !evidence.length && !doses.length && targets.length === 1 && !targets[0].id &&
                    productHeading(targets[0].labels[0], brand) &&
                    pieces.slice(pieceIndex + 1).some((part) => ingredientMentions(field(part.raw)).length);
                if (heading) continue;
                if (targets.length) {
                    const canBeCommaDescription = () => !doses.length && piece.before === "," &&
                        (piece.after === "," || !piece.after) && targets.length === 1 && !targets[0].id &&
                        pending.some((target) => target.id) &&
                        pending.every((target) => target.id || target.commaOnly);
                    // 마지막 함량 뒤에 붙은 쉼표 설명도 다음 함량이나 복합 나열과
                    // 연결되는 근거가 없다면 앞의 단독 함량 판정을 닫지 않는다.
                    const finalDescription = groups.length === 1 && pieceIndex > lastDosePiece && canBeCommaDescription();
                    if (finalDescription) {
                        targets[0].trailingDescription = true;
                    } else if (groups.length) {
                        flush();
                    }
                    if (canBeCommaDescription()) targets[0].commaOnly = true;
                    targets.forEach(addPending);
                    lastTarget = pending.length === 1 ? pending[0] : null;
                } else {
                    const label = field(tail);
                    const owner = pending.length === 1 ? pending[0] : (!pending.length ? lastTarget : null);
                    if (owner) owner.labels.push(label);
                }
                lastWasDose = false;
            }
        }
        flush(true);
        return evidence;
    }

    const prepared = new WeakMap();

    function documentFor(product) {
        if (prepared.has(product)) return prepared.get(product);
        const fields = [
            field(product.brand), field(product.name), field(product.full_text), field(product.form_and_quantity),
            field(Array.isArray(product.search?.aliases) ? product.search.aliases.join(" ") : ""),
        ];
        const brandName = compact(normalize(String(product.brand || "").split("(")[0]));
        let detail = numericSource(product.full_text || product.name).text;
        const rawBrand = numericSource(product.brand).text;
        const brandPrefix = [rawBrand, rawBrand.split("(")[0].trim()].find((brand) =>
            brand && detail.startsWith(brand) && /^[, ]/.test(detail[brand.length] || ""));
        if (brandPrefix) detail = detail.slice(brandPrefix.length);
        // 기본 검색은 필드 준비만 필요하다. 성분별 귀속은 처음 해당 조건에 도달할 때
        // 같은 문서에 한 번 저장하여 복합 성분의 상세 준비 비용을 필요한 상품으로 제한한다.
        const document = {fields, brandName, detail, extra: numericSource(product.form_and_quantity).text, evidence: null};
        prepared.set(product, document);
        return document;
    }

    function prepare(products) {
        products.forEach(documentFor);
    }

    function brandMatch(document, unit) {
        if (unit.kind === "quantity") return unitMatch(document.fields[0], unit);
        // 낱말 일치와 공백 없는 브랜드 별칭 비교는 같은 최고 점수 2를 사용한다.
        let best = 0;
        for (const rule of unit.terms) {
            if (rule.compactTerm === document.brandName) return 2;
            best = Math.max(best, termMatch(document.fields[0], rule));
            if (best === 2) return 2;
        }
        return best;
    }

    function associatedIngredient(document, unit, candidates) {
        if (unit.candidateIndex === undefined) return null;
        const isIngredient = (candidate) => candidate.kind !== "raw" || !brandMatch(document, candidate);
        // 이전 성분이 우선하되, 그 후보들이 모두 이 상품의 브랜드면 다음 성분으로 연결한다.
        for (let i = unit.candidateIndex; i >= 0; i--) {
            if (isIngredient(candidates[i])) return candidates[i];
        }
        for (let i = unit.candidateIndex + 1; i < candidates.length; i++) {
            if (isIngredient(candidates[i])) return candidates[i];
        }
        return null;
    }

    function associatedMatch(document, unit, candidates) {
        const ingredient = associatedIngredient(document, unit, candidates);
        if (!ingredient) return true;
        if (!document.evidence) document.evidence = doseEvidence(document.detail, document.extra, document.fields[0]);
        return document.evidence.some((target) => {
            if (!target.labels.some((label) => unitMatch(label, ingredient))) return false;
            return unit.kind === "quantity" ? target.quantities.has(unit.key) :
                target.labels.some((label) => unitMatch(label, unit));
        });
    }

    function scoreAnalysis(product, analysis) {
        if (analysis.invalid || !analysis.units.length) return 0;
        const document = documentFor(product);
        let total = 0;
        let allTitle = true;
        let allText = true;
        for (const unit of analysis.units) {
            const brand = brandMatch(document, unit);
            const name = unitMatch(document.fields[1], unit);
            const title = brand || name;
            const text = title || unitMatch(document.fields[2], unit) || unitMatch(document.fields[3], unit);
            if (!text && !unitMatch(document.fields[4], unit)) return 0;
            if (!associatedMatch(document, unit, analysis.candidates)) return 0;
            total += brand * 50 + name * 40;
            allTitle = allTitle && Boolean(title);
            allText = allText && Boolean(text);
        }
        return Math.max(1, total + (allTitle ? 40 : 0) + (allText ? 30 : 0));
    }

    function score(product, query) {
        return product ? scoreAnalysis(product, analyze(query)) : 0;
    }

    // OSA 거리 1에 필요한 삽입·삭제·치환·인접 전치만 비교한다.
    function oneEditApart(a, b) {
        if (a === b || Math.abs(a.length - b.length) > 1) return false;
        if (a.length > b.length) [a, b] = [b, a];
        let first = 0;
        while (first < a.length && a[first] === b[first]) first++;
        if (a.length < b.length) return a.slice(first) === b.slice(first + 1);
        const suffix = a.slice(first + 1) === b.slice(first + 1);
        const transpose = a[first] === b[first + 1] && a[first + 1] === b[first] &&
            a.slice(first + 2) === b.slice(first + 2);
        return suffix || transpose;
    }

    function corrected(analysis) {
        if (!typed || analysis.invalid) return null;
        const unknown = analysis.units.filter((unit) => unit.kind === "raw" && /^(?:[a-z]{5,}|[가-힣]{4,})$/.test(unit.word));
        if (unknown.length !== 1) return null;
        const candidate = unknown[0];
        const korean = /^[가-힣]/.test(candidate.word);
        const owners = new Map();
        for (const {term, concept} of correctionTerms) {
            if (korean === /^[가-힣]/.test(term) && oneEditApart(candidate.word, term)) owners.set(concept.id, concept);
        }
        if (owners.size !== 1) return null;
        const replacement = conceptUnit(Array.from(owners.values()));
        return associate(analysis.units.map((unit) => unit === candidate ? replacement : unit), false);
    }

    const conceptsById = new Map(concepts.map((concept) => [concept.id, concept]));
    const formTrie = mentionTrie(concepts.filter((concept) => concept.kind === "form")
        .flatMap((concept) => Array.from(normalizedTerms(concept.terms), (term) => ({term, concept}))));

    function hasAddition(text) {
        return /함유|첨가/.test(text) && !/무\s*(?:함유|첨가)/.test(text);
    }

    // 제목에 대한 의미 분석은 양수 점수 후보에서 처음 필요한 때에만 준비한다.
    function titleMeaning(document, product) {
        if (document.meaning) return document.meaning;
        const name = document.fields[1];
        const mentions = ingredientMentions(name, ingredientTrie, true);
        const primary = new Set();
        const additive = new Set();
        const excluded = new Set();
        const coordinated = /^(?:\s*(?:및|과|와|and|플러스|plus)\s*)$/;
        let withModifier = false;
        for (let i = 0; i < mentions.length; i++) {
            const {id, start, end} = mentions[i];
            const before = name.text.slice(mentions[i - 1]?.end || 0, start);
            const after = name.text.slice(end, mentions[i + 1]?.start);
            if (/\bwith\b/.test(before)) withModifier = true;
            if (/^\s*(?:무\s*함유|free\b|없음|맛|flavou?r(?:ed)?\b)/.test(after) ||
                /(?:\bwithout|\bno)\s*$/.test(before)) {
                excluded.add(id);
            } else if (withModifier || (i + 1 < mentions.length && hasAddition(after))) {
                additive.add(id);
                // 'A 및 B 함유 C'에서 앞쪽에 연결된 성분도 수식어다.
                if (!withModifier) {
                    for (let j = i - 1; j >= 0 &&
                        coordinated.test(name.text.slice(mentions[j].end, mentions[j + 1].start)); j--) {
                        additive.add(mentions[j].id);
                        primary.delete(mentions[j].id);
                    }
                }
            } else {
                primary.add(id);
            }
        }
        // 제목의 첫 구절 뒤에 붙은 함유 목록 전체를 부가 성분으로 본다.
        // 'A 및 B 함유'처럼 주성분 자체를 함께 명시한 구절은 동등하게 유지한다.
        if (mentions.length > 1 && hasAddition(name.text.slice(mentions[mentions.length - 1].end)) &&
            !excluded.has(mentions[mentions.length - 1].id)) {
            const firstClauseEnd = normalize(numericSource(product.name).text.split(/[,;]/)[0]).length;
            const afterFirst = mentions.findIndex((mention) => mention.start > firstClauseEnd);
            let start = afterFirst > 0 ? afterFirst : mentions.length - 1;
            if (afterFirst <= 0) {
                while (start > 0 && coordinated.test(name.text.slice(mentions[start - 1].end, mentions[start].start))) start--;
            }
            if (start > 0) {
                for (const {id} of mentions.slice(start)) {
                    additive.add(id);
                    if (!mentions.slice(0, start).some((mention) => mention.id === id)) primary.delete(id);
                }
            }
        }
        document.meaning = {mentions, primary: Array.from(primary), additive, excluded, forms: null};
        return document.meaning;
    }

    function relevanceQuery(analysis) {
        const brands = analysis.units.filter((unit) => unit.kind === "brand")
            .map((unit) => new Set(unit.terms.map((rule) => rule.compactTerm)));
        const core = Array.from(new Map(analysis.units.filter((unit) =>
            unit.kind === "ingredient" || unit.kind === "form").map((unit) => [unit.id, unit])).values());
        const ingredients = core.filter((unit) => unit.kind === "ingredient");
        const forms = core.filter((unit) => unit.kind === "form");
        const ingredientIds = new Set(ingredients.map((unit) => unit.id));
        const ingredientAliases = new Map();
        // 질의 성분이 명시적으로 확장하는 성분만 같은 대상으로 해석한다.
        // 제목의 상세 성분에서 상위 개념으로 역확장하거나 관련 주제어를 성분과 합치지 않는다.
        for (const {id} of ingredients) {
            const expansions = conceptsById.get(id).expands_to || [];
            if (!expansions.length) continue;
            for (const term of normalizedTerms(expansions)) {
                for (const concept of lookup(term) || []) {
                    if (concept.kind === "ingredient" && !ingredientIds.has(concept.id)) {
                        ingredientAliases.set(concept.id, id);
                    }
                }
            }
        }
        const related = analysis.units.filter((unit) => unit.kind === "related").map((unit) => ({
            terms: Array.from(normalizedTerms(conceptsById.get(unit.id).terms), termRule),
        }));
        return {brands, ingredients, forms, related, ingredientAliases, core: core.map((unit) => unit.id),
            brandOnly: brands.length === analysis.units.length};
    }

    function relevanceKey(product, query) {
        const document = documentFor(product);
        const name = document.fields[1];
        const brand = !query.brands.length || query.brands.every((terms) => terms.has(document.brandName));
        let tier = 0;
        let phrase = 0;
        let coverage = 0;
        let leading = 0;
        if (query.ingredients.length) {
            const meaning = titleMeaning(document, product);
            const canonical = query.ingredientAliases.size ? (id) => query.ingredientAliases.get(id) || id : null;
            // 질의마다 확장 방향이 다르므로 캐시된 제목 분석은 그대로 둔다.
            const primaryIds = canonical ? Array.from(new Set(meaning.primary.map(canonical))) : meaning.primary;
            const additiveIds = canonical ? new Set(Array.from(meaning.additive, canonical)) : meaning.additive;
            const excludedIds = canonical ? new Set(Array.from(meaning.excluded, canonical)) : meaning.excluded;
            let primary = 0;
            let additive = 0;
            let excluded = false;
            for (const {id} of query.ingredients) {
                if (primaryIds.includes(id)) primary++;
                else if (additiveIds.has(id)) additive++;
                if (excludedIds.has(id)) excluded = true;
            }
            if (excluded) tier = 0;
            else if (primary === query.ingredients.length) tier = primary === primaryIds.length ? 5 : 4;
            else if (primary) tier = 3;
            else if (additive) tier = 2;
            else tier = query.ingredients.every((unit) => unitMatch(name, unit)) ? 3 : 1;

            let matchingForms = 0;
            let formCount = 0;
            if (query.forms.length) {
                if (!meaning.forms) {
                    const forms = ingredientMentions(name, formTrie, true);
                    meaning.forms = new Set(forms.map((mention) => mention.id));
                    meaning.core = [...meaning.mentions.filter((mention) => meaning.primary.includes(mention.id)), ...forms]
                        .sort((a, b) => a.start - b.start).map((mention) => mention.id);
                }
                matchingForms = query.forms.filter((unit) => meaning.forms.has(unit.id)).length;
                formCount = meaning.forms.size;
            }
            const core = query.forms.length ? (canonical ? meaning.core.map(canonical) : meaning.core) : primaryIds;
            // 한영 제목의 어순이 달라도 연속된 구절이 같은 개념을 설명하면 동등하게 본다.
            phrase = query.core.length === 1 ? Number(primary > 0) :
                Number(core.some((id, index) => {
                    const span = core.slice(index, index + query.core.length);
                    return span.length === query.core.length && query.core.every((wanted) => span.includes(wanted));
                }));
            coverage = (primary + matchingForms) / Math.max(1, primaryIds.length + formCount);
            // 선두 주성분 역시 질의의 첫 낱말이 아닌 전체 개념 집합으로 판정한다.
            leading = Number(query.ingredients.some((unit) => unit.id === primaryIds[0]));
        }
        if (query.related.length) {
            const directTitle = query.related.every((unit) => unitMatch(name, unit));
            const directDetail = directTitle || query.related.every((unit) => document.fields.some((field) => unitMatch(field, unit)));
            if (!query.ingredients.length) tier = directTitle ? 3 : directDetail ? 1 : 0;
            else if (!directDetail) tier = -1;
        }
        return {brand, tier, phrase, coverage, leading, stock: Number(product.availability !== "품절")};
    }

    function rank(products, query) {
        const analysis = analyze(query);
        function ranked(current) {
            const query = relevanceQuery(current);
            const matches = [];
            for (let index = 0; index < products.length; index++) {
                const product = products[index];
                const score = scoreAnalysis(product, current);
                if (score > 0) {
                    const result = relevanceKey(product, query);
                    result.product = product;
                    result.index = index;
                    result.score = score;
                    matches.push(result);
                }
            }
            return matches.sort((a, b) => b.brand - a.brand || b.tier - a.tier || b.phrase - a.phrase ||
                    b.coverage - a.coverage || b.leading - a.leading || (query.brandOnly && a.brand && b.brand ? 0 : b.score - a.score) ||
                    b.stock - a.stock || a.index - b.index)
                .map((result) => result.product);
        }
        const matches = ranked(analysis);
        if (matches.length) return matches;
        const retry = corrected(analysis);
        return retry ? ranked(retry) : matches;
    }

    window.BLIME_SEARCH = {normalize, analyze, prepare, score, rank};
})();
