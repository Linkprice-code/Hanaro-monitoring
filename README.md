# 삼성하나로 경쟁사 광고·반응 모니터

삼성하나로와 **회산디지털 · LG전자 · 대명유통**의 네이버 언급량, 쇼핑 클릭 추이, 광고 소재, 판매가를 한 화면에서 비교합니다. 데이즈온 모니터와 같은 구조이며, GitHub에 올리면 매일 오전 9시쯤 자동 수집됩니다.

## 제품군별 비교 기준

| 제품군 | 비교 업체 |
|---|---|
| 세탁기, 건조기, 세탁기건조기 세트 | 삼성하나로, 회산디지털, LG전자, 대명유통 |
| AI콤보 | 삼성하나로, 회산디지털 |

`config/brands.json` 의 `productGroups` 에서 비교 업체(`compare`)와 검색어(`shopping`)를 바꿀 수 있습니다. 쇼핑 검색어는 제품군마다 참고 검색어를 포함해 5개까지입니다.

## 자동과 수동

| 자동 수집 (네이버 공식 API) | 수동 등록 |
|---|---|
| 뉴스·블로그·카페 언급, 긍정/부정·이슈 분류, 쇼핑 클릭 지수 | 판매가·혜택, 브랜드검색, 파워링크, 쇼핑검색광고, GFA, 스토어 기획전, 메타 광고 |

## 처음 한 번 설정

1. GitHub 저장소를 새로 만들고 이 폴더의 내용을 올립니다. `.github` 폴더도 포함하고 `_site` 는 빼세요.
2. **Settings → Pages → Source** 를 **GitHub Actions** 로 바꿉니다.
3. **Settings → Secrets and variables → Actions** 에 `NAVER_CLIENT_ID`, `NAVER_CLIENT_SECRET` 을 넣습니다. 데이즈온 저장소에서 쓰는 NAVER API HUB 키를 그대로 써도 됩니다. 종류별로 키가 다르면 `NAVER_BLOG_*`, `NAVER_NEWS_*`, `NAVER_CAFE_*`, `NAVER_SHOP_*` 로 넣습니다.
4. **Actions → 삼성하나로 경쟁사 모니터링 자동 수집 → Run workflow** 로 첫 수집을 실행합니다.

GitHub Pages 주소는 누구나 볼 수 있습니다.

## 로컬 실행

```
node scripts/collect.mjs   # NAVER_CLIENT_ID, NAVER_CLIENT_SECRET 환경변수 필요
node scripts/build.mjs     # _site 폴더 생성
node scripts/serve.mjs _site 5185
```

## 참고

- 긍정/부정·이슈·제품군 분류는 키워드 기반 추정치입니다. 세트·콤보로 분류된 글은 세탁기·건조기 단품에 다시 세지 않습니다.
- 검색어마다 최신 100건까지만 조회하므로 LG전자처럼 글이 많은 업체는 실제보다 적게 잡힐 수 있습니다.
- 카페 글은 API가 게시일을 주지 않아 처음 수집된 날 기준으로 집계합니다.
