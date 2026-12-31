/**
 * 板域（scope）——板的身份章：开板/挂载那一刻由接入侧盖，终身不磨。
 *
 *   project:<工作目录>    Devin 章——一个项目一块板（agent/IDE 不分）；
 *                          无 cwd 的会话盖它落点窗的项目章（页在哪窗认哪窗）
 *   session:<会话id>      harness 章 + 落点连项目都没有的兜底章
 *   workspace:<车间id>    手动钉——人声明的探望板，停跟随
 *
 * 引擎不判 scope 种类——判断只在接入侧开板那一行发生；
 * 这里只提供三件事：盖章（scopeKeyFor）、认章（scopeOfUrl）、域内查证
 * （inScope / pointerInScope）。
 */
import { sessionProject } from './host-session.mjs';

/** Devin 盖章口径：拿到工作目录就 project 章，拿不到退化 session 章。 */
export function scopeKeyFor(sessionId) {
  const sid = String(sessionId || '');
  const proj = sid ? sessionProject(sid) : '';
  return proj ? `project:${proj}` : `session:${sid}`;
}

/** 读 URL 上的章：?scope= 优先，没带章才退回按 sessionId 推（老页面兜底）。 */
export function scopeOfUrl(searchParams) {
  const scope = String(searchParams.get('scope') || '');
  if (scope) return scope;
  const sid = String(searchParams.get('sessionId') || '');
  return sid ? scopeKeyFor(sid) : '';
}

const normDir = d => String(d || '').replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();

/** 这个会话落在这个域内吗（project 域按工作目录认亲，路径形态归一化再比）。 */
export function inScope(scope, sessionId) {
  const s = String(scope || '');
  if (s.startsWith('project:')) return normDir(sessionProject(sessionId)) === normDir(s.slice(8));
  if (s.startsWith('session:')) return s.slice(8) === sessionId;
  return true;   // workspace 域按车间不按会话认
}

/** 域内指针（当前活跃 lane）：candidate 在域内才用，域外的活跃不拐板。 *//** 域内指针（当前活跃 lane）：candidate 在域内才用，域外的活跃不拐板。 */
export function pointerInScope(scope, candidate) {
  if (!candidate || !candidate.id) return null;
  if (String(scope || '').startsWith('workspace:')) return null;
  return inScope(scope, candidate.id) ? candidate : null;
}
