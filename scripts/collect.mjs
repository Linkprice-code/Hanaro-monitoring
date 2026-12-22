// 매일 자동 수집 (네이버 전용): 네이버 검색 API(뉴스·블로그·카페) + 데이터랩 쇼핑인사이트
// 공식 API만 사용합니다. 검색 결과 화면·광고 화면을 긁어오지 않습니다.
import fs from 'node:fs';
import path from 'node:path';
import {
  DATA, ROOT, kstDate, kstIso, readJson, writeJson, sha1, stripTags, matchesBrand,
  sentiment, issueHits, marketingHits, promoHits, productHits, productGroupHits, fetchJson,
} from './lib.mjs';

const cfg = readJson(path.join(ROOT, 'config/brands.json'));
const TODAY = process.env.RUN_DATE || kstDate();
const started = Date.now();
const results = [];
const log = (collector, brand, status, count = 0, message = '') => {
  results.push({ collector, brand, status, count, message: String(message).slice(0, 400) });
  console.log(`[${status}] ${collector} ${brand} ${count} ${message}`);
};

const seenFile = path.join(DATA, 'state/seen.json');
let seen = readJson(seenFile, {});
const tsFile = path.join(DATA, 'timeseries.json');
let ts = readJson(tsFile, { days: {} });
// 출처·업체별 첫 수집일과, 첫 수집이 100건 한도에 걸렸을 때 빠짐없이 확인된 가장 이른 날짜(cutoff)
const startedFile = path.join(DATA, 'started.json');
let started_ = readJson(startedFile, {});
// 수집 방식이 바뀌면(버전이 다르면) 네이버 언급 데이터를 비우고 처음부터 다시 수집. 수동 등록(data/manual)은 건드리지 않음
const COLLECT_VERSION = 2;
if (started_.version !== COLLECT_VERSION && (process.env.NAVER_BLOG_CLIENT_ID || process.env.NAVER_CLIENT_ID)) {
  fs.rmSync(path.join(DATA, 'mentions'), { recursive: true, force: true });
  seen = {}; ts = { days: {} }; started_ = { version: COLLECT_VERSION };
}
const firstRunForSource = (src, brand) => !started_[src]?.[brand];

const monthFiles = {};
const monthOf = (d) => d.slice(0, 7);
function addMention(item) {
  const m = monthOf(item.date);
  const f = path.join(DATA, 'mentions', `${m}.json`);
  monthFiles[m] ||= readJson(f, { items: [] });
  monthFiles[m].items.push(item);
}
function bump(date, brand, key, n = 1) {
  const day = (ts.days[date] ||= {});
  const b = (day[brand] ||= {});
  b[key] = (b[key] || 0) + n;
}
function setVal(date, brand, key, v) {
  const day = (ts.days[date] ||= {});
  (day[brand] ||= {})[key] = v;
}

function recordItem(brand, src, raw) {
  const id = sha1(`${brand.id}|${raw.url}`); // 같은 글이 여러 브랜드를 언급하면 브랜드별로 각각 집계
  if (seen[id]) return false;
  const text = `${raw.title} ${raw.desc}`;
  const baseline = raw.baseline;
  const date = raw.published || TODAY;
  seen[id] = { d: TODAY, s: src, b: brand.id };
  const sent = sentiment(text);
  const groups = productGroupHits(text, cfg.productGroups);
  addMention({
    id, brand: brand.id, source: src, title: raw.title, desc: raw.desc.slice(0, 200), url: raw.url,
    published: raw.published || null, firstSeen: TODAY, date, baseline: !!baseline, sentiment: sent,
    issue: issueHits(text), marketing: marketingHits(text), promo: promoHits(text), products: productHits(text), groups,
    extra: raw.extra || undefined,
  });
  // 최초 수집(기준선) 시 과거 글은 '일별 신규 언급'에 넣지 않고, 게시일이 있는 글만 해당 날짜로 반영
  if (!baseline || raw.published) {
    bump(date, brand.id, src);
    bump(date, brand.id, `sent_${sent}`);
    for (const g of groups) bump(date, brand.id, `${src}_${g}`);
  }
  return true;
}

/* ---------------- 네이버 검색 API ---------------- */
function naverDate(it, type) {
  if (type === 'blog' && it.postdate) return `${it.postdate.slice(0, 4)}-${it.postdate.slice(4, 6)}-${it.postdate.slice(6, 8)}`;
  if (type === 'news' && it.pubDate) return kstDate(new Date(it.pubDate));
  return null; // 카페 글은 API가 게시일을 주지 않음 → 최초 수집일 기준
}
async function collectNaver() {
  // 검색 종류별로 다른 앱 키를 쓸 수 있음(NAVER_NEWS_*, NAVER_CAFE_*). 없으면 공통 키(NAVER_CLIENT_*) 사용
  const env = process.env;
  const keyOf = (pre) => [env[`NAVER_${pre}_CLIENT_ID`] || env.NAVER_CLIENT_ID, env[`NAVER_${pre}_CLIENT_SECRET`] || env.NAVER_CLIENT_SECRET];
  const types = { news: ['naver_news', 'NEWS'], blog: ['naver_blog', 'BLOG'], cafearticle: ['naver_cafe', 'CAFE'] };
  for (const brand of cfg.brands) {
    for (const [type, [src, pre]] of Object.entries(types)) {
      const [id, secret] = keyOf(pre);
      if (!id || !secret) { log(src, brand.id, 'skipped', 0, `NAVER_${pre}_CLIENT_ID/SECRET 또는 NAVER_CLIENT_ID/SECRET 미설정`); continue; }
      try {
        // 네이버 클라우드 NAVER API HUB(2026년 신규 발급 방식). 한 번에 100건, 최대 1,000건까지 넘겨 봄
        const baseline = firstRunForSource(src, brand.id);
        const queries = brand.queries;
        const recent = kstDate(new Date(TODAY + 'T00:00:00Z'), -2);
        let added = 0, matched = 0, got = 0, total = null, full = 0;
        const cuts = []; // 검색어별: 1,000건을 다 채운 경우 확인된 가장 이른 날짜
        const counts = [];
        for (const [qi, q] of queries.entries()) {
          let n = 0, oldest = null, capped = false;
          for (let page = 0; page < 10; page++) {
            const url = `https://naverapihub.apigw.ntruss.com/search/v1/${type}?query=${encodeURIComponent(q)}&display=100&start=${page * 100 + 1}&sort=date&format=json`;
            const j = await fetchJson(url, { headers: { 'X-NCP-APIGW-API-KEY-ID': id, 'X-NCP-APIGW-API-KEY': secret } });
            const items = j.items || [];
            n += items.length;
            if (qi === 0 && page === 0) total = j.total ?? null;
            let fresh = 0;
            for (const it of items) {
              const d = naverDate(it, type);
              if (d && (!oldest || d < oldest)) oldest = d;
              const title = stripTags(it.title), desc = stripTags(it.description);
              if (!matchesBrand(brand, `${title} ${desc}`, brand.categoryWords || cfg.categoryWords)) continue;
              matched++;
              const ok = recordItem(brand, src, {
                title, desc, url: it.originallink || it.link, published: d, baseline,
                extra: type === 'cafearticle' ? { cafe: it.cafename } : type === 'blog' ? { blog: it.bloggername } : undefined,
              });
              if (ok) { added++; fresh++; }
            }
            if (items.length < 100) break;
            // 첫 수집 이후에는 이미 확인한 구간에 닿으면 멈춤(카페는 날짜가 없어 새 글이 없으면 멈춤)
            if (!baseline && (oldest ? oldest < recent : !fresh)) break;
            if (page === 9) capped = true;
            await new Promise((r) => setTimeout(r, 50));
          }
          got += n; counts.push(n); if (capped) full++;
          cuts.push(capped ? oldest : null);
        }
        // mainCovers: 첫 검색어(업체명)가 나머지 검색어 결과를 모두 포함하므로 첫 검색어 범위만 보면 됨
        const useCuts = brand.mainCovers && counts[0] > 0 ? cuts.slice(0, 1) : cuts;
        const cutoff = useCuts.filter(Boolean).sort().at(-1) || null;
        if (baseline) (started_[src] ||= {})[brand.id] = { date: TODAY, cutoff };
        setVal(TODAY, brand.id, `${src}_total`, total);
        log(src, brand.id, 'ok', added, `검색어 ${queries.length}개 · ${got}건 중 조건 일치 ${matched}건(검색어 간 중복 포함)${full ? ` · 1,000건 한도에 걸린 검색어 ${full}개` : ''}${baseline ? ' (최초 기준선)' : ''}`);
      } catch (e) { log(src, brand.id, 'error', 0, e.message); }
    }
  }
}

/* ---------------- 네이버 쇼핑인사이트(데이터랩) 키워드 클릭 추이 ---------------- */
// 값은 실제 클릭 수가 아니라 상대 지수(조회 결과 중 최댓값 = 100). 한 번에 키워드 5개까지라
// 모든 묶음에 기준 브랜드(anchor)를 함께 넣고, 그 브랜드 값으로 묶음 간 척도를 맞춘 뒤 전체 최댓값을 100으로 다시 맞춘다.
async function collectShopping() {
  const id = process.env.NAVER_SHOP_CLIENT_ID || process.env.NAVER_CLIENT_ID;
  const secret = process.env.NAVER_SHOP_CLIENT_SECRET || process.env.NAVER_CLIENT_SECRET;
  const sc = cfg.shopping || {};
  const file = path.join(DATA, 'shopping.json');
  if (!id || !secret || !sc.category) {
    for (const b of cfg.brands) log('naver_shopping', b.id, 'skipped', 0, !sc.category ? 'brands.json shopping.category 미설정' : 'NAVER_SHOP_CLIENT_ID/SECRET 미설정');
    return;
  }
  const weeks = sc.weeks || 26;
  const end = TODAY;
  const wd = (new Date(end + 'T00:00:00Z').getUTCDay() + 6) % 7; // 월요일 시작
  const s = new Date(end + 'T00:00:00Z'); s.setUTCDate(s.getUTCDate() - wd - 7 * (weeks - 1));
  const start = s.toISOString().slice(0, 10);
  const kw = (b) => b.shoppingKeyword || b.name;
  const anchor = cfg.brands.find((b) => b.id === sc.anchor) || cfg.brands[0];
  const others = cfg.brands.filter((b) => b !== anchor);
  const items = others.map((b) => ({ key: b.id, kw: kw(b) }));
  const A = { key: anchor.id, kw: kw(anchor) };
  const groups = [];
  for (let i = 0; i < items.length; i += 4) groups.push([A, ...items.slice(i, i + 4)]);
  if (!groups.length) groups.push([A]); // 경쟁사를 아직 넣지 않은 경우 자사만
  const call = (group) => fetchJson('https://naverapihub.apigw.ntruss.com/shopping/v1/category/keywords', {
    method: 'POST',
    headers: { 'X-NCP-APIGW-API-KEY-ID': id, 'X-NCP-APIGW-API-KEY': secret, 'Content-Type': 'application/json' },
    body: JSON.stringify({ startDate: start, endDate: end, timeUnit: 'week', category: sc.category, keyword: group.map((x, i) => ({ name: `k${i}`, param: [x.kw] })) }),
  });
  const series = {};
  let anchorRef = null; // 첫 묶음의 기준 브랜드 합계
  try {
    for (const group of groups) {
      const j = await call(group);
      const got = {};
      for (const r of j.results || []) got[group[+r.title.slice(1)].key] = Object.fromEntries((r.data || []).map((d) => [d.period, d.ratio]));
      const aSum = Object.values(got[A.key] || {}).reduce((x, y) => x + y, 0);
      let k = 1;
      if (anchorRef == null) anchorRef = aSum;
      else if (aSum > 0 && anchorRef > 0) k = anchorRef / aSum;
      else if (anchorRef > 0 || aSum > 0) throw new Error(`기준 브랜드(${anchor.name}) 값이 0이라 묶음 간 척도를 맞출 수 없음 — brands.json shopping.anchor 변경 필요`);
      for (const x of group) {
        if (x === A && series[x.key]) continue;
        series[x.key] = Object.fromEntries(Object.entries(got[x.key] || {}).map(([p, v]) => [p, v * k]));
      }
    }
    // 업체 전체 중 최댓값 = 100
    const max = Math.max(0, ...Object.values(series).flatMap((o) => Object.values(o)));
    // 소수 넷째 자리까지 저장: 작은 경쟁사를 기준(=100)으로 다시 계산할 때 반올림 오차가 커지지 않게
    for (const o of Object.values(series)) for (const p in o) o[p] = max ? Math.round((o[p] / max) * 1e6) / 1e4 : 0;
    // 제품군별: 업체 검색어(최대 4개) + 참고 검색어 1개를 한 번에 조회 → 그 제품군 안에서 최댓값 = 100
    const productGroups = {};
    for (const g of cfg.productGroups || []) {
      const rows = [
        ...g.compare.filter((b) => g.shopping?.[b]).map((b) => ({ brand: b, kw: g.shopping[b] })),
        ...(g.reference ? [{ brand: null, kw: g.reference }] : []),
      ];
      if (rows.length > 5) throw new Error(`제품군 '${g.name}' 검색어가 5개를 넘음(API 한도)`);
      let j;
      try { j = await call(rows); } catch (e) {
        const old = readJson(file, {}).productGroups?.[g.id];
        if (old) productGroups[g.id] = old; // 이번에 실패하면 직전 값을 유지
        log(`naver_shopping_${g.id}`, cfg.brands.find((b) => b.own).id, 'error', 0, e.message);
        continue;
      }
      for (const r of j.results || []) rows[+r.title.slice(1)].series = Object.fromEntries((r.data || []).map((d) => [d.period, Math.round(d.ratio * 1e4) / 1e4]));
      productGroups[g.id] = rows.map((r) => ({ ...r, series: r.series || {} }));
    }
    writeJson(file, {
      updatedAt: kstIso(), category: sc.category, categoryName: sc.categoryName || null, timeUnit: 'week', startDate: start, endDate: end, anchor: anchor.id,
      keywords: Object.fromEntries(cfg.brands.map((b) => [b.id, kw(b)])), series, productGroups,
    });
    for (const b of cfg.brands) {
      const vals = Object.values(series[b.id] || {});
      log('naver_shopping', b.id, 'ok', vals.length, `'${kw(b)}' 최근 ${weeks}주 클릭 지수(최고 ${vals.length ? Math.max(...vals) : 0})`);
    }
  } catch (e) { for (const b of cfg.brands) log('naver_shopping', b.id, 'error', 0, e.message); }
}

await collectNaver();
await collectShopping();

for (const [m, obj] of Object.entries(monthFiles)) writeJson(path.join(DATA, 'mentions', `${m}.json`), obj);
writeJson(seenFile, seen);
writeJson(tsFile, ts);
writeJson(startedFile, started_);

const runsFile = path.join(DATA, 'logs/runs.json');
const runs = readJson(runsFile, []);
const summary = { ok: 0, skipped: 0, error: 0 };
results.forEach((r) => summary[r.status]++);
runs.unshift({ runAt: kstIso(), date: TODAY, trigger: process.env.GITHUB_EVENT_NAME || 'local', durationMs: Date.now() - started, summary, results });
writeJson(runsFile, runs.slice(0, 120));
console.log('summary', summary);
