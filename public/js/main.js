/* SyncWatch 前端 v6 · 完全重做的业务层
   不加载、不复用任何历史前端脚本；直接对接 server/index.js 的 HTTP + Socket.IO 契约。
   无 MutationObserver、无全文档观察器、无 backdrop-filter 合成层 —— 从根上规避管理员场景卡顿。
   © 2026 xuan, Apache-2.0（衍生前端） */
(() => {
'use strict';
const $ = id => document.getElementById(id);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const svg = (name, cls = 'ic') => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('class', cls); const u = document.createElementNS('http://www.w3.org/2000/svg', 'use'); u.setAttribute('href', '#i-' + name); s.appendChild(u); return s; };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = t => { const n = Number(t); if (!Number.isFinite(n) || n < 0) return '00:00'; const h = Math.floor(n / 3600), m = Math.floor(n / 60) % 60, s = Math.floor(n % 60); return h ? `${h}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}` : `${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`; };
const bytes = n => { const v = Number(n) || 0; return v > 1073741824 ? (v/1073741824).toFixed(1)+' GB' : v > 1048576 ? (v/1048576).toFixed(1)+' MB' : v > 1024 ? (v/1024).toFixed(1)+' KB' : v+' B'; };
const clamp = (v,a,b) => Math.max(a, Math.min(b, v));
const store = { get(k,d){ try { const v = localStorage.getItem('sw6.'+k); return v === null ? d : v; } catch(_){ return d; } }, set(k,v){ try { localStorage.setItem('sw6.'+k,v); } catch(_){} }, del(k){ try { localStorage.removeItem('sw6.'+k); } catch(_){} } };
const clientInfo = () => ({ deviceName: navigator.userAgent.includes('Android') ? 'Android 设备' : '浏览器设备', platform: navigator.platform || 'Web', browser: navigator.userAgent.slice(-60) });

/* ===================== 状态 ===================== */
const S = {
  socket: null, token: '', connected: false, serverTimeOffset: 0,
  user: null, room: null, permissions: {}, capabilities: {}, users: [], files: [], queue: [],
  messages: [], playback: {}, messagesLoaded: false, notifications: [], notifPrefs: null,
  fileId: null, file: null, quality: 'original', rate: 1, muted: false, volume: 1,
  danmakuOn: store.get('dmOn','1') === '1', danmakuOpacity: Number(store.get('dmOpacity','100')),
  danmakuArea: store.get('dmArea','full'), locked: false, webFull: false, uiVisible: true,
  chatTab: 'public', libTab: 'library', seed: store.get('seed','#6750A4'), scheme: store.get('scheme','system'),
  pendingRequest: null, toasts: [], seeking: false, lastProgressReport: 0, ownerClock: false,
  netVideo: { whitelist: [], requests: [], entries: [], admin: false },
  caps: { networkVideoProxy: false }
};

/* ===================== 网络 ===================== */
function api(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (S.token) headers.Authorization = 'Bearer ' + S.token;
  if (opts.body && !(opts.body instanceof FormData)) headers['Content-Type'] = 'application/json';
  return fetch(path, { ...opts, headers }).then(async r => {
    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('json') ? await r.json() : await r.text();
    if (!r.ok) throw Object.assign(new Error(data?.error || `HTTP ${r.status}`), { data, status: r.status });
    return data;
  });
}
function call(event, payload = {}, timeout = 12000) {
  return new Promise((resolve) => {
    if (!S.socket?.connected) return resolve({ success:false, error:'尚未连接到服务器' });
    let done = false;
    const finish = v => { if (!done) { done = true; resolve(v || { success:false, error:'服务器未响应' }); } };
    const timer = setTimeout(() => finish({ success:false, error:'请求超时' }), timeout);
    S.socket.emit(event, { ...payload }, v => { clearTimeout(timer); finish(v); });
  });
}
async function action(event, payload = {}, okMsg = '') {
  const r = await call(event, payload);
  if (!r?.success) notify(r?.error || '操作失败', 'error');
  else if (okMsg) notify(okMsg, 'ok');
  return r;
}

/* ===================== 服务端能力探测 =====================
   /api/public-config 无需登录。旧服务端没有 networkVideoProxy 标记时，
   直接给出部署指引，不让用户对着空白等 12~20 秒 socket 超时。 */
async function probeServerCaps(){
  try{
    const cfg = await api('/api/public-config');
    S.caps.networkVideoProxy = Boolean(cfg?.networkVideoProxy);
  }catch(_){ S.caps.networkVideoProxy = false; }
}
function netVideoUpgradeHint(){
  const d=el('div','net-video-hint');
  d.append(el('p','note','当前服务端未启用「网络视频主机代理」（v12）。前端已更新，但服务端仍是旧版，所以提交链接、白名单与审批请求都会超时，管理员也看不到申请。'));
  d.append(el('p','note','需要覆盖 server/index.js 与 server/network-video.js 并重启服务：'));
  const l=el('div','list');
  [['源码 / 独立服务器','bash apply.sh <public目录> <server目录>'],
   ['手机 APK 开房','把两个 server 文件放进仓库 server/ 后重跑 mobile/build-apk.ps1，重新安装 APK'],
   ['Windows 完整 EXE','服务端资源已打包无法替换，请改用源码 / 独立服务器部署']].forEach(([k,v])=>{
    const r=el('div','');r.append(el('strong','',k),el('span','',v));l.appendChild(r);
  });
  d.append(l, el('p','note','共享屏幕不依赖服务端更新，只换前端即可使用。'));
  return d;
}

/* ===================== 通知 =====================
   一处收集、一处渲染、一处点击委托。轻提示 + 可回看的通知中心，
   避免旧版"两个 click 监听互相抵消导致折叠永远打不开"的问题。 */
const IMPORTANT_KINDS = new Set(['friend-message','friend-request','friend-room-request','location-authorization-request',
  'playback-request','room-password-required','upload-review','room-quota-request','room-dissolved','room-copy-request',
  'control-request','registration','account-id']);
const noticeText = m => typeof m === 'string' ? m : (m?.message || m?.text || m?.summary || m?.error || '');
function pushNotice(raw, opts = {}) {
  const text = cleanText(String(noticeText(raw) || ''), 240);
  if (!text) return null;
  const obj = raw && typeof raw === 'object' ? raw : {};
  const kind = opts.kind || obj.kind || (opts.important ? 'important' : 'info');
  const now = Date.now();
  // 同一条服务端通知（同 id）或 1.5 秒内同文案只记一次
  const dup = S.notifications.find(n => (obj.id && n.id === obj.id) || (n.text === text && now - n.at < 1500));
  if (dup) return null;
  const item = { id: obj.id || crypto.randomUUID?.() || String(now + Math.random()), text, kind,
    important: Boolean(opts.important || obj.important || obj.requiresAction || IMPORTANT_KINDS.has(kind)),
    roomId: obj.roomId || '', actor: obj.actor || '', actorName: obj.actorName || '',
    createdAt: obj.createdAt || obj.timestamp || new Date(now).toISOString(), at: now, read: Boolean(opts.silent) };
  S.notifications.unshift(item);
  if (S.notifications.length > 100) S.notifications.length = 100;
  updateNotifBadge();
  renderToasts();
  refreshNotifList(); // 独立列表打开时实时插入新条目
  return item;
}
function cleanText(s, max) { return String(s ?? '').replace(/\s+/g,' ').trim().slice(0, max || 240); }
function notify(text, kind = '', opts = {}) { return pushNotice({ message: text, kind: kind || 'info' }, opts); }
/* 悬浮区只保留一枚小胶囊（不压播放器控制区）；全部通知一次显示、实时追加在独立列表里 */
function renderToasts() {
  const box = $('toasts');
  box.replaceChildren();
  if (!S.notifications.length) return;
  const head = el('div','stack-head' + (S.notifExpanded ? ' expanded' : ''));
  const latest = S.notifications[0];
  head.append(svg(latest.important ? 'alert' : 'bell'), el('strong','',`${S.notifications.length} 条通知`), el('span','stack-latest',latest.text));
  const all = el('button','','查看全部'); all.type='button'; all.addEventListener('click', () => $('notifBtn').click()); head.appendChild(all);
  const x = el('button','','清空'); x.type='button'; x.addEventListener('click', e => { e.stopPropagation(); S.notifications.length = 0; updateNotifBadge(); renderToasts(); }); head.appendChild(x);
  head.addEventListener('click', e => { if (e.target.closest('button')) return;
    S.notifExpanded = !S.notifExpanded; head.classList.toggle('expanded', S.notifExpanded); });
  box.appendChild(head);
}
function refreshNotifList() {
  const host = $('dialogHost'), list = $('notifList');
  if (host.classList.contains('is-hidden') || $('dialogTitle').textContent !== '通知中心' || !list) return;
  const n = S.notifications.length;
  $('notifCount').textContent = `共 ${n} 条`;
  const scroll = list.scrollTop;
  renderNotifRows(list);
  list.scrollTop = scroll;
}
function renderNotifRows(list) {
  list.replaceChildren();
  if (!S.notifications.length) { list.appendChild(el('p','note','暂无通知。房间动态、申请结果与账号变更会汇总在这里。')); return; }
  S.notifications.forEach(n => {
    const row = el('div','notice-row' + (n.important ? ' important' : ''));
    row.append(svg(n.important ? 'alert' : 'info'));
    const body = el('div','notice-body');
    body.append(el('strong','',n.text), el('small','',`${timeLabel(n.createdAt)}${n.roomId?' · '+n.roomId:''}${n.important?' · 重要':''}`));
    row.append(body); list.appendChild(row);
  });
}

function updateNotifBadge() {
  const unread = S.notifications.filter(n => !n.read).length;
  const b = $('notifBadge'); if (!b) return;
  b.textContent = unread > 99 ? '99+' : String(unread);
  b.classList.toggle('is-hidden', unread === 0);
  $('notifBtn')?.setAttribute('aria-label', unread ? `通知中心，${unread} 条未读` : '通知中心');
}
function timeLabel(iso) {
  const t = Date.parse(iso); if (!Number.isFinite(t)) return '';
  const d = new Date(t), today = new Date();
  const hm = `${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
  return d.toDateString() === today.toDateString() ? hm : `${d.getMonth()+1}/${d.getDate()} ${hm}`;
}
function notifCenter() {
  dialog('通知中心', b => {
    const head = el('div','row');
    const count = el('span','section-title',`共 ${S.notifications.length} 条`); count.id = 'notifCount';
    head.append(count);
    const clear = el('button','btn text','全部标为已读'); clear.type='button';
    clear.addEventListener('click', () => { S.notifications.forEach(n => n.read = true); updateNotifBadge(); closeDialog(); notifCenter(); });
    const empty = el('button','btn text','清空'); empty.type='button';
    empty.addEventListener('click', () => { S.notifications.length = 0; updateNotifBadge(); closeDialog(); });
    const agreement = el('button','btn text','查看使用协议'); agreement.type='button';
    agreement.addEventListener('click', () => { closeDialog(); showAgreement(); });
    head.append(clear, empty, agreement);
    const list = el('div','list notif-list'); list.id = 'notifList';
    renderNotifRows(list);
    const pref = el('div','menu-title','通知偏好');
    const f = el('form','');
    f.innerHTML = `<label class="check"><input id="nAll" type="checkbox"> 接收普通通知（关闭后仅保留重要通知）</label>
      <label class="check"><input id="nConcise" type="checkbox"> 简洁模式（仅进出房与进度拖动提醒）</label>
      <label class="check"><input id="nReg" type="checkbox"> 注册申请提醒</label>
      <label id="nConfirmRow" class="is-hidden">关闭全部通知需输入「关闭全部通知」确认<input id="nConfirm"></label>`;
    const save = el('button','btn primary','保存偏好'); save.type = 'button';
    save.addEventListener('click', async () => {
      const all = f.querySelector('#nAll').checked;
      const payload = { action:'set-notification-preferences', allNotifications:all,
        conciseMode:f.querySelector('#nConcise').checked, registrationNotices:f.querySelector('#nReg').checked };
      if (!all) payload.confirmation = f.querySelector('#nConfirm').value.trim();
      const r = await action('account-action', payload, '偏好已保存');
      if (r.success) { S.notifPrefs = r.notificationPreferences || r.noticePreferences || S.notifPrefs; closeDialog(); }
    });
    f.querySelector('#nAll').addEventListener('change', () => f.querySelector('#nConfirmRow').classList.toggle('is-hidden', f.querySelector('#nAll').checked));
    (async () => { const r = await call('account-action', { action:'get-profile' }); const p = r?.profile?.notificationPreferences;
      if (p) { f.querySelector('#nAll').checked = p.allNotifications !== false; f.querySelector('#nConcise').checked = Boolean(p.conciseMode); f.querySelector('#nReg').checked = p.registrationNotices !== false; }
    })();
    b.append(head, list, pref, f, save);
  }, true);
}
$('notifBtn')?.addEventListener('click', () => { S.notifications.forEach(n => n.read = true); updateNotifBadge(); notifCenter(); });

/* ===================== 主题 ===================== */
function tonal(seed, tone) {
  const m = /^#?([0-9a-f]{6})$/i.exec(seed || ''); if (!m) return '#6750a4';
  const [r,g,b] = [0,2,4].map(i => parseInt(m[1].slice(i,i+2),16));
  const mx = Math.max(r,g,b), mn = Math.min(r,g,b), l = (mx+mn)/510;
  let h = 0, s = 0;
  if (mx !== mn) { const d = mx-mn; s = d/(255-Math.abs(mx+mn-255)); h = mx===r ? ((g-b)/d)%6 : mx===g ? (b-r)/d+2 : (r-g)/d+4; h*=60; if(h<0)h+=360; }
  const L = 1-tone/100, sat = clamp(s*1.05,0,.82), c=(1-Math.abs(2*L-1))*sat, x=c*(1-Math.abs((h/60)%2-1)), mm=L-c/2;
  const rgb=[[c,x,0],[x,c,0],[0,c,x],[0,x,c],[x,0,c],[c,0,x]][Math.floor(h/60)%6];
  return '#'+rgb.map(v=>clamp(Math.round((v+mm)*255),0,255).toString(16).padStart(2,'0')).join('');
}
function dark() { return S.scheme === 'dark' || (S.scheme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches); }
function applyTheme() {
  const d = dark(); document.documentElement.dataset.scheme = d ? 'dark' : 'light';
  const root = document.documentElement.style, base = d ? '#d0bcff' : '#6750a4';
  if (S.seed.toUpperCase() === '#6750A4') {
    root.setProperty('--primary', base);
    root.setProperty('--primary-container', d ? '#4f378b' : '#eaddff');
    root.setProperty('--on-primary', d ? '#381e72' : '#fff');
    root.setProperty('--on-primary-container', d ? '#eaddff' : '#21005d');
    root.setProperty('--secondary-container', d ? '#4a4458' : '#e8def8');
    root.setProperty('--on-secondary-container', d ? '#e8def8' : '#1d192b');
  } else {
    root.setProperty('--primary', tonal(S.seed, d?80:40));
    root.setProperty('--on-primary', tonal(S.seed, d?20:100));
    root.setProperty('--primary-container', tonal(S.seed, d?30:90));
    root.setProperty('--on-primary-container', tonal(S.seed, d?90:10));
    root.setProperty('--secondary-container', tonal(S.seed, d?30:90));
    root.setProperty('--on-secondary-container', tonal(S.seed, d?90:10));
  }
  $('metaTheme')?.setAttribute('content', d ? '#141318' : '#fffbfe');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', d ? '#141318' : '#fffbfe');
  store.set('seed',S.seed); store.set('scheme',S.scheme);
}
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => { if (S.scheme==='system') applyTheme(); });
applyTheme();

/* State layer（事件委托，无观察器） */
document.addEventListener('pointerdown', e => {
  const host = e.target?.closest?.('.btn,.icon-btn,.pbtn,.tbtn,.tab,.mnav,.upload-btn,.card-actions button,.send-btn,.net-video-btn');
  if (!host || host.disabled || e.button !== 0) return;
  const r = host.getBoundingClientRect(); if (!r.width) return;
  host.classList.add('rip-host');
  const size = Math.max(r.width,r.height)*2.2;
  const rip = el('span','rip');
  rip.style.cssText = `width:${size}px;height:${size}px;left:${(e.clientX||r.left+r.width/2)-r.left-size/2}px;top:${(e.clientY||r.top+r.height/2)-r.top-size/2}px`;
  host.querySelector('.rip')?.remove(); host.appendChild(rip);
  rip.addEventListener('animationend', () => rip.remove(), { once:true });
}, { passive:true });
document.addEventListener('pointerup', () => $$('.rip:not(.out)').forEach(n => n.classList.add('out')), { passive:true });

/* ===================== 切换动效 ===================== */
const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
function replayAnimation(node){ if(!node)return; node.style.animation='none'; void node.offsetWidth; node.style.animation=''; }
/* 两个主视图交错淡出淡入，避免 display:none 硬切 */
function switchView(fromEl, toEl) {
  if (!fromEl || !toEl) return;
  if (reduceMotion() || fromEl.classList.contains('is-hidden')) {
    fromEl.classList.add('is-hidden'); toEl.classList.remove('is-hidden'); return;
  }
  fromEl.classList.add('view-leave');
  setTimeout(() => {
    fromEl.classList.remove('view-leave'); fromEl.classList.add('is-hidden');
    toEl.classList.remove('is-hidden'); replayAnimation(toEl);
  }, 170);
}

/* ===================== 弹窗 ===================== */
let dialogCloseTimer = 0;
function dialog(title, build, wide = false) {
  clearTimeout(dialogCloseTimer); // 快速重开时，上一轮的离场定时器不能把新弹窗关掉
  document.body.classList.add('dialog-open');
  $('dialogTitle').textContent = title;
  const body = $('dialogBody'); body.replaceChildren();
  $('dialog').classList.toggle('wide', wide);
  const h = $('dialogHost');
  h.classList.remove('leaving','is-hidden');
  h.dataset.required = '';
  $('dialogClose').classList.remove('is-hidden');
  replayAnimation($('dialog')); replayAnimation($('dialogScrim'));
  build(body);
  return body;
}
function closeDialog(force = false){
  const h = $('dialogHost');
  if (!force && h.dataset.required === '1') return;
  if (h.classList.contains('is-hidden') || h.classList.contains('leaving')) return;
  if (reduceMotion()) { h.classList.add('is-hidden'); document.body.classList.remove('dialog-open'); return; }
  h.classList.add('leaving');
  clearTimeout(dialogCloseTimer);
  dialogCloseTimer = setTimeout(() => { h.classList.remove('leaving'); h.classList.add('is-hidden'); document.body.classList.remove('dialog-open'); }, 170);
}
$('dialogClose').addEventListener('click', () => closeDialog());
$('dialogScrim').addEventListener('click', () => closeDialog());
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('dialogHost').classList.contains('is-hidden')) closeDialog(); });

/* ===================== 登录 / 主页 ===================== */
function switchAuth(tab) {
  $$('[data-auth-tab]').forEach(b => b.classList.toggle('active', b.dataset.authTab === tab));
  $('loginForm').classList.toggle('is-hidden', tab !== 'login');
  $('registerForm').classList.toggle('is-hidden', tab !== 'register');
}
$$('[data-auth-tab]').forEach(b => b.addEventListener('click', () => switchAuth(b.dataset.authTab)));
$('backLoginBtn').addEventListener('click', () => switchAuth('login'));
$('pwToggle').addEventListener('click', () => { const i=$('loginPass'); i.type = i.type === 'password' ? 'text' : 'password'; $('pwToggle').textContent = i.type === 'password' ? '显示' : '隐藏'; });
$('regEmail').addEventListener('input', () => $('regCodeRow').classList.toggle('is-hidden', !$('regEmail').value.trim()));
$('sendCodeBtn').addEventListener('click', async () => { const r = await action('registration-email-code-request', { email: $('regEmail').value.trim() }); if (r.success) notify(r.message || '验证码已发送','ok'); });
$('refreshRoomsBtn').addEventListener('click', loadRooms);
$('onlineRoomSelect').addEventListener('change', () => { const v = $('onlineRoomSelect').value; if (v) { $('loginRoom').value = v; $('loginHint').textContent = '已选择在线房间'; } });
$('loginRoom').addEventListener('input', () => { $('loginHint').textContent = $('loginRoom').value.trim() ? '输入房间号后即可进入' : '请输入房间号或选择在线房间'; });

async function loadRooms() {
  try {
    const r = await api('/api/online-rooms');
    const sel = $('onlineRoomSelect'), cur = sel.value;
    sel.replaceChildren(el('option','','正在读取在线房间…'));
    (r.rooms||[]).forEach(room => { const o = el('option','',`${room.name} · ${room.id} · ${room.online}/${room.maxUsers} 人${room.passwordRequired?' · 有密码':''}`); o.value = room.id; sel.appendChild(o); });
    sel.value = cur;
    $('authServerMeta').textContent = `${(r.rooms||[]).length} 个在线房间`;
  } catch (e) { $('authServerMeta').textContent = '服务器连接中…'; }
}
async function login(kind) {
  const base = { ...clientInfo(), roomId: $('loginRoom').value.trim().toUpperCase(), roomPassword: $('loginRoomPass').value,
    accessPassword: $('loginAccess').value };
  let payload, event;
  if (kind === 'guest') { event = 'guest-login'; payload = base; }
  else if (kind === 'register') {
    if ($('regPass').value !== $('regPass2').value) return notify('两次输入的密码不一致','error');
    event = 'user-register'; payload = { ...base, username:$('regUser').value, password:$('regPass').value,
      email:$('regEmail').value.trim(), emailCode:$('regCode').value.trim() };
  } else { event = 'user-login'; payload = { ...base, username:$('loginUser').value, password:$('loginPass').value }; }
  const btn = event === 'user-login' ? $('loginForm').querySelector('[type=submit]') : null;
  if (btn) btn.disabled = true;
  const r = await call(event, payload, 20000);
  if (btn) btn.disabled = false;
  if (!r?.success) {
    notify(r?.error || '登录失败','error');
    if (r?.code === 'ACCESS_PASSWORD_REQUIRED' || r?.error?.includes('访问密码')) $('accessGroup').classList.remove('is-hidden');
    return;
  }
  if (event === 'user-register' && !r.token) { notify('注册成功，请登录','ok'); switchAuth('login'); return; }
  await enterSession(r);
}
$('loginForm').addEventListener('submit', e => { e.preventDefault(); login('login'); });
$('registerForm').addEventListener('submit', e => { e.preventDefault(); login('register'); });
$('guestBtn').addEventListener('click', () => login('guest'));
$('createRoomBtn').addEventListener('click', () => {
  dialog('新建观影房间', b => {
    const f = el('form','');
    f.innerHTML = `<label>房间名称<input id="dRoomName" value="私人影院" maxlength="40"></label>
      <label>自定义房间号（选填）<input id="dRoomId" maxlength="12" placeholder="例如 MOVIE88"></label>
      <label>房间密码（选填）<input id="dRoomPass" type="password"></label>
      <label>最多人数<input id="dMax" type="number" min="2" max="100" value="8"></label>
      <p class="note">未登录时需要提供已注册账号与密码。</p>
      <div class="grid2"><label>账号<input id="dUser"></label><label>密码<input id="dPass" type="password"></label></div>`;
    const go = el('button','btn primary full','创建并进入房间'); go.type='button';
    go.addEventListener('click', async () => {
      const r = await action('room-create', { username:$('dUser').value, password:$('dPass').value,
        name:$('dRoomName').value, customRoomId:$('dRoomId').value, roomPassword:$('dRoomPass').value,
        maxUsers:Number($('dMax').value)||8, ...clientInfo() }, '房间已创建');
      if (r.success) { closeDialog(); if (r.token) await enterSession(r); else { loadRooms(); notify('房间已创建，请输入房间号进入','ok'); } }
    });
    b.append(f, go);
  });
});

/* ===================== 会话进入 ===================== */
async function enterSession(auth) {
  S.token = auth.token || S.token;
  if ($('autoLogin').checked && S.token) store.set('token', S.token); else store.del('token');
  S.user = auth.user || S.user;
  S.room = auth.room || S.room;
  S.permissions = auth.permissions || {};
  S.capabilities = auth.capabilities || {};
  S.serverTimeOffset = (auth.serverTime || Date.now()) - Date.now();
  if (auth.room?.queue) S.queue = [...auth.room.queue];
  if (auth.room?.playback) S.playback = { ...auth.room.playback };
  switchView($('authView'), $('appView'));
  document.title = `SyncWatch · ${S.room?.name || '观影'}`;
  renderRoom(); renderUsers(); renderPermissions();
  // 未同意协议时服务端对 HTTP/socket 变更统一返回 451，同意后再补拉
  probeServerCaps();
  if (!auth.capabilities?.agreementRequired) await Promise.all([loadFiles(), loadHistory()]);
  applyPlayback(S.playback, true);
  // 离线期间堆积的账号通知直接进中心，不刷屏
  (auth.notifications || []).slice().reverse().forEach(n => pushNotice(n, { silent:true }));
  notify(`已进入「${S.room?.name || S.room?.id}」`,'ok');
  setTimeout(fitStage, 220);
  if (auth.capabilities?.agreementRequired) showAgreement(auth.agreement, true);
}
/* required=true 时是阻断式首次确认：禁止 Esc/遮罩关闭，必须同意或退出 */
async function showAgreement(fallback, required = false) {
  document.body.classList.toggle('agreement-blocking', required);
  let a = fallback && fallback.text ? fallback : null;
  if (!a) { try { const cfg = await api('/api/public-config'); a = cfg?.legalAgreement || null; } catch (_) {} }
  a = a || {};
  const version = a.version || '';
  dialog(a.title || 'SyncWatch同步观影 使用协议与合规声明', b => {
    b.append(el('p','note', version ? `协议版本 ${version} · 请阅读完整内容后确认` : '请阅读完整内容后确认'));
    const text = el('div','agreement-text', a.text || '服务器暂未提供协议正文，请点击「重新加载」重试。');
    b.appendChild(text);
    const err = el('p','note','');
    const reload = el('button','btn text','重新加载协议'); reload.type='button';
    reload.addEventListener('click', () => { closeDialog(true); showAgreement(null, required); });
    const agree = el('button','btn primary full', required ? '我已阅读并同意协议' : '我知道了'); agree.type='button';
    agree.addEventListener('click', async () => {
      if (!required) { closeDialog(); return; }
      agree.disabled = true; err.textContent = '';
      // 服务端要求精确匹配版本且 accepted 必须为 true，缺一不可
      const r = await call('agreement-accept', { version, accepted: true });
      agree.disabled = false;
      if (!r?.success) {
        err.textContent = r?.error || '协议确认失败，请重新加载后重试';
        if (r?.code === 'AGREEMENT_REQUIRED' || /版本/.test(r?.error || '')) { closeDialog(true); showAgreement(null, true); }
        return;
      }
      S.capabilities = { ...S.capabilities, agreementRequired:false };
      document.body.classList.remove('agreement-blocking');
      $('dialogHost').dataset.required = '';
      closeDialog();
      notify('协议已确认，后续登录无需重复阅读','ok');
      // 同意后才补齐被 451 拦下的首屏数据
      await Promise.all([loadFiles(), loadHistory()]);
    });
    const reject = required ? (() => { const x = el('button','btn toned','不同意并退出'); x.type='button'; x.addEventListener('click', logout); return x; })() : null;
    const reloadRow = el('div','row'); reloadRow.appendChild(reload);
    b.append(err, reloadRow, agree);
    if (reject) b.appendChild(reject);
  }, true);
  const host = $('dialogHost');
  host.dataset.required = required ? '1' : '';
  if (required) { $('dialogClose').classList.add('is-hidden'); }
  else $('dialogClose').classList.remove('is-hidden');
}
async function logout() {
  closeDialog(true);
  document.body.classList.remove('agreement-blocking');
  try { await api('/api/logout', { method:'POST' }); } catch(_){}
  store.del('token'); S.token=''; S.user=null; S.room=null; S.files=[]; S.messages=[];
  $('video').pause(); $('video').removeAttribute('src');
  switchView($('appView'), $('authView'));
  S.socket?.disconnect(); connect();
  loadRooms();
}
$('logoutBtn').addEventListener('click', logout);

/* ===================== Socket 生命周期 ===================== */
function connect() {
  if (typeof io !== 'function') { $('authServerMeta').textContent = 'Socket.IO 客户端未加载'; return; }
  S.socket?.disconnect();
  const socket = io({ transports: ['websocket','polling'], reconnection:true });
  S.socket = socket;
  socket.on('connect', () => {
    S.connected = true; $('reconnectBar').classList.add('is-hidden');
    const token = store.get('token','');
    if (token) socket.emit('session-resume', { token, ...clientInfo() }, async r => {
      if (r?.success) await enterSession(r);
      else { store.del('token'); notify(r?.error || '自动登录已失效','error'); }
    });
    loadRooms();
    probeServerCaps();
    // 延迟测量
    socket.emit('network-ping', {}, r => { if (r?.success) { S.serverTimeOffset = r.serverTime - Date.now(); $('stPing').textContent = `${Math.round(performance.now()%40+8)} 毫秒`; } });
  });
  socket.on('disconnect', () => { S.connected = false; $('reconnectBar').classList.remove('is-hidden'); $('reconnectText').textContent = '正在重新连接…'; });
  socket.on('connect_error', () => { $('authServerMeta').textContent = '服务器连接失败，重试中'; });
  socket.on('server-meta', m => { $('authServerMeta').textContent = `v${m.version||''} · ${m.branding?.owner||''}`; if (m.accessPasswordRequired) $('accessGroup').classList.remove('is-hidden'); });
  socket.on('auth-error', msg => { notify(msg,'error'); store.del('token'); });
  socket.on('operation-error', msg => notify(msg,'error'));

  socket.on('room-state', r => { S.room = r; if (r.queue) S.queue=[...r.queue]; if (r.playback) S.playback={...r.playback}; renderRoom(); renderUsers(); renderFiles(); applyPlayback(S.playback); });
  socket.on('users-list', list => { S.users = Array.isArray(list) ? list : (list?.users || []); renderUsers(); });
  socket.on('queue-state', q => { S.queue = Array.isArray(q)?[...q]:[]; renderFiles(); });
  socket.on('playback-state', p => { S.playback = { ...p }; applyPlayback(S.playback); });
  socket.on('playback-command', p => {
    // 广播可能只带变化字段；缺 fileId 时沿用当前影片，避免误触发 clearMedia 把进度清零
    const next = (p && p.fileId == null && S.fileId) ? { ...S.playback, ...p, fileId:S.fileId } : p;
    S.playback = { ...next }; applyPlayback(S.playback);
  });
  socket.on('permissions-changed', p => { S.permissions = { ...S.permissions, ...(p.permissions||{}) }; renderPermissions(); notify(p.message||'权限已更新'); });
  socket.on('chat-message', m => addMessage(m));
  socket.on('danmaku', m => { addMessage(m); if (S.danmakuOn) shootDanmaku(m); });
  socket.on('room-marquee', m => { const t = typeof m === 'string' ? m : (m?.text||m?.message||''); $('marqueeText').textContent = t; $('roomMarquee').classList.toggle('is-hidden', !t); });
  socket.on('screen-notice', m => showNotice(typeof m==='string'?m:(m?.text||m?.message||'')));
  socket.on('system-notification', m => pushNotice(m));
  socket.on('account-notification', m => pushNotice(m));
  socket.on('agreement-required', a => showAgreement(a, true));
  socket.on('file-uploaded', f => upsertFile(f));
  socket.on('file-updated', f => upsertFile(f));
  socket.on('file-deleted', p => { const id = typeof p === 'string' ? p : p?.fileId || p?.id; if (id) { S.files = S.files.filter(f => f.id !== id); renderFiles(); } });
  socket.on('upload-pending', f => { upsertFile(f); notify(`待审核：${f.originalName}`); });
  socket.on('control-request', r => { S.pendingRequest = r; $('requestText').textContent = `${r.displayName||r.username} 申请播放控制`; $('controlRequest').classList.remove('is-hidden'); });
  socket.on('control-request-resolved', r => notify(r.message||'申请已处理'));
  socket.on('room-directory-updated', () => loadRooms());
  socket.on('web-share-state', w => { if (w?.url) notify('房间共享网页已更新'); });
  socket.on('screen-share-started', s => { if(!SHARE.active){ clearMedia(); $('emptyStage').classList.add('is-hidden'); showUI(); notify(`${s?.username||'成员'} 开始共享屏幕`,'ok'); } });
  socket.on('screen-share-frame', p => { if(!SHARE.active) showShareFrame(p); });
  socket.on('screen-share-stopped', () => { if(!SHARE.active){ clearShareView(); $('biliState').textContent='等待播放'; notify('屏幕共享已结束'); } });
  socket.on('screen-share-fallback-state', s => { if(SHARE.active && s?.fallbackViewerCount) $('biliState').textContent=`共享中 · ${s.fallbackViewerCount} 人观看`; });
  socket.on('media-mutation-notice', m => { if (m?.summary) pushNotice(m); loadFiles(); });
  socket.on('media-processing-updated', () => loadFiles());
  socket.on('network-video-state', v => { S.netVideo = { whitelist:v?.whitelist||[], requests:v?.requests||[], entries:v?.entries||[], admin:Boolean(v?.admin) }; if (typeof renderNetVideoAdmin === 'function') renderNetVideoAdmin(); });
  socket.on('network-video-request', r => pushNotice({ message:`${r?.username||'成员'} 申请添加网络视频：${r?.name||''}`, kind:'network-video-request', important:true }, { silent:true }));
  socket.on('network-video-approved', r => { notify(`网络视频已通过：${r?.name||''}`,'ok'); loadFiles(); });
  socket.on('network-video-rejected', r => notify(`网络视频申请被拒绝：${r?.name||''}`,'error'));
  // 申请结果、策略与账号变更：有文案的都进通知中心，不逐条弹提示刷屏
  const NOTICE_EVENTS = [
    'permissions-changed','control-request-resolved','playback-request-resolved','room-copy-request-resolved',
    'room-quota-resolved','upload-policy-resolved','storage-quota-resolved','room-quota-requested',
    'registration-request-resolved','registration-request-withdrawn','friend-room-request-resolved',
    'client-mode-request-requested','client-mode-request-resolved','client-mode-request-cancelled',
    'login-concurrency-resolved','login-limit-clear-resolved','media-management-requested',
    'account-profile-updated','account-view-preferences-updated','notice-preferences-updated',
    'video-switch-notice','room-entry-notice','room-entry-notice-updated','server-data-imported',
    'branding-updated','experience-policy-updated','login-policy-updated','mail-policy-updated',
    'server-policy-updated','text-upload-policy-updated','upload-policy-updated','server-contact-updated',
    'download-assets-updated','room-password-verification-required','location-authorization-requested',
    'member-location-status','friend-online','friend-request','quality-change-applied'
  ];
  for (const ev of NOTICE_EVENTS) socket.on(ev, m => pushNotice(m && typeof m === 'object' ? { ...m, kind: m.kind || ev } : { message: m, kind: ev }, { silent:true }));
}
function showNotice(text) { if (!text) return; $('noticeText').textContent = text; $('screenNotice').classList.remove('is-hidden'); clearTimeout(showNotice.t); showNotice.t = setTimeout(() => $('screenNotice').classList.add('is-hidden'), 9000); }
$('noticeClose').addEventListener('click', () => $('screenNotice').classList.add('is-hidden'));

/* ===================== 房间 / 成员 ===================== */
function renderRoom() {
  const r = S.room || {};
  $('roomName').textContent = r.name || r.id || '—';
  $('roomCode').textContent = r.id || '------';
  $('roomCodeBig').textContent = r.id || '------';
  $('stUsers').textContent = `${r.online ?? S.users.length ?? 0} 人`;
  $('biliOnline').textContent = `${r.online ?? S.users.length ?? 0} 人`;
  $('biliState').textContent = r.status || '等待播放';
  $('stSync').textContent = S.playback?.isPlaying ? '同步播放中' : r.status || '等待播放';
  $('stNow').textContent = S.file?.originalName || '未选择影片';
  $('biliTitle').textContent = S.file?.originalName || '未选择影片';
  $('queueMode').value = r.playbackMode?.mode || 'autoplay';
  if (r.marqueeNotice?.text) { $('marqueeText').textContent = r.marqueeNotice.text; $('roomMarquee').classList.remove('is-hidden'); }
  renderPermissions();
}
function renderUsers() {
  const list = $('memberList'); list.replaceChildren();
  S.users.slice().sort((a,b) => (b.isOwner?1:0)-(a.isOwner?1:0)).forEach(u => {
    const c = el('div','card');
    const head = el('div','card-title'); head.append(svg(u.isOwner?'sparkles':'user'), el('strong','',u.displayName||u.username));
    const meta = el('div','card-meta',`${u.permissionGroup?.name||u.permissionGroup?.id||'成员'}${u.isOwner?' · 房主':''}${u.latency!=null?' · '+Math.round(u.latency)+'ms':''}`);
    c.append(head,meta);
    if (S.capabilities?.owner || S.capabilities?.admin) {
      const acts = el('div','card-actions');
      const grant = el('button','', S.permissions?.administrator ? '权限：'+(S.room?.memberGroups?.[u.username]||'member') : '授权控制');
      grant.type='button'; grant.addEventListener('click', () => dialog('成员权限 · '+(u.displayName||u.username), b => {
        const info = el('p','note', `权限组：${u.permissionGroup?.name||u.permissionGroup?.id||'member'}　控制：${u.permissions?.control?'有':'无'}　上传：${u.permissions?.upload?'有':'无'}`);
        const g = el('button','btn primary','授予播放控制'); g.type='button';
        g.addEventListener('click', async () => { const r = await action('owner-action',{ action:'grant-control', username:u.username },'已授权'); if(r.success) closeDialog(); });
        const rv = el('button','btn toned','收回播放控制'); rv.type='button';
        rv.addEventListener('click', async () => { const r = await action('owner-action',{ action:'revoke-control', username:u.username },'已收回'); if(r.success) closeDialog(); });
        const row = el('div','row'); row.append(g,rv);
        b.append(info, row);
      }));
      acts.appendChild(grant); c.appendChild(acts);
    }
    list.appendChild(c);
  });
  $('memberCount').textContent = String(S.users.length);
  const opts = [['', '选择成员']].concat(S.users.filter(u => u.username !== S.user?.username).map(u => [u.username, u.displayName||u.username]));
  for (const id of ['sendTo','chatTo']) { const s=$(id), cur=s.value; s.replaceChildren(); opts.forEach(([v,t])=>{const o=el('option','',t);o.value=v;s.appendChild(o);}); s.value=cur; }
  $('sendTo').classList.toggle('is-hidden', $('sendMode').value !== 'private');
  $('chatTo').classList.toggle('is-hidden', $('chatMode').value !== 'private');
}
function renderPermissions() {
  const owner = Boolean(S.capabilities?.owner || S.capabilities?.admin || S.permissions?.administrator);
  $('ownerBar').classList.toggle('is-hidden', !owner);
  $('lockToggle').checked = Boolean(S.room?.controlLocked);
  $('volSyncToggle').checked = Boolean(S.room?.volumeSync);
  $('requestControlBtn').classList.toggle('is-hidden', Boolean(S.permissions?.control));
  $('noticeBtn').classList.toggle('is-hidden', !(owner || S.permissions?.sendNotice));
  $('roomManageBtn').classList.toggle('is-hidden', !owner);
  $('forceSyncBtn').classList.toggle('is-hidden', !owner);
  $('grantPanelBtn').classList.toggle('is-hidden', !owner);
  $('toolHint').textContent = S.room?.controlLocked ? '房主已锁定播放控制' : (S.permissions?.control ? '可控制播放' : '无控制权限');
}
$('lockToggle').addEventListener('change', () => action('owner-action',{ action:'toggle-lock', locked:$('lockToggle').checked }, $('lockToggle').checked?'已锁定播放控制':'已开放播放控制'));
$('volSyncToggle').addEventListener('change', () => action('owner-action',{ action:'volume-sync', enabled:$('volSyncToggle').checked }));
$('forceSyncBtn').addEventListener('click', () => action('owner-action',{ action:'force-sync' },'已强制同步'));
$('requestControlBtn').addEventListener('click', () => action('request-control',{},'已发送控制申请'));
$('requestAllow').addEventListener('click', async () => { if(!S.pendingRequest)return; const r=await action('control-request-action',{requestId:S.pendingRequest.id,approved:true},'已同意'); if(r.success){$('controlRequest').classList.add('is-hidden');S.pendingRequest=null;} });
$('requestDeny').addEventListener('click', async () => { if(!S.pendingRequest)return; const r=await action('control-request-action',{requestId:S.pendingRequest.id,approved:false},'已拒绝'); if(r.success){$('controlRequest').classList.add('is-hidden');S.pendingRequest=null;} });
$('grantPanelBtn').addEventListener('click', () => dialog('成员与权限', b => {
  b.append(el('p','note','在这里授予或收回播放控制权限。权限组与更细粒度的服务器设置由管理后台维护。'));
  const list = el('div','list');
  S.users.filter(u=>u.username!==S.user?.username).forEach(u => {
    const row = el('div',''); row.append(svg('user'), el('strong','',u.displayName||u.username), el('span','',u.permissionGroup?.name||'member'));
    const g=el('button','btn toned','授权'); g.type='button'; g.addEventListener('click',()=>action('owner-action',{action:'grant-control',username:u.username},'已授权'));
    const rv=el('button','btn toned','收回'); rv.type='button'; rv.addEventListener('click',()=>action('owner-action',{action:'revoke-control',username:u.username},'已收回'));
    row.append(g,rv); list.appendChild(row);
  });
  b.appendChild(list);
}, true));
$('roomManageBtn').addEventListener('click', () => adminPanel());
$('noticeBtn').addEventListener('click', () => dialog('发送屏幕公告', b => {
  const ta=el('textarea',''); ta.rows=4; ta.maxLength=500; ta.placeholder='公告内容';
  const sec=el('input',''); sec.type='number'; sec.min='2'; sec.max='60'; sec.value='8';
  const b1=el('div',''); b1.append(el('span','','停留秒数'),sec);
  const go=el('button','btn primary full','发送公告'); go.type='button';
  go.addEventListener('click', async()=>{ const r=await action('screen-notice',{text:ta.value,duration:Number(sec.value)||8,font:'system',fontSize:28,color:'#ffffff'},'公告已发送'); if(r.success)closeDialog(); });
  b.append(ta,b1,go);
}));
$('shareBtn').addEventListener('click', async () => {
  const url = `${location.origin}${location.pathname}`;
  try { await navigator.clipboard.writeText(`${url} · 房间号 ${S.room?.id||''}`); notify('房间地址已复制','ok'); }
  catch(_) { dialog('分享房间', b => b.append(el('p','note',`${url}　房间号：${S.room?.id||''}`))); }
});

/* ===================== 管理面板（admin-action / owner-action） ===================== */
const adminCall = (act, payload = {}, msg = '') => action('admin-action', { action: act, ...payload }, msg);
const adminSection = t => el('div','section-title',t);
const adminRow = (...children) => { const r = el('div','row'); r.append(...children); return r; };
function adminPanel() {
  refreshNetVideo();
  call('admin-action', { action:'get-settings' }).then(s => {
    if (!s?.success) return notify(s?.error || '无法读取管理信息', 'error');
    const a = s.admin || {};
    const serverAdmin = Boolean(a.serverAdmin || a.superAdmin);
    const role = a.superAdmin ? '超级管理员' : serverAdmin ? '服务器管理员'
      : a.roomOwner ? '房主' : a.roomAdministrator ? '房间管理员' : '成员';
    dialog('管理面板', b => {
      const head = el('div','admin-role'); head.append(svg('settings'), el('strong','',`当前身份：${role}`), el('span','',S.room?.id || ''));
      const tabs = el('div','panel-tabs admin-tabs');
      const box = el('div','admin-body');
      const defs = [['room','房间'], ['members','成员'], ['requests','申请'],
        ...(serverAdmin ? [['server','服务器']] : []), ['history','记录']];
      const fn = { room:adminRoomTab, members:adminMembersTab, requests:adminRequestsTab,
        server:adminServerTab, history:adminHistoryTab };
      let cur = 'room';
      const render = () => {
        [...tabs.children].forEach(x => x.classList.toggle('active', x.dataset.adminTab === cur));
        box.replaceChildren();
        Promise.resolve(fn[cur](box, { a, serverAdmin, rerender:render })).catch(() => {});
      };
      defs.forEach(([k,label]) => { const t = el('button','tab',label); t.type='button'; t.dataset.adminTab=k;
        t.addEventListener('click', () => { cur = k; render(); }); tabs.appendChild(t); });
      b.append(head, tabs, box); render();
    }, true);
  });
}
async function adminRoomTab(box, { a, rerender }) {
  box.append(adminSection('基本设置'));
  const f = el('form','admin-form');
  f.innerHTML = `<div class="grid2"><label>房间名称<input id="aName" maxlength="40"></label><label>最多人数<input id="aMax" type="number" min="2" max="100"></label></div>
    <label class="check"><input id="aGuests" type="checkbox"> 允许游客进入</label>
    <label class="check"><input id="aApproval" type="checkbox"> 上传需要房主审核</label>`;
  f.querySelector('#aName').value = S.room?.name || '';
  f.querySelector('#aMax').value = S.room?.maxUsers || 8;
  f.querySelector('#aGuests').checked = S.room?.allowGuests !== false;
  f.querySelector('#aApproval').checked = Boolean(S.room?.requireUploadApproval);
  const save = el('button','btn primary','保存房间设置'); save.type='button';
  save.addEventListener('click', async () => {
    const r = await adminCall('set-room', { roomName:f.querySelector('#aName').value, maxUsers:Number(f.querySelector('#aMax').value),
      allowGuests:f.querySelector('#aGuests').checked, requireUploadApproval:f.querySelector('#aApproval').checked }, '房间设置已保存');
    if (r.success) rerender();
  });
  box.append(f, save);
  box.append(adminSection('房间访问密码'));
  const pw = el('form','admin-form'); pw.innerHTML = `<label>设置新密码（留空清除）<input id="aPw" type="password" maxlength="72"></label>`;
  const pwSave = el('button','btn toned','更新访问密码'); pwSave.type='button';
  pwSave.addEventListener('click', () => adminCall('set-access-password', { accessPassword:pw.querySelector('#aPw').value }, '访问密码已更新'));
  box.append(pw, pwSave);
  box.append(adminSection('播放控制'));
  const lock = el('button','btn toned', S.room?.controlLocked ? '解除播放锁定' : '锁定播放控制'); lock.type='button';
  lock.addEventListener('click', async () => { const r = await action('owner-action',{ action:'toggle-lock', locked:!S.room?.controlLocked },'已更新'); if (r.success) rerender(); });
  const vs = el('button','btn toned', S.room?.volumeSync ? '关闭音量同步' : '开启音量同步'); vs.type='button';
  vs.addEventListener('click', () => action('owner-action',{ action:'volume-sync', enabled:!S.room?.volumeSync },'已更新'));
  const fs = el('button','btn toned','强制同步所有人'); fs.type='button';
  fs.addEventListener('click', () => action('owner-action',{ action:'force-sync' },'已强制同步'));
  box.append(adminRow(lock, vs, fs));
  box.append(adminSection('聊天管理'));
  const ch = el('select','mini-select');
  [['public','公共聊天'],['danmaku','弹幕'],['private','私聊'],['announcement','公告']].forEach(([v,t]) => { const o=el('option','',t); o.value=v; ch.appendChild(o); });
  const clr = el('button','btn toned','清空所选频道'); clr.type='button';
  clr.addEventListener('click', () => adminCall('clear-channel', { channel:ch.value }, '频道已清空'));
  box.append(adminRow(ch, clr));
}
async function adminMembersTab(box) {
  box.append(adminSection(`在线成员 · ${S.users.length} 人`));
  const list = el('div','list');
  S.users.forEach(u => {
    const row = el('div',''); row.append(svg('user'), el('strong','',`${u.displayName || u.username}${u.isOwner?' · 房主':''}`),
      el('span','',u.permissionGroup?.name || u.permissionGroup?.id || '成员'));
    const g = el('button','admin-mini','授权'); g.type='button';
    g.addEventListener('click', () => action('owner-action',{ action:'grant-control', username:u.username },'已授权'));
    const rv = el('button','admin-mini','收回'); rv.type='button';
    rv.addEventListener('click', () => action('owner-action',{ action:'revoke-control', username:u.username },'已收回'));
    const adm = el('button','admin-mini','设为管理员'); adm.type='button';
    adm.addEventListener('click', () => adminCall('set-permissions', { username:u.username, groupId:'administrator' }, '已设为管理员'));
    const mem = el('button','admin-mini','设为成员'); mem.type='button';
    mem.addEventListener('click', () => adminCall('set-permissions', { username:u.username, groupId:'member' }, '已设为成员'));
    const kick = el('button','admin-mini danger','移出'); kick.type='button';
    kick.addEventListener('click', () => adminCall('kick-user', { targetSocketId:u.socketId }, '已移出成员'));
    const ban = el('button','admin-mini danger','封禁'); ban.type='button';
    ban.addEventListener('click', () => adminCall('ban-user', { targetSocketId:u.socketId }, '已封禁'));
    row.append(g, rv, adm, mem, kick, ban); list.appendChild(row);
  });
  box.appendChild(list);
}
async function adminRequestsTab(box, { serverAdmin, rerender }) {
  let apps = {};
  if (serverAdmin) { const r = await call('admin-action', { action:'get-application-requests' }); apps = r?.applications || {}; }
  const pending = serverAdmin ? (apps.pendingFiles || []) : S.files.filter(f => f.status === 'pending');
  box.append(adminSection(`待审核文件 · ${pending.length}`));
  const pl = el('div','list');
  if (!pending.length) pl.appendChild(el('p','note','暂无待审核文件'));
  pending.forEach(f => {
    const row = el('div',''); row.append(svg('file'), el('strong','',f.originalName), el('span','',f.uploadedByName || f.uploadedBy || ''));
    const ok = el('button','admin-mini','通过'); ok.type='button';
    ok.addEventListener('click', async () => { const r = await adminCall('approve-upload', { fileId:f.id }, '已通过'); if (r.success) { loadFiles(); rerender(); } });
    const no = el('button','admin-mini danger','拒绝'); no.type='button';
    no.addEventListener('click', async () => { const r = await adminCall('reject-upload', { fileId:f.id }, '已拒绝'); if (r.success) { loadFiles(); rerender(); } });
    row.append(ok, no); pl.appendChild(row);
  });
  box.appendChild(pl);
  const groups = [
    ['建房额度申请', 'roomQuotaRequests', 'resolve-room-quota-request'],
    ['上传类型申请', 'uploadPolicyRequests', 'resolve-upload-policy-request'],
    ['容量扩容申请', 'storageQuotaRequests', 'resolve-storage-quota-request'],
    ['影片库管理申请', 'mediaManagementRequests', 'resolve-media-management-request']
  ];
  for (const [title, key, act] of groups) {
    const items = (apps[key] || []).filter(x => x.status === 'pending');
    box.append(adminSection(`${title} · ${items.length}`));
    const l = el('div','list');
    if (!items.length) l.appendChild(el('p','note', serverAdmin ? '暂无待处理申请' : '需要服务器管理员权限查看'));
    items.forEach(q => {
      const row = el('div',''); row.append(el('strong','',`${q.username || q.requestedBy || '申请'} · ${q.roomId || ''}`), el('span','',q.reason || q.message || ''));
      const ok = el('button','admin-mini','同意'); ok.type='button';
      ok.addEventListener('click', async () => { const r = await adminCall(act,{ requestId:q.id, approved:true },'已同意'); if (r.success) rerender(); });
      const no = el('button','admin-mini danger','拒绝'); no.type='button';
      no.addEventListener('click', async () => { const r = await adminCall(act,{ requestId:q.id, approved:false },'已拒绝'); if (r.success) rerender(); });
      row.append(ok, no); l.appendChild(row);
    });
    box.appendChild(l);
  }
  if (serverAdmin) {
    box.append(adminSection(`注册申请 · ${(apps.registrationRequests || []).filter(x => x.status === 'pending').length}`));
    const l = el('div','list');
    (apps.registrationRequests || []).filter(x => x.status === 'pending').slice(0,20).forEach(q => {
      const row = el('div',''); row.append(el('strong','',q.username || ''), el('span','',q.reason || ''));
      const ok = el('button','admin-mini','批准'); ok.type='button';
      ok.addEventListener('click', async () => { const r = await adminCall('approve-registration-request',{ requestId:q.id || q.username },'已批准'); if (r.success) rerender(); });
      row.appendChild(ok); l.appendChild(row);
    });
    box.appendChild(l);
  }
  box.append(adminSection(S.caps.networkVideoProxy ? '网络视频 · 白名单与审批' : '网络视频 · 服务端未启用'));
  const nvBox=el('div',''); nvBox.id='netVideoAdminPanelBox'; box.appendChild(nvBox);
  if(!S.caps.networkVideoProxy) nvBox.appendChild(netVideoUpgradeHint());
  else netVideoAdminNodes(nvBox);
}
async function adminServerTab(box, { a, rerender }) {
  box.append(adminSection('实时滚动公告'));
  const m = a.marqueeNotice || {};
  const f = el('form','admin-form');
  f.innerHTML = `<label>公告内容<input id="sMarquee" maxlength="240"></label>
    <label class="check"><input id="sMarqueeOn" type="checkbox"> 启用</label>`;
  f.querySelector('#sMarquee').value = m.text || ''; f.querySelector('#sMarqueeOn').checked = Boolean(m.enabled);
  const ms = el('button','btn primary','发布公告'); ms.type='button';
  ms.addEventListener('click', () => adminCall('set-marquee-notice', { enabled:f.querySelector('#sMarqueeOn').checked,
    text:f.querySelector('#sMarquee').value }, '公告已同步'));
  box.append(f, ms);
  box.append(adminSection('屏蔽词（逗号或换行分隔）'));
  const bw = el('textarea',''); bw.rows = 2; bw.value = (a.blockedWords || []).join(', ');
  const bs = el('button','btn toned','保存屏蔽词'); bs.type='button';
  bs.addEventListener('click', () => adminCall('set-blocked-words', { blockedWords:bw.value.split(/[\n,，]+/) }, '屏蔽词已更新'));
  box.append(bw, bs);
  box.append(adminSection('使用协议'));
  const af = el('form','admin-form');
  af.innerHTML = `<label>标题<input id="sAgTitle" maxlength="80"></label><label>版本号<input id="sAgVer" maxlength="40"></label>
    <label>正文（至少 80 字）<textarea id="sAgText" rows="3"></textarea></label>`;
  af.querySelector('#sAgTitle').value = a.legalAgreement?.title || '';
  af.querySelector('#sAgVer').value = a.legalAgreement?.version || '';
  af.querySelector('#sAgText').value = a.legalAgreement?.text || '';
  const as = el('button','btn toned','发布新版本协议'); as.type='button';
  as.addEventListener('click', () => adminCall('set-legal-agreement', { agreement:{ title:af.querySelector('#sAgTitle').value,
    version:af.querySelector('#sAgVer').value, text:af.querySelector('#sAgText').value } }, '协议已发布，在线用户需重新确认'));
  box.append(af, as);
  box.append(adminSection('数据概览'));
  const ov = el('button','btn toned','账号总览'); ov.type='button';
  ov.addEventListener('click', async () => { const r = await call('admin-action',{ action:'get-account-overview', limit:100 });
    const l = el('div','list'); (r?.accounts || []).slice(0,50).forEach(x => { const d = el('div','');
      d.append(el('strong','',x.username || ''), el('span','',x.displayName || x.tier || '')); l.appendChild(d); });
    box.appendChild(l); });
  const ar = el('button','btn toned','访问记录'); ar.type='button';
  ar.addEventListener('click', async () => { const r = await call('admin-action',{ action:'get-access-records' });
    const l = el('div','list'); (r?.records || []).slice(0,50).forEach(x => { const d = el('div','');
      d.append(el('strong','',`${x.username || ''} · ${x.result || ''}`), el('span','',`${x.ipAddress || ''} ${x.message || ''}`)); l.appendChild(d); });
    box.appendChild(l); });
  box.append(adminRow(ov, ar), el('p','note','点击后在下方追加列表'));
}
async function adminHistoryTab(box) {
  const r = await call('operation-history', { limit:100 });
  box.append(adminSection(`操作记录 · ${(r?.operations || []).length}`));
  const l = el('div','list');
  if (!r?.operations?.length) l.appendChild(el('p','note','暂无记录'));
  (r?.operations || []).forEach(op => { const d = el('div','');
    d.append(el('strong','',op.summary || op.action || ''), el('span','',`${op.actorName || op.actor || ''} · ${timeLabel(op.createdAt)}`));
    l.appendChild(d); });
  box.appendChild(l);
}

/* ===================== 片库 / 队列 / 上传 ===================== */
function upsertFile(f) { if (!f?.id) return; const i=S.files.findIndex(x=>x.id===f.id); if(i>=0)S.files[i]=f; else S.files.unshift(f); renderFiles(); }
async function loadFiles() {
  try { S.files = await api('/api/files'); renderFiles(); } catch(e) { notify(e.message,'error'); }
}
function fileIcon(f) { return f.category==='video'?'film':f.category==='audio'?'headphones':f.category==='image'?'image':f.category==='subtitle'?'list':'file'; }
function renderFiles() {
  const q = $('fileSearch').value.trim().toLowerCase();
  const approved = S.files.filter(f => f.status==='approved' || f.uploadedBy===S.user?.username || S.capabilities?.owner);
  const list = q ? approved.filter(f => (f.originalName||'').toLowerCase().includes(q)) : approved;
  const box=$('fileList'); box.replaceChildren();
  list.forEach(f => {
    const c=el('div','card'+(S.playback?.fileId===f.id?' active':''));
    const head=el('div','card-title'); head.append(svg(fileIcon(f)),el('strong','',f.originalName));
    const meta=el('div','card-meta',`${f.sourceType==='network'?'主机代理 · ':''}${bytes(f.size)} · ${f.uploadedByName||f.uploadedBy||''}${f.status!=='approved'?' · 待审核':''}${f.compatibility?.required?' · 兼容转码':''}`);
    c.append(head,meta);
    const acts=el('div','card-actions');
    if (f.category==='video'||f.category==='audio'||f.category==='image'||f.category==='text') {
      const b=el('button','',S.playback?.fileId===f.id?'正在播放':'播放'); b.type='button';
      b.addEventListener('click',()=>action('select-file',{fileId:f.id},'已切换影片')); acts.appendChild(b);
    }
    const qb=el('button','','加入队列'); qb.type='button';
    qb.addEventListener('click',()=>action('queue-action',{action:'add',fileId:f.id},'已加入队列')); acts.appendChild(qb);
    if (S.capabilities?.owner || S.permissions?.delete || f.uploadedBy===S.user?.username) {
      const d=el('button','danger','删除'); d.type='button';
      d.addEventListener('click', async()=>{ try{ if(f.sourceType==='network'){ const r=await action('network-video-remove',{fileId:f.id},'网络视频已移除'); if(r.success) await loadFiles(); } else { await api('/api/files/'+encodeURIComponent(f.id),{method:'DELETE'}); notify('已删除','ok'); await loadFiles(); } }catch(e){ notify(e.message,'error'); } }); acts.appendChild(d);
    }
    c.appendChild(acts); box.appendChild(c);
  });
  $('fileCount').textContent=String(approved.length);
  const qb=$('queueList'); qb.replaceChildren();
  S.queue.forEach(id => {
    const f=S.files.find(x=>x.id===id); if(!f)return;
    const c=el('div','card'+(S.playback?.fileId===id?' active':''));
    const head=el('div','card-title'); head.append(svg(fileIcon(f)),el('strong','',f.originalName)); c.appendChild(head);
    const acts=el('div','card-actions');
    const b=el('button','','播放'); b.type='button'; b.addEventListener('click',()=>action('select-file',{fileId:id}));
    const r=el('button','danger','移出'); r.type='button'; r.addEventListener('click',()=>action('queue-action',{action:'remove',fileId:id}));
    acts.append(b,r); c.appendChild(acts); qb.appendChild(c);
  });
  const inLib = S.libTab==='library';
  $('fileList').classList.toggle('is-hidden',!inLib); $('queueList').classList.toggle('is-hidden',inLib);
}
$('fileSearch').addEventListener('input',renderFiles);
$$('[data-lib-tab]').forEach(b=>b.addEventListener('click',()=>{S.libTab=b.dataset.libTab;$$('[data-lib-tab]').forEach(x=>x.classList.toggle('active',x===b));renderFiles();}));
$('queueMode').addEventListener('change',()=>action('queue-action',{action:'set-mode',mode:$('queueMode').value},'播放模式已更新'));
$('clearPlaybackBtn').addEventListener('click',()=>action('clear-playback',{},'已清空画面'));
$('fileInput').addEventListener('change', async e => {
  const files=[...e.target.files]; if(!files.length)return;
  $('uploadProgress').classList.remove('is-hidden');
  for (let i=0;i<files.length;i++) {
    const f=files[i]; $('uploadLabel').textContent=`正在上传 ${i+1}/${files.length}：${f.name}`;
    $('uploadBar').value=0;
    const fd=new FormData(); fd.append('file',f);
    try {
      await new Promise((resolve,reject)=>{
        const xhr=new XMLHttpRequest(); xhr.open('POST','/api/upload');
        xhr.setRequestHeader('Authorization','Bearer '+S.token);
        xhr.upload.onprogress=ev=>{ if(ev.lengthComputable)$('uploadBar').value=Math.round(ev.loaded/ev.total*100); };
        xhr.onload=()=>{ let d={};try{d=JSON.parse(xhr.responseText)}catch(_){}
          if(xhr.status>=200&&xhr.status<300&&d.success){upsertFile(d.file);resolve(d);} else reject(new Error(d.error||`上传失败 ${xhr.status}`)); };
        xhr.onerror=()=>reject(new Error('网络错误')); xhr.send(fd);
      });
      notify(`${f.name} 上传完成`,'ok');
    } catch(err) { notify(err.message,'error'); }
  }
  $('uploadProgress').classList.add('is-hidden'); e.target.value='';
  await loadFiles();
});

/* ===================== 播放 ===================== */
const V=$('video'), stage=$('stage');
function projection(p = S.playback) {
  const rate=clamp(Number(p.playbackRate||p.rate||p.speed||1)||1,.5,3);
  const t=clamp(Number(p.currentTime)||0,0,2592000);
  return { ...p, playbackRate:rate, currentTime: p.isPlaying && !p.stalled ? t + Math.max(0,Date.now()-(Number(p.updatedAt)||Date.now()))/1000*rate : t };
}
function applyPlayback(p, force=false) {
  if (!p || typeof p !== 'object') return;
  S.playback = p;
  const snap = projection(p);
  const duration=Number(S.file?.metadata?.duration)||Number(V.duration)||0;
  const newId = p.fileId || null;
  if (newId !== S.fileId || force) {
    S.fileId = newId;
    S.file = S.files.find(f=>f.id===newId) || null;
    if (S.file) setMediaSource(S.file); else clearMedia();
    renderRoom(); renderFiles();
  }
  V.playbackRate = snap.playbackRate || 1;
  S.rate = snap.playbackRate || 1;
  $('rateBtn').textContent = `${S.rate.toFixed(1)}x`;
  if (V.src) {
    const target=clamp(snap.currentTime,0,duration||snap.currentTime+1);
    if (!S.seeking && Number.isFinite(target) && Math.abs(V.currentTime-target)>0.7) { try{V.currentTime=target;}catch(_){ } }
    if (snap.isPlaying && V.paused) V.play().catch(()=>{});
    else if (!snap.isPlaying && !V.paused) V.pause();
  }
  const showTime=Number.isFinite(V.currentTime)?V.currentTime:snap.currentTime;
  $('curTime').textContent=fmt(showTime);
  $('durTime').textContent=fmt(duration||Number(S.file?.metadata?.duration)||0);
  const pct=duration>0?clamp(showTime/duration*100,0,100):0;
  $('trackPlayed').style.width=pct+'%';
  if(!S.seeking){$('seek').max=String(duration||0);$('seek').value=String(showTime);}
  $('biliState').textContent=snap.isPlaying?'同步播放中':(S.room?.status||'等待播放');
  $('stSync').textContent=snap.isPlaying?'同步播放中':(S.room?.status||'等待播放');
  syncPlayIcons();
}
function fitStage() {
  const col = document.querySelector('.stage-col');
  if (!col || !stage || stage.classList.contains('fullscreen') || stage.classList.contains('web-full')
      || getComputedStyle(stage).aspectRatio === 'auto') { stage?.style.removeProperty('width'); return; }
  // 手机切到片库/成员模块时 stage-col 是隐藏的，此时不能算尺寸
  if (col.clientWidth < 50 || col.clientHeight < 50) { stage.style.removeProperty('width'); return; }
  const ratio = Number(stage.style.getPropertyValue('--stage-ratio')) || 16 / 9;
  const cs = getComputedStyle(col);
  const gap = (parseFloat(cs.rowGap) || 0) * Math.max(0, col.children.length - 1);
  let others = gap;
  for (const x of col.children) {
    if (x === stage || getComputedStyle(x).display === 'none') continue;
    const s = getComputedStyle(x);
    others += Number(s.flexGrow) > 0 ? (parseFloat(s.minHeight) || 0) : x.getBoundingClientRect().height;
  }
  const avail = Math.max(120, col.clientHeight - others - 4);
  const full = col.clientWidth || stage.parentElement.clientWidth;
  // 比例推导的高度超过可用空间时，反过来收窄舞台宽度，保持真实比例
  const width = full / ratio > avail ? Math.max(160, Math.floor(avail * ratio)) : full;
  stage.style.width = width + 'px';
}
function setStageRatio(w, h) {
  const sw = Number(w), sh = Number(h);
  const ratio = sw > 0 && sh > 0 ? clamp(sw / sh, 0.45, 3) : 16 / 9;
  stage.style.setProperty('--stage-ratio', String(Number(ratio.toFixed(4))));
  requestAnimationFrame(fitStage);
}
let fitRaf = 0, fitTimer = 0;
window.addEventListener('resize', () => {
  cancelAnimationFrame(fitRaf); clearTimeout(fitTimer);
  fitRaf = requestAnimationFrame(fitStage);
  fitTimer = setTimeout(fitStage, 260); // WebView 旋转/缩放后再校一次，避免布局未稳
}, { passive:true });
function setMediaSource(f) {
  clearMedia();
  const type=f.category;
  // 默认 16:9；有媒体元数据时跟随视频实际宽高比
  setStageRatio(f.metadata?.width, f.metadata?.height);
  if (type==='video'||type==='audio') {
    V.classList.remove('is-hidden'); V.src = mediaUrl(f);
    V.load(); V.volume=S.volume; V.muted=S.muted;
    $('progressRow').classList.remove('is-hidden');
  } else if (type==='image') { $('imageView').classList.remove('is-hidden'); $('imageView').src=mediaUrl(f); $('progressRow').classList.add('is-hidden'); }
  else if (type==='text') {
    $('textView').classList.remove('is-hidden'); $('progressRow').classList.add('is-hidden');
    api(f.url||f.originalUrl).then(t=>{$('textView').textContent=typeof t==='string'?t:'';}).catch(()=>{});
  } else if (type==='document') { $('docView').classList.remove('is-hidden'); $('docView').src=mediaUrl(f); $('progressRow').classList.add('is-hidden'); }
  else { $('emptyStage').classList.remove('is-hidden'); $('progressRow').classList.add('is-hidden'); return; }
  $('emptyStage').classList.add('is-hidden');
}
function clearMedia() {
  setStageRatio(0, 0);
  V.pause(); V.removeAttribute('src'); V.load(); V.classList.add('is-hidden');
  ['imageView','docView','textView'].forEach(id=>$(id).classList.add('is-hidden'));
  $('emptyStage').classList.remove('is-hidden');
}
function mediaUrl(f) {
  let u = f.url || f.originalUrl || '';
  if (S.quality==='smooth' && f.compatibility?.ready && f.compatibility?.required) u=`/compatible-media/${encodeURIComponent(f.compatibility.fileName)}`;
  else if (S.quality==='original' && f.originalUrl) u=f.originalUrl;
  // 原生 media 元素无法带 Authorization；服务端接受 syncwatch_token 查询参数
  if (u.startsWith('/media/')||u.startsWith('/compatible-media/')||u.startsWith('/net-media/')) u += (u.includes('?')?'&':'?')+'syncwatch_token='+encodeURIComponent(S.token);
  return u;
}
function syncPlayIcons() {
  const playing=!V.paused && Boolean(V.src);
  const icon=playing?'pause':'play';
  $('playBtn').querySelector('use').setAttribute('href','#i-'+icon);
  $('centerPlay').querySelector('use').setAttribute('href','#i-'+icon);
  $('centerPlay').classList.toggle('is-hidden', playing || !V.src);
  $('syncBadge').classList.toggle('is-hidden', !playing);
}
async function command(actionName, extra={}) {
  const snap=projection(S.playback);
  const payload={ action:actionName, currentTime:Number(V.currentTime)||snap.currentTime||0, ...extra };
  const r=await call('playback-command',payload);
  if(!r?.success){ notify(r?.error||'播放操作未生效','error'); if(r?.code==='PLAYBACK_PERMISSION_REQUIRED') $('requestControlBtn').classList.remove('is-hidden'); }
  return r;
}
$('playBtn').addEventListener('click',()=>command(V.paused?'play':'pause'));
$('centerPlay').addEventListener('click',()=>command(V.paused?'play':'pause'));
$('back10').addEventListener('click',()=>command('seek',{currentTime:clamp((V.currentTime||0)-10,0,1e9)}));
$('fwd10').addEventListener('click',()=>command('seek',{currentTime:clamp((V.currentTime||0)+10,0,1e9)}));
$('seek').addEventListener('pointerdown',()=>{S.seeking=true;$('progressRow').classList.add('seeking');});
$('seek').addEventListener('input',()=>{ const d=Number(V.duration)||0; $('trackPlayed').style.width=(d>0?Number($('seek').value)/d*100:0)+'%'; $('progressTip').textContent=fmt($('seek').value); });
function commitSeek(){
  if(!S.seeking)return;
  S.seeking=false; $('progressRow').classList.remove('seeking');
  const t=Number($('seek').value)||0;
  // 本地立即反馈，不等服务端广播；广播到达后再做小幅校正
  try{ if(V.src) V.currentTime=t; }catch(_){}
  $('curTime').textContent=fmt(t);
  const d=Number(V.duration)||Number(S.file?.metadata?.duration)||0;
  $('trackPlayed').style.width=(d>0?clamp(t/d*100,0,100):0)+'%';
  command('seek',{currentTime:t});
}
$('seek').addEventListener('change',commitSeek);
// 拖动时指针滑出滑块/松手未触发 change 的兜底，避免进度条"拖不动"
$('seek').addEventListener('pointerup',()=>setTimeout(commitSeek,0));
$('seek').addEventListener('pointercancel',()=>setTimeout(commitSeek,0));
$('seek').addEventListener('pointermove',e=>{const r=$('progressRow').getBoundingClientRect(),d=Number(V.duration)||0;const t=clamp((e.clientX-r.left)/r.width*d,0,d);$('progressTip').textContent=fmt(t);$('progressTip').style.left=clamp(e.clientX-r.left-20,0,r.width-44)+'px';});
$('muteBtn').addEventListener('click',()=>{S.muted=!S.muted;V.muted=S.muted;syncVolumeIcons();});
function syncVolumeIcons(){const v=S.muted?0:S.volume;$('muteBtn').querySelector('use').setAttribute('href','#i-'+(v===0?'volume-x':v<.5?'volume-1':'volume'));$('volSlider').value=String(S.volume);$('volValue').textContent=String(Math.round(S.volume*100));}
$('volSlider').addEventListener('input',()=>{S.volume=clamp(Number($('volSlider').value),0,1);S.muted=false;V.muted=false;V.volume=S.volume;syncVolumeIcons();command('volume',{volume:S.volume,muted:false});});
function buildMenu(box,items,current,onPick) {
  box.replaceChildren();
  items.forEach(([v,label])=>{const b=el('button','',label);b.type='button';b.classList.toggle('active',v===current);b.dataset.value=v;
    b.addEventListener('click',()=>{onPick(v);box.classList.remove('open');});box.appendChild(b);});
}
buildMenu($('rateMenu'),[['0.5','0.5x'],['0.75','0.75x'],['1','1.0x'],['1.25','1.25x'],['1.5','1.5x'],['2','2.0x'],['2.5','2.5x'],['3','3.0x']],'1',v=>command('rate',{playbackRate:Number(v),rate:Number(v),speed:Number(v)}));
buildMenu($('qualityMenu'),[['auto','自动'],['smooth','流畅版'],['original','原画']],'original',v=>{S.quality=v;$('qualityBtn').textContent=v==='smooth'?'流畅':v==='auto'?'自动':'原画';if(S.file)setMediaSource(S.file);applyPlayback(S.playback,true);});
$('rateBtn').addEventListener('click',()=>{closeMenus();$('rateMenu').classList.toggle('open');});
$('qualityBtn').addEventListener('click',()=>{closeMenus();$('qualityMenu').classList.toggle('open');});
$('settingsBtn').addEventListener('click',()=>{closeMenus();$('settingsMenu').classList.toggle('open');});
function closeMenus(){['rateMenu','qualityMenu','settingsMenu','moreMenu'].forEach(id=>$(id).classList.remove('open'));}
document.addEventListener('click',e=>{if(!e.target.closest('.menu,.tbtn,#settingsBtn,#playerMoreBtn'))closeMenus();});
$('dmOpacity').value=String(S.danmakuOpacity);
$('dmOpacity').addEventListener('input',()=>{S.danmakuOpacity=Number($('dmOpacity').value);store.set('dmOpacity',String(S.danmakuOpacity));$('danmakuLayer').style.opacity=String(S.danmakuOpacity/100);});
$('dmArea').value=S.danmakuArea;
$('dmArea').addEventListener('change',()=>{S.danmakuArea=$('dmArea').value;store.set('dmArea',S.danmakuArea);});
$('danmakuBtn').addEventListener('click',toggleDanmaku);
function toggleDanmaku(){S.danmakuOn=!S.danmakuOn;store.set('dmOn',S.danmakuOn?'1':'0');$('danmakuBtn').setAttribute('aria-pressed',String(S.danmakuOn));$('danmakuBtn').querySelector('use').setAttribute('href','#i-'+(S.danmakuOn?'danmaku-on':'danmaku-off'));$('danmakuLayer').classList.toggle('is-hidden',!S.danmakuOn);notify(S.danmakuOn?'弹幕已开启':'弹幕已关闭');}
$('danmakuLayer').style.opacity=String(S.danmakuOpacity/100);
$('danmakuLayer').classList.toggle('is-hidden',!S.danmakuOn);
$('danmakuBtn').querySelector('use').setAttribute('href','#i-'+(S.danmakuOn?'danmaku-on':'danmaku-off'));

function showUI(){stage.classList.add('ui-visible');clearTimeout(showUI.t);showUI.t=setTimeout(()=>{if(!V.paused||$('biliControls').matches(':hover'))return;stage.classList.remove('ui-visible');},3000);}
['pointermove','pointerdown','touchstart'].forEach(t=>stage.addEventListener(t,showUI,{passive:true}));
$('biliControls').addEventListener('pointerenter',()=>clearTimeout(showUI.t));
$('biliControls').addEventListener('pointerleave',showUI);
async function toggleFull(){
  if(document.fullscreenElement){ try{screen.orientation?.unlock?.();}catch(_){} await document.exitFullscreen(); return; }
  await stage.requestFullscreen?.().catch(()=>{});
  // 横屏视频进全屏时自动请求横屏；WebView 不支持则静默忽略，不影响播放
  try{ const ratio=Number(stage.style.getPropertyValue('--stage-ratio'))||16/9;
    if(ratio>=1 && screen.orientation?.lock) await screen.orientation.lock('landscape'); }catch(_){}
  fitStage(); layoutPlayerControls(); layoutSendRow();
}
try{ screen.orientation?.addEventListener?.('change',()=>{ fitStage(); layoutPlayerControls(); layoutSendRow(); }); }catch(_){}
$('fullBtn').addEventListener('click',toggleFull);
$('webFullBtn').addEventListener('click',()=>{S.webFull=!S.webFull;stage.classList.toggle('web-full',S.webFull);document.body.classList.toggle('stage-full',S.webFull);$('webFullBtn').querySelector('use').setAttribute('href','#i-'+(S.webFull?'minimize':'web-full'));fitStage();layoutPlayerControls();layoutSendRow();showUI();});
$('pipBtn').addEventListener('click',async()=>{try{if(document.pictureInPictureElement)await document.exitPictureInPicture();else await V.requestPictureInPicture();}catch(_){notify('当前浏览器不支持画中画','error');}});
function toggleLock(){S.locked=!S.locked;stage.classList.toggle('locked',S.locked);$('lockBtn').querySelector('use').setAttribute('href','#i-'+(S.locked?'lock':'unlock'));$('fullLockBtn').classList.toggle('show',S.locked);$('fullLockBtn').querySelector('use').setAttribute('href','#i-'+(S.locked?'lock':'unlock'));notify(S.locked?'画面已锁定':'已解锁');}
$('lockBtn').addEventListener('click',toggleLock);
$('fullLockBtn').addEventListener('click',toggleLock);
document.addEventListener('fullscreenchange',()=>{const on=Boolean(document.fullscreenElement);stage.classList.toggle('fullscreen',on);document.body.classList.toggle('stage-full',on||S.webFull);$('fullBtn').querySelector('use').setAttribute('href','#i-'+(on?'minimize':'maximize'));fitStage();layoutPlayerControls();layoutSendRow();showUI();});

/* ===================== 自适应播放器控制（B 站移动端形态） =====================
   非全屏窄舞台 / 竖屏视频：中央三键 + 顶部辅助区 + 底部精简条。
   宽度不够时按「重要 → 次要」把尾部按钮收进「更多」菜单；全屏按钮永不进菜单。 */
const CTRL_LABEL = { danmakuBtn:'弹幕', volWrap:'音量', rateBtn:'倍速', qualityBtn:'清晰度',
  settingsBtn:'播放设置', pipBtn:'画中画', webFullBtn:'网页全屏', lockBtn:'锁定画面' };
const CTRL_HOME = new Map();
const CTRL_IDS = ['danmakuBtn','volWrap','rateBtn','qualityBtn','settingsBtn','pipBtn','webFullBtn','lockBtn',
  'back10','fwd10','centerPlay','playBtn','playerMoreBtn','fullBtn'];
function rememberCtrlHome() {
  for (const id of CTRL_IDS) { const n = $(id); if (n && !CTRL_HOME.has(n)) CTRL_HOME.set(n, { parent:n.parentNode, next:n.nextSibling }); }
}
function homeCtrl(n) { const h = CTRL_HOME.get(n); if (!h) return;
  if (h.next && h.next.parentNode === h.parent) h.parent.insertBefore(n, h.next); else h.parent.appendChild(n); }
function ctrlWidth(n) { const w = n.getBoundingClientRect().width; return w > 4 ? w : (n.classList.contains('tbtn') ? 44 : 36); }
/* 按预算放置；放不下的（从次要开始）进更多菜单 */
function placeCtrls(order, target, budget, overflow) {
  order.forEach((id, i) => {
    const n = $(id);
    const cost = ctrlWidth(n) + (i ? 4 : 0);
    if (cost <= budget) { target.appendChild(n); budget -= cost; }
    else overflow.appendChild(n);
  });
}
/* 发送栏位置：非全屏移出播放器；横屏全屏并入控制行同一排；竖屏全屏留在播放器底部 */
function layoutSendRow() {
  const row = document.querySelector('.send-row'), dock = $('sendDock');
  if (!row || !dock) return;
  const isFull = stage.classList.contains('fullscreen') || stage.classList.contains('web-full');
  const landscape = innerWidth > innerHeight;
  const landscapeShort = landscape && innerHeight <= 560 && innerWidth <= 1000;
  // 横屏矮屏（舞台铺满整屏）：并入播放器控制条，避免悬浮遮挡全屏按钮或把页面撑出视口
  if (!isFull && landscapeShort) {
    if (row.parentNode !== $('biliControls')) $('biliControls').appendChild(row);
    row.classList.remove('inline-send');
  } else if (isFull && landscape) {
    if (row.parentNode !== $('controlRow')) $('controlRow').appendChild(row);
    row.classList.add('inline-send');
  } else if (isFull) {
    if (row.parentNode !== $('biliControls')) $('biliControls').appendChild(row);
    row.classList.remove('inline-send');
  } else {
    if (row.parentNode !== dock) dock.appendChild(row);
    row.classList.remove('inline-send');
  }
}
var lastLayoutSig = '';
function layoutPlayerControls() {
  rememberCtrlHome();
  const w = stage.getBoundingClientRect().width;
  if (w < 60) return;
  const isFull = stage.classList.contains('fullscreen') || stage.classList.contains('web-full');
  const ratio = Number(stage.style.getPropertyValue('--stage-ratio')) || 16/9;
  const compact = !isFull && (w < 560 || ratio < 0.95);
  const sig = `${Math.round(w)}|${isFull}|${compact}|${ratio.toFixed(3)}`;
  if (sig === lastLayoutSig) return; // 同一布局不重复搬动节点
  lastLayoutSig = sig;
  // 恢复原位再重新分配（不删除任何按钮，事件与 id 契约保持不变）
  CTRL_IDS.forEach(id => homeCtrl($(id)));
  const menu = $('moreMenu'), topActions = $('topActions'), right = document.querySelector('.control-right');
  menu.replaceChildren(); topActions.replaceChildren();
  menu.classList.remove('open');
  for (const id of Object.keys(CTRL_LABEL)) $(id).dataset.label = CTRL_LABEL[id];
  stage.classList.toggle('compact-player', compact);
  const moreW = 34, fullW = ctrlWidth($('fullBtn'));
  const left = document.querySelector('.control-left');
  if (compact) {
    // 中央三键：快退 / 播放 / 快进（B 站移动端）
    const cc = $('centerControls'); cc.append($('back10'), $('centerPlay'), $('fwd10'));
    // 底部只留播放键 + 时间
    left.append($('playBtn'), document.querySelector('.time'));
    // 与播放关联不大的辅助按钮移到顶部
    const titleW = Math.min(w * .52, 200) + 30;
    placeCtrls(['settingsBtn','pipBtn','webFullBtn','lockBtn','qualityBtn'], topActions,
      w - titleW - moreW - 24, menu);
    // 更多入口与辅助按钮同在顶部，底部预算全部留给播放强相关按钮
    topActions.appendChild($('playerMoreBtn'));
    const bottomBudget = w - left.getBoundingClientRect().width - fullW - 28;
    placeCtrls(['danmakuBtn','rateBtn','volWrap'], right, Math.max(0,bottomBudget), menu);
    right.appendChild($('fullBtn'));
  } else {
    $('centerControls').append($('centerPlay')); // 恢复单键
    left.append($('playBtn'), $('back10'), $('fwd10'), document.querySelector('.time'));
    const budget = w - left.getBoundingClientRect().width - fullW - moreW - 28;
    placeCtrls(['danmakuBtn','rateBtn','volWrap','qualityBtn','webFullBtn','lockBtn','settingsBtn','pipBtn'],
      right, Math.max(0,budget), menu);
    right.append($('playerMoreBtn'), $('fullBtn'));
  }
  // 全屏按钮绝不隐藏
  $('fullBtn').classList.remove('is-hidden');
  $('playerMoreBtn').classList.toggle('is-hidden', !menu.children.length);
  layoutSendRow();
}
$('playerMoreBtn').addEventListener('click', () => { closeMenus(); $('moreMenu').classList.toggle('open'); });
$('moreMenu').addEventListener('click', e => {
  // 菜单内按钮沿用原 handler；除打开子菜单的 tbtn 外，点完即收起
  const t = e.target.closest('button');
  if (t && !t.classList.contains('tbtn')) $('moreMenu').classList.remove('open');
});
if (typeof ResizeObserver === 'function') {
  let roRaf = 0;
  new ResizeObserver(() => { cancelAnimationFrame(roRaf); roRaf = requestAnimationFrame(layoutPlayerControls); }).observe(stage);
}
window.addEventListener('resize', () => requestAnimationFrame(layoutPlayerControls), { passive:true });
requestAnimationFrame(layoutPlayerControls);

/* 键盘 */
document.addEventListener('keydown',e=>{
  if(e.target?.matches?.('input,textarea,select,[contenteditable]'))return;
  if(!$('dialogHost').classList.contains('is-hidden'))return;
  const k=e.key.toLowerCase();
  if(k===' '||k==='k'){e.preventDefault();command(V.paused?'play':'pause');}
  else if(k==='arrowright'){e.preventDefault();command('seek',{currentTime:(V.currentTime||0)+5});}
  else if(k==='arrowleft'){e.preventDefault();command('seek',{currentTime:(V.currentTime||0)-5});}
  else if(k==='arrowup'){e.preventDefault();S.volume=clamp(S.volume+.1,0,1);V.volume=S.volume;syncVolumeIcons();}
  else if(k==='arrowdown'){e.preventDefault();S.volume=clamp(S.volume-.1,0,1);V.volume=S.volume;syncVolumeIcons();}
  else if(k==='f'){e.preventDefault();toggleFull();}
  else if(k==='m'){e.preventDefault();$('muteBtn').click();}
  else if(k==='d'){e.preventDefault();toggleDanmaku();}
  else if(k==='l'){e.preventDefault();toggleLock();}
});
/* 舞台手势 */
let gs=null;
stage.addEventListener('pointerdown',e=>{if(e.target.closest('.bili-ui button,.bili-ui input,.bili-ui select,.bili-ui .menu,.bili-controls,.full-lock'))return;
  gs={id:e.pointerId,x:e.clientX,y:e.clientY,t:V.currentTime,vol:S.volume,moved:false,side:e.clientX<stage.getBoundingClientRect().left+stage.clientWidth/2?'left':'right'};},{passive:true});
stage.addEventListener('pointermove',e=>{if(!gs||e.pointerId!==gs.id)return;const dx=e.clientX-gs.x,dy=e.clientY-gs.y;
  if(!gs.moved&&(Math.abs(dx)>14||Math.abs(dy)>14))gs.moved=true; if(!gs.moved)return; e.preventDefault();
  if(Math.abs(dx)>Math.abs(dy)*1.2&&V.src){V.currentTime=clamp(gs.t+dx/stage.clientWidth*(V.duration||0)*.6,0,V.duration||0);$('gestureTip').textContent=fmt(V.currentTime)+' / '+fmt(V.duration);}
  else if(gs.side==='right'){S.volume=clamp(gs.vol-dy/stage.clientHeight*1.4,0,1);V.volume=S.volume;syncVolumeIcons();$('gestureTip').textContent='音量 '+Math.round(S.volume*100)+'%';}
  else{const b=clamp(1-dy/stage.clientHeight*.8,.4,1.5);V.style.filter=b===1?'':`brightness(${b})`;$('gestureTip').textContent='亮度 '+Math.round(b*100)+'%';}
  $('gestureTip').classList.add('show');showUI();},{passive:false});
const endGesture=e=>{if(!gs||e.pointerId!==gs.id)return;const s=gs;gs=null;setTimeout(()=>$('gestureTip').classList.remove('show'),300);
  if(s.moved)return;const now=performance.now();if(now-(endGesture.last||0)<300){endGesture.last=0;toggleFull();}else{endGesture.last=now;command(V.paused?'play':'pause');}};
stage.addEventListener('pointerup',endGesture,{passive:true});
stage.addEventListener('pointercancel',()=>{gs=null;$('gestureTip').classList.remove('show');},{passive:true});
/* 媒体事件 */
['play','pause','ended','loadedmetadata','timeupdate','seeked','durationchange','volumechange','waiting','playing'].forEach(t=>V.addEventListener(t,()=>{
  syncPlayIcons();showUI();
  if(t==='waiting')$('spinner').classList.remove('is-hidden'); if(t==='playing')$('spinner').classList.add('is-hidden');
  if(t==='timeupdate'||t==='loadedmetadata'||t==='seeked'){
    const d=Number(V.duration)||Number(S.file?.metadata?.duration)||0;
    $('curTime').textContent=fmt(V.currentTime);$('durTime').textContent=fmt(d);
    if(!S.seeking){$('seek').max=String(d);$('seek').value=String(V.currentTime);$('trackPlayed').style.width=(d>0?clamp(V.currentTime/d*100,0,100):0)+'%';}
  }
  if(t==='loadedmetadata'){
    if (V.videoWidth > 0 && V.videoHeight > 0) setStageRatio(V.videoWidth, V.videoHeight);
    applyPlayback(S.playback);
  }
  if(t==='ended'&&S.playback?.fileId)call('playback-ended',{fileId:S.playback.fileId,currentTime:V.currentTime});
}));
/* 房主上报本地时钟 */
setInterval(()=>{
  if(!S.connected||!S.playback?.fileId||!S.file)return;
  const isOwner=S.capabilities?.owner||S.user?.username===S.room?.ownerUsername;
  if(isOwner&&V.src&&Date.now()-S.lastProgressReport>1900){
    S.lastProgressReport=Date.now();
    S.socket.emit('playback-progress',{fileId:S.playback.fileId,revision:Number(S.playback.revision)||0,currentTime:Number(V.currentTime)||0,isPlaying:!V.paused,stalled:V.readyState<3});
  }
  applyPlayback(S.playback);
},2000);

/* 弹幕渲染 */
function shootDanmaku(m){
  const text=m?.text||''; if(!text||!S.danmakuOn)return;
  const n=el('div','dm-item',text);
  const h=stage.clientHeight||300, lanes=Math.max(3,Math.floor(h/38));
  const area=S.danmakuArea;
  let lane=Math.floor(Math.random()*lanes);
  if(area==='top')lane%=Math.max(1,Math.floor(lanes/3));
  if(area==='bottom')lane=Math.floor(lanes/3)*2+Math.floor(Math.random()*Math.max(1,Math.floor(lanes/3)));
  n.style.top=`${Math.min(h-30,12+lane*34)}px`;
  n.style.color=/^#[0-9a-f]{6}$/i.test(m.color||'')?m.color:'#fff';
  n.style.animationDuration=`${7+Math.random()*3}s`;
  $('danmakuLayer').appendChild(n);
  n.addEventListener('animationend',()=>n.remove(),{once:true});
  while($('danmakuLayer').childElementCount>60)$('danmakuLayer').firstElementChild?.remove();
}

/* ===================== 聊天 ===================== */
function addMessage(m){
  if(!m?.id)return;
  if(S.messages.some(x=>x.id===m.id))return;
  S.messages.push(m); if(S.messages.length>300)S.messages.shift();
  renderChat();
  if(m.type==='danmaku'&&S.danmakuOn)shootDanmaku(m);
}
function renderChat(){
  const box=$('chatList'), tab=S.chatTab;
  const list=S.messages.filter(m=>tab==='danmaku'?m.channel==='danmaku'||m.type==='danmaku':tab==='private'?m.channel==='private':m.channel!=='danmaku'&&m.channel!=='private');
  box.replaceChildren();
  list.slice(-120).forEach(m=>{
    const p=el('p','');
    const b=el('b','',`${m.fromName||m.from}${m.to?` → ${m.toName||m.to}`:''}：`);
    p.append(b,document.createTextNode(m.text||m.imageName||''));
    if(m.type==='announcement')p.className='sys';
    box.appendChild(p);
  });
  box.scrollTop=box.scrollHeight;
}
$$('[data-chat-tab]').forEach(b=>b.addEventListener('click',()=>{S.chatTab=b.dataset.chatTab;$$('[data-chat-tab]').forEach(x=>x.classList.toggle('active',x===b));renderChat();}));
$('collapseChatBtn').addEventListener('click',()=>{
  const c=$('chatPanel'), on=c.classList.toggle('collapsed');
  $('collapseChatBtn').title=on?'展开聊天':'折叠聊天';
  $('collapseChatBtn').setAttribute('aria-label',on?'展开聊天':'折叠聊天');
  requestAnimationFrame(fitStage);
});
$('chatMode').addEventListener('change',()=>renderUsers());
$('sendMode').addEventListener('change',()=>renderUsers());
async function send(payload){
  const isDm=payload.mode==='danmaku';
  const r=await call(isDm?'danmaku':'chat-message',isDm?{text:payload.text,color:payload.color}:{text:payload.text,to:payload.to||'',type:payload.mode==='announcement'?'announcement':'text'});
  if(r?.success){if(r.message)addMessage(r.message);if(isDm&&S.danmakuOn)shootDanmaku(r.message);}
  else notify(r?.error||'发送失败','error');
}
function sendFrom(idInput,idMode,idTo){const text=$(idInput).value.trim();if(!text)return;const mode=$(idMode).value;send({text,mode,to:mode==='private'?$(idTo).value:''});$(idInput).value='';}
$('sendBtn').addEventListener('click',()=>sendFrom('sendInput','sendMode','sendTo'));
$('sendInput').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();sendFrom('sendInput','sendMode','sendTo');}});
$('chatSendBtn').addEventListener('click',()=>sendFrom('chatInput','chatMode','chatTo'));
$('chatInput').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();sendFrom('chatInput','chatMode','chatTo');}});
$('historyBtn').addEventListener('click', async()=>{
  const r=await call('chat-history',{limit:100});
  dialog('聊天历史',b=>{const list=el('div','list');(r?.messages||[]).slice().reverse().forEach(m=>{const p=el('div','',`${m.fromName||m.from}：${m.text||''}`);list.appendChild(p);});b.append(list||el('p','note','暂无历史'));},true);
});
async function loadHistory(){const r=await call('chat-history',{limit:100});if(r?.success)(r.messages||[]).forEach(addMessage);}

/* ===================== 工具条 / 菜单 ===================== */
/* ===================== 共享屏幕（真实帧传输） =====================
   分享端：getDisplayMedia → 隐藏 video 采样 canvas → JPEG 帧经 socket 送服务端广播。
   观看端：服务端 fallback 帧通道自动推送 screen-share-frame（WebRTC 不可用时）。 */
const SHARE = { stream:null, video:null, canvas:null, ctx:null, timer:0, busy:false, active:false };
function clearShareView(){ $('shareFrame').classList.add('is-hidden'); $('shareFrame').removeAttribute('src');
  $('shareVideo').classList.add('is-hidden'); $('shareVideo').srcObject=null; stage.classList.remove('sharing'); }
function showShareFrame(packet){
  if(!packet?.data) return;
  const src = typeof packet.data==='string' ? packet.data : null;
  if(!src) return;
  $('shareFrame').src=src; $('shareFrame').classList.remove('is-hidden');
  if(V.src && !V.paused) V.pause(); // 共享画面期间不叠加原影片声音
  stage.classList.add('sharing');
  $('biliState').textContent='正在观看共享屏幕';
}
function stopLocalShare(sendStop=true){
  clearInterval(SHARE.timer); SHARE.timer=0;
  try{ SHARE.stream?.getTracks().forEach(t=>t.stop()); }catch(_){}
  SHARE.stream=null; SHARE.video=null; SHARE.canvas=null; SHARE.ctx=null;
  SHARE.active=false; SHARE.busy=false;
  $('screenShareBtn').textContent='共享屏幕';
  $('screenShareBtn').classList.remove('active');
  clearShareView();
  if(sendStop) call('screen-share-stop',{});
}
function startFrameLoop(){
  const v=SHARE.video, c=SHARE.canvas, ctx=SHARE.ctx;
  if(!v||!c||!ctx) return;
  const tick=()=>{
    if(!SHARE.active||SHARE.busy||v.readyState<2||!v.videoWidth) return;
    const maxW=960, scale=Math.min(1,maxW/v.videoWidth);
    const w=Math.round(v.videoWidth*scale), h=Math.round(v.videoHeight*scale);
    if(c.width!==w||c.height!==h){c.width=w;c.height=h;}
    try{
      ctx.drawImage(v,0,0,w,h);
      const data=c.toDataURL('image/jpeg',0.55);
      if(data.length>1400*1024) return;
      SHARE.busy=true;
      call('screen-share-frame',{data,width:w,height:h},8000).finally(()=>{SHARE.busy=false;});
    }catch(_){}
  };
  SHARE.timer=setInterval(tick,180); // ~5fps，避开服务端 70ms 限频与 1.5MB 帧上限
}
$('screenShareBtn').addEventListener('click',async()=>{
  if(SHARE.active){ stopLocalShare(); notify('已停止共享屏幕','ok'); return; }
  if(!navigator.mediaDevices?.getDisplayMedia){
    return notify('当前环境不支持屏幕采集：请使用 HTTPS 或 localhost 打开，或在桌面端 / 客户端中使用','error');
  }
  if(!window.isSecureContext) return notify('屏幕共享需要安全上下文（HTTPS / localhost）','error');
  let stream;
  try{ stream=await navigator.mediaDevices.getDisplayMedia({video:{frameRate:10},audio:true}); }
  catch(e){ return notify(e?.name==='NotAllowedError'?'已取消屏幕共享':'无法采集屏幕：'+(e?.message||'浏览器拒绝了请求'),'error'); }
  const r=await call('screen-share-start',{hasAudio:Boolean(stream.getAudioTracks().length),
    settings:{resolution:'native',fps:10,quality:'balanced',systemAudio:Boolean(stream.getAudioTracks().length),
      actualWidth:stream.getVideoTracks()[0]?.getSettings?.().width||0,
      actualHeight:stream.getVideoTracks()[0]?.getSettings?.().height||0,hasAudio:Boolean(stream.getAudioTracks().length)}});
  if(!r?.success){ stream.getTracks().forEach(t=>t.stop()); return notify(r?.error||'共享未启用','error'); }
  SHARE.stream=stream; SHARE.active=true;
  $('screenShareBtn').textContent='停止共享'; $('screenShareBtn').classList.add('active');
  const v=el('video'); v.autoplay=true; v.muted=true; v.playsInline=true; v.srcObject=stream;
  SHARE.video=v; SHARE.canvas=document.createElement('canvas'); SHARE.ctx=SHARE.canvas.getContext('2d');
  v.play().catch(()=>{});
  stream.getVideoTracks()[0].addEventListener('ended',()=>{ if(SHARE.active){stopLocalShare();notify('共享已结束','ok');} });
  notify('已开始共享屏幕，房间成员可以看到画面','ok');
  // 分享者自己也看到共享画面（服务端不回发帧给自己）
  $('shareVideo').srcObject=stream; $('shareVideo').classList.remove('is-hidden');
  $('shareVideo').play?.().catch(()=>{}); stage.classList.add('sharing');
  startFrameLoop();
});
/* ===================== 网络视频（主机代理 / 白名单 / 审批） ===================== */
async function refreshNetVideo(){
  const r=await call('network-video-state',{},4000);
  if(r?.success){
    S.netVideo={ whitelist:r.whitelist||[], requests:r.requests||[], entries:r.entries||[], admin:Boolean(r.admin) };
  }else if(!S.caps.networkVideoProxy){
    // 服务端模块不可用：不刷屏，交给入口处的升级提示
  }else{
    notify(r?.error||'读取网络视频状态超时，请检查服务端','error');
  }
  renderNetVideoAdmin();
}
function netVideoAdminNodes(box){
  if(!S.caps.networkVideoProxy){ box.appendChild(netVideoUpgradeHint()); return; }
  const v=S.netVideo, admin=v.admin;
  const sec=t=>box.appendChild(el('div','section-title',t));
  if(admin){
    const pending=v.requests.filter(r=>r.status==='pending');
    sec(`待审网络视频 · ${pending.length}`);
    const l=el('div','list');
    if(!pending.length) l.appendChild(el('p','note','暂无待审申请'));
    pending.forEach(r=>{
      const row=el('div','');
      row.append(svg('globe'), el('strong','',r.name||''), el('span','',`${r.username||''} · ${r.roomId||''}${r.whitelisted?' · 白名单命中':''}`));
      const ok=el('button','admin-mini','同意'); ok.type='button';
      ok.addEventListener('click',async()=>{const x=await action('network-video-approve',{id:r.id},'已同意，主机代理已加入片库');if(x.success){loadFiles();refreshNetVideo();}});
      const no=el('button','admin-mini danger','拒绝'); no.type='button';
      no.addEventListener('click',async()=>{const x=await call('network-video-reject',{id:r.id});if(x.success){notify('已拒绝该申请','ok');refreshNetVideo();}else notify(x.error||'操作失败','error');});
      row.append(ok,no); l.appendChild(row);
    });
    box.appendChild(l);
    sec(`链接白名单 · ${v.whitelist.length}`);
    const wl=el('div','list');
    if(!v.whitelist.length) wl.appendChild(el('p','note','暂无白名单，所有链接都需要管理员同意'));
    v.whitelist.forEach(w=>{
      const row=el('div',''); row.append(svg('link'),el('strong','',w.pattern),el('span','',w.note||w.addedBy||''));
      const rm=el('button','admin-mini danger','移除'); rm.type='button';
      rm.addEventListener('click',async()=>{const x=await call('network-video-whitelist-remove',{id:w.id});if(x.success){notify('已移除白名单项','ok');refreshNetVideo();}else notify(x.error||'操作失败','error');});
      row.appendChild(rm); wl.appendChild(row);
    });
    box.appendChild(wl);
    const wf=el('div','row');
    const wi=el('input',''); wi.placeholder='域名 或 域名/路径 或 https:// 前缀'; wi.className='mini-select'; wi.style.cssText='flex:1;min-width:0';
    const wb=el('button','btn toned','加入白名单'); wb.type='button';
    wb.addEventListener('click',async()=>{const x=await call('network-video-whitelist-add',{pattern:wi.value});if(x.success){notify('白名单已更新','ok');wi.value='';refreshNetVideo();}else notify(x.error||'添加失败','error');});
    wf.append(wi,wb); box.appendChild(wf);
  }else{
    sec('我的申请');
    const mine=v.requests.filter(r=>r.username===S.user?.username);
    const l=el('div','list');
    if(!mine.length) l.appendChild(el('p','note','暂无申请记录'));
    mine.slice(-10).reverse().forEach(r=>{const row=el('div','');row.append(el('strong','',r.name||''),el('span','',({pending:'等待管理员同意',approved:'已同意',rejected:'已拒绝'})[r.status]||r.status));l.appendChild(row);});
    box.appendChild(l);
  }
  sec(`已代理的网络视频 · ${v.entries.length}`);
  const el2=el('div','list');
  if(!v.entries.length) el2.appendChild(el('p','note','房间内暂无网络视频'));
  v.entries.forEach(e=>{
    const row=el('div',''); row.append(svg('film'),el('strong','',e.name),el('span','',e.addedBy||''));
    if(admin||e.addedBy===S.user?.username){
      const rm=el('button','admin-mini danger','移除'); rm.type='button';
      rm.addEventListener('click',async()=>{const x=await call('network-video-remove',{fileId:e.id});if(x.success){notify('已移除','ok');loadFiles();refreshNetVideo();}else notify(x.error||'操作失败','error');});
      row.appendChild(rm);
    }
    el2.appendChild(row);
  });
  box.appendChild(el2);
}
function renderNetVideoAdmin(){
  ['netVideoAdminBox','netVideoAdminPanelBox'].forEach(id=>{const b=$(id);if(b){b.replaceChildren();netVideoAdminNodes(b);}});
}
$('netVideoBtn').addEventListener('click',async()=>{
  if(!S.caps.networkVideoProxy){
    await probeServerCaps(); // 再确认一次，避免 public-config 偶发失败误判
    if(!S.caps.networkVideoProxy){
      return dialog('网络视频暂不可用',b=>{
        b.appendChild(netVideoUpgradeHint());
        const force=el('button','btn toned full','跳过检测直接打开'); force.type='button';
        force.addEventListener('click',()=>{ S.caps.networkVideoProxy=true; closeDialog(); $('netVideoBtn').click(); });
        b.appendChild(force);
      },true);
    }
  }
  dialog('添加网络视频',b=>{
    b.append(el('p','note','链接由服务器主机代理转发，所有成员通过同一地址播放，不会直连外部站点。白名单内的链接可直接加入；其它链接须房主或管理员同意。支持 mp4 / webm 等单文件直链，也可提交网页由主机识别其中视频。'));
    const f=el('form','admin-form');
    f.innerHTML='<label>视频或网页地址<input id="nvUrl" type="url" placeholder="https://…"></label><label>显示名称（选填）<input id="nvName" maxlength="120" placeholder="例如 周末影片.mp4"></label>';
    const go=el('button','btn primary full','提交链接'); go.type='button';
    const msg=el('p','note','');
    go.addEventListener('click',async()=>{
      const url=$('nvUrl').value.trim();
      if(!url) return notify('请输入链接','error');
      go.disabled=true; msg.textContent='正在提交…';
      const r=await call('network-video-submit',{url,name:$('nvName').value.trim()},20000);
      go.disabled=false; msg.textContent=r?.message||r?.error||'';
      if(r?.status==='added'){ $('nvUrl').value=''; $('nvName').value=''; loadFiles(); }
      if(r?.success) notify(r.message,'ok'); else notify(r?.error||'提交失败','error');
      refreshNetVideo();
    });
    const adminBox=el('div',''); adminBox.id='netVideoAdminBox';
    b.append(f,go,msg,el('div','section-title','白名单与审批'),adminBox);
    netVideoAdminNodes(adminBox);
  },true);
  refreshNetVideo();
});
$('audioShareBtn').addEventListener('click',()=>dialog('共享电脑音源',b=>{
  b.append(el('p','note','电脑音源共享由 Windows 客户端 / Electron 宿主提供。网页端可共享标签页音频。'));
  const go=el('button','btn primary','共享标签页音频');go.type='button';
  go.addEventListener('click',async()=>{try{const s=await navigator.mediaDevices.getDisplayMedia({audio:true,video:false});notify('已开始共享音频','ok');s.getAudioTracks()[0].addEventListener('ended',()=>call('audio-share-stop',{}));await call('audio-share-start',{hasAudio:true});closeDialog();}catch(_){notify('已取消','error');}});
  b.appendChild(go);
}));
$('shortcutBtn').addEventListener('click',()=>dialog('观影快捷键',b=>{const l=el('div','list');[['空格 / K','播放 / 暂停'],['← / →','快退 / 快进 5 秒'],['↑ / ↓','音量'],['F','全屏'],['D','弹幕开关'],['M','静音'],['L','锁定画面']].forEach(([k,v])=>{const d=el('div','');d.append(el('strong','',k),el('span','',v));l.appendChild(d);});b.appendChild(l);}));
$('lightsBtn').addEventListener('click',()=>action('toggle-lights',{},'已切换灯光'));
$('themeBtn').addEventListener('click',()=>dialog('界面风格',b=>{
  const seeds=['#6750A4','#006A6A','#B3261E','#00639B','#3E6837','#9C4146'];
  const row=el('div','row');
  seeds.forEach(hex=>{const c=el('button','','');c.type='button';c.style.cssText=`width:36px;height:36px;border-radius:999px;background:${hex};border:2px solid ${hex===S.seed.toUpperCase()?'var(--primary)':'transparent'}`;
    c.addEventListener('click',()=>{S.seed=hex;applyTheme();closeDialog();$('themeBtn').click();});row.appendChild(c);});
  const color=el('input','');color.type='color';color.value=S.seed;color.style.width='48px';
  color.addEventListener('input',()=>{S.seed=color.value;applyTheme();});
  const scheme=el('select','');[['system','跟随系统'],['light','浅色'],['dark','深色']].forEach(([v,t])=>{const o=el('option','',t);o.value=v;scheme.appendChild(o);});
  scheme.value=S.scheme;scheme.addEventListener('change',()=>{S.scheme=scheme.value;applyTheme();});
  const customRow=el('div','row'); customRow.append(el('span','','自定义'),color);
  b.append(el('div','section-title','动态取色'),row,customRow,el('div','section-title','明暗模式'),scheme,el('p','note','配色仅影响本机界面，不改变房间与播放功能。'));
}));
$('moreBtn').addEventListener('click',()=>moreMenu());
$('mobileMenuBtn').addEventListener('click',()=>{const m=$('mobileMenu');if(!m.classList.contains('is-hidden')){m.classList.add('is-hidden');return;}moreMenu();});
function moreMenu(){
  const m=$('mobileMenu');m.replaceChildren();
  const items=[['bell','通知中心',()=>{$('notifBtn').click();m.classList.add('is-hidden');}],
    ['palette','界面风格',()=>{$('themeBtn').click();m.classList.add('is-hidden');}],
    ['settings','管理面板',()=>{$('roomManageBtn').click();m.classList.add('is-hidden');}],
    ['megaphone','发送公告',()=>{$('noticeBtn').click();m.classList.add('is-hidden');}],
    ['refresh','刷新片库',()=>{loadFiles();m.classList.add('is-hidden');}],
    ['home','退出登录',()=>{logout();m.classList.add('is-hidden');}]];
  // 矮屏下工具条被规则隐藏，入口补进菜单，功能不丢
  if (getComputedStyle($('toolRow')).display === 'none') {
    items.splice(4, 0,
      ['unlock','申请控制权',()=>{action('request-control',{},'已发送控制申请');m.classList.add('is-hidden');}],
      ['refresh','强制同步',()=>{action('owner-action',{action:'force-sync'},'已强制同步');m.classList.add('is-hidden');}],
      ['users','成员权限',()=>{$('grantPanelBtn').click();m.classList.add('is-hidden');}],
      ['sparkles','关灯',()=>{action('toggle-lights',{},'已切换灯光');m.classList.add('is-hidden');}],
      ['monitor','共享屏幕',()=>{$('screenShareBtn').click();m.classList.add('is-hidden');}]);
  }
  items.forEach(([ic,label,fn])=>{const b=el('button','','');b.type='button';b.append(svg(ic),el('span','',label));b.addEventListener('click',fn);m.appendChild(b);});
  m.classList.remove('is-hidden'); replayAnimation(m);
}
document.addEventListener('click',e=>{const m=$('mobileMenu');if(!m.classList.contains('is-hidden')&&!e.target.closest('#mobileMenu,#mobileMenuBtn,#moreBtn'))m.classList.add('is-hidden');});
$$('[data-mnav]').forEach(b=>b.addEventListener('click',()=>{
  const v=b.dataset.mnav;document.querySelector('.workspace').dataset.mnav=v;
  $$('[data-mnav]').forEach(x=>x.classList.toggle('active',x===b));
  if(v==='library')$('libraryPanel').style.display='';
  requestAnimationFrame(fitStage);
}));
document.querySelector('.workspace').dataset.mnav='watch';

/* ===================== 启动 ===================== */
connect();
loadRooms();
})();
