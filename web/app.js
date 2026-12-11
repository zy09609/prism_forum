/* ==========================================================================
   彩虹棱镜 Prism · 主逻辑
   工具函数 → 接口 → Markdown → 组件 → 四个页面 → 阅读器 → 搜索面板
   → 对话框/气泡 → 全局交互（悬浮预览、高光、键盘）→ 路由
   所有论坛访问都经本机 server.py 转给官方 quantclass MCP。
   ========================================================================== */
(() => {
'use strict';

const TOKEN = document.querySelector('meta[name=prism-token]').content;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const view = $('#view');
const state = { view: null, viewHash: '#/', me: null, threads: new Map(), ctx: [], thread: null, voted: null, folders: null };
const CATS = { 1: 'A 股', 2: 'B 圈', 3: '其他' };
const SEEDS = [[1, '很有帮助'], [2, '受益匪浅'], [3, '醍醐灌顶']];

/* ---------- 工具 ---------- */
const hours = iso => Math.max(0, (Date.now() - new Date(iso).getTime()) / 36e5);
function ago(iso) {
  const h = hours(iso);
  if (h < 1 / 60) return '刚刚';
  if (h < 1) return Math.round(h * 60) + ' 分钟前';
  if (h < 24) return Math.round(h) + ' 小时前';
  if (h < 24 * 30) return Math.round(h / 24) + ' 天前';
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const fmt = n => Number(n || 0).toLocaleString('en-US');
const size = b => b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
function hue(name) { let h = 0; for (const c of String(name)) h = (h * 31 + c.codePointAt(0)) % 360; return h; }
function avatar(name, cls = '') {
  const h = hue(name), ch = [...String(name || '?').trim()][0] || '?';
  return `<span class="avatar ${cls}" style="--c1:hsl(${h} 70% 74%);--c2:hsl(${(h + 50) % 360} 80% 68%)">${esc(ch.toUpperCase())}</span>`;
}
function toast(msg, err) {
  const el = document.createElement('div');
  el.className = 'toast' + (err ? ' err' : '');
  el.textContent = msg;
  $('#toasts').append(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 450); }, err ? 6000 : 3600);
}
function countUp(root = document) {
  $$('[data-count]', root).forEach(el => {
    const to = +el.dataset.count, dec = +(el.dataset.dec || 0), t0 = performance.now(), dur = 1100;
    el.removeAttribute('data-count');
    if (!document.documentElement.classList.contains('fx')) { el.textContent = dec ? to.toFixed(dec) : fmt(to); return; }
    (function tick(now) {
      const p = Math.min(1, (now - t0) / dur), v = to * (1 - Math.pow(1 - p, 4));
      el.textContent = dec ? v.toFixed(dec) : fmt(Math.round(v));
      if (p < 1) requestAnimationFrame(tick);
    })(t0);
  });
}

/* ---------- 接口 ---------- */
async function post(path, body) {
  const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Prism-Token': TOKEN }, body: JSON.stringify(body) });
  return r.json();
}
function unwrap(out) {
  if (!out || !out.ok) {
    const e = new Error(out?.error?.message || '请求失败');
    e.code = out?.error?.code;
    if (e.code === 'login_required') { e.message = '登录已失效，请重新登录'; checkSetup(true); }
    if (e.code === 'qc_missing' || e.code === 'qc_failed') checkSetup(true);
    throw e;
  }
  const me = out.meta?.copyright?.licensed_to_user_id;
  if (me) state.me = String(me);
  return out;
}
const call = async (tool, args = {}, fresh = false) => unwrap(await post('/api/call', { tool, args, fresh }));
async function batch(calls, fresh = false) {
  const out = await post('/api/batch', { calls, fresh });
  if (!out.ok) throw new Error(out.error?.message || '请求失败');
  return out.results;
}
const untitled = t => { if (t && !String(t.title || '').trim()) t.title = t.snippet ? [...t.snippet].slice(0, 26).join('') + '…' : '（无标题）'; return t; };
const users = new Map();
function authorLink(a, fallback = '匿名') {
  const name = esc(a?.username?.trim() || fallback);
  if (!a || !a.id) return `<b>${name}</b>`;
  users.set(String(a.id), a.username?.trim() || '');
  return `<a class="au" href="#/u/${esc(a.id)}" title="看 TA 的主页">${name}</a>`;
}
const READ_KEY = 'prism-read';
let readIds = (() => { try { return JSON.parse(localStorage.getItem(READ_KEY) || '[]'); } catch (_) { return []; } })();
const isRead = id => readIds.includes(String(id));
function markRead(id) {
  id = String(id);
  readIds = [id, ...readIds.filter(x => x !== id)].slice(0, 600);
  try { localStorage.setItem(READ_KEY, JSON.stringify(readIds)); } catch (_) { /* 隐私模式等存不了就算了 */ }
}
function remember(list) { (list || []).forEach(t => { state.threads.set(String(t.id), untitled(t)); if (t.author?.id) users.set(String(t.author.id), t.author.username?.trim() || ''); }); return list || []; }

/* ---------- Markdown（先转义，再排版；不执行任何 HTML）---------- */
const BS = String.fromCharCode(92);
const PA = String.fromCharCode(57344), PB = String.fromCharCode(57345), NBSP = String.fromCharCode(160);
const RE_PUA = new RegExp(`[${PA}${PB}]`, 'g'), RE_HOLD = new RegExp(`${PA}([0-9]+)${PB}`, 'g');
function mdInline(raw) {
  const hold = [];
  const keep = html => `${PA}${hold.push(html) - 1}${PB}`;
  const unslash = s => s.replace(/\\([!-/:-@[-`{-~])/g, '$1');
  let s = String(raw).replace(RE_PUA, '');
  s = s.replace(/(`+)([\s\S]*?)\1/g, (_, __, code) => keep(`<code>${esc(code.trim())}</code>`));
  s = s.replace(/!\[([^\]]*)\]\(\s*([^)\s]+)[^)]*\)/g, (_, alt, url) => keep(imageHTML(unslash(url), unslash(alt))));
  s = s.replace(/\[([^\]]+)\]\(\s*([^)\s]+)[^)]*\)/g, (_, text, url) => {
    url = unslash(url);
    if (/\/emoji\/.+\.(gif|png)$/i.test(url)) return keep(`<img class="inline" src="${esc(url)}" alt="${esc(text)}" referrerpolicy="no-referrer">`);
    if (/^https?:\/\/[^?#]+\.(png|jpe?g|gif|webp)(\?[^#]*)?$/i.test(url)) return keep(imageHTML(url, unslash(text)));
    return keep(linkHTML(url, mdInline(text)));
  });
  s = s.replace(/https?:\/\/(?:\\.|[A-Za-z0-9\-._~:/?#[\]@!$&'*+,;=%])+/g, m => {
    let url = unslash(m), tail = '';
    const t = url.match(/[.,;:!?)\]]+$/);
    if (t) { tail = t[0]; url = url.slice(0, -tail.length); }
    return keep(linkHTML(url, esc(url))) + tail;
  });
  s = s.replace(/\\([!-/:-@[-`{-~])/g, (_, c) => keep(esc(c)));
  s = esc(s)
    .replace(/\*\*([^\s*](?:[\s\S]*?[^\s*])?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^\s*](?:[^*]*?[^\s*])?)\*(?![*\w])/g, '$1<em>$2</em>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>')
    .replace(/\*\*/g, '');
  for (let i = 0; i < 4 && s.includes(PA); i++) s = s.replace(RE_HOLD, (_, n) => hold[+n]);
  return s;
}
function linkHTML(url, inner) {
  if (!/^https?:\/\//i.test(url)) return inner;
  const m = url.match(/^https?:\/\/bbs\.quantclass\.cn\/thread\/(\d+)\/?$/);
  if (m) return `<a href="#/t/${m[1]}" data-jump="${m[1]}">${inner}</a>`;
  return `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${inner}</a>`;
}
function imageHTML(url, alt) {
  const m = url.match(/\/threads\/(\d+)\/images\/(\d+)/);
  if (m) return `<span class="figure" data-img="/api/image/${m[1]}/${m[2]}" title="点击放大"><img alt="${esc(alt)}"></span>`;
  if (/\/emoji\//.test(url)) return `<img class="inline" src="${esc(url)}" alt="${esc(alt)}" referrerpolicy="no-referrer">`;
  if (/^https?:\/\//i.test(url)) return `<span class="figure" data-img="${esc(url)}" title="${esc(alt)}"><img alt="${esc(alt)}" referrerpolicy="no-referrer"></span>${alt && !/\.(png|jpe?g|gif|webp)$/i.test(alt) ? `<span class="figcap">${esc(alt)}</span>` : ''}`;
  return '';
}
function md(src) {
  const lines = String(src || '').replace(/\r/g, '').split(NBSP).join(' ').split('\n');
  const out = [], blank = l => /^\s*$/.test(l);
  const reList = /^\s*(?:[-*+]|(\d+)[.)])\s+(.*)$/, reHr = /^\s*([-*_])(?:\s*\1){2,}\s*$/, reHead = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
  const reSep = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/, reFence = /^\s*(```|~~~)/;
  const cells = l => l.trim().replace(/^\|/, '').replace(/\|$/, '').split(BS + '|').join(PA).split('|').map(c => c.split(PA).join(BS + '|').trim());  // 不用后行断言，兼容旧版 Safari
  let i = 0, m;
  while (i < lines.length) {
    const l = lines[i];
    if (blank(l)) { i++; continue; }
    if ((m = l.match(reFence))) {
      const buf = []; i++;
      while (i < lines.length && !lines[i].trim().startsWith(m[1])) buf.push(lines[i++]);
      i++;
      out.push(`<pre><button class="copy" data-copy>复制</button><code>${esc(buf.join('\n'))}</code></pre>`);
    } else if ((m = l.match(reHead))) {
      const lv = m[1].length <= 2 ? 2 : m[1].length === 3 ? 3 : 4;
      out.push(`<h${lv}>${mdInline(m[2])}</h${lv}>`); i++;
    } else if (reHr.test(l)) { out.push('<hr>'); i++; }
    else if (/^\s*>/.test(l)) {
      const buf = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ''));
      out.push(`<blockquote>${md(buf.join('\n'))}</blockquote>`);
    } else if (l.includes('|') && i + 1 < lines.length && reSep.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      const head = cells(l), rows = []; i += 2;
      while (i < lines.length && lines[i].includes('|') && !blank(lines[i])) rows.push(cells(lines[i++]));
      out.push(`<div class="tbl"><table><thead><tr>${head.map(c => `<th>${mdInline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${head.map((_, k) => `<td>${mdInline(r[k] || '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
    } else if ((m = l.match(reList))) {
      const ordered = m[1] !== undefined, items = [];
      while (i < lines.length) {
        const mm = lines[i].match(reList);
        if (mm && (mm[1] !== undefined) === ordered) { items.push(mm[2]); i++; }
        else if (!blank(lines[i]) && /^\s{2,}\S/.test(lines[i]) && items.length) { items[items.length - 1] += '\n' + lines[i].trim(); i++; }
        else if (blank(lines[i]) && i + 1 < lines.length && (lines[i + 1].match(reList)?.[1] !== undefined) === ordered && reList.test(lines[i + 1])) i++;
        else break;
      }
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}>${items.map(t => `<li>${mdInline(t).replace(/\n/g, '<br>')}</li>`).join('')}</${tag}>`);
    } else {
      const buf = [];
      while (i < lines.length && !blank(lines[i]) && !reFence.test(lines[i]) && !reHead.test(lines[i]) && !reHr.test(lines[i]) && !/^\s*>/.test(lines[i]) && !(buf.length && reList.test(lines[i]))) buf.push(lines[i++].trim());
      const html = mdInline(buf.join('\n')).replace(/\n/g, '<br>');
      if (html.trim()) out.push(`<p>${html}</p>`);
    }
  }
  return out.join('\n');
}
/* 进入视口才取图；点击放大 */
const imgWatch = new IntersectionObserver(entries => entries.forEach(en => {
  if (!en.isIntersecting) return;
  const fig = en.target, img = $('img', fig);
  imgWatch.unobserve(fig);
  img.onload = () => fig.classList.add('loaded');
  img.onerror = async () => {
    fig.classList.add('failed');
    let why = '图片没有取到', big = false;
    if (fig.dataset.img.startsWith('/api/image/')) {
      try { const e = (await (await fetch(fig.dataset.img)).json()).error || {}; big = e.code === 'image_too_large'; why = big ? '这张图超过 4 MB，官方工具读不了' : (e.message || why); } catch (_) { /* 用默认文案 */ }
    }
    const url = state.thread?.url;
    fig.innerHTML = `<span>${esc(why)}${url ? ` · <a href="${esc(url)}" target="_blank" rel="noopener">去论坛原帖看 ↗</a>` : ''}${big ? '' : ' · <button data-reimg>重试</button>'}</span>`;
  };
  img.src = fig.dataset.img;
}), { rootMargin: '500px' });
const hydrate = root => $$('.figure[data-img]', root).forEach(f => imgWatch.observe(f));

/* ---------- 组件 ---------- */
function badges(t) {
  let h = '';
  if (t.is_essence) h += '<span class="badge">精华</span>';
  (t.exclusive_labels || []).forEach(x => { h += `<span class="badge line">${esc(x)}</span>`; });
  if (t.can_view_content === false) h += '<span class="badge line">无权限</span>';
  return h;
}
function metaHTML(t, opt = {}) {
  const bits = [opt.noAuthor ? '' : authorLink(t.author), esc(t.category?.name || ''), ago(opt.last ? t.last_posted_at : t.created_at) + (opt.last ? '回复' : '')];
  if (opt.stats !== false) bits.push(`<span class="stat seed"><span class="num">${fmt(t.vote_count)}</span>籽</span>`, `<span class="stat"><span class="num">${fmt(t.post_count)}</span>回复</span>`, t.view_count == null ? '' : `<span class="stat"><span class="num">${fmt(t.view_count)}</span>阅</span>`);
  return `<div class="meta">${bits.filter(Boolean).join('<i class="sep"></i>')}</div>`;
}
function rowHTML(t, i, side, opt = {}) {
  return `<div class="row${t.can_view_content === false ? ' locked' : ''}${isRead(t.id) ? ' read' : ''}" data-thread="${t.id}" tabindex="0" role="link">
    <span class="rank">${String(i + 1).padStart(2, '0')}</span>
    <span class="title">${esc(t.title)}</span>
    <span class="side">${side || ''}</span>
    ${metaHTML(t, { stats: false, ...opt })}
  </div>`;
}
function postHTML(t, i, extra = '') {
  const tags = badges(t) + (t.topics || []).filter(x => !(t.exclusive_labels || []).includes(x.name)).slice(0, 4).map(x => `<span class="badge line">${esc(x.name)}</span>`).join('');
  return `<article class="post glass spot" data-thread="${t.id}" data-reveal style="--i:${Math.min(i, 10)}" tabindex="0">
    <div>
      ${metaHTML(t, { stats: false })}
      <h3>${esc(t.title)}</h3>
      ${t.snippet && !/^[A-Za-z0-9+/=]{60,}$/.test(t.snippet) ? `<p>${esc(t.snippet)}</p>` : ''}
      ${tags ? `<div class="tags">${tags}</div>` : ''}
    </div>
    <div class="post-side">
      <span class="num">${fmt(t.vote_count)}</span><small>葫芦籽</small>
      <span class="sub">${fmt(t.post_count)} 回复${t.view_count == null ? '' : ` · ${fmt(t.view_count)} 阅`}</span>
      ${extra}
    </div>
  </article>`;
}
const skeleton = (n, h = 96) => Array.from({ length: n }, () => `<div class="skel" style="height:${h}px;margin-bottom:14px"></div>`).join('');
function failHTML(e, retry) {
  return `<div class="empty"><h3>没取到数据</h3><p>${esc(e.message || e)}</p>${retry ? `<p style="margin-top:18px"><button class="btn" data-retry>再试一次</button></p>` : ''}</div>`;
}
function chips(items, current, attr) {
  return items.map(([v, label]) => `<button class="chip" ${attr}="${esc(v)}" aria-pressed="${String(v) === String(current)}">${esc(label)}</button>`).join('');
}

/* ==========================================================================
   头版
   ========================================================================== */
async function front(fresh) {
  const d = new Date(), wk = '日一二三四五六'[d.getDay()];
  view.innerHTML = `
    <div class="mast" data-reveal>
      <div><p class="eyebrow"><span class="num">${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}</span>星期${wk}</p>
      <h1>今日头版<span>。</span></h1></div>
      <ul class="pulse" id="pulse"></ul>
    </div>
    <div id="frontBody"><div class="front-top"><div class="skel" style="height:440px"></div><div class="skel" style="height:440px"></div></div>
    <div class="front-grid">${'<div class="skel" style="height:380px"></div>'.repeat(3)}</div></div>`;
  let res;
  try {
    res = await batch([
      { tool: 'bbs_list', args: { order: 'latest', limit: 30, offset: 0 } },
      { tool: 'bbs_list', args: { order: 'latest', limit: 30, offset: 30 } },
      { tool: 'bbs_list', args: { order: 'latest', limit: 30, offset: 60 } },
      { tool: 'bbs_list', args: { order: 'replied', limit: 30 } },
      { tool: 'bbs_list', args: { order: 'votes', limit: 12 } },
    ], fresh);
    unwrap(res[0]);
  } catch (e) {
    if (state.view !== 'front') return;
    $('#frontBody').innerHTML = failHTML(e, true);
    $('[data-retry]').onclick = () => front(true);
    return;
  }
  if (state.view !== 'front') return;
  const ok = r => (r && r.ok ? r.data : []);
  const latest = remember([...ok(res[0]), ...ok(res[1]), ...ok(res[2])]);
  const replied = remember(ok(res[3])), hall = remember(ok(res[4]));
  const seen = new Set(), pool = [...latest, ...replied].filter(t => !seen.has(t.id) && seen.add(t.id));

  // 飙升：籽数 ÷ (发帖小时数 + 2)^1.8（Hacker News 的排序法），越新越容易上去，火帖一天左右让位
  const rising = pool.filter(t => hours(t.created_at) <= 96 && t.vote_count >= 2)
    .map(t => ({ t, v: t.vote_count / Math.pow(hours(t.created_at) + 2, 1.8) }))
    .sort((a, b) => b.v - a.v).map(x => x.t);
  // 头条：你还没读过的里面排第一的；都读过了就用第一名
  const unread = rising.find(t => !isRead(t.id));
  const hero = unread || rising[0] || replied[0] || latest[0];
  const skipped = unread && rising[0] && unread.id !== rising[0].id;
  if (!hero) { $('#frontBody').innerHTML = '<div class="empty"><h3>暂时没有帖子</h3></div>'; return; }
  const not = id => t => t.id !== id;
  const hot = replied.filter(t => hours(t.last_posted_at) <= 72).sort((a, b) => b.post_count - a.post_count).filter(not(hero.id)).slice(0, 6);
  const gems = pool.filter(t => t.vote_count >= 5 && t.view_count >= 30 && t.view_count <= 700)
    .map(t => ({ t, r: t.vote_count / t.view_count })).sort((a, b) => b.r - a.r).slice(0, 6);
  const ess = pool.filter(t => t.is_essence).sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).slice(0, 6);
  const third = ess.length >= 3
    ? { name: '精华', sub: '版主刚加精', list: ess, side: t => `${fmt(t.vote_count)}<small>籽</small>` }
    : { name: '多籽', sub: '近期籽数最多', list: [...pool].sort((a, b) => b.vote_count - a.vote_count).filter(not(hero.id)).slice(0, 6), side: t => `${fmt(t.vote_count)}<small>籽</small>` };

  // 右上角的脉搏：看最近 24 小时（样本不足 24 小时就按实际跨度写）
  const span = latest.length ? hours(latest[latest.length - 1].created_at) : 0, win = Math.min(24, Math.max(1, span));
  const recent = latest.filter(t => hours(t.created_at) <= win);
  $('#pulse').innerHTML = [[recent.length, '篇新帖'], [recent.reduce((s, t) => s + t.vote_count, 0), '个籽'], [recent.reduce((s, t) => s + t.post_count, 0), '条回复']]
    .map(([n, l]) => `<li><span class="num" data-count="${n}">0</span><small>近 ${Math.round(win)} 小时 · ${l}</small></li>`).join('');

  const hv = hero.vote_count / Math.max(hours(hero.created_at), 1);
  const list = (arr, side, opt) => arr.length ? arr.map((t, i) => rowHTML(t, i, side(t), opt)).join('') : '<div class="empty" style="padding:40px 0">暂无</div>';
  $('#frontBody').innerHTML = `
    <div class="front-top">
      <article class="hero glass spot" data-thread="${hero.id}" data-reveal tabindex="0">
        <p class="eyebrow"><span class="num">01</span>${skipped ? '头条 · 你还没读过的里涨得最快' : '头条 · 此刻涨得最快'}</p>
        <h2>${esc(hero.title)}</h2>
        ${hero.snippet ? `<p class="snip">${esc(hero.snippet)}</p>` : ''}
        <div style="margin-top:20px">${metaHTML(hero)}</div>
        <div class="hero-foot">
          <div class="velocity"><span class="num" data-count="${hv.toFixed(1)}" data-dec="1">0</span><small>籽 / 小时<br>${ago(hero.created_at)}发布</small></div>
          <span class="go">开始阅读 <i>→</i></span>
        </div>
      </article>
      <section class="panel glass spot" data-reveal style="--i:1">
        <div class="panel-head"><h3>飙升</h3><span>籽数，越新越靠前</span></div>
        ${list(rising.filter(not(hero.id)).slice(0, 6), t => `+${fmt(t.vote_count)}<small>${ago(t.created_at).replace('前', '')}</small>`)}
      </section>
    </div>
    <div class="front-grid">
      <section class="panel glass spot" data-reveal style="--i:2">
        <div class="panel-head"><h3>热议</h3><span>大家正在聊</span></div>
        ${list(hot, t => `${fmt(t.post_count)}<small>回复</small>`, { last: true })}
      </section>
      <section class="panel glass spot" data-reveal style="--i:3">
        <div class="panel-head"><h3>遗珠</h3><span>读的人少，籽却不少</span></div>
        ${list(gems.map(x => x.t), t => `${(t.vote_count / t.view_count * 100).toFixed(1)}%<small>籽/阅</small>`)}
      </section>
      <section class="panel glass spot" data-reveal style="--i:4">
        <div class="panel-head"><h3>${third.name}</h3><span>${third.sub}</span></div>
        ${list(third.list, third.side)}
      </section>
    </div>
    <div class="section-head" data-reveal><div><p class="eyebrow"><span class="num">02</span>新发</p><h2>刚刚出炉</h2></div><p>按住拖动，或用触控板横向滑动。</p></div>
    <div class="shelf" id="shelf">${latest.slice(0, 14).map((t, i) => `
      <article class="card glass spot" data-thread="${t.id}" data-reveal style="--i:${i}" tabindex="0">
        <div class="card-top"><span>${esc(t.category?.name || '')}</span><span>${ago(t.created_at)}</span></div>
        <h4>${esc(t.title)}</h4>
        ${t.snippet && !/^[A-Za-z0-9+/=]{60,}$/.test(t.snippet) ? `<p>${esc(t.snippet)}</p>` : ''}
        <div class="meta">${authorLink(t.author, '')}<i class="sep"></i><span class="stat seed"><span class="num">${fmt(t.vote_count)}</span>籽</span><i class="sep"></i><span class="stat"><span class="num">${fmt(t.post_count)}</span>回复</span></div>
      </article>`).join('')}</div>
    <div class="section-head" data-reveal><div><p class="eyebrow"><span class="num">03</span>殿堂</p><h2>籽数最多的帖子</h2></div><p>论坛「最多投籽」排序的前 ${hall.length} 名。</p></div>
    <div class="hall">${hall.map((t, i) => rowHTML(t, i, `${fmt(t.vote_count)}<small>籽</small>`)).join('')}</div>`;
  countUp(view);
  dragScroll($('#shelf'));
}

/* ==========================================================================
   信息流
   ========================================================================== */
const feedState = { order: 'replied', cat: '', items: [], next: 0, more: true, busy: false, cats: new Map([[1, '策略分享会'], [10, '公共讨论区']]) };
let feedWatch;
function feed() {
  view.innerHTML = `
    <div class="page-head" data-reveal><div><p class="eyebrow"><span class="num">FEED</span>信息流</p><h1>全部帖子</h1></div>
      <p class="lede">你的账号能看到的帖子都在这里。鼠标停在帖子上可以预览，点击进入阅读。</p></div>
    <div class="toolbar" id="feedBar" data-reveal style="--i:1"></div>
    <div class="feed" id="feedList"></div><div class="sentinel" id="feedMore"></div>`;
  const bar = () => {
    $('#feedBar').innerHTML = chips([['replied', '最近回复'], ['latest', '最新发布'], ['votes', '最多投籽'], ['replies', '最多评论']], feedState.order, 'data-order')
      + '<span class="label">版块</span>' + chips([['', '全部'], ...feedState.cats], feedState.cat, 'data-cat');
  };
  bar();
  $('#feedBar').onclick = e => {
    const b = e.target.closest('.chip'); if (!b) return;
    if (b.dataset.order !== undefined) feedState.order = b.dataset.order; else feedState.cat = b.dataset.cat;
    bar(); reset();
  };
  const reset = () => { feedState.items = []; feedState.next = 0; feedState.more = true; $('#feedList').innerHTML = ''; load(); };
  async function load() {
    if (feedState.busy || !feedState.more || state.view !== 'feed') return;
    feedState.busy = true;
    $('#feedMore').innerHTML = skeleton(2, 150);
    const key = feedState.order + '|' + feedState.cat;
    try {
      const out = await call('bbs_list', { order: feedState.order, category_id: feedState.cat ? +feedState.cat : null, limit: 20, offset: feedState.next });
      if (state.view !== 'feed' || key !== feedState.order + '|' + feedState.cat) return;
      const list = remember(out.data), before = feedState.cats.size;
      list.forEach(t => t.category && feedState.cats.set(t.category.id, t.category.name));
      if (feedState.cats.size !== before) bar();
      $('#feedList').insertAdjacentHTML('beforeend', list.map((t, i) => postHTML(t, i)).join(''));
      feedState.items.push(...list);
      const meta = out.meta?.list || {};
      feedState.more = !!meta.has_more && meta.next_offset != null;
      feedState.next = meta.next_offset;
      $('#feedMore').textContent = feedState.more ? '' : (feedState.items.length ? '到底了' : '这里还没有帖子');
    } catch (e) {
      $('#feedMore').innerHTML = failHTML(e, true);
      $('#feedMore [data-retry]').onclick = () => { feedState.busy = false; load(); };
      feedState.more = true;
    } finally { feedState.busy = false; }
  }
  feedWatch?.disconnect();
  feedWatch = new IntersectionObserver(en => en[0].isIntersecting && load(), { rootMargin: '600px' });
  feedWatch.observe($('#feedMore'));
  reset();
}

/* ==========================================================================
   需求广场
   ========================================================================== */
const needState = { q: '', cat: '', items: [], next: 0, more: false };
function needs() {
  view.innerHTML = `
    <div class="page-head" data-reveal><div><p class="eyebrow"><span class="num">NEEDS</span>需求广场</p><h1>大家想要什么</h1></div>
      <p class="lede">看到自己也需要的，点 +1。没有的话，可以自己提一个。</p></div>
    <div class="toolbar" data-reveal style="--i:1">
      <input class="field" id="needQ" placeholder="搜索相似需求，回车确认" value="${esc(needState.q)}" maxlength="64">
      <span class="label">分类</span><span id="needCats"></span><span class="gap"></span>
      <button class="btn primary" id="needNew">＋ 提需求</button>
    </div>
    <div class="needs" id="needList"></div><div class="sentinel" id="needMore"></div>`;
  const cats = () => { $('#needCats').innerHTML = chips([['', '全部'], ...Object.entries(CATS)], needState.cat, 'data-cat'); };
  cats();
  const card = (n, i) => `<article class="need glass spot" data-need="${n.id}" data-cat="${n.category}" data-reveal style="--i:${Math.min(i, 12)}" tabindex="0">
      <div><span class="badge line">${CATS[n.category] || '其他'}</span></div>
      <h3>${esc(n.title)}</h3><p>${esc(n.snippet || '')}</p>
      <div class="need-foot"><span class="meta">${n.supported_by_me ? '你已 +1' : ''}</span>
        <button class="plus" data-plus="${n.id}" aria-pressed="${!!n.supported_by_me}" title="${n.supported_by_me ? '撤销 +1' : '我也需要'}"><span>+1</span><span class="num">${fmt(n.support_count)}</span></button></div>
    </article>`;
  const paint = () => {
    const list = needState.items.filter(n => !needState.cat || String(n.category) === needState.cat);
    $('#needList').innerHTML = list.map(card).join('') || '<div class="empty" style="grid-column:1/-1"><h3>没有找到需求</h3><p>换个关键词，或者自己提一个。</p></div>';
    $('#needMore').innerHTML = needState.more ? '<button class="btn" id="needLoad">加载更多</button>' : '';
    const b = $('#needLoad'); if (b) b.onclick = () => load(false);
  };
  async function load(resetList, fresh) {
    if (resetList) { needState.items = []; needState.next = 0; $('#needList').innerHTML = `<div style="grid-column:1/-1">${skeleton(3, 200)}</div>`; }
    try {
      const out = needState.q
        ? await call('bbs_needs_search', { q: needState.q, limit: 30, offset: needState.next || null }, fresh)
        : await call('bbs_needs_list', { limit: 30, offset: needState.next || null }, fresh);
      if (state.view !== 'needs') return;
      needState.items.push(...out.data);
      const meta = out.meta?.list || out.meta?.search || {};
      needState.more = !!meta.has_more && meta.next_offset != null;
      needState.next = meta.next_offset;
      paint();
    } catch (e) { $('#needList').innerHTML = `<div style="grid-column:1/-1">${failHTML(e)}</div>`; }
  }
  $('#needCats').onclick = e => { const b = e.target.closest('.chip'); if (b) { needState.cat = b.dataset.cat; cats(); paint(); } };
  $('#needQ').onkeydown = e => { if (e.key === 'Enter') { needState.q = e.target.value.trim(); load(true); } };
  $('#needNew').onclick = () => needForm(null, () => load(true, true));
  $('#needList').onclick = async e => {
    const plus = e.target.closest('[data-plus]');
    if (plus) { e.stopPropagation(); return togglePlus(plus, needState.items.find(n => n.id === plus.dataset.plus)); }
    const c = e.target.closest('[data-need]');
    if (c) needShow(c.dataset.need, () => load(true, true));
  };
  load(true);
}
async function togglePlus(btn, n) {
  if (!n) return;
  if (n.supported_by_me && !(await confirmBox({ title: '撤销 +1？', body: `不再支持「${esc(n.title)}」。`, ok: '撤销' }))) return;
  btn.disabled = true;
  try {
    await call(n.supported_by_me ? 'bbs_needs_unsupport' : 'bbs_needs_support', { need_id: n.id });
    n.support_count += n.supported_by_me ? -1 : 1;
    n.supported_by_me = !n.supported_by_me;
    $$(`[data-plus="${n.id}"]`).forEach(b => {
      b.setAttribute('aria-pressed', n.supported_by_me);
      $('.num', b).textContent = fmt(n.support_count);
      b.classList.remove('bump'); void b.offsetWidth; b.classList.add('bump');
    });
    toast(n.supported_by_me ? '已 +1' : '已撤销 +1');
  } catch (e) { toast(e.message, true); } finally { btn.disabled = false; }
}
async function needShow(id, changed) {
  openDialog('<div class="skel" style="height:220px"></div>', 'wide');
  try {
    const n = (await call('bbs_needs_show', { need_id: id })).data;
    openDialog(`
      <span class="badge line">${CATS[n.category] || '其他'}</span>
      <h3 style="margin-top:14px">${esc(n.title)}</h3>
      <div class="quote" style="max-height:46vh">${esc(n.description || '')}</div>
      <div class="dialog-acts" style="justify-content:space-between;align-items:center">
        <span class="meta"><a class="linklike" href="${esc(n.url)}" target="_blank" rel="noopener">在论坛打开 ↗</a>
          <button class="linklike" data-edit>编辑</button><button class="linklike" data-del>删除</button><span style="font-size:12px">（后两项仅本人的需求可用）</span></span>
        <button class="plus" data-plus="${n.id}" aria-pressed="${!!n.supported_by_me}"><span>+1</span><span class="num">${fmt(n.support_count)}</span></button>
      </div>`, 'wide');
    const box = $('#dialogBox');
    const item = needState.items.find(x => x.id === n.id) || n;
    Object.assign(item, { support_count: n.support_count, supported_by_me: n.supported_by_me });
    $('[data-plus]', box).onclick = e => togglePlus(e.currentTarget, item);
    $('[data-edit]', box).onclick = () => needForm(n, changed);
    $('[data-del]', box).onclick = async () => {
      if (!(await confirmBox({ title: '删除这条需求？', body: `「${esc(n.title)}」删除后不能恢复。`, ok: '删除', danger: true }))) return needShow(id, changed);
      try { await call('bbs_needs_delete', { need_id: n.id, confirm: true }); toast('需求已删除'); closeDialog(); changed?.(); }
      catch (e) { toast(e.message, true); }
    };
  } catch (e) { openDialog(failHTML(e)); }
}
function needForm(n, done) {
  const draft = { title: n?.title || '', description: n?.description || '', category: n?.category || 0 };
  const paint = () => {
    openDialog(`<h3>${n ? '编辑需求' : '提一个需求'}</h3><p>写清楚背景和想要的结果，别人才知道怎么帮你。提交前会再让你确认一次。</p>
      <div class="form">
        <label>标题<input id="nfTitle" maxlength="80" value="${esc(draft.title)}" placeholder="一句话说清楚想要什么"></label>
        <label>详细描述<textarea id="nfDesc" placeholder="背景、想解决的问题、期望的结果">${esc(draft.description)}</textarea></label>
        <label>分类<span class="chips" id="nfCat">${chips(Object.entries(CATS), draft.category, 'data-cat')}</span></label>
      </div>
      <div class="dialog-acts"><button class="btn" data-close>取消</button><button class="btn primary" id="nfNext">下一步：确认</button></div>`, 'wide');
    $('#nfCat').onclick = e => { const b = e.target.closest('.chip'); if (b) { draft.category = +b.dataset.cat; $$('#nfCat .chip').forEach(c => c.setAttribute('aria-pressed', c === b)); } };
    $('#nfTitle').oninput = e => { draft.title = e.target.value; };
    $('#nfDesc').oninput = e => { draft.description = e.target.value; };
    $('#nfNext').onclick = async () => {
      if (!draft.title.trim() || !draft.description.trim() || !draft.category) return toast('标题、描述、分类都要填', true);
      const yes = await confirmBox({ title: n ? '确认修改这条需求？' : '确认发布这条需求？', body: `分类：${CATS[draft.category]}<br><b>${esc(draft.title)}</b>`, quote: draft.description, ok: n ? '确认修改' : '确认发布' });
      if (!yes) return paint();
      try {
        const args = { title: draft.title.trim(), description: draft.description.trim(), category: draft.category, confirm: true };
        await call(n ? 'bbs_needs_edit' : 'bbs_needs_create', n ? { need_id: n.id, ...args } : args);
        toast(n ? '已提交修改' : '已提交，审核通过后会公开');
        done?.();
      } catch (e) { toast(e.message, true); paint(); }
    };
  };
  paint();
}

/* ==========================================================================
   收藏
   ========================================================================== */
const favState = { folder: '', items: [], next: 0, more: false };
async function fav() {
  view.innerHTML = `
    <div class="page-head" data-reveal><div><p class="eyebrow"><span class="num">SAVED</span>收藏</p><h1>我的收藏</h1></div>
      <p class="lede">和论坛里的收藏夹同步。在阅读页按 F 可以把帖子放进任意一个夹。</p></div>
    <div class="fav-layout"><div class="folders glass" id="favFolders" data-reveal style="--i:1">${skeleton(4, 40)}</div>
      <div><div class="feed" id="favList">${skeleton(3, 150)}</div><div class="sentinel" id="favMore"></div></div></div>`;
  const paintFolders = () => {
    $('#favFolders').innerHTML = `<button data-folder="" aria-pressed="${!favState.folder}"><span>全部收藏</span></button>` + (state.folders || []).map(f =>
      `<button data-folder="${f.id}" aria-pressed="${String(f.id) === favState.folder}"><span>${esc(f.name)}</span><span class="num">${f.thread_count}</span></button>`).join('');
  };
  async function load(resetList, fresh) {
    if (resetList) { favState.items = []; favState.next = 0; $('#favList').innerHTML = skeleton(3, 150); }
    try {
      const out = await call('bbs_favorites', { folder_id: favState.folder ? +favState.folder : null, limit: 20, offset: favState.next || null }, fresh);
      if (state.view !== 'fav') return;
      favState.items.push(...remember(out.data));
      const meta = out.meta?.list || {};
      favState.more = !!meta.has_more && meta.next_offset != null;
      favState.next = meta.next_offset;
      $('#favList').innerHTML = favState.items.map((t, i) => postHTML(t, i, `<button class="btn small" style="margin-top:12px" data-unfav="${t.id}">移出收藏</button>`)).join('')
        || '<div class="empty"><h3>这个收藏夹还是空的</h3><p>阅读帖子时点底部的「收藏」。</p></div>';
      $('#favMore').innerHTML = favState.more ? '<button class="btn" id="favLoad">加载更多</button>' : '';
      const b = $('#favLoad'); if (b) b.onclick = () => load(false);
    } catch (e) { $('#favList').innerHTML = failHTML(e); }
  }
  $('#favFolders').onclick = e => { const b = e.target.closest('[data-folder]'); if (b) { favState.folder = b.dataset.folder; paintFolders(); load(true); } };
  $('#favList').addEventListener('click', async e => {
    const b = e.target.closest('[data-unfav]'); if (!b) return;
    e.stopPropagation();
    const t = state.threads.get(b.dataset.unfav);
    if (!(await confirmBox({ title: '移出收藏？', body: `「${esc(t?.title || '')}」会从你的所有收藏夹里移除。`, ok: '移出', danger: true }))) return;
    try { await call('bbs_unfavorite', { reference: b.dataset.unfav, confirm: true }); toast('已移出收藏'); state.folders = (await call('bbs_favorite_folders', { limit: 30 }, true)).data; paintFolders(); load(true, true); }
    catch (err) { toast(err.message, true); }
  }, true);
  try { state.folders = (await call('bbs_favorite_folders', { limit: 30 })).data; if (state.view === 'fav') paintFolders(); }
  catch (e) { $('#favFolders').innerHTML = failHTML(e); }
  load(true);
}

/* ==========================================================================
   阅读器
   ========================================================================== */
const reader = $('#reader'), article = $('#article'), rail = $('#rail'), toc = $('#toc'), dock = $('#dock'), rscroll = $('#readerScroll');
let readSeq = 0;
async function openReader(id) {
  id = String(id);
  markRead(id);
  const seq = ++readSeq, known = state.threads.get(id);
  reader.classList.add('open'); reader.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
  state.thread = null; state.voted = null;
  rscroll.scrollTop = 0; setProgress(0);
  $('#readerCrumb').textContent = known ? `${known.category?.name || ''} · ${known.title}` : '加载中…';
  article.innerHTML = `<header>${known ? `<h1>${esc(known.title)}</h1>` : '<div class="skel" style="height:110px"></div>'}</header>${skeleton(5, 90)}`;
  rail.innerHTML = toc.innerHTML = ''; paintDock();
  let t;
  try { t = (await call('bbs_thread', { reference: id })).data; if (!String(t.title || '').trim()) t.title = known?.title || '（无标题）'; }
  catch (e) { if (seq === readSeq) article.innerHTML = failHTML(e); return; }
  if (seq !== readSeq) return;
  state.thread = t; state.threads.set(id, { ...known, ...t, content_markdown: undefined });
  $('#readerCrumb').textContent = `${t.category?.name || ''} · ${t.title}`;
  const body = t.can_view_content === false || t.content_markdown == null
    ? `<div class="denied"><h3 style="font-size:20px;color:var(--text);margin-bottom:8px">这篇帖子你的账号看不了正文</h3><p>${esc(t.content_denied_reason || '需要对应版块或专享权限。')}</p><p style="margin-top:14px"><a class="btn" href="${esc(t.url)}" target="_blank" rel="noopener">去论坛看看 ↗</a></p></div>`
    : `<div class="prose" id="prose">${md(t.content_markdown)}</div>`;
  const same = x => String(x || '').replace(/[^0-9A-Za-z一-鿿]/g, '').toLowerCase();
  article.innerHTML = `
    <header data-reveal>
      <p class="eyebrow"><span class="num">#${esc(t.id)}</span>${esc(t.category?.name || '')}</p>
      <h1>${esc(t.title)}</h1>
      <div class="byline">${t.author?.id ? `<a href="#/u/${esc(t.author.id)}" title="看 TA 的主页">${avatar(t.author?.username)}</a>` : avatar(t.author?.username)}<div>${authorLink(t.author)}
        <div class="meta"><span>发布于 ${ago(t.created_at)}</span><i class="sep"></i><span>最后回复 ${ago(t.last_posted_at)}</span></div></div>
        <span style="margin-left:auto;display:flex;gap:6px;flex-wrap:wrap">${badges(t)}</span></div>
    </header>
    ${body}
    <section class="discuss" id="discuss"><div class="discuss-head"><h2>讨论</h2><span class="meta" id="discussMeta"></span></div>
      <div id="floors">${t.post_count ? skeleton(2, 80) : ''}</div>
      <div class="composer" id="replyBox"><textarea id="replyText" placeholder="写下你的回复…（发布前会让你确认）"></textarea>
        <div class="composer-foot"><span>回复会以你的论坛账号公开发布</span><button class="btn primary small" id="replySend">发布回复</button></div></div>
    </section>`;
  // 目录
  const first = $('#prose > :first-child', article);
  if (first && /^H[2-4]$/.test(first.tagName) && same(first.textContent) === same(t.title)) first.remove(); // 正文开头重复的标题
  const heads = $$('#prose h2, #prose h3', article);
  heads.forEach((h, i) => { h.id = 'h-' + i; });
  toc.innerHTML = heads.length > 1 ? '<h6>目录</h6>' + heads.map(h => `<a href="#${h.id}" data-toc="${h.id}" class="${h.tagName === 'H3' ? 'l3' : ''}">${esc(h.textContent)}</a>`).join('') : '';
  paintRail(t, null); paintDock(); hydrate(article); onReadScroll();
  $('#replySend').onclick = sendReply;
  // 讨论、附件、投籽状态一次取回
  const [posts, files, vs] = await batch([
    { tool: 'bbs_posts', args: { reference: id, limit: 30 } },
    { tool: 'bbs_attachments', args: { reference: id } },
    { tool: 'bbs_vote_status', args: { reference: id } },
  ]).catch(() => [null, null, null]);
  if (seq !== readSeq) return;
  if (vs?.ok) state.voted = !!vs.data.voted;
  if (posts?.ok) { try { unwrap(posts); } catch (_) { /* 已处理 */ } }
  paintFloors(posts); paintRail(t, files?.ok ? files.data : null); paintDock();
}
function closeReader(viaHash = true) {
  if (!reader.classList.contains('open')) return;
  readSeq++;
  reader.classList.remove('open'); reader.setAttribute('aria-hidden', 'true');
  document.body.style.overflow = '';
  setProgress(0, true); closePop();
  if (viaHash && /^#\/t\//.test(location.hash)) history.replaceState(null, '', state.viewHash);
}
function paintRail(t, files) {
  const topics = (t.topics || []).map(x => `<span class="badge line">${esc(x.name)}</span>`).join('');
  const reasons = (t.essence_reasons || []).map(r => `<li>${esc(r.text)}<small>${esc(r.reviewer_label || '')}</small></li>`).join('');
  const voters = t.voters || [];
  rail.innerHTML = `
    <div class="rail-box"><div class="rail-stats">
      <div><span class="num" style="color:var(--gold-ink)" id="railSeeds">${fmt(t.vote_count)}</span><small>葫芦籽</small></div>
      <div><span class="num">${fmt(t.hulu_count)}</span><small>葫芦</small></div>
      <div><span class="num">${fmt(t.post_count)}</span><small>回复</small></div>
      <div><span class="num">${fmt(t.view_count)}</span><small>阅读</small></div></div></div>
    ${topics ? `<div class="rail-box"><h6>话题</h6><div class="tags">${topics}</div></div>` : ''}
    ${files && files.length ? `<div class="rail-box"><h6>附件 · ${files.length}</h6>${files.map(f => `<div class="file"><span title="${esc(f.file_name)}">${esc(f.file_name)}<small>${size(f.file_size)}</small></span><button class="btn small" data-file="${esc(f.id)}">下载</button></div>`).join('')}</div>` : ''}
    ${reasons ? `<div class="rail-box"><h6>加精理由</h6><ul class="reasons">${reasons}</ul></div>` : ''}
    ${voters.length ? `<div class="rail-box"><h6>他们投了籽 · ${voters.length}${t.voters_truncated ? '+' : ''}</h6><div class="voters" id="voters">${voters.map(v => `<span>${esc(v.username.trim())}</span>`).join('')}</div>${voters.length > 14 ? '<button class="linklike" id="votersAll">全部展开</button>' : ''}</div>` : ''}`;
  const va = $('#votersAll'); if (va) va.onclick = () => { $('#voters').classList.add('all'); va.remove(); };
  $$('[data-file]', rail).forEach(b => b.onclick = async () => {
    b.disabled = true; b.textContent = '下载中…';
    try { const out = await call('bbs_download_attachment', { reference: t.id, attachment_id: b.dataset.file }); toast('已保存到 ' + (out.data?.path || out.data?.saved_path || '下载目录里的「彩虹棱镜附件」')); b.textContent = '已下载'; }
    catch (e) { toast(e.message, true); b.disabled = false; b.textContent = '下载'; }
  });
}
function paintDock() {
  const t = state.thread, i = state.ctx.indexOf(String(t?.id)), locked = !t;
  dock.innerHTML = `
    <button data-act="prev" title="上一篇 (K)" ${i > 0 ? '' : 'disabled'}>←</button>
    <span class="ring" title="阅读进度"><svg viewBox="0 0 36 36"><circle class="bg" cx="18" cy="18" r="15.9"/><circle class="fg" cx="18" cy="18" r="15.9" pathLength="100"/></svg><b id="ringPct">0</b></span>
    <span class="bar"></span>
    <button class="seed${state.voted ? ' on' : ''}" data-act="vote" title="投籽 (V)" ${locked ? 'disabled' : ''}><span class="num">${t ? fmt(t.vote_count) : '–'}</span><span class="t">${state.voted ? '已投籽' : '投籽'}</span></button>
    <button class="${t?.is_favorite ? 'on' : ''}" data-act="fav" title="收藏 (F)" ${locked ? 'disabled' : ''}>${t?.is_favorite ? '★' : '☆'}<span class="t">${t?.is_favorite ? '已收藏' : '收藏'}</span></button>
    <button data-act="reply" title="回复 (R)" ${locked ? 'disabled' : ''}>✎<span class="t">回复</span></button>
    <a href="${t ? esc(t.url) : '#'}" target="_blank" rel="noopener" title="在论坛打开">↗<span class="t">原帖</span></a>
    <span class="bar"></span>
    <button data-act="next" title="下一篇 (J)" ${i >= 0 && i < state.ctx.length - 1 ? '' : 'disabled'}>→</button>`;
  onReadScroll();
}
dock.onclick = e => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  ({ prev: () => step(-1), next: () => step(1), vote: () => popSeed(b), fav: () => popFav(b), reply: focusReply })[b.dataset.act]();
};
function step(d) {
  const i = state.ctx.indexOf(String(state.thread?.id));
  if (i < 0 || !state.ctx[i + d]) return;
  location.hash = '#/t/' + state.ctx[i + d];
}
function focusReply() { $('#replyBox')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); setTimeout(() => $('#replyText')?.focus({ preventScroll: true }), 350); }
function setProgress(p, off) {
  const m = $('.spectrum-meter');
  m.style.setProperty('--p', p); m.style.setProperty('--on', off ? 0 : reader.classList.contains('open') ? 1 : 0);
  const ring = $('.ring', dock); if (ring) { ring.style.setProperty('--p', p); $('#ringPct').textContent = Math.round(p * 100); }
}
function onReadScroll() {
  const max = rscroll.scrollHeight - rscroll.clientHeight;
  setProgress(max > 0 ? Math.min(1, rscroll.scrollTop / max) : 0);
  const links = $$('[data-toc]', toc); if (!links.length) return;
  let on = links[0];
  for (const a of links) { const h = document.getElementById(a.dataset.toc); if (h && h.getBoundingClientRect().top - rscroll.getBoundingClientRect().top < 120) on = a; }
  links.forEach(a => a.classList.toggle('on', a === on));
}
rscroll.addEventListener('scroll', onReadScroll, { passive: true });
toc.onclick = e => { const a = e.target.closest('[data-toc]'); if (a) { e.preventDefault(); document.getElementById(a.dataset.toc)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); } };

/* 讨论区 */
function floorHTML(p, sub) {
  const mine = state.me && String(p.author?.id) === state.me;
  return `<div class="${sub ? 'sub' : 'floor'}" data-post="${esc(p.id)}">
    <div class="floor-head">${avatar(p.author?.username, 's')}${authorLink(p.author)}${p.reply_to && sub ? `<span>回复 ${esc(p.reply_to.username.trim())}</span>` : ''}<span>${ago(p.created_at)}</span></div>
    <div class="prose">${md(p.content_markdown)}</div>
    ${sub ? (mine ? `<div class="floor-acts"><button data-delc="${esc(p.id)}">删除</button></div>` : '') : `<div class="floor-acts"><button data-cmt>回复这层</button>${p.comment_count ? `<button data-sub>展开 ${p.comment_count} 条回复</button>` : ''}</div><div class="sub-slot"></div>`}
  </div>`;
}
function paintFloors(posts, append) {
  const box = $('#floors'); if (!box) return;
  if (!posts || !posts.ok) { box.innerHTML = posts ? failHTML(new Error(posts.error?.message || '讨论没有取到')) : ''; return; }
  const meta = posts.meta?.list || {};
  $('#moreFloorsWrap')?.remove();
  const html = posts.data.map(p => floorHTML(p)).join('');
  if (append) box.insertAdjacentHTML('beforeend', html);
  else box.innerHTML = html || '<p class="meta" style="padding:8px 0 18px">还没有人回复，来写第一条。</p>';
  const shown = $$('.floor', box).length;
  $('#discussMeta').textContent = shown ? `已显示 ${shown} 层${meta.has_more ? '，还有更多' : ''}` : '';
  if (meta.has_more && meta.next_offset != null) {
    box.insertAdjacentHTML('beforeend', '<p id="moreFloorsWrap" style="text-align:center;padding:14px"><button class="btn small">加载更多楼层</button></p>');
    $('#moreFloorsWrap button').onclick = async e => {
      e.target.disabled = true;
      try { paintFloors({ ...(await call('bbs_posts', { reference: state.thread.id, limit: 30, order: posts.order || 'oldest', offset: meta.next_offset })), order: posts.order }, true); }
      catch (err) { toast(err.message, true); e.target.disabled = false; }
    };
  }
  hydrate(box);
}
async function loadSubs(floor, fresh) {
  const slot = $('.sub-slot', floor), pid = floor.dataset.post;
  slot.innerHTML = `<div class="sub-list">${skeleton(1, 40)}</div>`;
  try {
    const out = await call('bbs_comments', { post_id: pid, limit: 30 }, fresh);
    slot.innerHTML = out.data.length ? `<div class="sub-list">${out.data.map(c => floorHTML(c, true)).join('')}</div>` : '';
    const b = $('[data-sub]', floor); if (b) b.remove();
    hydrate(slot);
  } catch (e) { slot.innerHTML = ''; toast(e.message, true); }
}
article.addEventListener('click', async e => {
  const floor = e.target.closest('.floor');
  if (e.target.closest('[data-sub]')) return loadSubs(floor);
  if (e.target.closest('[data-cmt]')) {
    if ($('.composer.mini', floor)) return $('.composer.mini textarea', floor).focus();
    $('.floor-acts', floor).insertAdjacentHTML('afterend', `<div class="composer mini"><textarea placeholder="回复这一层…"></textarea><div class="composer-foot"><span>发布前会让你确认</span><span><button class="btn small" data-cancel>取消</button> <button class="btn primary small" data-send>发布</button></span></div></div>`);
    return $('.composer.mini textarea', floor).focus();
  }
  if (e.target.closest('[data-cancel]')) return e.target.closest('.composer').remove();
  if (e.target.closest('[data-send]')) {
    const box = e.target.closest('.composer'), text = $('textarea', box).value.trim();
    if (!text) return toast('还没写内容', true);
    if (!(await confirmBox({ title: '发布这条评论？', body: '会以你的论坛账号公开发布在这一层下面。', quote: text, ok: '发布' }))) return;
    try { await call('bbs_comment', { post_id: floor.dataset.post, body: text }); toast('评论已发布'); box.remove(); loadSubs(floor, true); }
    catch (err) { toast(err.message, true); }
    return;
  }
  const del = e.target.closest('[data-delc]');
  if (del) {
    if (!(await confirmBox({ title: '删除这条评论？', body: '删除后不能恢复。', ok: '删除', danger: true }))) return;
    try { await call('bbs_delete_comment', { post_id: floor.dataset.post, comment_id: del.dataset.delc, confirm: true }); toast('评论已删除'); loadSubs(floor, true); }
    catch (err) { toast(err.message, true); }
    return;
  }
  const re = e.target.closest('[data-reimg]');
  if (re) { const f = re.closest('.figure'); f.classList.remove('failed'); f.innerHTML = '<img alt="">'; imgWatch.observe(f); return; }
  const copy = e.target.closest('[data-copy]');
  if (copy) { navigator.clipboard?.writeText($('code', copy.parentElement).textContent); copy.textContent = '已复制'; setTimeout(() => { copy.textContent = '复制'; }, 1600); return; }
  const fig = e.target.closest('.figure.loaded');
  if (fig) { const lb = $('#lightbox'); $('img', lb).src = $('img', fig).src; lb.classList.add('open'); return; }
  const jump = e.target.closest('[data-jump]');
  if (jump) { e.preventDefault(); state.ctx = [String(state.thread.id), jump.dataset.jump]; location.hash = '#/t/' + jump.dataset.jump; }
});
async function sendReply() {
  const text = $('#replyText').value.trim(), t = state.thread;
  if (!text) return toast('还没写内容', true);
  if (!(await confirmBox({ title: '发布这条回复？', body: `会以你的论坛账号公开回复「${esc(t.title)}」。`, quote: text, ok: '发布回复' }))) return;
  try {
    await call('bbs_reply', { reference: t.id, body: text });
    toast('回复已提交（如需审核，通过后才会公开）'); $('#replyText').value = '';
    paintFloors({ ...(await call('bbs_posts', { reference: t.id, limit: 30, order: 'latest' }, true)), order: 'latest' });
  } catch (e) { toast(e.message, true); }
}

/* 投籽 / 收藏 气泡 */
function popSeed(anchor) {
  const t = state.thread; if (!t) return;
  if (state.voted) return openPop(anchor, '<h6>投籽</h6><p style="padding:4px 10px 10px;color:var(--soft);font-size:14.5px">你已经给这篇帖子投过籽了。</p>');
  openPop(anchor, '<h6>觉得这篇怎么样</h6>' + SEEDS.map(([n, l]) => `<button class="opt" data-n="${n}"><span>${l}</span><span class="num">${n} 籽</span></button>`).join('')
    + '<p style="padding:8px 10px 4px;font-size:12.5px;color:var(--faint)">投出后不能撤回，下一步会再确认一次。</p>');
  $('#pop').onclick = async e => {
    const b = e.target.closest('[data-n]'); if (!b) return;
    const n = +b.dataset.n; closePop();
    if (!(await confirmBox({ title: `投 ${n} 个籽？`, body: `给「${esc(t.title)}」投 <b>${n} 个籽</b>（${SEEDS[n - 1][1]}）。投出后不能撤回。`, ok: `确认投 ${n} 籽` }))) return;
    try {
      const out = await call('bbs_vote', { reference: t.id, votes: n, confirm: true });
      if (out.outcome === 'unknown' || out.data?.outcome === 'unknown') { toast('结果不确定，请到论坛确认，不要重复投', true); return; }
      t.vote_count += n; state.voted = true; paintDock();
      const rs = $('#railSeeds'); if (rs) rs.textContent = fmt(t.vote_count);
      const k = state.threads.get(String(t.id)); if (k) k.vote_count = t.vote_count;
      toast(`已投 ${n} 个籽`);
    } catch (err) { toast(err.message, true); }
  };
}
async function popFav(anchor) {
  const t = state.thread; if (!t) return;
  openPop(anchor, `<h6>收藏到</h6><div class="list" id="favPick">${skeleton(2, 38)}</div>
    <div class="newfolder"><input id="favNew" placeholder="新建收藏夹…" maxlength="20"><button class="btn small" id="favNewBtn">新建并收藏</button></div>
    ${t.is_favorite ? '<button class="opt" id="favOut" style="color:var(--danger)"><span>从收藏中移出</span></button>' : ''}`);
  const done = name => { t.is_favorite = true; state.folders = null; paintDock(); closePop(); toast(`已收藏到「${name}」`); };
  try {
    state.folders = (await call('bbs_favorite_folders', { limit: 30 }, true)).data;
    const pick = $('#favPick'); if (!pick) return;
    pick.innerHTML = state.folders.map(f => `<button class="opt" data-fid="${f.id}" data-name="${esc(f.name)}"><span>${esc(f.name)}</span><small>${f.thread_count} 篇</small></button>`).join('') || '<p style="padding:6px 10px;color:var(--mute);font-size:14px">还没有收藏夹，在下面新建一个。</p>';
    placePop();
    pick.onclick = async e => {
      const b = e.target.closest('[data-fid]'); if (!b) return;
      try { await call('bbs_favorite', { reference: t.id, folder_id: +b.dataset.fid }); done(b.dataset.name); } catch (err) { toast(err.message, true); }
    };
  } catch (e) { const pick = $('#favPick'); if (pick) pick.innerHTML = `<p style="padding:6px 10px;color:var(--danger)">${esc(e.message)}</p>`; }
  const create = async () => {
    const name = $('#favNew').value.trim(); if (!name) return;
    closePop();
    if (!(await confirmBox({ title: '新建收藏夹并收藏？', body: `新建收藏夹「${esc(name)}」，并把这篇帖子放进去。`, ok: '新建并收藏' }))) return;
    try { await call('bbs_favorite_by_name', { reference: t.id, name, confirm_create: true }); done(name); } catch (err) { toast(err.message, true); }
  };
  $('#favNewBtn').onclick = create;
  $('#favNew').onkeydown = e => { if (e.key === 'Enter') create(); e.stopPropagation(); };
  const out = $('#favOut');
  if (out) out.onclick = async () => {
    closePop();
    if (!(await confirmBox({ title: '移出收藏？', body: '这篇帖子会从你的所有收藏夹里移除。', ok: '移出', danger: true }))) return;
    try { await call('bbs_unfavorite', { reference: t.id, confirm: true }); t.is_favorite = false; paintDock(); toast('已移出收藏'); } catch (err) { toast(err.message, true); }
  };
}

/* ==========================================================================
   搜索面板
   ========================================================================== */
const palette = $('#palette'), pInput = $('#paletteInput'), pRes = $('#paletteResults');
const search = { q: '', order: 'relevance', only: 'all', essence: false, hits: [], sel: 0, timer: 0, seq: 0, next: null };
const QUICK = [['#/', '头版', '今天最值得看的'], ['#/feed', '信息流', '全部帖子'], ['#/needs', '需求广场', '大家想要什么'], ['#/fav', '收藏', '我的收藏夹'], ['theme', '切换深色 / 浅色', '']];
function paintFilters() {
  $('#paletteFilters').innerHTML = chips([['relevance', '最相关'], ['latest', '最新'], ['votes', '最多籽'], ['replies', '最多评论']], search.order, 'data-order')
    + '<span class="bar"></span>' + `<button class="chip" data-only aria-pressed="${search.only === 'title'}">只搜标题</button><button class="chip" data-ess aria-pressed="${search.essence}">只看精华</button>`;
}
function openPalette() {
  palette.classList.add('open'); palette.setAttribute('aria-hidden', 'false');
  paintFilters(); if (!search.q) paintHits();
  setTimeout(() => { pInput.focus(); pInput.select(); }, 60);
}
function closePalette() { palette.classList.remove('open'); palette.setAttribute('aria-hidden', 'true'); }
function paintHits(note) {
  if (!search.q) {
    pRes.innerHTML = QUICK.map(([a, t, s], i) => `<div class="hit${i === search.sel ? ' on' : ''}" data-quick="${a}"><h5>${t}</h5><span class="side"></span><p>${s}</p></div>`).join('');
    return;
  }
  if (note) { pRes.innerHTML = `<div class="palette-note">${note}</div>`; return; }
  pRes.innerHTML = search.hits.map((t, i) => `<div class="hit${i === search.sel ? ' on' : ''}" data-hit="${t.id}">
      <h5>${esc(t.title)}</h5><span class="side">${fmt(t.vote_count)} 籽</span>
      ${metaHTML(t, { stats: false })}${t.snippet && !/^[A-Za-z0-9+/=]{60,}$/.test(t.snippet) ? `<p>${esc(t.snippet)}</p>` : ''}</div>`).join('')
    + (search.next != null ? '<div class="palette-note"><button class="btn small" id="moreHits">更多结果</button></div>' : '');
  const more = $('#moreHits'); if (more) more.onclick = () => runSearch(true);
  $('.hit.on', pRes)?.scrollIntoView({ block: 'nearest' });
}
async function runSearch(append) {
  const seq = ++search.seq;
  if (!search.q) { search.hits = []; search.sel = 0; return paintHits(); }
  if (!append) paintHits('搜索中…');
  try {
    const out = await call('bbs_search', { q: search.q, order: search.order, only: search.only, essence: search.essence, limit: 20, offset: append ? search.next : null });
    if (seq !== search.seq) return;
    const list = remember(out.data);
    search.hits = append ? [...search.hits, ...list] : list;
    if (!append) search.sel = 0;
    const meta = out.meta?.search || {};
    search.next = meta.has_more && meta.next_offset != null ? meta.next_offset : null;
    paintHits(search.hits.length ? '' : '没有找到相关帖子。换个说法试试，或者你的账号看不到那个版块。');
  } catch (e) { if (seq === search.seq) paintHits(esc(e.message)); }
}
pInput.oninput = () => { search.q = pInput.value.trim(); search.sel = 0; clearTimeout(search.timer); if (!search.q) return runSearch(); search.timer = setTimeout(runSearch, 480); };
$('#paletteFilters').onclick = e => {
  const b = e.target.closest('.chip'); if (!b) return;
  if (b.dataset.order) search.order = b.dataset.order;
  else if ('only' in b.dataset) search.only = search.only === 'title' ? 'all' : 'title';
  else search.essence = !search.essence;
  paintFilters(); runSearch(); pInput.focus();
};
function pickHit(el) {
  if (!el) return;
  if (el.dataset.quick) { closePalette(); return el.dataset.quick === 'theme' ? toggleTheme() : (location.hash = el.dataset.quick); }
  closePalette(); state.ctx = search.hits.map(t => String(t.id)); location.hash = '#/t/' + el.dataset.hit;
}
pRes.onclick = e => pickHit(e.target.closest('.hit'));
pInput.onkeydown = e => {
  const n = search.q ? search.hits.length : QUICK.length;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (n) { search.sel = (search.sel + (e.key === 'ArrowDown' ? 1 : -1) + n) % n; paintHits(); } }
  else if (e.key === 'Enter') { e.preventDefault(); clearTimeout(search.timer); const on = $('.hit.on', pRes); if (on) pickHit(on); else runSearch(); }
};

/* ==========================================================================
   对话框 / 气泡
   ========================================================================== */
const dialog = $('#dialog'), pop = $('#pop');
let dialogResolve = null;
function openDialog(html, cls = '') {
  const box = $('#dialogBox'); box.className = 'dialog-box glass ' + cls; box.innerHTML = html;
  dialog.classList.add('open'); dialog.setAttribute('aria-hidden', 'false');
}
function closeDialog(result = false) {
  dialog.classList.remove('open'); dialog.setAttribute('aria-hidden', 'true');
  const r = dialogResolve; dialogResolve = null; r?.(result);
}
function confirmBox({ title, body = '', quote, ok = '确认', danger }) {
  if (dialogResolve) closeDialog(false);
  openDialog(`<h3>${title}</h3><p>${body}</p>${quote ? `<div class="quote">${esc(quote)}</div>` : ''}
    <div class="dialog-acts"><button class="btn" data-close>取消</button><button class="btn ${danger ? 'danger' : 'primary'}" data-ok>${ok}</button></div>`);
  setTimeout(() => $('[data-ok]', dialog)?.focus(), 60);
  return new Promise(res => { dialogResolve = res; });
}
dialog.addEventListener('click', e => { if (e.target.closest('[data-ok]')) closeDialog(true); else if (e.target.closest('[data-close]')) closeDialog(false); });
function openPop(anchor, html) {
  pop.innerHTML = html; pop.onclick = null; pop._anchor = anchor;
  pop.classList.add('open'); pop.setAttribute('aria-hidden', 'false');
  placePop();
}
function placePop() {  // 内容变了（比如收藏夹加载完）要重新定位
  const anchor = pop._anchor; if (!anchor || !pop.classList.contains('open')) return;
  const r = anchor.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
  const x = Math.min(innerWidth - w - 12, Math.max(12, r.left + r.width / 2 - w / 2));
  const above = r.top - h - 14 > 8;
  pop.style.left = x + 'px'; pop.style.top = (above ? r.top - h - 14 : r.bottom + 14) + 'px';
  pop.style.transformOrigin = above ? 'bottom center' : 'top center';
}
function closePop() { pop.classList.remove('open'); pop.setAttribute('aria-hidden', 'true'); }
document.addEventListener('pointerdown', e => { if (pop.classList.contains('open') && !pop.contains(e.target) && !pop._anchor?.contains(e.target)) closePop(); });

/* ==========================================================================
   全局交互
   ========================================================================== */
// 打开帖子：点击任意带 data-thread 的元素；上下篇按它所在页面里的顺序
document.addEventListener('click', e => {
  if (e.target.closest('[data-close]')) {
    if (e.target.closest('#reader')) closeReader(); else if (e.target.closest('#palette')) closePalette();
    return;
  }
  const el = e.target.closest('[data-thread]');
  if (!el || e.target.closest('button, a') || el.closest('.dragging') || shelfMoved) return;
  state.ctx = [...new Set($$('[data-thread]', view).map(x => x.dataset.thread))];
  hidePeek();
  location.hash = '#/t/' + el.dataset.thread;
});
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.matches?.('[data-thread],[data-need]')) e.target.click();
});
$('#lightbox').onclick = e => e.currentTarget.classList.remove('open');
$('#openPalette').onclick = openPalette;

// 悬浮预览：先用列表里的摘要；没有摘要（或太短）时，停留片刻再读正文开头（正文有短时缓存）
const peek = $('#peek'); let peekTimer = 0, peekFor = null, peekXY = { clientX: 0, clientY: 0 };
const peekText = new Map();
const goodSnip = t => t && t.snippet && !/^[A-Za-z0-9+/=]{60,}$/.test(t.snippet);
function plain(mdText) {
  return String(mdText || '').replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/```[\s\S]*?```/g, ' ').replace(/[#>*_`|~-]+/g, ' ').replace(/\\(.)/g, '$1').replace(/\s+/g, ' ').trim();
}
function hidePeek() { clearTimeout(peekTimer); peekFor = null; peek.classList.remove('on'); }
function movePeek(e) {
  const w = 360, h = peek.offsetHeight || 200;
  const x = e.clientX + 26 + w > innerWidth ? e.clientX - w - 22 : e.clientX + 26;
  const y = Math.min(innerHeight - h - 14, Math.max(14, e.clientY - 40));
  peek.style.setProperty('--x', x + 'px'); peek.style.setProperty('--y', y + 'px');
}
function paintPeek(t, text) {
  peek.innerHTML = `<h5>${esc(t.title)}</h5><p>${esc(text)}</p><div class="tags">${badges(t)}${(t.topics || []).slice(0, 3).map(x => `<span class="badge line">${esc(x.name)}</span>`).join('')}</div>
    <div class="meta" style="margin-top:12px"><span class="stat seed"><span class="num">${fmt(t.vote_count)}</span>籽</span><i class="sep"></i><span class="stat"><span class="num">${fmt(t.post_count)}</span>回复</span><i class="sep"></i><span class="stat"><span class="num">${fmt(t.view_count)}</span>阅</span></div>`;
  peek.classList.add('on'); movePeek(peekXY);
}
if (matchMedia('(hover:hover) and (pointer:fine)').matches) {
  view.addEventListener('pointermove', e => {
    peekXY = { clientX: e.clientX, clientY: e.clientY };
    const el = e.target.closest('.row[data-thread], .post[data-thread], .card[data-thread]');
    if (!el || e.target.closest('button') || document.querySelector('.shelf.dragging')) return hidePeek();
    movePeek(e);
    if (peekFor === el) return;
    hidePeek(); peekFor = el;
    const id = el.dataset.thread, t = state.threads.get(id);
    if (!t) return;
    const quick = goodSnip(t) && t.snippet.length >= 110 && !el.classList.contains('post');
    peekTimer = setTimeout(async () => {
      if (peekFor !== el) return;
      if (quick) return paintPeek(t, t.snippet);
      if (t.can_view_content === false) return paintPeek(t, '你的账号看不了这篇的正文。');
      let text = peekText.get(id);
      if (!text) {
        if (goodSnip(t)) paintPeek(t, t.snippet);
        try {
          const d = (await call('bbs_thread', { reference: id })).data;
          text = d.content_markdown == null ? '你的账号看不了这篇的正文。' : [...plain(d.content_markdown)].slice(0, 260).join('') + '…';
          peekText.set(id, text);
        } catch (_) { text = goodSnip(t) ? t.snippet : ''; }
      }
      if (peekFor === el && text) paintPeek(t, text);
    }, quick ? 260 : 420);
  });
  view.addEventListener('pointerleave', hidePeek);
  // 玻璃上的高光跟着鼠标走；头条卡片轻微倾斜；背景光有一点视差
  let raf = 0;
  document.addEventListener('pointermove', e => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const s = e.target.closest?.('.spot');
      if (s) { const r = s.getBoundingClientRect(); s.style.setProperty('--mx', e.clientX - r.left + 'px'); s.style.setProperty('--my', e.clientY - r.top + 'px'); }
      const hero = e.target.closest?.('.hero');
      if (hero) { const r = hero.getBoundingClientRect(); hero.style.setProperty('--ry', ((e.clientX - r.left) / r.width - .5) * 3.2 + 'deg'); hero.style.setProperty('--rx', ((e.clientY - r.top) / r.height - .5) * -3.2 + 'deg'); }
      $$('.aurora i').forEach((b, i) => { b.style.setProperty('--px', (e.clientX / innerWidth - .5) * (i + 1) * -18); b.style.setProperty('--py', (e.clientY / innerHeight - .5) * (i + 1) * -18); });
    });
  }, { passive: true });
  document.addEventListener('pointerout', e => { const h = e.target.closest?.('.hero'); if (h && !h.contains(e.relatedTarget)) { h.style.setProperty('--rx', '0deg'); h.style.setProperty('--ry', '0deg'); } });
}
// 横向拖动
let shelfMoved = false;
function dragScroll(el) {
  if (!el) return;
  let down = false, x0 = 0, s0 = 0;
  el.addEventListener('pointerdown', e => { if (e.pointerType === 'touch') return; down = true; x0 = e.clientX; s0 = el.scrollLeft; shelfMoved = false; });
  addEventListener('pointermove', e => { if (!down) return; const dx = e.clientX - x0; if (Math.abs(dx) > 6) { shelfMoved = true; el.classList.add('dragging'); } el.scrollLeft = s0 - dx; });
  addEventListener('pointerup', () => { if (!down) return; down = false; el.classList.remove('dragging'); setTimeout(() => { shelfMoved = false; }, 0); });
  el.addEventListener('wheel', e => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && e.shiftKey) { el.scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false });
}
// 导航：向下滚收起，向上滚出现；标签下的滑块
const nav = $('#nav'); let lastY = 0;
addEventListener('scroll', () => { const y = scrollY; nav.classList.toggle('is-hidden', y > 240 && y > lastY); lastY = y; hidePeek(); }, { passive: true });
function movePill() {
  const cur = $('#tabs a[aria-current=true]'), pill = $('.tab-pill');
  pill.style.opacity = cur ? 1 : 0;
  if (!cur) return;
  pill.style.width = cur.offsetWidth + 'px'; pill.style.transform = `translateX(${cur.offsetLeft}px)`;
}
addEventListener('resize', movePill);
// 主题
function toggleTheme() {
  const set = () => { const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = t; localStorage.setItem('prism-theme', t); };
  document.startViewTransition ? document.startViewTransition(set) : set();
}
$('#themeBtn').onclick = toggleTheme;
// 键盘
addEventListener('keydown', e => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); return palette.classList.contains('open') ? closePalette() : openPalette(); }
  if (e.key === 'Escape') {
    if ($('#lightbox').classList.contains('open')) return $('#lightbox').classList.remove('open');
    if (pop.classList.contains('open')) return closePop();
    if (dialog.classList.contains('open')) return closeDialog(false);
    if (palette.classList.contains('open')) return closePalette();
    if (reader.classList.contains('open')) return closeReader();
    return;
  }
  if (typing || e.ctrlKey || e.metaKey || e.altKey || dialog.classList.contains('open') || palette.classList.contains('open')) return;
  if (e.key === '/') { e.preventDefault(); return openPalette(); }
  if (reader.classList.contains('open')) {
    const k = e.key.toLowerCase();
    if (k === 'j') step(1); else if (k === 'k') step(-1);
    else if (k === 'v') popSeed($('[data-act=vote]', dock)); else if (k === 'f') popFav($('[data-act=fav]', dock));
    else if (k === 'r') { e.preventDefault(); focusReply(); }
  } else if ('1234'.includes(e.key)) location.hash = ['#/', '#/feed', '#/needs', '#/fav'][+e.key - 1];
});

/* ==========================================================================
   作者主页（qc 0.4 的 bbs_user：TA 发的帖子 / TA 投过籽的帖子）
   ========================================================================== */
let userWatch;
function userPage(uid) {
  const u = { action: 'threads', order: 'latest', items: [], next: 0, more: true, busy: false };
  const name = users.get(uid) || '';
  view.innerHTML = `
    <div class="page-head author-head" data-reveal>
      <div class="author-id">${avatar(name || '?', 'xl')}<div><p class="eyebrow"><span class="num">AUTHOR</span>作者主页</p><h1 id="uName">${esc(name || '作者')}</h1></div></div>
      <ul class="pulse" id="uPulse"></ul>
    </div>
    <div class="toolbar" id="uBar" data-reveal style="--i:1"></div>
    <div class="feed" id="uList"></div><div class="sentinel" id="uMore"></div>`;
  if (setup?.qc?.unsupported?.includes('bbs_user')) {
    $('#uList').innerHTML = `<div class="empty"><h3>作者主页需要 qc 0.4.0 以上</h3><p>你现在的版本是 ${esc(setup.qc.version)}，升级后就能用。</p><p style="margin-top:18px"><button class="btn primary" id="uUpd">怎么升级</button></p></div>`;
    $('#uUpd').onclick = () => updateDialog(setup);
    return;
  }
  const bar = () => {
    $('#uBar').innerHTML = chips([['threads', 'TA 发的帖子'], ['voted', 'TA 投过籽的']], u.action, 'data-act')
      + (u.action === 'threads' ? '<span class="label">排序</span>' + chips([['latest', '最新'], ['votes', '最多籽'], ['replies', '最多评论'], ['replied', '最近回复']], u.order, 'data-order') : '');
  };
  const pulse = () => {
    if (u.action !== 'threads') { $('#uPulse').innerHTML = `<li><span class="num">${u.items.length}${u.more ? '+' : ''}</span><small>投过籽、你也能看的帖子</small></li>`; return; }
    const seeds = u.items.reduce((a, t) => a + (t.vote_count || 0), 0), ess = u.items.filter(t => t.is_essence).length;
    $('#uPulse').innerHTML = [[u.items.length + (u.more ? '+' : ''), '篇帖子'], [fmt(seeds) + (u.more ? '+' : ''), '个籽'], [ess + (u.more ? '+' : ''), '篇精华']]
      .map(([n, l]) => `<li><span class="num">${n}</span><small>${l}</small></li>`).join('');
  };
  bar();
  $('#uBar').onclick = e => {
    const b = e.target.closest('.chip'); if (!b) return;
    if (b.dataset.act) u.action = b.dataset.act; else u.order = b.dataset.order;
    bar(); reset();
  };
  const reset = () => { u.items = []; u.next = 0; u.more = true; $('#uList').innerHTML = ''; load(); };
  async function load() {
    if (u.busy || !u.more || state.view !== 'user') return;
    u.busy = true;
    $('#uMore').innerHTML = skeleton(2, 150);
    const key = u.action + '|' + u.order;
    try {
      const out = await call('bbs_user', { user_id: +uid, action: u.action, order: u.action === 'threads' ? u.order : null, limit: 20, offset: u.next || null });
      if (state.view !== 'user' || key !== u.action + '|' + u.order) return;
      const list = remember(out.data);
      if (u.action === 'threads' && list[0]?.author?.username) { const n = list[0].author.username.trim(); $('#uName').textContent = n; users.set(uid, n); const av = $('.author-id .avatar'); if (av) av.outerHTML = avatar(n, 'xl'); }
      $('#uList').insertAdjacentHTML('beforeend', list.map((t, i) => postHTML(t, i)).join(''));
      u.items.push(...list);
      const meta = out.meta?.list || {};
      u.more = !!meta.has_more && meta.next_offset != null;
      u.next = meta.next_offset;
      $('#uMore').textContent = u.more ? '' : (u.items.length ? '到底了' : (u.action === 'threads' ? 'TA 还没有你能看到的帖子' : '没有你能看到的投籽记录'));
      pulse();
    } catch (e) {
      $('#uMore').innerHTML = failHTML(e, true);
      $('#uMore [data-retry]').onclick = () => { u.busy = false; load(); };
    } finally { u.busy = false; }
  }
  userWatch?.disconnect();
  userWatch = new IntersectionObserver(en => en[0].isIntersecting && load(), { rootMargin: '600px' });
  userWatch.observe($('#uMore'));
  reset();
}

/* ==========================================================================
   路由
   ========================================================================== */
const VIEWS = { '/': ['front', front], '/feed': ['feed', feed], '/needs': ['needs', needs], '/fav': ['fav', fav] };
function show(path) {
  const um = path.match(/^\/u\/(\d+)$/);
  const [name, fn] = um ? ['user', () => userPage(um[1])] : (VIEWS[path] || VIEWS['/']);
  state.view = name; state.viewHash = '#' + (um || VIEWS[path] ? path : '/');
  $$('#tabs a').forEach(a => a.setAttribute('aria-current', a.dataset.tab === name));
  movePill(); hidePeek(); scrollTo(0, 0); nav.classList.remove('is-hidden');
  fn();
}
function route() {
  const path = location.hash.replace(/^#/, '') || '/';
  const m = path.match(/^\/t\/(\d+)/);
  if (m) { if (!state.view) show('/'); return openReader(m[1]); }
  closeReader(false);
  if (state.viewHash !== '#' + path || !state.view) show(path);
}
addEventListener('hashchange', () => { if (appStarted) route(); });

/* ==========================================================================
   准备页：没装 qc / 连不上 / 版本太旧 / 没登录 时，挡在页面前面一步步带过去
   ========================================================================== */
const gate = $('#gate'), gateBox = $('#gateBox');
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
let setup = null, loginSeq = 0, appStarted = false;
const stepsHTML = list => `<ol class="steps">${list.map((t, i) => `<li><span class="num">${i + 1}</span><div>${t}</div></li>`).join('')}</ol>`;
const cmdHTML = cmd => `<div class="cmd"><code>${esc(cmd)}</code><button class="btn small" data-copy-cmd="${esc(cmd)}">复制</button></div>`;
function gateHead(eyebrow, title, lede) {
  return `<p class="eyebrow"><span class="num">${eyebrow}</span>准备</p><h2>${title}</h2>${lede ? `<p class="lede">${lede}</p>` : ''}`;
}
async function fetchStatus(recheck) {
  const r = await fetch('/api/status', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Prism-Token': TOKEN }, body: JSON.stringify({ recheck }) });
  return r.json();
}
function paintAccount(st) {
  const acc = $('#account');
  acc.classList.remove('ok', 'bad');
  if (st.stage === 'ready') {
    acc.classList.add('ok');
    const latest = st.auth?.latest_version, old = newer(latest, st.qc.version);
    acc.classList.toggle('upd', old);
    $('b', acc).textContent = old ? `qc ${st.qc.version} · 可升级 ${latest}` : `已连接 · qc ${st.qc.version}`;
    acc.title = old ? '点击查看怎么升级' : '论坛连接正常';
    if (old && !sessionStorage.getItem('prism-upd-' + latest)) {
      sessionStorage.setItem('prism-upd-' + latest, '1');
      setTimeout(() => toast(`官方 qc 有新版本 ${latest}（你现在是 ${st.qc.version}），点右上角查看怎么升级`), 1500);
    }
  } else {
    acc.classList.add('bad');
    $('b', acc).textContent = { missing: '未安装 qc', broken: '连接失败', outdated: 'qc 需升级', login: '未登录' }[st.stage] || '未就绪';
    acc.title = '点击查看怎么处理';
  }
}
function newer(a, b) {  // a 比 b 新？按数字逐段比较
  if (!a || !b) return false;
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); }
  return false;
}
function updateDialog(st) {
  const latest = st.auth?.latest_version;
  openDialog(`<h3>升级官方 qc：${esc(st.qc.version)} → ${esc(latest)}</h3>
    <p>新版本通常会修问题、加功能。升级不影响登录，也不影响彩虹棱镜里的任何东西。</p>
    ${stepsHTML(['打开终端（Windows 用 PowerShell，Mac 用「终端」），运行下面的命令，按提示确认：' + cmdHTML('qc update'), '升级完成后点下面的按钮，彩虹棱镜会切换到新版本。'])}
    <div class="dialog-acts"><button class="btn" data-close>以后再说</button><button class="btn primary" data-upd-done>我升级好了</button></div>`, 'wide');
  $('[data-upd-done]', dialog).onclick = async e => {
    e.target.disabled = true; e.target.textContent = '检测中…';
    const now = await checkSetup(true); closeDialog();
    if (now.stage === 'ready') toast(newer(now.auth?.latest_version, now.qc.version) ? `还是 ${now.qc.version}，升级好像没有成功` : `已切换到 qc ${now.qc.version}`, newer(now.auth?.latest_version, now.qc.version));
  };
}
dialog.addEventListener('click', async e => {
  const c = e.target.closest('[data-copy-cmd]');
  if (c) { try { await navigator.clipboard.writeText(c.dataset.copyCmd); c.textContent = '已复制'; } catch (_) { c.textContent = '请手动复制'; } setTimeout(() => { c.textContent = '复制'; }, 1600); }
});
async function checkSetup(recheck) {
  try { setup = await fetchStatus(recheck); }
  catch (e) { setup = { stage: 'down', error: String(e) }; }
  paintAccount(setup);
  if (setup.stage === 'ready') { hideGate(); startApp(); }
  else showGate(setup);
  return setup;
}
function hideGate() { gate.classList.remove('open'); gate.setAttribute('aria-hidden', 'true'); document.body.classList.remove('gated'); }
function showGate(st) {
  loginSeq++;
  gate.classList.add('open'); gate.setAttribute('aria-hidden', 'false'); document.body.classList.add('gated');
  const os = st.platform === 'darwin' || (!st.platform && IS_MAC) ? 'macos' : 'windows';
  const recheck = '<button class="btn primary" data-recheck>我弄好了，重新检测</button>';
  const guide = st.install?.guide || 'https://www.quantclass.cn/MCP';
  let html;
  if (st.stage === 'missing') {
    const tabs = [['windows', 'Windows'], ['macos', 'macOS']];
    html = gateHead('01', '先装好官方的 qc', '彩虹棱镜通过官方工具 <code>qc</code> 读论坛，用的是你自己的账号和权限。装一次就好，大约两分钟。')
      + `<div class="os-tabs">${tabs.map(([k, l]) => `<button class="chip" data-os="${k}" aria-pressed="${k === os}">${l}</button>`).join('')}</div>`
      + tabs.map(([k]) => `<div class="os-pane" data-pane="${k}" ${k === os ? '' : 'hidden'}>${stepsHTML([
        k === 'windows' ? '打开 <b>PowerShell</b>：按 Win 键，输入 PowerShell，回车。' : '打开<b>终端</b>：按 ⌘ 空格，输入「终端」，回车。',
        '粘贴下面这行命令，回车，按提示完成（问线路时国内选 cn）：' + cmdHTML(st.install?.[k] || ''),
        k === 'windows' ? '装好后回到这里，点下面的按钮。如果仍提示未安装，关掉彩虹棱镜窗口重新打开一次。' : '装好后回到这里，点下面的按钮。官方安装脚本目前只支持 Apple 芯片（M1 及以后）的 Mac。',
      ])}</div>`).join('')
      + `<div class="gate-acts">${recheck}<a class="btn" href="${esc(guide)}" target="_blank" rel="noopener">官方接入指南 ↗</a></div>`;
  } else if (st.stage === 'outdated') {
    html = gateHead('01', '你的 qc 版本有点旧', `当前 qc ${esc(st.qc?.version || '')} 缺少彩虹棱镜需要的工具：${esc((st.qc?.missing || []).join('、'))}。升级一下就好。`)
      + stepsHTML(['打开终端（Windows 用 PowerShell），运行：' + cmdHTML('qc update'), '升级完成后点下面的按钮。'])
      + `<div class="gate-acts">${recheck}</div>`;
  } else if (st.stage === 'login') {
    const unwritable = st.auth && st.auth.credential_store_writable === false;
    html = gateHead('02', '登录量化小论坛', '彩虹棱镜不碰你的密码。登录在论坛官网完成，凭据由官方 qc 保存在你自己的电脑上。')
      + (unwritable
        ? `<div class="notice">这台电脑的系统凭据库目前不能写入，网页里没法完成登录。请在终端运行下面的命令，按提示登录后回来点「重新检测」。${cmdHTML('qc auth login')}</div><div class="gate-acts">${recheck}</div>`
        : `<div id="loginArea"><div class="gate-acts"><button class="btn primary" id="loginStart">开始登录</button></div></div>
           <details class="alt"><summary>网页登录不成功？</summary><p>在终端（Windows 用 PowerShell）运行下面的命令，按提示登录，再回来点「重新检测」。</p>${cmdHTML('qc auth login')}<div class="gate-acts">${recheck}</div></details>`);
  } else {
    const err = st.error || '';
    html = gateHead('!', '没能连上本机的 qc', '彩虹棱镜找到了 qc，但没能把它启动起来。')
      + `<div class="notice"><code>${esc(err.replace(/^qc_failed: /, ''))}</code></div>`
      + stepsHTML(['在终端运行下面的命令，看看诊断报告里哪一项不正常：' + cmdHTML('qc doctor'), '处理好后点下面的按钮；还是不行就重新运行一次官方安装命令。'])
      + `<div class="gate-acts">${recheck}<a class="btn" href="${esc(guide)}" target="_blank" rel="noopener">官方接入指南 ↗</a></div>`;
  }
  gateBox.innerHTML = html;
  const start = $('#loginStart'); if (start) start.onclick = startLogin;
}
gate.addEventListener('click', async e => {
  const c = e.target.closest('[data-copy-cmd]');
  if (c) { try { await navigator.clipboard.writeText(c.dataset.copyCmd); c.textContent = '已复制'; } catch (_) { c.textContent = '请手动复制'; } setTimeout(() => { c.textContent = '复制'; }, 1600); return; }
  const os = e.target.closest('[data-os]');
  if (os) { $$('[data-os]', gate).forEach(b => b.setAttribute('aria-pressed', b === os)); $$('[data-pane]', gate).forEach(p => { p.hidden = p.dataset.pane !== os.dataset.os; }); return; }
  const r = e.target.closest('[data-recheck]');
  if (r) { r.disabled = true; r.textContent = '检测中…'; await checkSetup(true); }
});
/* 网页内设备码登录：auth_login_start 拿授权页和验证码，auth_login_wait 等你在浏览器里批准 */
function pick(obj, re) {  // 在返回结果里找字段（兼容 qc 不同版本的字段名）
  let hit;
  (function walk(o) { if (!o || typeof o !== 'object' || hit !== undefined) return; for (const [k, v] of Object.entries(o)) { if (re.test(k) && (typeof v === 'string' || typeof v === 'number')) { hit = v; return; } walk(v); } })(obj);
  return hit;
}
async function startLogin() {
  const seq = ++loginSeq, area = $('#loginArea');
  area.innerHTML = '<div class="skel" style="height:120px"></div>';
  let out;
  try { out = await post('/api/call', { tool: 'auth_login_start', args: {} }); } catch (e) { out = { ok: false, error: { message: String(e) } }; }
  if (seq !== loginSeq) return;
  if (!out.ok) {
    const code = out.error?.code;
    area.innerHTML = `<div class="notice">${esc(code === 'credential_store_unwritable' ? '这台电脑的系统凭据库不能写入，请用下面「网页登录不成功？」里的终端命令登录。' : (out.error?.message || '没能开始登录'))}</div><div class="gate-acts"><button class="btn primary" id="loginStart">再试一次</button></div>`;
    $('#loginStart').onclick = startLogin;
    return;
  }
  const url = pick(out, /verification_uri_complete/i) || pick(out, /verification_ur[il]|auth.*url|^url$/i);
  const userCode = pick(out, /user_code|^code$/i);
  const expires = +(pick(out, /expires_in/i) || 600);
  const deadline = Date.now() + expires * 1000;
  area.innerHTML = `
    <div class="login-card">
      ${userCode ? `<div class="login-code"><small>验证码</small><b class="num">${esc(userCode)}</b><button class="btn small" data-copy-cmd="${esc(userCode)}">复制</button></div>` : ''}
      ${stepsHTML([
        url ? `打开授权页：<a href="${esc(url)}" target="_blank" rel="noopener" id="loginUrl">${esc(url)}</a>` : '按照 qc 的提示打开授权页。',
        userCode ? '在授权页填入上面的验证码，<b>勾选「论坛」</b>，点批准。' : '在授权页<b>勾选「论坛」</b>，点批准。',
        '批准后这里会自动进入彩虹棱镜，不用刷新。',
      ])}
      <p class="wait"><i></i><span id="loginWait">等待你在浏览器里批准…</span></p>
    </div>`;
  if (url) window.open(url, '_blank', 'noopener');
  while (seq === loginSeq && Date.now() < deadline) {
    let w;
    try { w = await post('/api/call', { tool: 'auth_login_wait', args: { timeout_seconds: 15 } }); } catch (e) { w = { ok: false, error: { code: 'network', message: String(e) } }; }
    if (seq !== loginSeq) return;
    const code = String(w.error?.code || pick(w.data, /status|state/i) || '');
    if (w.ok && (pick(w.data, /logged_in/i) === undefined ? !/pending|progress|wait|slow/i.test(code) : w.data.logged_in !== false)) break;
    if (!w.ok && !/pending|progress|wait|slow/i.test(code)) await new Promise(r => setTimeout(r, 1500));
    if (/expired|denied|cancel|not_started/i.test(code)) {
      area.innerHTML = `<div class="notice">${esc(w.error?.message || '这次登录已失效或被取消。')}</div><div class="gate-acts"><button class="btn primary" id="loginStart">重新开始</button></div>`;
      $('#loginStart').onclick = startLogin;
      return;
    }
    const left = Math.max(0, Math.round((deadline - Date.now()) / 60000));
    const tip = $('#loginWait'); if (tip) tip.textContent = `等待你在浏览器里批准…（验证码约 ${left} 分钟内有效）`;
  }
  if (seq !== loginSeq) return;
  const st = await checkSetup(true);
  if (st.stage === 'ready') toast('登录成功，欢迎来到彩虹棱镜');
  else if (st.stage === 'login' && Date.now() >= deadline) toast('验证码过期了，请重新开始登录', true);
}
$('#account').addEventListener('click', () => {
  if (!setup) return;
  if (setup.stage !== 'ready') return showGate(setup);
  if (newer(setup.auth?.latest_version, setup.qc.version)) updateDialog(setup);
});

function startApp() {
  if (appStarted) { state.view = null; route(); return; }
  appStarted = true;
  route(); setTimeout(movePill, 80); document.fonts?.ready.then(movePill);
}
(function boot() {
  if (IS_MAC) { const k = $('.search-trigger kbd'); if (k) k.textContent = '⌘ K'; }
  checkSetup(false);
})();
})();
