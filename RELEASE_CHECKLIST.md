# 发布检查清单（Windows 桌面端 + Chrome 扩展）

本清单覆盖打包、代码签名、SmartScreen、Chrome Web Store 审核材料、用户安装引导与发布后验证。所有命令在仓库根目录执行，产物落 `release/`（已 gitignore，勿提交二进制）。

---

## 0. 发布前必跑

```bash
pnpm install
pnpm typecheck && pnpm lint && pnpm test
pnpm e2e:all        # 5 个环节全绿（真鼠标/桌面用例需在真机、无遮挡桌面运行）
pnpm package:win    # 生成安装包 / 免安装目录 / 侧车 exe / 扩展 zip
pnpm smoke:win      # 打包产物冒烟：托盘+网关+健康检查+退出清理
```

发布门禁：

- [ ] `pnpm e2e:all` 全绿；失败项重跑通过并记录原因。
- [ ] `pnpm smoke:win` 全绿：`runtime.json` 退出后清理、daemon 与 `uia_bridge` 无残留。
- [ ] 版本号三处一致：根 `package.json`、`apps/desktop/package.json`、`apps/extension/public/manifest.json`。
- [ ] `release/` 中不存在调试符号、日志或带 Token 的文件；`runtime.json` 只在用户机器生成。

---

## 1. Windows 代码签名（OV / EV）

未签名安装包会触发 SmartScreen「未知发布者」拦截，正式分发必须签名。

### 1.1 使用 PFX 证书（OV 或 EV 导出）

electron-builder 读取以下环境变量（**只在本地/CI 的 Secret 中设置，勿写入仓库**）：

```powershell
$env:CSC_LINK = "C:\secrets\ai-pc-bridge-code-sign.pfx"   # 也可用 base64 或 https URL
$env:CSC_KEY_PASSWORD = "<证书密码>"
$env:CSC_TIMESTAMP_URL = "http://timestamp.digicert.com"
pnpm package:win
```

- `CSC_LINK` 支持文件路径、base64、URL；CI 中建议用 Secret 注入后写入临时文件并删除。
- 时间戳服务器保证证书过期后签名仍有效；内网受限时可换 `http://timestamp.sectigo.com`。
- 构建日志中出现 `signing with ...` 且 `release/AI-PC-Bridge-Setup-*.exe` 属性 → 数字签名页可见证书即成功。

### 1.2 使用硬件令牌（EV USB Token）

`electron-builder` 无法直接读取 USB Token 中的私钥，改用自定义签名钩子调用厂商工具（SafeNet/Entrust 等）：

```jsonc
// release/electron-builder.json 之外的方式：在 apps 环境中设置
// win.sign = "scripts/sign-win.js"，由脚本调用 signtool / 厂商 CLI
```

签名脚本核心命令（以 signtool 为例）：

```powershell
signtool sign /n "<证书主题>" /tr http://timestamp.digicert.com /td sha256 /fd sha256 "<待签名 exe>"
```

- 对 `win-unpacked/AI PC Bridge.exe` 与 `AI-PC-Bridge-Setup-*.exe` 都要签名。
- EV 证书可即时获得 SmartScreen 信誉；OV 证书需要累积下载量后信誉才稳定。

### 1.3 Azure Trusted Signing（无 USB 方案）

在 CI 中用 `azure/trusted-signing-action` 或 `signtool` + dlib 对 `release/` 产物签名；electron-builder 侧通过 `win.sign` 自定义钩子接入。注意该服务对组织实名与账期有审核要求。

---

## 2. SmartScreen 首次放行说明（写入用户文档）

- 新发布、未累积信誉的安装包首次下载运行时可能显示「Windows 已保护你的电脑」。
- 用户操作：点击「更多信息」→ 核对发布者名称与官网一致 → 「仍要运行」。
- 已用 OV/EV 签名且带时间戳的包，发布者名称会显示为证书主体，不再是「未知发布者」。
- 若仍需企业内分发，建议通过 Intune/SCCM 推送并信任证书链，避免终端拦截。
- 安装包哈希（SHA256）随发布说明公布，便于用户校验完整性：

```powershell
Get-FileHash release\AI-PC-Bridge-Setup-*.exe -Algorithm SHA256
```

---

## 3. Chrome Web Store 隐私与审核要点

扩展权限（`apps/extension/public/manifest.json`）：

| 权限 | 用途 | 审核说明口径 |
| :--- | :--- | :--- |
| `storage` | 保存本地配对 Token 与用户开关 | 仅本地存储，不上传 |
| `alarms` | Service Worker 保活与断线重连节拍 | 不采集数据 |
| `tabs` / `tabGroups` | 维护「AI 专用格子」标签组，隔离个人标签页 | 只操作扩展自建/用户授权的格子标签 |
| `scripting` | 在格子标签页注入状态条与自动化操作 | 仅在用户主动启用桥梁后执行 |
| `host_permissions: <all_urls>` | 站点适配器与 AI 格子可打开任意业务页 | 实际执行受本地白名单与审批约束；声明用于适配器加载 |
| content_scripts 限定域名 | DeepSeek / ChatGPT / Claude / 豆包 + `127.0.0.1` | 仅在这些站点注入桥接 UI |

商店表单填写要点：

- **单一用途**：本扩展是「网页 AI ↔ 本地电脑」的桥接器，无其他用途。
- **数据使用声明**：
  - 不收集、不出售、不转让用户数据；不用于广告；不用于信用/贷款场景。
  - 页面内容仅在用户开启桥梁、且 AI 请求本地/网页工具时按需读取；执行结果回填到当前会话页面。
  - Token 与配置存于 `chrome.storage.local`，本地文件内容不离开用户电脑。
- **远程代码**：无远程代码执行；所有 JS 随包分发（MV3 要求）。
- **权限最小化解释**：`<all_urls>` 用于用户指定的业务页与站点适配器，操作前需本地网关审批；个人标签页返回 `TAB_NOT_MANAGED` 拒绝。
- 提供隐私政策 URL（含「数据不离开本机、无服务器中转」承诺）与支持邮箱。
- 截图/宣传图需体现「审批弹窗」「AI 格子」「急停」等安全特性，避免宣称全自动付款/发消息。

提交材料清单：

- [ ] `release/ai-pc-bridge-extension-<version>.zip`（zip 根目录即 manifest.json）。
- [ ] 隐私政策页面、官网链接、支持邮箱。
- [ ] 每个权限的逐条用途说明（可直接引用上表）。
- [ ] 演示视频/截图：安装 → 配对 Token → 开启桥梁 → 触发审批 → 拒绝 → 急停。

---

## 4. 用户安装引导（可直接用于发布页/帮助中心）

1. 从官网下载 `AI-PC-Bridge-Setup-<version>.exe`，核对发布者与 SHA256。
2. 运行安装程序，选择安装目录（默认当前用户，无需管理员权限）；如遇 SmartScreen 按第 2 节放行。
3. 启动后系统托盘出现 AI PC Bridge 图标；首次启动会提示添加「允许 AI 访问的文件夹」。
4. 在控制面板：
   - 添加至少 1 个授权目录；
   - 查看连接状态为「已连接」；
   - 点击「复制配对 Token」。
5. Chrome 安装扩展（商店安装或加载 zip 解压目录：`chrome://extensions` → 开发者模式 → 加载已解压的扩展程序）。
6. 打开扩展弹窗，粘贴 Token 并保存；打开受支持的 AI 网页，点击输入框旁的「启用本机桥梁」。
7. 日常使用：
   - 托盘菜单切换「只看 / 帮我干活 / 完全放手」；
   - 高危操作会在右下角弹出置顶确认卡片（允许一次 / 拒绝 / 我来接管，真鼠标兜底含 3 秒倒计时）；
   - 随时按 `Ctrl+Shift+X` 全局急停。
8. 卸载：设置 → 应用 → AI PC Bridge；卸载后如需彻底清理，删除 `%USERPROFILE%\.ai-pc-bridge`（含审计日志与配置）。

---

## 5. 发布后验证

- [ ] 在干净 Windows 10 与 Windows 11 各一台机器完成第 4 节全流程。
- [ ] 安装包双击后 1 分钟内可完成「添加目录 → 连接 → 网页 AI 汇总 CSV 导出 Excel」。
- [ ] 未授权目录访问、`..` 穿越、删除目录、外部发送均被拒绝或挂起审批。
- [ ] 急停后：无 `uia_bridge.exe` 残留，`runtime.json` 在退出后删除。
- [ ] 卸载后无残留计划任务/服务（本项目不安装服务，仅托盘自启动）。
- [ ] 发布说明附带：版本号、SHA256、变更摘要、SmartScreen 放行指引、隐私政策链接。

---

## 6. 失败排查速查

| 现象 | 排查 |
| :--- | :--- |
| 安装包未签名 | 确认 `CSC_LINK`/`CSC_KEY_PASSWORD` 生效；看构建日志 signing 段 |
| 托盘启动后无网关 | 检查是否已添加白名单目录；查看 `%USERPROFILE%\.ai-pc-bridge\runtime.json` 是否生成 |
| 扩展连不上 | Token 是否最新（重启网关会轮换）；端口是否被其他程序占用 |
| 桌面工具报缺少侧车 | 安装包需含 `resources/sidecar/uia_bridge.exe`；开发期检查 Python 依赖 |
| E2E 真鼠标用例偶发失败 | 共享桌面被其他窗口遮挡；关闭遮挡窗口或重跑 `e2e-desktop.mjs` |
