/**
 * 会账本：段界台账，append-only。
 *
 * 会 = 同题连续轮。边界判词（用户消息的 TOPIC/CLOSED）驱动段界：
 *   TOPIC 变 → 闭旧会开新会，本轮贴归新会
 *   TOPIC 不变 + CLOSED=yes → 本会散（肯定收口），本轮贴归本会
 *   TOPIC 不变 + CLOSED=no  → 本会续，贴累进
 * 事件三型：open / tip / close。当前会 = 最后一个没 close 的 open。
 * 永不闭会的会就永远开着——真实状态，不设兜底。
 */
import fs from 'node:fs';
import path from 'node:path';

const LF = String.fromCharCode(10);

function meetingsFile(dataDir) {
  return path.join(dataDir, 'meetings.jsonl');
}

function newMeetingId() {
  return 'm-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

export function appendMeetingEvent(dataDir, ev) {
  const rec = { v: 1, time: new Date().toISOString(), ...ev };
  fs.mkdirSync(dataDir, { recursive: true });
  fs.appendFileSync(meetingsFile(dataDir), JSON.stringify(rec) + LF, 'utf8');
  return rec;
}

export function readMeetingEvents(dataDir) {
  let raw = '';
  try { raw = fs.readFileSync(meetingsFile(dataDir), 'utf8'); } catch { return []; }
  const out = [];
  for (const line of raw.split(LF)) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      if (rec && rec.type) out.push(rec);
    } catch { /* 坏行跳过 */ }
  }
  return out;
}

/** 重放台账，把这个车间的会全折出来：开着的在最后，散了的带 close。 */
export function meetingsOfWorkspace(dataDir, workspaceId) {
  const byId = new Map();
  for (const ev of readMeetingEvents(dataDir)) {
    if (ev.workspaceId !== workspaceId) continue;
    if (ev.type === 'open') {
      byId.set(ev.id, {
        id: ev.id, workspaceId, topic: ev.topic || '',
        seqLo: ev.seq ?? null, seqHi: ev.seq ?? null,
        tipIds: [], state: 'open', closedAt: null, closeReason: ''
      });
    } else if (ev.type === 'tip' && byId.has(ev.meetingId)) {
      const m = byId.get(ev.meetingId);
      if (!m.tipIds.includes(ev.tipId)) m.tipIds.push(ev.tipId);
      if (ev.seq != null) m.seqHi = ev.seq;
    } else if (ev.type === 'close' && byId.has(ev.meetingId)) {
      const m = byId.get(ev.meetingId);
      m.state = 'closed';
      m.closedAt = ev.time;
      m.closeReason = ev.reason || '';
      if (ev.seq != null) m.seqHi = ev.seq;
    }
  }
  return [...byId.values()];
}

/** 当前开着的会；没有返回 null。 */
export function openMeeting(dataDir, workspaceId) {
  const all = meetingsOfWorkspace(dataDir, workspaceId);
  return all.length && all[all.length - 1].state === 'open' ? all[all.length - 1] : null;
}

function openOne(dataDir, workspaceId, topic, seq) {
  const id = newMeetingId();
  appendMeetingEvent(dataDir, {
    type: 'open', id, workspaceId,
    topic: String(topic || '').trim() || '（未名会）',
    seq: seq ?? null
  });
  return { id, workspaceId, topic: String(topic || '').trim() || '（未名会）', seqLo: seq ?? null, tipIds: [], state: 'open' };
}

function addTips(dataDir, meeting, tipIds, seq) {
  for (const tipId of tipIds) {
    appendMeetingEvent(dataDir, {
      type: 'tip', meetingId: meeting.id, workspaceId: meeting.workspaceId,
      tipId, seq: seq ?? null
    });
    meeting.tipIds.push(tipId);
  }
  if (seq != null) meeting.seqHi = seq;
}

function closeOne(dataDir, meeting, seq, reason) {
  appendMeetingEvent(dataDir, {
    type: 'close', meetingId: meeting.id, workspaceId: meeting.workspaceId,
    seq: seq ?? null, reason
  });
  meeting.state = 'closed';
  meeting.closeReason = reason;
  meeting.seqHi = seq ?? meeting.seqHi;
}

/**
 * 一轮判词落账。boundary={topic, closed}（parseBoundary 的产出），tipIds 是
 * 这轮落账的贴士 id。返回 {closed: [散了的会], current}——散的会就是成卡的料。
 */
export function recordTurnBoundary(dataDir, { workspaceId, seq, boundary, tipIds, fallbackTopic }) {
  boundary = boundary || {};
  tipIds = Array.isArray(tipIds) ? tipIds : [];
  const closed = [];
  let current = openMeeting(dataDir, workspaceId);

  if (boundary.topic) {
    // 换话题 = 旧会散（不用等肯定）；本轮开新会，贴归新会
    if (current) {
      closeOne(dataDir, current, seq, 'switch');
      closed.push(current);
    }
    current = openOne(dataDir, workspaceId, boundary.topic, seq);
    addTips(dataDir, current, tipIds, seq);
  } else {
    if (!current) current = openOne(dataDir, workspaceId, fallbackTopic || '（未名会）', seq);
    addTips(dataDir, current, tipIds, seq);
    if (boundary.closed === true) {
      closeOne(dataDir, current, seq, 'affirmed');
      closed.push(current);
      current = null;
    }
  }
  return { closed, current };
}
