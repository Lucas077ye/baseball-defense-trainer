// 默认外野站位预设（第 2 步）：基线与缩放、旧自定义保留、同球对照。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_FIELD, distance, vec2 } from '../src/domain/geometry';
import { protectionPoint } from '../src/simulation/tactics';
import { defaultFielders, makeSetup, prepareScenario, startScenario } from '../src/state/setup';
import { advanceSession, resumeSession } from '../src/state/scenario';
import { decodeSessionJson, encodeSession, encodeSessionJson } from '../src/state/sessionCodec';

const FIELD = makeSetup().config.field;

function coords(fielders: ReturnType<typeof defaultFielders>, position: string) {
  const found = fielders.find((fielder) => fielder.position === position)!;
  return { x: found.x, y: found.y };
}

function catchTime(setupFielders: ReturnType<typeof makeSetup>['fielders']): number {
  const base = makeSetup({
    mode: 'hit',
    hit: { ...makeSetup().hit, speed: 30, launchAngle: (20 * Math.PI) / 180, horizontalAngle: (-25 * Math.PI) / 180 },
  });
  let session = startScenario({ ...base, fielders: setupFielders }, { id: 'of-compare' });
  for (let guard = 0; guard < 600; guard += 1) {
    session = advanceSession(session, session.state.time + 0.02);
    if (session.state.pendingCatch) return session.state.time;
    if (session.status === 'paused') session = resumeSession(session);
  }
  throw new Error('未出现接球机会');
}

test('M5-O1 默认外野基线：LF(-32,64) / CF(0,75) / RF(32,64) 且左右对称', () => {
  const fielders = defaultFielders(FIELD);
  assert.ok(Math.abs(coords(fielders, 'LF').x + 32) < 1e-9);
  assert.ok(Math.abs(coords(fielders, 'LF').y - 64) < 1e-9);
  assert.ok(Math.abs(coords(fielders, 'CF').x) < 1e-9);
  assert.ok(Math.abs(coords(fielders, 'CF').y - 75) < 1e-9);
  assert.ok(Math.abs(coords(fielders, 'RF').x - 32) < 1e-9);
  assert.ok(Math.abs(coords(fielders, 'RF').y - 64) < 1e-9);
  const lf = coords(fielders, 'LF');
  const rf = coords(fielders, 'RF');
  assert.ok(Math.abs(distance(lf, rf) - 64) < 1e-9, '左右对称');
  assert.ok(Math.abs(Math.atan2(-lf.x, lf.y) - Math.atan(0.5)) < 1e-9, '左翼角度 +atan(0.5)');
  assert.ok(Math.abs(Math.atan2(-rf.x, rf.y) + Math.atan(0.5)) < 1e-9, '右翼角度 -atan(0.5)');
  assert.ok(Math.abs(Math.hypot(lf.x, lf.y) - Math.hypot(32, 64)) < 1e-9);
});

test('M5-O2 合法极端场地：外野深度夹在内/外野之间，界内外野', () => {
  for (const [outfieldRadius, infieldRadius] of [[82, 50], [130, 60], [111, 109]] as const) {
    const field = { ...DEFAULT_FIELD, outfieldRadius, infieldRadius };
    const fielders = defaultFielders(field);
    const gap = outfieldRadius - infieldRadius;
    const minDepth = infieldRadius + 0.25 * gap;
    const maxDepth = outfieldRadius - 0.1 * gap;
    for (const position of ['LF', 'CF', 'RF']) {
      const { x, y } = coords(fielders, position);
      const depth = Math.hypot(x, y);
      assert.ok(depth >= minDepth - 1e-9 && depth <= maxDepth + 1e-9, `${position} 深度 ${depth}`);
      assert.ok(depth > infieldRadius && depth < outfieldRadius, `${position} 应在外野且界内`);
      const angle = Math.atan2(x, y);
      if (position !== 'CF') {
        assert.ok(Math.abs(Math.abs(angle) - Math.atan(0.5)) < 1e-9, `${position} 角度固定`);
      }
    }
  }
});

test('M5-O3 新建使用新预设；旧自定义站位在开始与读档后保持', () => {
  const fresh = makeSetup();
  assert.deepEqual(coords(fresh.fielders, 'LF'), { x: -32, y: 64 });
  const custom = fresh.fielders.map((fielder) =>
    fielder.position === 'LF' ? { ...fielder, x: 10, y: 80 } : fielder,
  );
  const setup = { ...fresh, fielders: custom };
  const started = startScenario(setup, { id: 'custom-start' });
  const lf = started.state.fielders.find((fielder) => fielder.position === 'LF')!;
  assert.deepEqual(lf.startPosition, { x: 10, y: 80 });
  const draft = prepareScenario(setup, { id: 'custom-draft', name: '自定义' });
  const restored = decodeSessionJson(encodeSessionJson(encodeSession(draft)));
  assert.deepEqual(restored.setup?.fielders.find((fielder) => fielder.position === 'LF'), { position: 'LF', x: 10, y: 80 });
});

test('M5-O4 同球对照：108 km/h 20° 向左 25°，新站位接球显著提前', () => {
  const oldFielders = makeSetup().fielders.map((fielder) => {
    if (fielder.position === 'LF') return { ...fielder, x: -72.864, y: 72.864 };
    if (fielder.position === 'CF') return { ...fielder, x: 0, y: 93.104 };
    if (fielder.position === 'RF') return { ...fielder, x: 72.864, y: 72.864 };
    return fielder;
  });
  const oldTime = catchTime(oldFielders);
  const newTime = catchTime(makeSetup().fielders);
  assert.ok(newTime < oldTime - 1, `新站位 ${newTime.toFixed(3)} s 应显著早于旧站位 ${oldTime.toFixed(3)} s`);
  assert.ok(oldTime > 5, `旧站位对照仍明显更晚，实际 ${oldTime.toFixed(3)} s`);
});


test('M5-O5 保护点：处理点超出外野半径 10m 返回 null', () => {
  const field = { baseDistance: 27.4, infieldRadius: 60, outfieldRadius: 120 };
  assert.equal(protectionPoint(vec2(0, 131), field), null);
  assert.ok(protectionPoint(vec2(0, 80), field));
});
