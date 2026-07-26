# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.5.0] - 2026-07-26

### Added
- **日期文件夹归档**: 下载视频自动按当天日期存放到子文件夹（`YYYY-MM-DD`），例如 `~/Downloads/x-videos/2026-07-26/`，每天的视频自动分开存放，方便管理

### Changed
- `manifest.json`: version 0.4.0 → 0.5.0
- `host/run_host.py`: `build_cmd()` 中 `outdir` 追加 `time.strftime("%Y-%m-%d")` 日期子目录

## [0.4.0] - 2026-07-26

### Fixed
- **项目名修正**: `download-x-vidio` → `download-x-video`（“vidio” 拼写错误）。同步更新全部代码与文档：native messaging host name `com.dl.xvidio` → `com.dl.xvideo`、模板文件 `host/com.dl.xvidio.json.template` → `host/com.dl.xvideo.json.template`、git remote URL、`build.sh` lint 路径、README/PLAN 描述
- **升级遗留 manifest 清理**: `install_host.sh` 安装新 `com.dl.xvideo.json` 时自动删除上一版本遗留的 `com.dl.xvidio.json`，避免 Chrome 加载到 stale host 报 “Cannot connect to native host”

### Changed
- `manifest.json`: version 0.3.0 → 0.4.0
- `extension/background.js`: `HOST_NAME` = `com.dl.xvideo`；cookies 文件注释 `download-x-vidio` → `download-x-video`
- `host/install_host.sh`: `HOST_NAME` = `com.dl.xvideo`；新增旧 manifest 自动清理
- `host/run_host.py`: 模块 docstring 项目名同步

## [0.3.0] - 2026-07-25

### Added
- **按钮位置重构**: 浮动按钮 → tweet action bar 内嵌按钮，避免误点 X 自带 Premium 下载图标（用户痛点）
- **cookies 方案重构**: 用 `chrome.cookies` API 读取 x.com session cookies（含 httpOnly）→ 序列化为 Netscape cookies.txt → host 写临时文件 → yt-dlp `--cookies <path>`；彻底告别 `--cookies-from-browser chrome` 的 Chrome 运行时锁定 + Keychain 反复弹窗
- **Show in Finder**: 完成后 toast/popup 加按钮，调 host 新增 `reveal` 命令（`open -R <filepath>`）
- **host 重试机制**: retryable errors（No video found / Rate limit / auth / timeout / connection）指数退避 1/2/4s，最多 3 次
- **host 错误分类**: `classify_error()` 把 raw ERROR 文本映射为友好消息（yt-dlp 过期 / 视频不存在 / 登录门槛 / 速率限制 / 私有推文）
- **固定扩展 ID**: manifest 加 `key` 字段（RSA 公钥 base64），扩展 ID 永久固定不再随目录路径变化；装一次 host 永久有效
- `host/gen_key.py`: 一次性生成 RSA keypair + 写入 key 字段 + 算出固定 ID
- `test_host.sh` selftest 升级: 覆盖 cookiesText（断言 cmd 含 `--cookies`）/ reveal（断言 revealed.ok=false）/ retry（断言 3 次重试 + classified message）三路径

### Changed
- `manifest.json`: `permissions` 加 `cookies`；新增 `key` 字段；version 0.2.0 → 0.3.0
- `background.js`: `DEFAULTS.cookiesFromBrowser: "chrome"` → `useBrowserSession: true`；新增 `collectXCookies()` / `cookiesToNetscape()`；新增 `REVEAL` 消息路由（用 `sendNativeMessage` 一次性发）
- `host/run_host.py`: `build_cmd` 接收 `options.cookiesText` 写临时文件用 `--cookies`（移除 `--cookies-from-browser` 逻辑）；`main` 顶部判断 `type=reveal` 走 `handle_reveal`；`handle_download` 加重试循环 + `classify_error`；`try/finally` 清理临时 cookies 文件
- `content.js`: 移除浮动 Download 按钮，改为 `injectTweetButtons()` 在每个 tweet 的 `[role="group"]` action bar 注入按钮；toast 加 Show in Finder 按钮（事件委托）
- `content.css`: 新增 `.dxv-tweet-btn` 圆形按钮样式 + 状态色（busy/done/error）
- `popup.html`/`popup.js`: "Use Chrome cookies" → "Use browser session (auto-extract x.com cookies)"；新增 Show in Finder 按钮

### Fixed
- **Chrome 运行时无法读自己 cookies** 导致登录门槛视频失败 + Keychain 反复弹窗（根因：`--cookies-from-browser chrome` 在 Chrome 运行时 cookie DB 锁定/加密；现改用 `chrome.cookies` API 在扩展内读取）
- **"Specified native messaging host not found"**: 之前重新 load unpacked 或移动项目文件夹会导致扩展 ID 变化，host manifest 的 `allowed_origins` 失效；`key` 字段固定 ID 后装一次永久有效
- **扩展 ID 推导算法错误（经两次修正）**: `host/gen_key.py` 最初用标准 hex（0-9a-f）算 ID（含数字，且每字节只产生 1 字符共 16 字符，错误）；第一次修正改为 a-p 字母表但仍只取每字节低 4 位 1 字符（16 字符，长度都不对，仍然错误，导致 host manifest allowed_origins = `chrome-extension://jnenkecomojodeep/` 与 Chrome 实际显示的 `hjdnnegnekoefcaokmfodjmokdmepemp` 不匹配 → "Access to the specified native messaging host is forbidden"）；最终正确算法：每字节产生 2 个字符（高 4 位 + 低 4 位各映射到 a-p 字母），共 32 字符全 a-p，与 Chrome 实际 ID 完全一致

## [0.2.0] - 2026-07-25

### Added
- `extension/icons/`（16/48/128 PNG）+ manifest `icons` / `action.default_icon` 字段
- `build.sh`: 一键 lint + 生成图标 + zip 打包到 `dist/` + host selftest
- `host/test_host.sh`: mock yt-dlp selftest（happy/error 路径断言，无网络依赖）

### Changed
- `background.js`: 并发下载防护（BUSY 时 early-return）；`activePorts` Map 跟踪当前 port 避免旧 disconnect 覆盖新下载；`chrome.runtime.lastError` 在 await 前同步读取（避免失效）
- `content.js`: MutationObserver 加 200ms throttle；setInterval 兜底降频到 2.5s
- `popup.js`: 1s 轮询降到 5s 兜底，靠 STATE 推送 + `visibilitychange` 重聚焦刷新
- `host/run_host.py`: `YT_DLP` 解析改为 env 优先 > PATH > 硬编码兜底；ERROR 行累积到 complete 统一上报（不再中途发 error 污染状态机）；filepath 用绝对路径正则匹配（不再靠"含 `/`"启发式）；加 16MB 长度 sanity guard

## [0.1.0] - 2026-07-25

- Initial release.
- Chrome MV3 extension + Python native messaging host 架构
- 浮动 Download 按钮 + 进度 toast + popup 设置面板
- `host/run_host.py` 跑 yt-dlp，流式 `start`/`progress`/`complete`/`error` 消息
- `install_host.sh` + `test_host.sh`
- `--cookies-from-browser chrome` 默认开（当时未发现 Chrome 运行时锁定问题）
