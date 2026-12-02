/**
 * 对话指纹：会话 id 会因压缩、重启变成新的，一段对话就认不回来了。
 * 用「第一条真人用户消息」当身份证——对话可以一直往下长，开头那条不会变。
 */
import crypto from 'node:crypto';

const RUNTIME_HEAD = /^(Time sampled while|Current working directory|当前是工作模式|<system-reminder>)/;

function textOf(message) {
  if (!message) return '';
  const content = message.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(part => part && part.type === 'text' && typeof part.text === 'string')
    .map(part => part.text)
    .join('\n');
}

/** 第一条真人说的话；运行时注入的上下文块不算。 */
export function firstUserText(messages) {
  for (const message of messages || []) {
    if (!message || message.role !== 'user') continue;
    const text = textOf(message).trim();
    if (!text) continue;
    if (RUNTIME_HEAD.test(text)) continue;
    return text;
  }
  return '';
}

export function fingerprintOf(messages) {
  const text = firstUserText(messages).replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return crypto.createHash('sha1').update(text.slice(0, 80)).digest('hex').slice(0, 16);
}

/** 直接按「第一句话」算，供从会话文件读出来的场景用。 */
export function fingerprintOfText(text) {
  const body = String(text || '').replace(/\s+/g, ' ').trim();
  if (!body) return '';
  return crypto.createHash('sha1').update(body.slice(0, 80)).digest('hex').slice(0, 16);
}

/** 开头 20 字：哈希对不上时拿它兜底认领。 */
export function fingerprintHintOf(messages) {
  const text = firstUserText(messages).replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, 20) : '';
}

export function fingerprintHintOfText(text) {
  const body = String(text || '').replace(/\s+/g, ' ').trim();
  return body ? body.slice(0, 20) : '';
}
