'use strict';

/* SyncWatch · 网络视频（主机代理转发 + 白名单/审批）
 * 独立模块：白名单与申请保存在 dataDir/network-video.json；
 * 已批准条目以 sourceType:'network' 虚拟文件写入 state.files，
 * 对外只暴露同源 /net-media/:id，客户端永远不直接访问外链。
 * © 2026 xuan, Apache-2.0（衍生服务端模块）
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');

const VIDEO_EXT = ['.mp4', '.webm', '.mov', '.mkv', '.avi', '.m4v', '.ogv'];
const MIME_BY_EXT = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm',
  '.mov': 'video/quicktime', '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo', '.ogv': 'video/ogg'
};

function createNetworkVideo(ctx) {
  const {
    io, state, dataDir, persist, publicFile, emitFileToVisible, roomChannel,
    currentRoomId, normalizeRoomId, cleanText, normalizeRemoteVideoUrl,
    normalizeOriginalName, permissionFor, canControl, isSuperAdmin, sessions,
    resolvePublicWebTarget, probePublicWebPage, recordOperation,
    broadcastMediaMutation, emitRoomDirectoryChanged, cleanUsername
  } = ctx;
  const storeFile = path.join(dataDir, 'network-video.json');
  const db = { whitelist: [], requests: [], entries: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
    if (Array.isArray(raw.whitelist)) db.whitelist = raw.whitelist.filter(x => x && x.id && x.pattern).slice(0, 500);
    if (Array.isArray(raw.requests)) db.requests = raw.requests.filter(x => x && x.id && x.url).slice(-500);
    if (Array.isArray(raw.entries)) db.entries = raw.entries.filter(x => x && x.id && x.url).slice(-1000);
  } catch (_) { /* 首次启动或文件损坏：从空配置开始 */ }

  function save() {
    try { fs.writeFileSync(storeFile, JSON.stringify(db, null, 2)); } catch (e) { console.error('网络视频配置保存失败:', e.message); }
  }
  const now = () => Date.now();
  const clip = (v, n) => cleanText(v, n);
  const id = () => crypto.randomUUID();

  /* ---------- 白名单 ---------- */
  function whitelistMatch(url) {
    let u;
    try { u = new URL(String(url)); } catch (_) { return null; }
    for (const w of db.whitelist) {
      const p = String(w.pattern || '').trim();
      if (!p) continue;
      if (/^https?:\/\//i.test(p)) {
        if (String(url).toLowerCase().startsWith(p.toLowerCase())) return w;
      } else {
        const slash = p.indexOf('/');
        const host = (slash < 0 ? p : p.slice(0, slash)).toLowerCase();
        const prefix = slash < 0 ? '' : p.slice(slash);
        const h = u.hostname.toLowerCase();
        if ((h === host || h.endsWith('.' + host)) && (!prefix || u.pathname.toLowerCase().startsWith(prefix.toLowerCase()))) return w;
      }
    }
    return null;
  }
  function normalizePattern(value) {
    const p = String(value || '').trim().slice(0, 500);
    if (!p) return '';
    if (/^https?:\/\//i.test(p)) { try { const u = new URL(p); if (u.protocol === 'https:' && !u.username && !u.password) return p; } catch (_) { return ''; } return ''; }
    const bare = p.replace(/^https?:\/\//i, '').split(/[?#]/)[0];
    if (!/^[a-z0-9.-]+(?:\/[^\s]*)?$/i.test(bare)) return '';
    return bare;
  }

  /* ---------- 虚拟文件 ---------- */
  function entryFor(fileId) { return db.entries.find(x => x.id === fileId) || null; }
  function addEntry({ url, name, roomId, username, approvedBy }) {
    const ext = path.extname(new URL(url).pathname).toLowerCase();
    const fileId = id();
    const file = {
      id: fileId, originalName: normalizeOriginalName(name || path.basename(new URL(url).pathname) || '网络视频.mp4').slice(0, 180),
      storedName: '', sourceType: 'network', sourceUrl: url, size: 0,
      mimeType: MIME_BY_EXT[ext] || 'video/mp4', category: 'video',
      uploadedAt: new Date().toISOString(), uploadedBy: username, roomId,
      relativePath: '', collection: '网络视频', status: 'approved',
      metadata: { duration: 0, width: 0, height: 0, source: '主机代理转发' },
      compatibility: { required: false, ready: true, status: 'native', progress: 100 }
    };
    state.files.push(file);
    if (!state.queue.includes(fileId)) state.queue.push(fileId);
    db.entries.push({ id: fileId, url, name: file.originalName, roomId, addedBy: username, approvedBy: approvedBy || '', createdAt: now() });
    save(); persist();
    emitFileToVisible('file-uploaded', file);
    io.to(roomChannel(roomId)).emit('queue-state', state.queue);
    const operation = recordOperation({ roomId, actor: username, action: 'file-upload', summary: `添加网络视频：${file.originalName}`, undo: { kind: 'file-upload', fileId } });
    broadcastMediaMutation(roomId, operation, file, 'upload');
    emitRoomDirectoryChanged(roomId, 'media-uploaded');
    return { fileId, file };
  }
  function removeEntry(fileId, actor, roomId) {
    const entry = entryFor(fileId); if (!entry) return false;
    db.entries = db.entries.filter(x => x.id !== fileId);
    state.files = state.files.filter(f => f.id !== fileId);
    state.queue = state.queue.filter(q => q !== fileId);
    save(); persist();
    io.to(roomChannel(roomId)).emit('file-deleted', { fileId, id: fileId });
    io.to(roomChannel(roomId)).emit('queue-state', state.queue);
    recordOperation({ roomId, actor, action: 'file-delete', summary: `移除网络视频：${entry.name}` });
    return true;
  }

  /* ---------- 权限 ---------- */
  function adminUser(user) {
    if (!user) return false;
    const session = sessions.get(user.sessionToken) || {};
    const room = state.rooms[user.roomId] || {};
    return Boolean(session.isServerHost || session.adminVerifiedAt || isSuperAdmin(user.username)
      || user.username === 'admin' || user.username === room.ownerUsername);
  }
  function stateFor(user) {
    const admin = adminUser(user);
    return {
      whitelist: db.whitelist.map(w => ({ ...w })),
      requests: (admin ? db.requests : db.requests.filter(r => r.username === user.username)).map(r => ({ ...r })),
      entries: db.entries.filter(e => e.roomId === user.roomId).map(e => ({ id: e.id, name: e.name, roomId: e.roomId, addedBy: e.addedBy, createdAt: e.createdAt, url: '' })),
      admin
    };
  }
  function broadcastState() {
    for (const user of ctx.users.values()) {
      io.to(user.socketId).emit('network-video-state', stateFor(user));
    }
  }
  function needAdmin(ack) { return ack ? ack({ success: false, error: '只有房主或管理员可以执行此操作' }) : null; }

  /* ---------- 代理转发 ---------- */
  const activeStreams = new Map();
  function requestUpstream(url, method, range, redirects = 0) {
    return new Promise((resolve, reject) => {
      resolvePublicWebTarget(url).then(({ parsed, address, family }) => {
        if (redirects > 3) return reject(new Error('外链重定向次数过多'));
        const transport = parsed.protocol === 'https:' ? https : http;
        const headers = {
          'User-Agent': `SyncWatch/2.4.4 NetworkVideoProxy`,
          Accept: 'video/*,application/octet-stream;q=0.9,*/*;q=0.5'
        };
        if (range) headers.Range = range;
        const request = transport.request(parsed, {
          method, headers,
          lookup: (_host, _opts, cb) => cb(null, address, family)
        }, response => {
          const status = Number(response.statusCode) || 0;
          if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
            response.resume();
            let next;
            try { next = new URL(response.headers.location, parsed).href; } catch (_) { return reject(new Error('外链返回了无效的重定向地址')); }
            if (!/^https:\/\//i.test(next)) return reject(new Error('外链重定向到了非 HTTPS 地址'));
            return requestUpstream(next, method, range, redirects + 1).then(resolve, reject);
          }
          resolve(response);
        });
        request.setTimeout(20000, () => request.destroy(new Error('外链请求超时')));
        request.on('error', reject);
        request.end();
      }).catch(reject);
    });
  }
  function installHttp(app, requireSession) {
    const handler = async (req, res) => {
      const fileId = String(req.params.id || '');
      const entry = entryFor(fileId);
      const file = state.files.find(f => f.id === fileId && f.sourceType === 'network');
      if (!entry || !file) return res.status(404).end();
      if (!req.syncWatchSession || normalizeRoomId(req.syncWatchSession.roomId) !== normalizeRoomId(entry.roomId)) return res.status(404).end();
      const token = String(req.syncWatchToken || '');
      const count = activeStreams.get(token) || 0;
      if (count >= 6) return res.status(429).json({ success: false, error: '同时播放的网络视频过多' });
      activeStreams.set(token, count + 1);
      let released = false;
      const release = () => {
        if (released) return; released = true;
        const left = (activeStreams.get(token) || 1) - 1;
        if (left <= 0) activeStreams.delete(token); else activeStreams.set(token, left);
      };
      res.on('close', release);
      try {
        const range = String(req.headers.range || '').slice(0, 200);
        const upstream = await requestUpstream(entry.url, req.method === 'HEAD' ? 'HEAD' : 'GET', range);
        const status = Number(upstream.statusCode) || 502;
        if (status < 200 || status >= 400) { upstream.resume(); release(); return res.status(status === 404 ? 404 : 502).end(); }
        const forward = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified', 'cache-control'];
        for (const key of forward) if (upstream.headers[key]) res.setHeader(key, upstream.headers[key]);
        if (!res.getHeader('Accept-Ranges') && !range) res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.status(status);
        if (req.method === 'HEAD') { upstream.resume(); release(); return res.end(); }
        upstream.pipe(res);
        upstream.on('error', () => { release(); res.destroy(); });
        res.on('close', () => upstream.destroy());
      } catch (e) {
        release();
        if (!res.headersSent) res.status(502).json({ success: false, error: `主机代理取流失败：${clip(e.message, 120)}` });
        else res.destroy();
      }
    };
    app.get('/net-media/:id', requireSession, handler);
    app.head('/net-media/:id', requireSession, handler);
  }

  /* ---------- socket 事件 ---------- */
  function installSocket(socket, onSafe, socketUser) {
    const ackUser = a => socketUser(socket, a);
    const assertAdmin = (a) => { const u = ackUser(a); return adminUser(u) ? u : (needAdmin(a), null); };

    onSafe('network-video-state', (_p, a) => {
      const user = ackUser(a); if (!user) return;
      return a?.({ success: true, ...stateFor(user) });
    });

    onSafe('network-video-submit', async (payload = {}, a) => {
      const user = ackUser(a); if (!user) return;
      let url = normalizeRemoteVideoUrl(payload.url || payload.sourceUrl);
      if (!url) return a?.({ success: false, error: '仅支持公开 HTTPS 视频直链（不能是本机或内网地址）' });
      // 输入网页地址时，先由服务端识别其中的公开媒体直链
      if (!VIDEO_EXT.includes(path.extname(new URL(url).pathname).toLowerCase())) {
        try {
          const probed = await probePublicWebPage(url);
          const pick = (payload.resourceUrl && probed.resources.find(r => r.url === payload.resourceUrl)) || probed.resources[0];
          if (!pick) return a?.({ success: false, error: '该网页没有识别到可代理的公开视频直链' });
          url = normalizeRemoteVideoUrl(pick.url);
          if (!url) return a?.({ success: false, error: '识别到的媒体地址不是公开 HTTPS 直链' });
        } catch (e) { return a?.({ success: false, error: `网页识别失败：${clip(e.message, 120)}` }); }
      }
      if (!VIDEO_EXT.includes(path.extname(new URL(url).pathname).toLowerCase())) {
        return a?.({ success: false, error: 'HLS 分片与未知格式暂不支持主机代理，请提交 mp4/webm 等单文件直链' });
      }
      const name = clip(payload.name, 160) || path.basename(new URL(url).pathname) || '网络视频.mp4';
      const hit = whitelistMatch(url);
      const canUpload = permissionFor(user.username, user.roomId)?.upload || canControl(user);
      if (hit && canUpload) {
        const { fileId, file } = addEntry({ url, name, roomId: user.roomId, username: user.username, approvedBy: `白名单：${hit.pattern}` });
        broadcastState();
        return a?.({ success: true, status: 'added', whitelisted: true, fileId, file: publicFile(file), message: '链接在白名单内，已由主机代理加入片库' });
      }
      if (db.requests.some(r => r.url === url && r.roomId === user.roomId && r.status === 'pending')) {
        return a?.({ success: false, code: 'NETWORK_VIDEO_PENDING', error: '该链接已有待审核申请，请等待管理员同意' });
      }
      if (db.entries.some(e => e.url === url && e.roomId === user.roomId)) {
        return a?.({ success: false, code: 'NETWORK_VIDEO_EXISTS', error: '该链接已在当前房间片库中' });
      }
      const request = { id: id(), url, name, username: user.username, roomId: user.roomId,
        createdAt: now(), status: 'pending', whitelisted: Boolean(hit), note: hit ? '白名单命中，但当前账号无上传权限' : '' };
      db.requests.push(request); db.requests = db.requests.slice(-500); save();
      broadcastState();
      io.to(roomChannel(user.roomId)).emit('network-video-request', { id: request.id, name, username: user.username, url });
      return a?.({ success: true, status: 'pending', requestId: request.id,
        message: hit ? '链接在白名单内，但您没有上传权限，已提交管理员审核' : '链接不在白名单，已提交管理员审核，同意后由主机代理播放' });
    });

    onSafe('network-video-approve', (payload = {}, a) => {
      const admin = assertAdmin(a); if (!admin) return;
      const request = db.requests.find(r => r.id === payload.id && r.status === 'pending');
      if (!request) return a?.({ success: false, error: '申请不存在或已处理' });
      if (normalizeRoomId(request.roomId) !== normalizeRoomId(admin.roomId) && !adminUser({ ...admin, roomId: request.roomId, username: admin.username })) {
        // 服务器级管理员可跨房间审批；房主仅本房间
        const session = sessions.get(admin.sessionToken) || {};
        if (!(session.isServerHost || session.adminVerifiedAt || isSuperAdmin(admin.username) || admin.username === 'admin')) {
          return a?.({ success: false, error: '只能审批本房间的申请' });
        }
      }
      request.status = 'approved'; request.decidedBy = admin.username; request.decidedAt = now();
      const { fileId, file } = addEntry({ url: request.url, name: request.name, roomId: request.roomId, username: request.username, approvedBy: admin.username });
      request.fileId = fileId; save(); broadcastState();
      io.to(roomChannel(request.roomId)).emit('network-video-approved', { id: request.id, name: request.name, fileId });
      return a?.({ success: true, fileId, file: publicFile(file), message: '已同意，网络视频由主机代理加入片库' });
    });

    onSafe('network-video-reject', (payload = {}, a) => {
      const admin = assertAdmin(a); if (!admin) return;
      const request = db.requests.find(r => r.id === payload.id && r.status === 'pending');
      if (!request) return a?.({ success: false, error: '申请不存在或已处理' });
      request.status = 'rejected'; request.decidedBy = admin.username; request.decidedAt = now();
      save(); broadcastState();
      io.to(roomChannel(request.roomId)).emit('network-video-rejected', { id: request.id, name: request.name });
      return a?.({ success: true, message: '已拒绝该网络视频申请' });
    });

    onSafe('network-video-whitelist-add', (payload = {}, a) => {
      const admin = assertAdmin(a); if (!admin) return;
      const pattern = normalizePattern(payload.pattern);
      if (!pattern) return a?.({ success: false, error: '白名单格式无效：请填公开域名、域名/路径前缀，或 https:// 开头的 URL 前缀' });
      if (db.whitelist.some(w => w.pattern === pattern)) return a?.({ success: false, error: '该白名单项已存在' });
      if (db.whitelist.length >= 200) return a?.({ success: false, error: '白名单数量已达上限' });
      db.whitelist.push({ id: id(), pattern, note: clip(payload.note, 120), addedBy: admin.username, createdAt: now() });
      save(); broadcastState();
      return a?.({ success: true, message: '白名单已更新' });
    });

    onSafe('network-video-whitelist-remove', (payload = {}, a) => {
      const admin = assertAdmin(a); if (!admin) return;
      const before = db.whitelist.length;
      db.whitelist = db.whitelist.filter(w => w.id !== payload.id);
      if (db.whitelist.length === before) return a?.({ success: false, error: '白名单项不存在' });
      save(); broadcastState();
      return a?.({ success: true, message: '已移除白名单项' });
    });

    onSafe('network-video-remove', (payload = {}, a) => {
      const user = ackUser(a); if (!user) return;
      const entry = entryFor(payload.fileId);
      if (!entry) return a?.({ success: false, error: '网络视频不存在' });
      if (!adminUser(user) && entry.addedBy !== user.username) return a?.({ success: false, error: '只能移除自己添加的网络视频' });
      removeEntry(entry.id, user.username, entry.roomId);
      broadcastState();
      return a?.({ success: true, message: '网络视频已移除' });
    });
  }

  return { installHttp, installSocket, isNetworkFile: f => f?.sourceType === 'network', entryFor, whitelistMatch, stateFor };
}

module.exports = { createNetworkVideo, VIDEO_EXT };
