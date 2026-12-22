// 메타 광고 라이브러리 조회 결과 → data/manual/meta-auto/YYYY-MM-DD.json
// 사용: node scripts/meta-import.mjs <raw.json> [YYYY-MM-DD]
// raw.json 형식: { "searches": [ { "brand": "lge", "results": <ads_library_search 결과(문자열 또는 객체)> }, ... ] }
//   각 광고는 { id, page_id, page_name, ad_creative_link_title, ad_delivery_start_time, ad_snapshot_url } 필드를 씁니다.
// 광고를 브랜드에 넣는 기준: 그 브랜드의 공식 페이지(metaPageIds) 광고이거나, 링크 제목에 브랜드명(metaKeywords)이 들어간 광고.
// 같은 브랜드·같은 링크 제목 광고는 한 건으로 묶고 게재 중인 광고 수를 함께 적습니다.
import fs from 'node:fs';
import path from 'node:path';
import { DATA, ROOT, kstDate, readJson, writeJson } from './lib.mjs';

const [rawFile, dateArg] = process.argv.slice(2);
if (!rawFile) { console.error('사용: node scripts/meta-import.mjs <raw.json> [YYYY-MM-DD]'); process.exit(1); }
const DATE = dateArg || process.env.RUN_DATE || kstDate();
const cfg = readJson(path.join(ROOT, 'config/brands.json'));
const brands = Object.fromEntries(cfg.brands.map((b) => [b.id, b]));
const raw = JSON.parse(fs.readFileSync(rawFile, 'utf8'));

const norm = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
const parse = (r) => {
  let x = typeof r === 'string' ? JSON.parse(r) : r;
  if (x && typeof x.results === 'string') x = JSON.parse(x.results);
  else if (x?.results?.ads) x = x.results;
  return x?.ads || [];
};
// 링크 제목: '|' 로 이어진 반복 구간을 정리
const cleanTitle = (t) => {
  const parts = [...new Set(String(t || '').split('|').map((s) => s.trim()).filter(Boolean))];
  return parts.slice(0, 3).join(' | ').slice(0, 200) + (parts.length > 3 ? ' 외' : '');
};
const toDate = (sec) => (sec ? kstDate(new Date(sec * 1000)) : null);

const groups = new Map();
let total = 0, kept = 0;
const seenAd = new Set();
for (const s of raw.searches || []) {
  const b = brands[s.brand];
  if (!b) { console.warn('알 수 없는 브랜드', s.brand); continue; }
  const pages = new Set((b.metaPageIds || []).map(String));
  const kws = (b.metaKeywords?.length ? b.metaKeywords : b.mustInclude).map(norm);
  for (const ad of parse(s.results)) {
    total++;
    const key0 = `${b.id}|${ad.id}`;
    if (seenAd.has(key0)) continue;
    const official = pages.has(String(ad.page_id));
    const title = ad.ad_creative_link_title || '';
    if (!official && !kws.some((k) => norm(title).includes(k))) continue; // 브랜드와 무관한 광고 제외
    seenAd.add(key0); kept++;
    const copy = cleanTitle(title) || '(링크 제목 없음)';
    const gk = `${b.id}|${norm(copy)}`;
    const g = groups.get(gk) || { brand: b.id, copy, official, pages: new Set(), ids: [], starts: [] };
    g.pages.add(ad.page_name || String(ad.page_id));
    g.ids.push(String(ad.id));
    const sd = toDate(ad.ad_delivery_start_time);
    if (sd) g.starts.push(sd);
    groups.set(gk, g);
  }
}

const out = [...groups.values()].map((g) => {
  const ids = g.ids.sort();
  const pageName = [...g.pages].join(', ');
  return {
    brand: g.brand, media: 'meta_library', format: 'unknown', copy: g.copy,
    subCopy: `${pageName} 페이지${g.official ? '' : '(판매처·공식 페이지 아님)'} · 같은 문구로 게재 중인 광고 ${ids.length}건`,
    pageName, deliveryStart: g.starts.sort()[0] || undefined, confirmedDate: DATE, status: 'active',
    sourceUrl: `https://www.facebook.com/ads/library/?id=${ids[0]}`,
    verifiedBy: '메타 광고 라이브러리(자동)',
  };
});

const file = path.join(DATA, 'manual/meta-auto', `${DATE}.json`);
writeJson(file, out);
console.log(`meta-import ${DATE}: 조회 ${total}건 → 브랜드 일치 ${kept}건 → 소재 ${out.length}개 (${path.relative(ROOT, file)})`);
const byBrand = {};
out.forEach((o) => (byBrand[o.brand] = (byBrand[o.brand] || 0) + 1));
console.log(byBrand);
