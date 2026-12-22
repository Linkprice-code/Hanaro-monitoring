import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA = path.join(ROOT, 'data');

/** 한국 시간 기준 YYYY-MM-DD */
export function kstDate(d = new Date(), offsetDays = 0) {
  const t = new Date(d.getTime() + 9 * 3600e3 + offsetDays * 86400e3);
  return t.toISOString().slice(0, 10);
}
export function kstIso(d = new Date()) {
  return new Date(d.getTime() + 9 * 3600e3).toISOString().replace('Z', '+09:00');
}

export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
export function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 1) + '\n');
}

export function sha1(s) { return crypto.createHash('sha1').update(s).digest('hex'); }

export function stripTags(s = '') {
  return String(s).replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&apos;/g, "'").replace(/\s+/g, ' ').trim();
}

const norm = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();

/** 브랜드 관련 글만 통과. needCategory=true 인 업체는 가전 관련 단어가 함께 나와야 함 */
export function matchesBrand(brand, text, categoryWords = []) {
  const t = norm(text);
  if (!brand.mustInclude.some((k) => t.includes(norm(k)))) return false;
  if ((brand.exclude || []).some((k) => t.includes(norm(k)))) return false;
  if (brand.needCategory && categoryWords.length && !categoryWords.some((k) => t.includes(norm(k)))) return false;
  return true;
}

/* ---------- 키워드 기반 분류 (정확한 감성분석이 아니라 키워드 매칭 추정치) ---------- */
const POS = ['좋아', '좋았', '좋네', '추천', '만족', '최고', '강추', '대박', '편해', '편리', '가성비', '조용', '뽀송', '친절', '빠른 배송', '빠른 설치', '깔끔'];
const NEG = ['고장', '소음', '누수', '진동이 심', '냄새', '먼지', '불량', '실망', '별로', '불만', '비싸', '최악', '환불', '반품', '불친절', '배송 지연', '설치 지연', '파손', '리콜', '결함', '과장', '허위', '위약금'];
const ISSUE = ['리콜', '화재', '폭발', '누수', '결함', '감전', '소송', '공정위', '과장광고', '허위광고', '부당광고', '표시광고법', '소비자원', '피해구제', '사기', '미배송', '연락두절', '위약금', '논란', '갑질', '영업정지'];
const MARKETING = ['신제품', '출시', '협업', '콜라보', '팝업', '캠페인', '체험단', '서포터즈', '입점', '라이브', '기획전', '한정판', '이벤트', '구독', '렌탈', '공식인증점', '공식파트너'];
const PROMO = ['할인', '특가', '쿠폰', '무료배송', '무료설치', '증정', '증정품', '이벤트', '타임세일', '최저가', '적립', '선착순', '세일', '%', '원 할인', '사은품', '카드할인', '제휴카드', '캐시백', '페이백', '상품권', '무이자', '폐가전'];
const PRODUCTS = ['세탁기', '건조기', '세탁건조기', '워시타워', '워시콤보', 'AI콤보', '비스포크', '그랑데', '트롬', '오브제', '에어드레서', '스타일러'];

const hits = (text, list) => list.filter((k) => String(text).toLowerCase().includes(k.toLowerCase()));

export function sentiment(text) {
  const p = hits(text, POS).length, n = hits(text, NEG).length;
  return p > n ? 'positive' : n > p ? 'negative' : 'neutral';
}
export const issueHits = (t) => hits(t, ISSUE);
export const marketingHits = (t) => hits(t, MARKETING);
export const promoHits = (t) => hits(t, PROMO).filter((k) => k !== '%' || /\d+\s*%/.test(t));
export const productHits = (t) => hits(t, PRODUCTS);

/** 제품군 분류. 세트·콤보로 분류된 글은 세탁기·건조기 단품에는 다시 세지 않음 */
export function productGroupHits(text, groups = []) {
  const t = norm(text);
  const hit = groups.filter((g) => g.words.some((w) => t.includes(norm(w)))).map((g) => g.id);
  const bundle = hit.filter((id) => id === 'set' || id === 'combo');
  return bundle.length ? bundle : hit;
}

/** 후킹 문구: 카피 중 첫 문장 또는 느낌표/물음표가 있는 짧은 문장 */
export function hookOf(copy = '') {
  const parts = String(copy).split(/(?<=[!?！？])|\n|\|/).map((s) => s.trim()).filter(Boolean);
  return parts.find((s) => /[!?！？]/.test(s) && s.length <= 60) || parts[0] || '';
}

export async function fetchJson(url, opts = {}, retries = 4) {
  let last;
  for (let i = 0; i <= retries; i++) {
    try {
      const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(20000) });
      const text = await r.text();
      if (!r.ok) { const e = new Error(`HTTP ${r.status}: ${text.slice(0, 300)}`); e.status = r.status; throw e; }
      return JSON.parse(text);
    } catch (e) {
      last = e;
      // 네이버 쇼핑인사이트는 일시적인 서버 오류를 HTTP 400 + errorCode 500 으로 돌려주므로 재시도 대상에 포함
      const transient = e.status === 429 || /"errorCode":\s*500/.test(e.message);
      if (e.status && e.status < 500 && !transient) break;
      if (i < retries) await new Promise((res) => setTimeout(res, (Number(process.env.RETRY_MS) || 2000) * (i + 1)));
    }
  }
  throw last;
}
