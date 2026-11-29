/**
 * 图谱布局自测：把 client.js 里的 placeNodes 原样搬过来，验证
 * 1) 12 条也能摆开、不重叠；2) 全都在画布内；3) 权重大的离中心更近。
 * 改 client.js 里的布局时，这份也要同步改（没有共享模块，客户端是单文件）。
 */
import assert from 'node:assert/strict';

const nodeCard = w => {
  const weight = Number.isFinite(w) ? w : 0.5;
  return {
    w: Math.round(88 + 58 * weight),
    h: Math.round(34 + 24 * weight)
  };
};

function placeNodes(items, W, H, centerBox) {
  const cx = W / 2;
  const cy = H / 2;
  const n = items.length;
  if (n === 0) return items;

  const counts = n <= 4 ? [n] : n <= 8 ? [4, n - 4] : [4, 4, n - 8];
  const bands = [[], [], []];
  let at = 0;
  counts.forEach((count, band) => {
    for (let i = 0; i < count && at < n; i += 1, at += 1) bands[band].push(items[at]);
  });

  const maxW = Math.max(...items.map(it => it.w));
  const maxH = Math.max(...items.map(it => it.h));
  const rx = Math.max(60, W / 2 - maxW / 2 - 8);
  const ry = Math.max(50, H / 2 - maxH / 2 - 6);
  const t = [0.6, 0.85, 1.0];

  bands.forEach((band, bi) => {
    const count = band.length;
    if (count === 0) return;
    const phase = -Math.PI / 2 + bi * 0.42;
    band.forEach((it, i) => {
      const angle = phase + (i * 2 * Math.PI) / count;
      it.x = cx + t[bi] * rx * Math.cos(angle);
      it.y = cy + t[bi] * ry * Math.sin(angle);
    });
  });

  const clamp = () => {
    for (const it of items) {
      it.x = Math.min(W - it.w / 2 - 4, Math.max(it.w / 2 + 4, it.x));
      it.y = Math.min(H - it.h / 2 - 4, Math.max(it.h / 2 + 4, it.y));
    }
  };

  const pushOut = (a, b) => {
    const overlapX = (a.w + b.w) / 2 + 8 - Math.abs(b.x - a.x);
    const overlapY = (a.h + b.h) / 2 + 8 - Math.abs(b.y - a.y);
    if (overlapX <= 0 || overlapY <= 0) return;
    if (overlapX < overlapY) {
      const dir = b.x >= a.x ? 1 : -1;
      const push = (overlapX / 2) * dir;
      a.x -= push; b.x += push;
    } else {
      const dir = b.y >= a.y ? 1 : -1;
      const push = (overlapY / 2) * dir;
      a.y -= push; b.y += push;
    }
  };

  for (let step = 0; step < 140; step += 1) {
    for (let i = 0; i < items.length; i += 1) {
      for (let j = i + 1; j < items.length; j += 1) pushOut(items[i], items[j]);
    }
    if (centerBox) {
      for (const it of items) {
        const dx = it.x - cx;
        const dy = it.y - cy;
        const needX = (it.w + centerBox.w) / 2 + 12;
        const needY = (it.h + centerBox.h) / 2 + 12;
        if (Math.abs(dx) < needX && Math.abs(dy) < needY) {
          if (needX - Math.abs(dx) < needY - Math.abs(dy)) it.x = cx + Math.sign(dx || 1) * needX;
          else it.y = cy + Math.sign(dy || 1) * needY;
        }
      }
    }
    clamp();
  }
  return items;
}

const weights = [1, 0.93, 0.88, 0.82, 0.77, 0.71, 0.66, 0.6, 0.55, 0.5, 0.45, 0.4];
const build = n => weights.slice(0, n).map((w, i) => ({ node: { id: 'n' + i, w }, ...nodeCard(w), x: 0, y: 0 }));

const W = 640;
const H = 420;
const centerBox = { w: 166, h: 62 };

let passed = 0;
const ok = (name, fn) => { fn(); passed += 1; console.log('  ok', name); };

const overlap = (a, b) => {
  const dx = Math.abs(a.x - b.x);
  const dy = Math.abs(a.y - b.y);
  return dx < (a.w + b.w) / 2 - 0.5 && dy < (a.h + b.h) / 2 - 0.5;
};

ok('12 条摆开且互不重叠', () => {
  const items = placeNodes(build(12), W, H, centerBox);
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      assert.equal(overlap(items[i], items[j]), false, `节点 ${i} 和 ${j} 重叠`);
    }
  }
});

ok('全部落在画布内', () => {
  const items = placeNodes(build(12), W, H, centerBox);
  for (const it of items) {
    assert.ok(it.x - it.w / 2 >= -0.5, '越过左边界');
    assert.ok(it.x + it.w / 2 <= W + 0.5, '越过右边界');
    assert.ok(it.y - it.h / 2 >= -0.5, '越过上边界');
    assert.ok(it.y + it.h / 2 <= H + 0.5, '越过下边界');
  }
});

ok('不压中心卡', () => {
  const items = placeNodes(build(12), W, H, centerBox);
  const cx = W / 2;
  const cy = H / 2;
  for (const it of items) {
    const dx = Math.abs(it.x - cx);
    const dy = Math.abs(it.y - cy);
    const hit = dx < (it.w + centerBox.w) / 2 - 0.5 && dy < (it.h + centerBox.h) / 2 - 0.5;
    assert.equal(hit, false, '压到中心卡上');
  }
});

ok('权重大的离中心更近', () => {
  const items = placeNodes(build(12), W, H, centerBox);
  const cx = W / 2;
  const cy = H / 2;
  const dist = items.map(it => Math.hypot(it.x - cx, it.y - cy));
  assert.ok(dist[0] < dist[11], '最相关的应该比最弱的更靠里');
});

ok('窄容器也不炸', () => {
  const items = placeNodes(build(12), 360, 420, { w: 150, h: 62 });
  for (const it of items) {
    assert.ok(Number.isFinite(it.x) && Number.isFinite(it.y), '坐标坏了');
    assert.ok(it.x - it.w / 2 >= -0.5 && it.x + it.w / 2 <= 360.5, '越界');
  }
});

console.log(passed + ' 项通过');
