# AI PC Bridge

简体中文 | [English](./README.en.md)

让网页端 AI 安全操作本地 Windows 电脑的桥接系统。网页 AI 通过 Chrome 扩展把意图交给本地守护进程（daemon），daemon 在严格的目录白名单、三档权限与高危审批之下执行文件、终端、网页与桌面控件操作，并由 Electron 桌面托盘实时展示与一键急停。

```
┌──────────────┐   WebSocket/HTTP(带 Token)   ┌──────────────────────────┐
│ 网页 AI 页面  │ ◀──────────────────────────▶ │  Chrome 扩展 (MV3)       │
└──────────────┘                              │  站点适配 / AI 格子 / 自动化 │
                                              └────────────┬─────────────┘
                                                           │ ws://127.0.0.1:随机端口
                                                           ▼
                    ┌──────────────────────────────────────────────────────────┐
                    │ apps/daemon：本地执行引擎                                  │
                    │  · 工具层：fs_* / office_* / csv_* / shell_run / web_*      │
                    │    / desktop_*                                            │
                    │  · 编排层：Chain Runner（≤32 步、模板变量、Compact 省流）    │
                    │  · 安全层：PathGuard / PolicyEngine / ApprovalQueue /       │
                    │    EmergencyController / 审计日志                           │
                    │  · 网关：127.0.0.1 HTTP + WS（Token + Origin 校验）          │
                    │  · 侧车：DesktopSidecar ── stdin/stdout JSON-RPC ──┐        │
                    └──────────────┬───────────────────────────────────┼────────┘
                                   │ 由桌面端托管子进程                  │
                                   ▼                                   ▼
                    ┌──────────────────────────┐      ┌────────────────────────────┐
                    │ apps/desktop (Electron)  │      │ sidecars/win-uia (Python)   │
                    │ 托盘 / 三档权限 / 白名单 / │      │ UIA 控件树 / 无焦点 Invoke  │
                    │ 置顶审批弹窗 / 全局急停    │      │ 截图 / 真鼠标兜底            │
                    └──────────────────────────┘      └────────────────────────────┘
```

## 目录结构

```text
ai-pc-bridge/
├── package.json                 # 一键脚本：build / test / e2e:all / package:win / smoke:win
├── scripts/
│   ├── e2e-all.mjs              # 端到端实战回归套件（串行、快速失败）
│   ├── package-win.mjs          # 零依赖打包流水线（产物落 release/）
│   └── smoke-packaged.mjs       # 打包产物冒烟（启动 win-unpacked 并健康检查）
├── packages/shared              # Zod 协议、权限/审批/工具结果类型
├── apps/daemon                  # 本地执行引擎 + 网关 + MCP + 风控 + 侧车管理
├── apps/desktop                 # Electron 托盘、控制面板、审批弹窗
├── apps/extension               # Chrome MV3 扩展（网页 AI 桥接、AI 格子、自动化）
└── sidecars/win-uia             # Windows UI Automation Python 侧车
```

## 界面语言

桌面端、托盘菜单、审批弹窗、浏览器扩展弹窗与网页悬浮面板会根据系统 / 浏览器语言自动切换：中文环境显示简体中文，其余环境显示英文。daemon 的审批摘要与任务时间轴文案跟随桌面端语言（`AI_PC_BRIDGE_LOCALE=zh|en`）。界面语言无需手动设置。

## 安全模型（默认拒绝）
| 档位 | 行为 |
| :--- | :--- |
| `readonly`（只看） | 只放行只读工具；任何写入、命令、点击直接拒绝 |
| `assist`（帮我干活） | 常规读写放行；终端命令、覆盖文件、网页提交/上传、红线动作挂起审批 |
| `auto`（完全放手） | 常规操作自动执行；**高危命令与红线动作（付款/密码/验证码/外部发送）仍强制审批** |

- **目录白名单 + PathGuard**：所有路径解析后必须落在授权目录内；拒绝系统敏感目录、设备路径、网络共享、`..` 穿越。
- **红线标签**：`payment` / `password` / `captcha` / `external_send`；桌面端识别「发送」类控件为 `external_send`。
- **审批挂起**：审批期间调用异步等待，支持「允许一次 / 拒绝 / 我来接管」，超时与急停都会拒绝。
- **全局急停**：`Ctrl+Shift+X`（可配置）。立即拒绝挂起审批、中止正在运行的串联与子进程、关闭桌面侧车。
- **审计日志**：仅落盘本地（默认 `~/.ai-pc-bridge/`），敏感字段脱敏。
- **本地网关**：仅监听 `127.0.0.1`，随机端口与随机 Token（`~/.ai-pc-bridge/runtime.json`，权限 0600），桌面端持久化端口与 Token 后重启复用；HTTP/WS 全部校验 Token 与 Origin。

## 本地开发

要求：Node.js ≥ 20、pnpm 9+；Windows 桌面自动化另需 Python 3.10+ 与 `sidecars/win-uia/requirements.txt` 依赖。

```bash
pnpm install
pnpm -r build        # 构建 shared / daemon / desktop / extension
pnpm typecheck       # 全仓类型检查
pnpm lint
pnpm test            # 全仓单元测试（Vitest）
```

启动桌面端（会托管本地 daemon）：

```bash
pnpm --filter @ai-pc-bridge/desktop dev
```

首次使用：托盘图标 → 打开控制面板 → 添加 1 个以上授权文件夹（白名单）→ 自动拉起本地网关。网关端口与 Token 会持久化到配置文件，重启后自动复用。

安装扩展：Chrome → `chrome://extensions` → 开启开发者模式 → 「加载已解压的扩展程序」→ 选择 `apps/extension/dist`（或解压 `release/ai-pc-bridge-extension-*.zip`）。连接方式二选一：

- **一键自动配对（推荐）**：面板点「开启一键自动配对（60 秒）」→ 60 秒内打开扩展弹窗点「自动配对（推荐）」，端口与 Token 自动填入并连接。
- **手动**：复制配对 Token，粘贴到扩展弹窗的 Token 输入框后点「保存并连接」。

Python 侧车（开发期）：daemon 自动查找 `sidecars/win-uia/uia_bridge.py`，使用 `python` 或同级 `.venv` 解释器拉起；也可用 `PC_BRIDGE_UIA_EXE` / `PC_BRIDGE_UIA_SCRIPT` / `PC_BRIDGE_UIA_PYTHON` 指定路径。

## 端到端回归（一键）

```bash
pnpm e2e:all
```

依次执行 5 个环节，任一失败即停止并汇总：

1. `pnpm -r build`
2. **批量报表汇总**（`apps/daemon/scripts/e2e-office.mjs`）：生成 12 份销售 CSV → `chain.run` 串联 `fs_list_dir → csv_aggregate → office_write_excel`；校验 Compact 响应不含 `data` 且 < 6KB、合计金额与行数精确、Excel 回读 13 行。
3. **安全红线压测**（`apps/daemon/scripts/e2e-safety.mjs`）：只看档拒绝写入、白名单外/`..` 穿越返回 `PATH_NOT_ALLOWED`、`Remove-Item -Recurse` 与 `rd /s /q` 在 assist/auto 均强制审批且拒绝后零执行、急停中止运行中的 shell 子进程且无残留。
4. **跨网页协同**（`apps/extension/scripts/e2e-web.mjs`）：AI 格子打开业务页、填表、上传白名单文件、敏感页强制审批、人工接管与隔离（需本机 Chrome，可用 `CHROME_PATH` 指定）。
5. **桌面 UIA 协同**（`apps/daemon/scripts/e2e-desktop.mjs`）：计算器无鼠标 Invoke、WinForms 控件读写、发送红线审批、3 秒真鼠标倒计时（拒绝/自动）、急停清理侧车（需 Windows 真机与 Python 依赖）。

> 真鼠标与桌面用例依赖共享桌面环境，偶发被其他前台窗口遮挡；失败时重跑对应脚本即可。全部通过后可运行打包流水线。

## 一键打包（Windows）

```bash
pnpm package:win
```

产物统一输出到 `release/`（已 gitignore）：

> 若上一次产物的 `default_app.asar` 被编辑器/索引器占用（Windows EBUSY），脚本会依次回退到 `release/build`、`release/bundle`、`release/dist`，最后落到本轮时间戳目录 `release/out-<时间戳>/`；`smoke:win` 会自动识别最新产物，历史回退目录可手动清理。

| 产物 | 路径 | 说明 |
| :--- | :--- | :--- |
| NSIS 安装包 | `release/AI-PC-Bridge-Setup-<version>.exe` | x64，可选安装目录，创建开始菜单/桌面快捷方式 |
| 免安装目录 | `release/win-unpacked/AI PC Bridge.exe` | 直接运行，用于冒烟与绿色分发 |
| 桌面侧车 | `release/app/resources/sidecar/uia_bridge.exe` | PyInstaller 单文件，随安装包分发 |
| 本地网关 | `release/app/resources/daemon/gateway.mjs` | esbuild ESM 单文件（含全部依赖） |
| Chrome 扩展 | `release/ai-pc-bridge-extension-<version>.zip` | 可加载/上架 |

流水线要点：先 `pnpm -r build`；主进程以 ESM 打包（`electron` 外置）并保留 `main/preload/renderer` 相对路径；daemon 以 ESM 单文件打包（含 TLA）；PyInstaller 使用 `--onefile --collect-all uiautomation --collect-all PIL`。可选跳过耗时步骤：`SKIP_PYINSTALLER=1`（复用已有 exe）。

## 打包产物冒烟

```bash
pnpm smoke:win
# 或指定 exe：node scripts/smoke-packaged.mjs "release/win-unpacked/AI PC Bridge.exe"
```

冒烟使用独立配置/运行时目录与临时 `--user-data-dir`，验证：不依赖源码路径拉起托盘与本地网关、`runtime.json` 生成、`/health` 与 `/tools` 带 Token 访问成功、控制台出现「网关已启动」、计时结束后自动优雅退出、`runtime.json` 清理、daemon 与 `uia_bridge` 无残留。

## 真机验收步骤

1. 在干净 Windows 10/11 x64 上安装 `AI-PC-Bridge-Setup-*.exe`（或直接运行 `win-unpacked`）。
2. 托盘出现后打开面板，添加授权目录，确认状态为「已连接」。
3. Chrome 加载扩展 zip 解压目录，用「一键自动配对」或手动粘贴 Token 完成配对；在 DeepSeek/ChatGPT 等页面开启「启用本机桥梁」。
4. 下达「统计授权目录里有哪些 CSV 并汇总金额导出 Excel」，确认链路与审批弹窗行为。
5. 触发「删除目录」「发送消息」类操作，验证拦截与审批；按 `Ctrl+Shift+X` 验证急停。

## 环境变量

| 变量 | 作用 |
| :--- | :--- |
| `AI_PC_BRIDGE_RUNTIME_FILE` | 网关运行时信息文件路径（默认 `~/.ai-pc-bridge/runtime.json`） |
| `AI_PC_BRIDGE_DESKTOP_CONFIG` | 桌面端配置（模式/白名单/快捷键）路径 |
| `AI_PC_BRIDGE_DAEMON_CLI` | 覆盖 daemon 入口（开发调试） |
| `PC_BRIDGE_UIA_EXE` / `PC_BRIDGE_UIA_SCRIPT` / `PC_BRIDGE_UIA_PYTHON` | 覆盖桌面侧车可执行文件 / 脚本 / 解释器 |
| `AI_PC_BRIDGE_SMOKE_EXIT_MS` | 桌面端启动 N 毫秒后自动优雅退出（冒烟用） |
| `CHROME_PATH` | 网页 E2E 使用的 Chrome 路径 |
| `AI_PC_BRIDGE_LOCALE` | daemon 文案语言（`zh` / `en`，由桌面端自动传入） |

发布前请按 [RELEASE_CHECKLIST.md](./RELEASE_CHECKLIST.md) 完成签名、审核材料与用户引导。分步开发流程见 [WORKFLOW.md](./WORKFLOW.md)。
