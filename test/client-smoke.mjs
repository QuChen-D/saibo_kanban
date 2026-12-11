/**
 * 客户端冒烟测试：不真渲染，只用极简 React 把每个注册出去的组件函数跑一遍，
 * 目的是抓住「面板一片空白」这类崩溃（变量在声明前被引用、初始化就抛错）。
 * 运行：node test/client-smoke.mjs
 */
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');

let captured = null;
let updates = 0;

const React = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  useState: initial => [typeof initial === 'function' ? initial() : initial, () => { updates += 1; }],
  useRef: value => ({ current: value }),
  useEffect: fn => { effects.push(fn); },
  useMemo: fn => fn(),
  useCallback: fn => fn
};
const effects = [];

const sandbox = {
  console,
  setTimeout: () => 0,
  clearTimeout: () => {},
  setInterval: () => 0,
  clearInterval: () => {},
  btoa: () => '',
  addEventListener: () => {},
  removeEventListener: () => {},
  fetch: () => Promise.resolve({ json: () => Promise.resolve({ ok: true, result: { items: [], docs: [], total: 0 } }) })
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
sandbox.window.__ModuleLoader__ = { load: module => { captured = module; } };

vm.runInNewContext(source, sandbox, { filename: 'client.js' });
assert.ok(captured, '客户端没有调用 __ModuleLoader__.load');

const factory = captured.factory;
const module = factory(name => {
  if (name === 'react') return React;
  if (name === 'react/jsx-runtime') return { jsx: React.createElement, jsxs: React.createElement };
  throw new Error('意外的依赖：' + name);
});

const registry = new Map();
const ctx = {
  slots: {
    inject: (name, callback) => { callback(); },
    register: (options, component) => {
      const key = options.id || options.key || name;
      registry.set(key, { component, options });
      return () => {};
    }
  },
  effect: fn => { const dispose = fn(); if (typeof dispose === 'function') return dispose; return () => {}; },
  get: () => null,
  on: () => () => {}
};

let passed = 0;
const ok = (name, fn) => {
  fn();
  passed += 1;
  console.log('  ok', name);
};

ok('apply 不抛错', () => { module.apply(ctx); });

ok('只有工作区尾巴一个注册面（顶栏入口已撤）', () => {
  assert.ok(registry.has('saibo-workspace-tail'), '缺少工作区 turnTail');
  assert.ok(!registry.has('saibo-kanban'), 'conversation.view 不该再注册');
});

const props = {
  sessionId: 'session-test',
  seq: 7,
  messageId: 'm-1',
  turn: { id: 't-1' },
  openFile: () => {}
};

for (const [key, entry] of registry) {
  ok('渲染 ' + key + ' 不抛错', () => {
    effects.length = 0;
    const out = entry.component(props);
    // 组件的 effect 也跑一遍：很多崩溃发生在 useEffect 里的初始化
    for (const effect of effects) {
      const dispose = effect();
      assert.ok(dispose === undefined || typeof dispose === 'function', 'effect 的返回值只能是 undefined 或清理函数');
    }
    assert.ok(out === null || typeof out === 'object', '返回值要是元素或 null');
  });
}

// 0.8.28 的教训：界面画得挺好但没人去取数——静态查一遍比真跑界面便宜。
ok('看板真的按车间取数据', () => {
  assert.match(source, /api\('board'/, '看板没有请求 board：界面会永远空着');
  assert.match(source, /sessionId/, '看板没带 sessionId：没法分本道和沾边道');
});

ok('监工台的端点全撤了', () => {
  assert.doesNotMatch(source, /api\('workspace\.material'\)/, '查原文接口还挂着');
  assert.doesNotMatch(source, /api\('matters\./, '事目摘挂接口还挂着');
});

console.log(passed + ' 项通过 · 注册 ' + registry.size + ' 个组件');
