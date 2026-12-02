/**
 * 指纹回归：deriveMessages 的第一条被 checkpoint 顶掉时，指纹仍要取会话文件里的第一句原话。
 * 这就是「换了会话 id 就多出一个工作区」那个 bug 的根。
 * 运行：node test/fingerprint.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { workspaceFingerprint } from '../index.js';
import { fingerprintOfText, fingerprintHintOfText } from '../lib/fingerprint.js';

const LF = String.fromCharCode(10);
let passed = 0;
const failures = [];
async function ok(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  ok ' + name);
  } catch (error) {
    failures.push({ name, error });
    console.log('  FAIL ' + name + ' —— ' + error.message);
  }
}

const ORIGINAL = '我们ｄｓｈ装机对话里，说了要写一个看板插件的问题。我准备让你实现这第一个插件。';

function makeHome(sessionId, records) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-fp-'));
  const dir = path.join(home, 'sessions', '--group--', sessionId);
  fs.mkdirSync(dir, { recursive: true });
  const body = records.map(rec => JSON.stringify(rec)).join(LF) + LF;
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(body, 'utf8')));
  const store = { dataDir: path.join(home, 'saibo_kanban') };
  fs.mkdirSync(store.dataDir, { recursive: true });
  return { store, sessionId };
}

const userRecord = text => ({ type: 'user/message', seq: 1, data: { content: [{ type: 'text', text }] } });

await ok('指纹取会话文件里的第一句原话', () => {
  const { store, sessionId } = makeHome('session-a', [
    userRecord(ORIGINAL),
    userRecord('后来又说了一句别的话')
  ]);
  // deriveMessages 模拟「压缩之后的表面」：第一条是 checkpoint
  const ctx = {
    get(name) {
      if (name !== 'sessions') return null;
      return {
        get: () => ({
          id: sessionId,
          deriveMessages: () => ([
            { role: 'user', content: [{ type: 'text', text: 'This is an automatically generated checkpoint condensing an earlier span of the conversation.' }] },
            { role: 'user', content: [{ type: 'text', text: '后来又说了一句别的话' }] }
          ])
        })
      };
    }
  };
  const print = workspaceFingerprint(ctx, sessionId, store);
  assert.equal(print.hash, fingerprintOfText(ORIGINAL), '必须等于原文的指纹，实际：' + print.hash);
  assert.equal(print.hint, fingerprintHintOfText(ORIGINAL));
  assert.notEqual(print.hint, 'This is an automatic', '绝不能取到 checkpoint');
});

await ok('会话文件里有 checkpoint 也不影响：跳过它，取后面的原话', () => {
  const { store, sessionId } = makeHome('session-b', [
    userRecord('This is an automatically generated checkpoint condensing an earlier span of the conversation.'),
    userRecord(ORIGINAL)
  ]);
  const ctx = { get: () => null };
  const print = workspaceFingerprint(ctx, sessionId, store);
  assert.equal(print.hash, fingerprintOfText(ORIGINAL));
});

await ok('两个不同会话 id、同一段对话：指纹必须一致', () => {
  const a = makeHome('session-c', [userRecord(ORIGINAL), userRecord('第三句')]);
  const b = makeHome('session-d', [userRecord(ORIGINAL), userRecord('第四句')]);
  const ctx = { get: () => null };
  const pa = workspaceFingerprint(ctx, a.sessionId, a.store);
  const pb = workspaceFingerprint(ctx, b.sessionId, b.store);
  assert.equal(pa.hash, pb.hash, '换了会话 id 也要算成同一段对话');
  assert.ok(pa.hash.length > 8);
});

await ok('读不到会话文件时退回运行时消息，不崩', () => {
  const store = { dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'saibo-kanban-fp2-')) };
  const ctx = {
    get(name) {
      if (name !== 'sessions') return null;
      return { get: () => ({ id: 'x', deriveMessages: () => ([{ role: 'user', content: [{ type: 'text', text: '只有运行时这一条' }] }]) }) };
    }
  };
  const print = workspaceFingerprint(ctx, 'x', store);
  assert.ok(print.hash.length > 8);
  assert.equal(print.hint, '只有运行时这一条');
});

if (failures.length) {
  console.error(LF + failures.length + ' 项失败');
  process.exit(1);
}
console.log(LF + '全部通过：' + passed + ' 项');
