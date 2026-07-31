# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-07-31

### Changed (architecture rewrite: native host removed)
- **彻底移除 native-messaging host 与 yt-dlp 依赖**。v0.x 的 host 链路有固有脆弱性：manifest 绝对路径随项目移动失效（`pi` → `pi-agent` 即触发）、Chrome 启动时缓存 manifest（修复后需重启）、Chrome 以最小 PATH 拉起 host（缺 python3/ffmpeg）、MV3 SW 挂起掐断 native port（"Native host has exited" 假报错）。v1.0.0 改为**纯前端**下载：
  - 认证：`chrome.cookies` 读 x.com 会话（ct0 + Cookie 头）+ X 公开 Bearer token（优先从页面 bundle 提取，内置公共 token 兜底）
  - 解析：v1.1 REST `statuses/show.json`（需登录）→ GraphQL `TweetResultByRestId`（多个已知 query ID 逐个尝试）→ **Syndication API 兜底**（公开推文免登录可用，参考 [Teylersf/x-video-downloader](https://github.com/Teylersf/x-video-downloader) 架构）
  - 下载：选最高码率 `video/mp4` 变体 → `chrome.downloads.download` 直落盘（浏览器下载管理器不受 SW 挂起影响）
  - 进度：`chrome.downloads.onChanged`（bytesReceived/totalBytes）推算 percent/speed/ETA；`chrome.downloads.show()` 实现 Finder 定位
- **零安装、零 manifest、零重启**：加载扩展即用；移动项目文件夹、换浏览器/profile 均不再受影响
- 新增 `extension/core.js`：纯函数模块（文件名构建、最高码率变体选择、GraphQL 递归搜索），配 `test/unit.test.mjs` 单测（10 例全过）
- `extension/manifest.json`：v0.7.0 → 1.0.0；权限删 `nativeMessaging`/`alarms`，增 `downloads`/`scripting`；host_permissions 增 `cdn.syndication.twimg.com`、`video.twimg.com`
- `extension/content.js`：按钮注入改为 `novideo` 标记可复查（懒加载/登录墙场景视频晚出现也能补注按钮）；删除 `reconnecting` 态
- `extension/popup.html/.js`：删除 format/mergeFormat（yt-dlp 专属）设置；Finder 按钮走 `downloadId`；footer 更新
- **删除整个 `host/` 目录**（run_host.py/.sh、install_host.sh、test_host.sh、gen_key.py、key.pem、manifest 模板）；`build.sh` 移除 host selftest，改为 JS 语法检查 + 单测；`dist/` 只出扩展 zip
- `README.md` 重写：架构说明、安装=加载即用、登录/私密推文与登录退出场景、故障表更新

### Removed
- `host/` 全部文件与 `nativeMessaging` 权限；`alarms` 恢复队列（不再需要）
- yt-dlp 的 HLS 合流/重试/格式选择能力（X 推文基本都带 MP4 变体；HLS-only 推文给出清晰错误）

## [0.7.0] - 2026-07-30

### Fixed
- **彻底消除假性「Native host has exited」**（v0.6.0 已缓解但未根除）：根因是 MV3 service worker 在下载过程中被挂起，native port 被强拆，终态消息进死信队列——文件可能已落盘却仍报红色 ✗。本次从 host + 扩展两端协同根除：
  - **host 端保活加密**：heartbeat 从 5s → **2s**，且覆盖 yt-dlp **全程**（不止预进度期）。大文件下载 / ffmpeg 混流阶段同样有长时间 stdout 静默，此前仍会触发 SW 挂起；现在静默 >2s 即发 `ping`（不覆盖真实进度），有真实进度流时自动避让。预进度期仍发可见的 `Working… (n)` 提示
  - **终态结果跨进程持久化**：host 发完终态消息后把结果（requestId/exitCode/filepath/message）原子写入 `~/.dxv/<requestId>.json`。即便 SW 已挂起、消息进死信队列，结果也不丢
  - **扩展端断线恢复**：`onDisconnect` 不再直接写死 `error: "Native host has exited."`，而是进入中性 `reconnecting` 态（↻，非红色 ✗），随后用一次性 host 进程 `type:"query"` 读回持久化的真实结果并套用——文件已落盘则正确显示 `done`，真正中断才升级为可操作的 error
  - **↻ 卡死修复（恢复机制必须能在 SW 重启后存活）**：初版恢复用 `setTimeout` 轮询，但 native port 刚断（此前正是它保活 SW），SW 会被立即回收，定时器随之消亡、`↻` 永远卡住。改为：待恢复任务持久化到 `chrome.storage.local`，用 `chrome.alarms` 驱动重试——alarm 能跨 SW 回收存活并重新唤醒 SW 继续轮询；每次唤醒做一串快轮询（6 次 × 3s ≈ 18s 活跃期），90s 仍无结果才升级为「下载已中断」。新增 `alarms` 权限
  - `_wait_for_port_close` 超时 30s → **10s**（超时即意味着 SW 已死、终态已进死信队列，多等无益，扩展改走 query 恢复）
  - 新增 host 消息类型：`ping`（liveness，无 UI 变化）、`query`/`queried`（结果回传）
  - **host 端保活加密**：heartbeat 从 5s → **2s**，且覆盖 yt-dlp **全程**（不止预进度期）。大文件下载 / ffmpeg 混流阶段同样有长时间 stdout 静默，此前仍会触发 SW 挂起；现在静默 >2s 即发 `ping`（不覆盖真实进度），有真实进度流时自动避让。预进度期仍发可见的 `Working… (n)` 提示
  - **终态结果跨进程持久化**：host 发完终态消息后把结果（requestId/exitCode/filepath/message）原子写入 `~/.dxv/<requestId>.json`。即便 SW 已挂起、消息进死信队列，结果也不丢
  - **扩展端断线恢复**：`onDisconnect` 不再直接写死 `error: "Native host has exited."`，而是进入中性 `reconnecting` 态（↻，非红色 ✗），随后用一次性 host 进程 `type:"query"` 读回持久化的真实结果并套用——文件已落盘则正确显示 `done`，真正中断才升级为可操作的 error
  - `_wait_for_port_close` 超时 30s → **10s**（超时即意味着 SW 已死、终态已进死信队列，多等无益，扩展改走 query 恢复）
  - 新增 host 消息类型：`ping`（liveness，无 UI 变化）、`query`/`queried`（结果回传）

### Changed
- `host/run_host.py`: heartbeat 2s 全程保活 + 时间戳避让真实进度；新增 `RESULT_DIR`/`write_result`/`read_result`/`_result_path`（requestId 校验防路径穿越，10min 过期）；`handle_download` 三条终态路径均先 `write_result` 再 `send`；新增 `handle_query` + `main()` 分发；`_wait_for_port_close` 默认 10s
- `extension/background.js`: 新增 `queryResult()`、`applyTerminal()` 抽取终态套用逻辑；`onMessage` 处理 `ping`（no-op 保活）；`onDisconnect` 改为 `reconnecting` 态 + 持久化恢复队列（`addPendingRecovery`/`removePendingRecovery`/`pollOnce`/`runRecoveries`/`applyRecovered`）经 `chrome.alarms` 驱动（每次唤醒做 6×3s 快轮询，90s 超时）；`startDownload` 起始即取消该 tab 的待恢复任务；`BUSY` **不含** `reconnecting`（卡 ↻ 时可重新点下载）；`badgeFor` 加 `↻`
- `extension/manifest.json`: version 0.6.0 → 0.7.0；新增 `alarms` 权限
- `extension/content.js`: `renderState` 处理 `reconnecting`（按钮 `↻` busy 态、toast 中性恢复提示，不自动隐藏）
- `extension/popup.js`: `reconnecting` 渲染为 `↻ Recovering…`
- `host/test_host.sh`: `run_host` stop 类型加 `queried`；新增 `assert_result_persisted` / `assert_query` 断言与「终态持久化 + query 恢复」「缺失 requestId → found:false」两个用例
- `README.md`: 故障表更新「Native host has exited」条目（v0.7.0 已通过心跳加密 + 终态回传彻底根除）

## [0.6.0] - 2026-07-28

### Fixed
- **「Native host has exited」修复**: host 在 yt-dlp 预进度启动间隙（解析 URL / 选格式，数秒无 stdout）每 5s 发 keepalive progress，防止 Chrome 把 MV3 service worker 闲置挂起、关闭 native port、报误导性的 "Native host has exited"；`send()` 容忍 `BrokenPipeError`（即便 SW 被挂起也不再崩溃，继续跑完 yt-dlp 让文件落盘）；`onDisconnect` 用同步 `portDone` 标志，消除完成冲线时刻 `onMessage`/`onDisconnect` 的 async `setTabState` 竞态（避免把成功的 `done` 被覆盖成 "Native host has exited"）
- **ffmpeg 在 host 子进程可用**: 给 yt-dlp 子进程注入含 homebrew / user-local 的 PATH（Chrome 给 native host 的 PATH 极小，此前 yt-dlp 混流时找不到 ffmpeg）
- **重试逻辑修正**: 确定性错误（No video found / 登录失败 / 私有推文）不再被重试。此前这些错误被错误标记为可重试，导致每次失败空转 1+2+4=7 秒（selftest 从 7.7s 降到 ~1s）。只有真正的瞬态错误（rate limit / timeout / connection）才重试
- **时间线按钮状态修复**: 下载开始时 background 现在把实际下载的推文 URL 写入 state。此前依赖 tab URL，在首页/个人主页时间线上与被点击推文的 permalink 不一致，导致按钮卡在 ⏳ 无法更新进度/完成状态
- **BUSY 守卫按钮卡死修复**: 下载进行中点击另一条推文的按钮时，content 现在自带 2.5s 兑底复位（此前按钮永久卡在 ⬇→⏳）
- **done/error 按钮复位定时器竞态修复**: 新下载开始时清理旧的 8s 复位定时器，避免定时器把进行中的按钮误复位为 ⬇

### Changed
- `host/run_host.py`: `RETRYABLE_ERROR_MARKERS` 移除 "No video could be found" / "Could not authenticate"；`build_cmd` 加 `http(s)://` URL 校验；`log()` 去除重复 `import time`；`build_cmd` docstring 修正为 3-tuple
- `extension/background.js`: `startDownload` 起始 state 写入 `tweetUrl`；`DOWNLOAD_START` 处理改用已解析的 `tabId`（避免重复查询 activeTab）
- `extension/content.js`: 新增 `resetButton()` / `clearBtnTimers()` 辅助；按钮选择器简化为 `article`；点击自带 pendingTimer 兑底复位；renderState 统一管理按钮定时器
- `extension/popup.js`: 5s 轮询随 popup 可见性启停（隐藏时暂停）
- `host/test_host.sh`: selftest 新增 retry-path（瞬态错误重试后成功）断言；error-path 断言改为「确定性错误不重试」
- `README.md`: 扫描频率 1.5s → 2.5s 对齐代码
- `extension/manifest.json`: version 0.5.0 → 0.6.0
- `host/run_host.py`: 新增 `import threading`、`_SEND_LOCK`/`PORT_DEAD`、`_subprocess_env()`；`send()` 加锁并容忍 `BrokenPipeError`；`run_ytdlp_once()` 加 5s keepalive heartbeat 线程（首条真进度后停止，永不覆盖真实百分比）；模块导入时即写一条 `host module imported (pid=…)` 日志
- `host/run_host.sh`: exec 前先写一条 `shell launched (pid=… PATH=…)` 日志，便于区分 Chrome 是否启动到 shell、python3 是否成功拉起
- `extension/background.js`: 新增同步 `portDone` 标志；`onDisconnect` 在已收 terminal 消息时直接 return，不再误报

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
