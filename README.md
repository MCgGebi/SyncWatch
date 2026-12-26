# SyncWatch LAN

和朋友、家人一起在局域网里同步看电影、听音乐——自己开服，自己的影片和数据，不需要公网或第三方平台。

本仓库是 [xuange6610/SyncWatch](https://github.com/xuange6610/SyncWatch) **v2.4.4** 的 fork：整套 Web 前端从零重写为 Material Design 3 风格的原生观感界面，并在服务端增加了**网络视频主机代理**与**共享屏幕帧传输**。上游的房间、同步、权限与媒体管理契约保持不变。

上游原项目版权所有 © 2026 xuan，Apache-2.0。本仓库未使用其名称与图标作为自有品牌，也不宣称原创；再分发请随附 `LICENSE` 与 `NOTICE`。

---

## 特性

**界面**
- Material Design 3 / Jetpack Compose 观感：动态取色（种子色 → OKLCH 近似 HCT tonal palette）、明暗模式、Ripple / State layer、统一矢量图标
- 类 B 站自定义播放器：单层控制条，不叠加浏览器原生控件；中央三键、顶部辅助键、进度/弹幕/倍速/音量/清晰度/网页全屏/画中画/锁定/全屏。宽度不足时按优先级折叠进「更多」菜单，**全屏按钮永不隐藏**
- 响应式：默认 16:9，选片后跟随视频真实比例（竖屏片不变形）；三档矮屏收缩、横屏全屏自动请求横屏、发送栏随形态调整位置
- 通知中心：胶囊 + 独立实时列表，长通知可展开，公告/申请/重连边缘化，画面中央无遮挡
- 阻断式用户协议、管理面板（房间/成员/申请/服务器/记录）、聊天弹幕私聊、折叠聊天、尊重 `prefers-reduced-motion` 的切换动效

**同步与媒体**
- 播放/暂停/拖动/倍速/音量/静音/清晰度/片尾切换的房间同步，房主时钟上报 + 服务端状态投影
- 片库、多文件上传、搜索、播放队列与播放模式；权限组、控制权申请与审批、房主锁定与强制同步
- **网络视频主机代理**：成员播放网络视频时，流由主机转发，不直连外部站点，也不需要每人各自持有文件。只收公开 HTTPS 直链（网页地址先由主机识别其中的视频直链）；白名单命中且有上传权限可直接加入片库，其余链接生成待审申请，由房主/管理员在弹窗或管理面板同意/拒绝
- **共享屏幕**：采集画面经服务端帧通道投递给房间成员，观看端隐藏原影片与中心控件；无需 WebRTC 即可看到画面

---

## 快速开始

### 源码运行（推荐）

需要 Node.js 22+（推荐 24 LTS）。

```bash
git clone <本仓库地址>
cd <仓库目录>
npm ci
npm run start:server       # 或 node server-standalone.js
```

浏览器打开 `http://127.0.0.1:20311`，默认管理员 `admin` / `admin888`，**登录后立即改密码**。同一 Wi-Fi 下的成员用局域网地址加入即可。端口占用时会自动切换并在运行信息里显示实际地址。

### Docker

参考上游的 [独立服务器部署教程](https://github.com/xuange6610/SyncWatch/blob/main/docs/server-deployment-guide.md)。挂载 `public/` 后 `docker compose restart` 生效；若前端打进镜像则重新 `--build`。启用网络视频代理需要镜像内同时带上 `server/index.js` 与 `server/network-video.js`。

### 从已有的上游部署迁移

仓库根目录的 `apply.sh` 可以把新前端与服务端改动覆盖到现有部署，并自动留 `.bak`：

```bash
bash apply.sh /opt/syncwatch/public /opt/syncwatch/server
bash check-server.sh http://127.0.0.1:20311
```

只传 `public/` 路径时仅更新界面，网络视频代理不会启用。重启服务后自检显示 `✓ 服务端已启用网络视频主机代理` 即正确。

> 上游的 Windows 完整便携 EXE 把服务端资源打包进了程序，无法只替换前端就启用代理；共享屏幕只换前端即可用，要完整功能请改用源码 / Docker 部署。

---

## Android

### 构建

```powershell
powershell -ExecutionPolicy Bypass -File mobile\build-apk.ps1
```

gradle 的 `prepareMobileServerAssets` 会把 `server/**/*.js` 与 `public/` 打进 `assets/syncwatch/`，派生 `mobile-index.js`、重算 `runtime-version.txt`，脚本逐个校验 SHA256。完整包可在受支持设备上直接运行手机服务器；手机只是加入别人房间时，改房主那台服务器即可。

### 关于 runtime-version.txt

它不是配置文件，而是**全部 assets 内容的 SHA256 摘要**，同时充当手机服务的运行目录名。沿用旧值会复用旧运行目录，新服务端文件一次都不会被释放；改过 APK 后 v2 签名也会失效。

只更新 assets 时可以用仓库根目录的增量补丁脚本，不必跑 gradle 或重编译 native：

```powershell
powershell -ExecutionPolicy Bypass -File .\patch-apk.ps1 `
  -Apk dist\SyncWatch-Android-v2.4.4-universal.apk -RepositoryRoot <仓库根>
```

脚本会派生 `mobile-index.js`、写入两个服务端文件、按 gradle 同口径重算摘要、`zipalign` + `apksigner` 重签并校验 v2 与证书。需要 Android SDK build-tools 35.0.0（可用 `-BuildTools` 指定）和 `mobile/.keys/syncwatch-release.jks` + `release.properties`；`-NoSign` 可只生成未签名补丁包供检查。没有自己的 release keystore 时无法重签，请改用完整构建。

摘要算法的要点：参与 SHA256 的是**去掉 `assets/syncwatch/` 前缀的相对名**，排除 dot 段、按 Ordinal 排序，逐块喂「名字 UTF8 字节 + 文件内容字节」。

装好 APK（签名变化需先卸载旧版）、启动手机服务器后，可用 `bash check-server.sh http://手机IP:20311` 确认。

---

## 常见问题

**请求超时 / 管理员看不到申请 / 无法添加白名单**：服务端仍是上游版本、只有前端更新了。跑一次 `check-server.sh`；返回 `✗` 时按提示覆盖两个服务端文件并重启。手机开服场景需要重新构建或打补丁并**重新安装 APK**。

**共享屏幕点了没反应**：屏幕采集需要 HTTPS / localhost 安全上下文与桌面端或客户端宿主；手机内嵌 WebView 通常不提供采集能力，界面会给出明确原因。

**网络视频支持什么**：mp4 / webm 等单文件 HTTPS 直链，或包含这类直链的网页。代理支持 GET / HEAD / Range，重定向最多 3 跳且必须 HTTPS，单会话最多 6 路并发流；会话房间与条目房间不一致直接 404。白名单、申请与条目存在 `dataDir/network-video.json`，由程序自动维护。空白名单时所有链接都走管理员审批。

---

## 架构与功能差异

旧前端是「1210 个 DOM id 契约 + 全文档 MutationObserver + 动态增强 select + 多份补丁样式」层层叠加，管理员界面卡顿、按钮尺寸异常、图标空白、主页错乱都源于此。新前端由 `public/index.html`、`public/css/main.css`、`public/js/main.js` 三个文件组成，不使用观察器与 `backdrop-filter`，旧的 8 份样式表、9 个界面脚本和 17600 行 `app.js` 全部**不再加载**（仍保留在仓库里，可留作回退）。

服务端在上游 `server/index.js` 上增量扩展：新增 `server/network-video.js`、挂载代理路由、`/api/public-config` 返回 `networkVideoProxy` 能力标记，其余契约不变。前端连接后探测该标记，服务端为旧版时直接给出部署指引，而不是让人对着空白等待超时。

上游服务端有 104 个 socket 事件、57 个 HTTP 路由。本仓库的新前端覆盖观影闭环与常用管理能力，以下长尾功能**尚未实现**：AI 工作台、好友/私信系统、全麦语音、位置授权、头像工具、邮件绑定与找回、隧道诊断与 Cloudflare、数据导入导出与备份、操作历史与撤销、20 套老主题、界面文案在线编辑、账号体系与等级详情、下载中心。

---

## 开发与测试

```bash
npm test              # 服务端核心集成
npm run test:repo     # 仓库规范检查
```

`npm run test:all` 沿用上游套件，其中含不少针对旧前端 DOM 契约的用例，本 fork **不保证全绿**。

界面与播放链路用 Chromium + Playwright 配合真实服务端和真实 WebM 片段验证：播放/暂停、快进快退、进度拖动、静音音量、倍速/清晰度、弹幕、网页全屏、锁定、发送弹幕；网络视频的提交→审批→白名单放行→选片播放全链路，以及代理的字节级一致性、Range 206、HEAD、404 与房间隔离；共享屏幕双端真实帧传输。界面侧覆盖 5 种视口无横向溢出、矮屏 `docH == vh`、按钮按压零变形、图标引用零失效；管理员压力场景 0 个长任务、heap 无增长。

---

## 许可证

[Apache-2.0](LICENSE)。原项目 © 2026 xuan。本仓库为衍生作品：保留原许可证文本与版权声明、在修改过的文件中标注修改、保留 NOTICE 与专利通知，不拿上游名称/图标当自有品牌，不宣称为从零原创。再分发请随附 `LICENSE` 与 `NOTICE`。
