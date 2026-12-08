// 그룹훈련 시작 카운트다운 오버레이 점검: node scripts/diag/indiv-countdown-check.cjs
// bluetoothIndividual.js 의 실제 함수를 잘라 와서 가짜 오버레이·가짜 타이머로 돌린다.
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, '../../assets/js/bluetoothIndividual.js'), 'utf8');
function grab(name) {
  const i = src.indexOf('function ' + name + '(');
  assert(i >= 0, 'missing ' + name);
  let d = 0, j = src.indexOf('{', i);
  for (; j < src.length; j++) { if (src[j] === '{') d++; else if (src[j] === '}' && --d === 0) break; }
  return src.slice(i, j + 1);
}
const fns = ['indivHandleSegmentCountdown', 'indivShowSegmentCountdown', 'indivStopSegmentCountdown',
  '__indivEndStartCountdown', '__indivArmStartCdWatchdog'].map(grab).join('\n');

function makeEnv() {
  let now = 0, timers = [], seq = 0, refetches = 0;
  const cls = new Set(['hidden']);
  const overlay = { classList: { add: c => cls.add(c), remove: c => cls.delete(c), contains: c => cls.has(c) }, style: {} };
  const numEl = { textContent: '', style: {} };
  const ctx = {
    console: { warn() {}, log() {} },
    Date: { now: () => now },
    setTimeout: (f, ms) => { const id = ++seq; timers.push({ id, at: now + ms, f }); return id; },
    clearTimeout: id => { timers = timers.filter(t => t.id !== id); },
    playBeep: () => Promise.resolve(),
    checkIsLastSegment: () => false,
    __indivHiddenClass: 'hidden',
    __indivEl: id => (id === 'countdownOverlay' ? overlay : id === 'countdownNumber' ? numEl : null),
    window: { __btIndivWatchers: [{ path: 'sessions/1/status', refetch: () => { refetches++; } }] },
  };
  vm.createContext(ctx);
  vm.runInContext(`let indivSegmentCountdownActive=false, indivSegmentCountdownTimer=null, lastCountdownValue=null,
    startCountdownActive=false, goDisplayTime=null, startCdWatchdog=null, startCdStaleValue=null;\n${fns}
    this.handle = indivHandleSegmentCountdown;`, ctx);
  const advance = ms => {
    const end = now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const t = timers[0];
      if (!t || t.at > end) break;
      timers.shift(); now = t.at; t.f();
    }
    now = end;
  };
  // 상태 수신: 1초 로컬 타이머(updateLapTime)가 마지막 상태를 다시 넣는 것도 흉내 낸다
  const send = st => ctx.handle(st.countdownRemainingSec ?? null, st);
  return { send, advance, visible: () => !cls.has('hidden'), text: () => numEl.textContent, refetches: () => refetches };
}
const cd = n => ({ state: 'countdown', countdownRemainingSec: n });
const running = { state: 'running', countdownRemainingSec: null, segmentIndex: 0 };

// 1) 정상: 5..1, 0(Go!), running → 1초 뒤 닫힘
{
  const e = makeEnv();
  for (const n of [5, 4, 3, 2, 1]) { e.send(cd(n)); assert.strictEqual(e.text(), String(n)); e.advance(1000); }
  e.send(cd(0)); assert.strictEqual(e.text(), 'Go!');
  e.advance(500); e.send(running); assert(e.visible(), 'Go! stays 1s');
  e.advance(600); assert(!e.visible(), 'closed after Go!');
  e.advance(5000); e.send(running); assert(!e.visible());
  assert.strictEqual(e.refetches(), 0, 'no REST reads in normal flow');
}
// 2) 0 업데이트를 놓침: 1 → running (예전 버그: "1"에서 영원히 멈춤)
{
  const e = makeEnv();
  for (const n of [5, 4, 3, 2, 1]) { e.send(cd(n)); e.advance(1000); }
  e.advance(1000); e.send(running);
  assert.strictEqual(e.text(), 'Go!', 'late Go! shown');
  e.advance(1100); assert(!e.visible(), 'closed after late Go!');
  for (let i = 0; i < 5; i++) { e.advance(1000); e.send(running); }
  assert(!e.visible(), 'stays closed while running');
}
// 3) 상태 수신이 "1"에서 멈춤(로컬 타이머가 같은 상태를 계속 넣음) → REST 재조회 후 닫힘, 다시 안 뜸, 늦은 running 에 Go!
{
  const e = makeEnv();
  for (const n of [5, 4, 3, 2, 1]) { e.send(cd(n)); e.advance(1000); }
  for (let i = 0; i < 6; i++) { e.send(cd(1)); e.advance(1000); }
  assert.strictEqual(e.refetches(), 1, 'REST re-read once');
  assert(!e.visible(), 'watchdog closed the frozen 1');
  e.send(cd(1)); e.advance(1000); assert(!e.visible(), 'stale 1 not re-shown');
  e.send(running); assert.strictEqual(e.text(), 'Go!');
  e.advance(1100); assert(!e.visible());
}
// 4) 카운트다운 중 취소(idle) / 일시정지 → 바로 닫힘
{
  const e = makeEnv();
  e.send(cd(3)); e.send({ state: 'idle' }); assert(!e.visible(), 'idle closes');
  e.send(cd(2)); e.send({ state: 'paused', countdownRemainingSec: null }); assert(!e.visible(), 'paused closes');
}
// 5) 훈련 중 세그먼트 5초 카운트다운은 그대로 동작
{
  const e = makeEnv();
  e.send(cd(1)); e.advance(1000); e.send(cd(0)); e.advance(1100); assert(!e.visible());
  e.advance(30000);
  const seg = n => ctxSend(e, n);
  function ctxSend(env, n) { return env.send({ state: 'running', countdownRemainingSec: n }); }
  for (const n of [5, 4, 3, 2, 1]) { seg(n); assert.strictEqual(e.text(), String(n)); assert(e.visible()); e.advance(1000); }
  seg(0); e.advance(1100); assert(!e.visible(), 'segment countdown closes');
}
console.log('indiv countdown check: all 5 scenarios passed');
