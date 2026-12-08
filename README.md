# AI PC Bridge

让网页端 AI 安全操作本地电脑的桥接系统（优先 Windows 10/11，架构兼容 macOS）。

## 结构

- `packages/shared`：共享协议层（Zod schema、权限枚举、工具调用与审批消息）
- `apps/daemon`：本地执行引擎（文件 / 终端 / 风控 / MCP / 本地 WS 网关）
- `apps/desktop`：Electron 系统托盘、权限切换与高危审批弹窗
- `apps/extension`：Chrome MV3 扩展（网页 AI 指令桥接、网页自动化）
- `sidecars/win-uia`：Windows UI Automation 侧车（Step 9 引入）

## 常用命令

```bash
pnpm install
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

分步开发流程见 [WORKFLOW.md](./WORKFLOW.md)。
