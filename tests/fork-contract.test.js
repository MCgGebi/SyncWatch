'use strict';

/* 本 fork 的轻量契约检查：只用 Node 内置模块，不依赖 npm ci、不含上游旧前端 DOM 断言。
   ci.yml 与 pages.yml 共用，保证 push / PR 不会因为 README 或界面重写而误报。 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const exists = (p) => fs.existsSync(path.join(root, p)) && fs.statSync(path.join(root, p)).size > 0;
const checkJs = (p) => execFileSync(process.execPath, ['--check', path.join(root, p)], { stdio: 'pipe' });

const required = [
  'README.md', 'LICENSE', 'NOTICE',
  'public/index.html', 'public/css/main.css', 'public/js/main.js',
  'server/index.js', 'server/network-video.js',
  'apply.sh', 'check-server.sh', 'patch-apk.ps1',
  '.github/workflows/ci.yml', '.github/workflows/pages.yml',
  '.github/workflows/release-atomic.yml', '.github/workflows/release-windows.yml',
];
for (const p of required) assert.ok(exists(p), `缺少必需文件: ${p}`);

// 1. 新前端必须是自洽的三文件，且不加载任何历史界面资源
const html = read('public/index.html');
assert.match(html, /css\/main\.css/);
assert.match(html, /js\/main\.js/);
assert.match(html, /<symbol/);
for (const legacy of ['js/app.js', 'js/ui.js', 'css/app.css', 'ui-copy-runtime.js',
  'avatar-tools.js', 'media-network-recovery.js', 'css/style.css']) {
  assert.doesNotMatch(html, new RegExp(legacy.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    `index.html 仍在加载旧界面资源: ${legacy}`);
}
const css = read('public/css/main.css');
assert.ok(css.length > 5000, 'main.css 过小');
assert.match(css, /--md-sys-color|@media/);
const client = read('public/js/main.js');
assert.ok(client.length > 20000, 'main.js 过小');
assert.match(client, /networkVideoProxy/);
assert.match(client, /screen-share-frame/);
assert.match(client, /net-media/);

// 2. JS 语法
for (const p of ['public/js/main.js', 'server/index.js', 'server/network-video.js']) checkJs(p);

// 3. 服务端增量扩展必须完整
const server = read('server/index.js');
assert.match(server, /networkVideoProxyEnabled/);
assert.match(server, /networkVideo\.installHttp/);
assert.match(server, /networkVideo\.installSocket/);
assert.match(server, /networkVideoProxy: networkVideoProxyEnabled/);
const proxy = read('server/network-video.js');
for (const k of ['installHttp', 'installSocket', 'whitelist', 'network-video-submit', 'net-media']) {
  assert.match(proxy, new RegExp(k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `network-video.js 缺少 ${k}`);
}

// 4. 项目主页与合规
const readme = read('README.md');
assert.match(readme, /^# SyncWatch LAN/m);
assert.match(readme, /Apache-2\.0/);
assert.match(read('LICENSE'), /Apache License\s+Version 2\.0, January 2004/);
assert.match(read('NOTICE'), /SyncWatch同步观影/);

// 5. 工作流必须存在且触发条件可用
const ci = read('.github/workflows/ci.yml');
assert.match(ci, /workflow_dispatch/);
assert.match(ci, /upload-artifact/);
assert.doesNotMatch(ci, /test:repo|test:ui-copy|npm test/);
const pages = read('.github/workflows/pages.yml');
assert.doesNotMatch(pages, /repository-standards\.test\.js/);

console.log(`fork contract passed (${required.length} files, 3 JS syntax checks, frontend/proxy/README/workflows).`);
