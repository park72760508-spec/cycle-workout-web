# 루트맵 코스맵 그리기 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 루트맵 ☰ 메뉴에 "코스맵 그리기"를 추가해 출발·경유(최대 50)·도착을 찍고 구간별 길찾기(카카오 추천/STELVIO/직선)·목표 거리·부분 편집으로 코스를 만들고 GPX 저장·공유·즐겨찾기 저장·가민 보내기·안내 시작까지 한다.

**Architecture:** 순수 계산은 `assets/js/courseBuilderCore.js`(브라우저 `window.stelvioCourseCore` + Node `module.exports`, 테스트 가능), 화면·지도·네트워크는 `assets/js/courseBuilder.js`(`window.openCourseBuilder`). outdoorRide.js 는 필요한 기존 함수만 `window.stelvioRouteApi` 로 노출한다. 구간별 탐색 + 구간 캐시.

**Tech Stack:** 일반 스크립트(번들러 없음), Leaflet(이미 로드됨), Valhalla 공개 서버(`https://valhalla1.openstreetmap.de` route/height), Supabase Edge `kakao-route`(기존 fetchKakaoRoute 경유), Firebase Storage v9(`window.firebaseStorageV9`), Supabase RPC `fn_route_course_save`(기존 favRpc 경유).

**Spec:** `docs/superpowers/specs/2026-12-07-routemap-course-builder-design.md`

## Global Constraints
- 경유지 최대 50개(출발·도착 제외). 51번째 추가는 막고 토스트 "경유지는 최대 50개까지 추가할 수 있어요".
- 구간 방식: `'kakao'`(카카오 자전거 추천) | `'kakaoShort'`(카카오 최단) | `'stelvio'` | `'line'`. 새 구간 기본값 `'kakao'`. 카카오 실패 → 그 구간만 STELVIO 로 대체, `seg.fallback = true` 표시.
- STELVIO 옵션 프리셋: 자전거 우선 use_roads 0.1 / 균형 0.5 / 공도 포함 0.9 / 최단 shortest:true. use_hills 0.1~0.9(기본 0.5), avoid_bad_surfaces(기본 0.25), bicycle_type 'Road'|'Hybrid'|'Mountain'(기본 'Hybrid').
- 목표 거리 오차 목표 ±5%, 루프 후보 3개, 보정 최대 4회.
- Valhalla 동시 요청 최대 3, 드래그 끝난 뒤에만 탐색. 라이딩 기록 상태(outdoorRide `st`)는 읽기·쓰기 금지(안내 시작만 useCourseGpxText 경유).
- 모든 글자는 한국어, 루트맵 라이트 테마(`outd-light`) 톤. 정적 파일 바꿀 때마다 index.html `?v=` 올림.
- 판정·계산 변경 시 `node scripts/diag/course-builder-check.cjs` 통과.

## Review Focus
- 경유지를 바다·산 한가운데 찍어 경로가 없을 때 → 그 구간만 직선 + "경로 없음" 표시, 나머지는 정상(Task 2 테스트).
- 같은 점을 두 번 찍거나 거의 같은 위치 → 0km 구간도 깨지지 않음(Task 1 테스트).
- 목표 거리가 최단 경로보다 짧을 때(A→B) → 만들 수 없다는 안내, 경로 유지(Task 1 테스트).
- 네트워크 끊김 중 편집 → 실패한 구간 재시도 버튼, 다른 구간 결과 유지(Task 2).
- 로그인 안 됨/카카오 한도 초과 → 카카오 구간 자동 STELVIO 대체(Task 2 테스트).

---

### Task 1: 계산 코어 + 자체 점검

**Files:**
- Create: `assets/js/courseBuilderCore.js`
- Create: `scripts/diag/course-builder-check.cjs`

**Interfaces:**
- Produces (`window.stelvioCourseCore` / `module.exports`):
  - `haversineM(a:{lat,lng}, b:{lat,lng}) -> number`
  - `segKey(a, b, mode:string, opts:object|null) -> string` — 좌표 6자리 + mode, `mode==='stelvio'`일 때만 opts JSON 포함
  - `joinSegs(segs:Array<{latlngs:[lat,lng][], km:number}|null>) -> {latlngs, km}` — 연결점 중복 제거
  - `loopWaypoints(start, km:number, bearingDeg:number, scale:number) -> [{lat,lng} x3]` — 반지름 r = km/(2π·1.25)·scale, 원 중심 = start 에서 bearing 방향 r, 원 위 3점(start 반대편 기준 ±120°)
  - `nextScale(scale, targetKm, gotKm) -> number` — scale·(target/got), 0.3~3 로 자름
  - `detourPoint(a, b, offsetKm:number) -> {lat,lng}` — a·b 중점에서 수직 방향 offset
  - `elevStats(heights:number[]) -> {gain:number, loss:number, min, max}` — 3m 미만 흔들림 무시(누적 히스테리시스)
  - `buildCourseGpx(name:string, latlngs:[lat,lng][], eles:number[]|null, wpts:[{lat,lng,name}]) -> string` — `<trk>`+`<ele>`, `<wpt>`, creator="STELVIO", `<type>cycling</type>`, XML 이스케이프
  - `simplify(latlngs, maxPts:number) -> latlngs` — 균등 샘플 + 끝점 보존

- [ ] **Step 1: 실패하는 점검 작성** `scripts/diag/course-builder-check.cjs` (assert, 네트워크 없음):
  - `haversineM({lat:37.5,lng:127},{lat:37.5,lng:127})===0`, 서울시청→강남역 약 8.9±0.5km
  - `segKey(a,b,'kakao',{use_roads:.1}) === segKey(a,b,'kakao',{use_roads:.9})`, stelvio 는 달라야 함
  - `joinSegs([{latlngs:[[0,0],[0,1]],km:1},{latlngs:[[0,1],[0,2]],km:1}])` → latlngs 길이 3, km 2; null 구간 포함 시 건너뜀
  - `loopWaypoints(s,30,0,1)` 세 점 모두 s 로부터 0.5~12km, 서로 다름
  - `nextScale(1,30,40)≈0.75`, `nextScale(1,30,1)===3`
  - `elevStats([10,11,10,11,30,20])` → gain 20(흔들림 무시), loss 10
  - `buildCourseGpx('A&B',[[37,127],[37.1,127.1]],[10,20],[])` 에 `A&amp;B`, `<ele>20</ele>`, `<trkpt` 2개
  - `simplify(1000점,100).length<=100`, 첫·끝점 동일
- [ ] **Step 2:** `node scripts/diag/course-builder-check.cjs` → FAIL(모듈 없음)
- [ ] **Step 3:** 구현(IIFE: `var api={...}; if (typeof module!=='undefined') module.exports=api; else window.stelvioCourseCore=api;`)
- [ ] **Step 4:** 점검 → `OK`
- [ ] **Step 5:** 커밋

### Task 2: 구간 탐색기(카카오/STELVIO/직선) + 기존 함수 노출

**Files:**
- Modify: `assets/js/outdoorRide.js` — 파일 끝 IIFE 안에 `window.stelvioRouteApi = { fetchKakaoRoute, searchPlaces, useCourseGpxText, toast, favRpc, sendGpxUrlToGarmin: crsSendToGarmin, reloadCourses: function(){ crs.pub=null; crs.mine=null; } }`
- Modify: `assets/js/courseBuilderCore.js` — 탐색 함수 추가(fetch 주입으로 테스트)
- Modify: `scripts/diag/course-builder-check.cjs`

**Interfaces:**
- Consumes: Task 1 `segKey`, `haversineM`
- Produces: `routeSeg(a, b, mode, opts, deps:{fetch, kakao:(from,to,'bike'|'short')=>Promise<{latlngs:[lat,lng][], km}>}) -> Promise<{latlngs, km, mode, fallback:boolean, failed:boolean}>`
  - `'line'` → [a,b], km=haversine
  - `'kakao'|'kakaoShort'` → deps.kakao(a,b,'bike'|'short'); 실패하면 stelvio 로 다시 + fallback:true
  - `'stelvio'` → POST `https://valhalla1.openstreetmap.de/route` body `{locations:[a,b], costing:'bicycle', costing_options:{bicycle: opts}, units:'kilometers', directions_type:'none'}`; shape 는 polyline6(decode 는 core 에 `decodePolyline6` 추가); 실패 → 직선 + failed:true
  - `makeLimiter(n) -> (fn)=>Promise` 동시 실행 제한

- [ ] **Step 1: 실패하는 점검 추가:** 가짜 fetch·kakao 로
  - kakao 성공 → mode 'kakao', fallback false
  - kakao reject → valhalla 가짜 응답 사용, fallback true
  - valhalla HTTP 400 → failed true, latlngs 길이 2
  - `makeLimiter(3)` 로 10개 실행 시 동시 실행 최대 3
- [ ] **Step 2:** FAIL 확인
- [ ] **Step 3:** 구현 + outdoorRide 노출(이름은 기존 함수 그대로)
- [ ] **Step 4:** 점검 OK, `node --check assets/js/outdoorRide.js`
- [ ] **Step 5:** 커밋

### Task 3: 편집기 화면(지도·점 추가·구간 방식·옵션·통계)

**Files:**
- Create: `assets/js/courseBuilder.js`
- Modify: `index.html` — ☰ 메뉴 "코스맵 선택" 바로 아래 항목 `onclick="openCourseBuilder(event)"` 라벨 "코스맵 그리기"(연필+경로 SVG), 스크립트 2개 추가(outdoorRide.js 다음), `?v=20261207cb`
- Modify: `assets/css/style.css` — `.cb-*` 스타일 끝에 추가

**Interfaces:**
- Consumes: `window.stelvioCourseCore`, `window.stelvioRouteApi`, `L`
- Produces: `window.openCourseBuilder(e)`, `window.closeCourseBuilder()`; 내부 상태 `cb = {pts:[{lat,lng,name?}], modes:[segMode per seg], segs:[result|null], opts, undo:[], redo:[]}`; `cbRoute(indices)` 가 바뀐 구간만 다시 탐색, `cbRender()` 가 선·마커·목록·통계 갱신

- [ ] **Step 1:** 전체 화면 `#courseBuilder`(z 위로, body 에 붙임): 위 바(닫기·제목·실행 취소·다시 실행), 지도(같은 타일 URL — outdoorRide 의 tileLayer 설정을 그대로 복사), 아래 시트(접기/펼치기): 점 목록 + 각 구간 사이 방식 칩(카카오 추천/카카오 최단/STELVIO/직선) + [+]경유 삽입, 장소 검색(stelvioRouteApi.searchPlaces), STELVIO 옵션, 통계(거리·예상 시간(평속 입력 기본 22km/h)·상승 고도).
- [ ] **Step 2:** 지도 탭 = 끝에 점 추가(첫 탭 출발, 둘째 도착, 이후 기존 도착이 경유가 되고 새 도착), 50개 한도. 구간 실패/대체는 선 색(대체=주황 점선, 실패=빨강 점선)과 목록 배지로 표시.
- [ ] **Step 3:** Playwright 미리보기(로컬 서버, 실제 지도·Valhalla): 서울 3점 찍기 → 선 3구간, 방식 칩 바꾸면 그 구간만 다시 그려짐, 통계 숫자 표시. 스크린샷 확인 후 삭제.
- [ ] **Step 4:** 커밋 + 푸시

### Task 4: 부분 편집 — 선 끌기 삽입, 마커 이동·삭제, 실행 취소, 뒤집기·왕복·닫기

**Files:** Modify `assets/js/courseBuilder.js`

- [ ] **Step 1:** 경로선 pointerdown → 임시 원 마커가 따라감(rAF 로 위치만), pointerup → 선의 구간 인덱스 i 뒤에 점 삽입, 구간 i 를 2개로 다시 탐색(새 구간 방식 = 원래 구간 방식 상속).
- [ ] **Step 2:** 마커 draggable, dragend 에만 양옆 구간 재탐색. 마커 탭 → 작은 메뉴[삭제][여기까지 직선]. 삭제 시 양옆을 한 구간으로 합침.
- [ ] **Step 3:** 모든 변경 전 스냅샷(pts·modes 깊은 복사, 최대 50개)으로 실행 취소/다시 실행. 뒤집기(pts·modes 역순, segs 무효), 왕복(역순 점 이어 붙이기, 50 한도 검사), 출발점으로 닫기(출발점을 도착으로 추가).
- [ ] **Step 4:** 미리보기로 선 끌기·마커 이동·실행 취소 확인, 커밋

### Task 5: 목표 거리 — 루프 후보 3개 / A→B 우회

**Files:** Modify `assets/js/courseBuilder.js`

- [ ] **Step 1:** 시트에 목표 거리 입력(km) + [루프 만들기](점이 출발 1개일 때) / [거리 맞추기](출발·도착만 있을 때).
- [ ] **Step 2:** 루프: bearing 0°,120°,240° 각각 `loopWaypoints`→ start,w1,w2,w3,start 를 STELVIO(현재 옵션)로 탐색 → `nextScale` 로 최대 4회 보정, ±5% 들면 멈춤. 3개 후보를 다른 색으로 보여 주고 탭으로 선택 → 점·구간에 반영.
- [ ] **Step 3:** A→B: 최단(현재 방식)보다 목표가 짧으면 안내 토스트 "목표 거리가 최단 경로(N km)보다 짧아요". 길면 `detourPoint` offset 이분 탐색(최대 6회)으로 경유 1개 삽입.
- [ ] **Step 4:** 미리보기 30km 루프 → 후보 3개, 각 28.5~31.5km 표시 확인, 커밋

### Task 6: 고도 그래프 + 저장·공유·즐겨찾기·가민·안내 시작

**Files:**
- Modify: `assets/js/courseBuilder.js`
- Modify: `assets/js/outdoorRide.js` — `loadCourseMine` 에서 `ride_id` 가 빈 share(그린 코스)를 `crs.mine` 에 `{gpxUrl:s.gpx_url, title:s.title, ...}` 로 추가(중복 gpx_url 제외)

- [ ] **Step 1:** 경로 바뀐 뒤 1초 디바운스로 `simplify(latlngs,500)` → POST `/height` `{shape:[{lat,lon}], range:true}` → `elevStats` + SVG 고도 그래프(그래프 터치 위치 ↔ 지도 점 표시).
- [ ] **Step 2:** [GPX 저장·공유]: `buildCourseGpx` → 공유 시트(File) → 안 되면 다운로드. 파일명 `STELVIO_course_YYYYMMDD_HHmm.gpx`.
- [ ] **Step 3:** [내 코스로 저장]: 제목(필수, 40자)·공개 여부 → Storage `open_riding_gpx/drawn_<uid>/<ts>.gpx` 업로드(contentType application/gpx+xml) → getDownloadURL → `favRpc('fn_route_course_save', {p:{gpx_url,title,is_public,ride_id:''}})` → reloadCourses. 로그인 안 됨이면 안내.
- [ ] **Step 4:** [가민으로 보내기]: 저장 안 됐으면 먼저 저장(Step 3) → `sendGpxUrlToGarmin({url, title})`.
- [ ] **Step 5:** [이 코스로 안내]: `useCourseGpxText(gpx, title)` 후 편집기 닫기.
- [ ] **Step 6:** 미리보기 + 실제 로그인 계정으로 저장 → 코스맵 선택 > 내 즐겨찾기에 보이는지 확인(가능하면), 커밋·푸시, `graphify update .`
