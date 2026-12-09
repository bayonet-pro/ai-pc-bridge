# AI PC Bridge

[简体中文](./README.md) | English

A bridge that lets web-based AI assistants safely operate a local Windows PC. Through a Chrome extension, the web AI hands intents to a local daemon, which executes file, shell, web, and desktop-control operations under a strict directory whitelist, three permission modes, and high-risk approval. An Electron tray app shows live status and provides a one-key emergency stop.

```
┌──────────────┐   WebSocket/HTTP (token)   ┌──────────────────────────┐
│ Web AI page  │ ◀────────────────────────▶ │  Chrome extension (MV3)  │
└──────────────┘                            │  site adapter / AI tab / │
                                            │  automation              │
                                            └────────────┬─────────────┘
                                                         │ ws://127.0.0.1:random-port
                                                         ▼
                    ┌──────────────────────────────────────────────────────────┐
                    │ apps/daemon: local execution engine                       │
                    │  · Tools: fs_* / office_* / csv_* / shell_run / web_*     │
                    │    / desktop_*                                           │
                    │  · Orchestration: Chain Runner (≤32 steps, template      │
                    │    variables, compact responses)                         │
                    │  · Safety: PathGuard / PolicyEngine / ApprovalQueue /    │
                    │    EmergencyController / audit log                       │
                    │  · Gateway: 127.0.0.1 HTTP + WS (token + Origin check)   │
                    │  · Sidecar: DesktopSidecar ── stdin/stdout JSON-RPC ──┐  │
                    └──────────────┬───────────────────────────────────────┼──┘
                                   │ hosted as a child process             │
                                   ▼                                       ▼
                    ┌──────────────────────────┐      ┌────────────────────────────┐
                    │ apps/desktop (Electron)  │      │ sidecars/win-uia (Python)   │
                    │ tray / 3 modes /         │      │ UIA control tree /          │
                    │ whitelist / approval     │      │ focusless Invoke /          │
                    │ popup / global E-stop    │      │ screenshots / real-mouse    │
                    └──────────────────────────┘      └────────────────────────────┘
```

## Repository layout

```text
ai-pc-bridge/
├── package.json                 # scripts: build / test / e2e:all / package:win / smoke:win
├── scripts/
│   ├── e2e-all.mjs              # end-to-end regression suite (serial, fail-fast)
│   ├── package-win.mjs          # zero-dependency packaging pipeline (writes to release/)
│   └── smoke-packaged.mjs       # packaged-build smoke test (starts win-unpacked, health check)
├── packages/shared              # Zod protocol, permission/approval/tool-result types
├── apps/daemon                  # local execution engine + gateway + MCP + risk control + sidecar
├── apps/desktop                 # Electron tray, control panel, approval popup
├── apps/extension               # Chrome MV3 extension (web AI bridge, AI tab, automation)
└── sidecars/win-uia             # Windows UI Automation sidecar (Python)
```

## UI language

The desktop app, tray menu, approval popup, extension popup, and in-page floating panel follow the system/browser language automatically: Simplified Chinese on Chinese systems and English everywhere else. Daemon approval summaries and the task timeline follow the desktop language (`AI_PC_BRIDGE_LOCALE=zh|en`). No manual setting is required.

## Security model (deny by default)

| Mode | Behavior |
| :--- | :--- |
| `readonly` | Read-only tools only; any write, command, or click is rejected |
| `assist` | Routine reads/writes allowed; shell commands, overwrites, web submit/upload, and red-line actions are held for approval |
| `auto` | Routine operations run automatically; **high-risk commands and red-line actions (payment / password / captcha / external send) still require approval** |

- **Directory whitelist + PathGuard**: every resolved path must stay inside an authorized directory; system-sensitive directories, device paths, network shares, and `..` traversal are rejected.
- **Red-line tags**: `payment` / `password` / `captcha` / `external_send`; the desktop sidecar classifies "send" controls as `external_send`.
- **Suspended approvals**: the tool call waits asynchronously during approval and supports "allow once / deny / take over". Timeout and emergency stop both deny.
- **Global emergency stop**: `Ctrl+Shift+X` (configurable). Immediately denies pending approvals, aborts running chains and child processes, and shuts down the desktop sidecar.
- **Audit log**: written locally only (default `~/.ai-pc-bridge/`), with sensitive fields redacted.
- **Local gateway**: listens on `127.0.0.1` only, with a random port and random token (`~/.ai-pc-bridge/runtime.json`, mode 0600). The desktop app persists port and token and reuses them after restart; all HTTP/WS requests validate token and Origin.

## Local development

Requirements: Node.js ≥ 20, pnpm 9+; desktop automation on Windows additionally needs Python 3.10+ and the dependencies in `sidecars/win-uia/requirements.txt`.

```bash
pnpm install
pnpm -r build        # build shared / daemon / desktop / extension
pnpm typecheck       # type-check the whole repo
pnpm lint
pnpm test            # unit tests (Vitest)
```

Start the desktop app (it hosts the local daemon):

```bash
pnpm --filter @ai-pc-bridge/desktop dev
```

First run: open the control panel from the tray icon → add at least one authorized folder (whitelist) → the local gateway starts automatically. Gateway port and token are persisted to the config file and reused after restart.

Install the extension: Chrome → `chrome://extensions` → enable Developer mode → "Load unpacked" → select `apps/extension/dist` (or the extracted `release/ai-pc-bridge-extension-*.zip`). Choose one connection method:

- **One-click auto-pair (recommended)**: click "Enable one-click auto-pair (60 s)" in the panel, then within 60 seconds open the extension popup and click "Auto-pair (recommended)"; port and token are filled in and connected automatically.
- **Manual**: copy the pairing token and paste it into the popup's token field, then click "Save and connect".

Python sidecar (development): the daemon looks for `sidecars/win-uia/uia_bridge.py` and launches it with `python` or the sibling `.venv` interpreter. You can override this with `PC_BRIDGE_UIA_EXE` / `PC_BRIDGE_UIA_SCRIPT` / `PC_BRIDGE_UIA_PYTHON`.

## End-to-end regression (one command)

```bash
pnpm e2e:all
```

Runs 5 stages in order; stops and summarizes on the first failure:

1. `pnpm -r build`
2. **Batch report aggregation** (`apps/daemon/scripts/e2e-office.mjs`): generate 12 sales CSVs → `chain.run` chaining `fs_list_dir → csv_aggregate → office_write_excel`; verify the compact response has no `data` and is < 6 KB, totals and row counts are exact, and the Excel file reads back 13 rows.
3. **Security red-line stress test** (`apps/daemon/scripts/e2e-safety.mjs`): readonly rejects writes; out-of-whitelist/`..` traversal returns `PATH_NOT_ALLOWED`; `Remove-Item -Recurse` and `rd /s /q` require approval in both assist and auto and execute nothing after denial; emergency stop aborts a running shell child with no leftovers.
4. **Cross-page collaboration** (`apps/extension/scripts/e2e-web.mjs`): the AI tab opens a business page, fills a form, uploads a whitelisted file, forces approval on a sensitive page, handles takeover and isolation (requires local Chrome, overridable via `CHROME_PATH`).
5. **Desktop UIA collaboration** (`apps/daemon/scripts/e2e-desktop.mjs`): calculator focusless Invoke, WinForms control read/write, external-send red-line approval, 3-second real-mouse countdown (deny/auto), emergency-stop sidecar cleanup (requires a real Windows machine and Python dependencies).

> Real-mouse and desktop cases share the desktop and may occasionally be occluded by other foreground windows; rerun the corresponding script if this happens. After all pass, run the packaging pipeline.

## One-command packaging (Windows)

```bash
pnpm package:win
```

Artifacts are written to `release/` (gitignored):

> If the previous `default_app.asar` is held by an editor/indexer (Windows EBUSY), the script falls back to `release/build`, `release/bundle`, `release/dist`, and finally a timestamped directory `release/out-<timestamp>/` for the current run. `smoke:win` automatically detects the newest artifacts; historical fallback directories can be cleaned manually.

| Artifact | Path | Notes |
| :--- | :--- | :--- |
| NSIS installer | `release/AI-PC-Bridge-Setup-<version>.exe` | x64, optional install directory, Start-menu/desktop shortcuts |
| Portable directory | `release/win-unpacked/AI PC Bridge.exe` | Run directly; used for smoke and green distribution |
| Desktop sidecar | `release/app/resources/sidecar/uia_bridge.exe` | PyInstaller one-file, shipped with the installer |
| Local gateway | `release/app/resources/daemon/gateway.mjs` | esbuild ESM single file (all dependencies inlined) |
| Chrome extension | `release/ai-pc-bridge-extension-<version>.zip` | Ready to load/publish |

Pipeline notes: runs `pnpm -r build` first; the main process is bundled as ESM (`electron` external) while preserving `main/preload/renderer` relative paths; the daemon is bundled as an ESM single file (including TLA); PyInstaller uses `--onefile --collect-all uiautomation --collect-all PIL`. Skip the slow step optionally with `SKIP_PYINSTALLER=1` (reuse the existing exe).

## Packaged-build smoke test

```bash
pnpm smoke:win
# or: node scripts/smoke-packaged.mjs "release/win-unpacked/AI PC Bridge.exe"
```

The smoke test uses an isolated config/runtime directory and a temporary `--user-data-dir`, and verifies: the tray and local gateway start without source paths; `runtime.json` is created; `/health` and `/tools` are reachable with the token; the console logs "gateway started"; the app exits gracefully after the timer; `runtime.json` is cleaned up; and no `daemon` or `uia_bridge` processes are left behind.

## Manual acceptance checklist

1. Install `AI-PC-Bridge-Setup-*.exe` on a clean Windows 10/11 x64 machine (or run `win-unpacked` directly).
2. After the tray icon appears, open the panel, add an authorized directory, and confirm the status is "Connected".
3. Load the extracted extension zip in Chrome and pair via "one-click auto-pair" or by pasting the token manually; enable "Enable local bridge" on pages such as DeepSeek/ChatGPT.
4. Ask: "List the CSVs in the authorized directory, aggregate the amounts, and export to Excel", then verify the chain and the approval popup behavior.
5. Trigger "delete directory" and "send message" operations to verify interception and approval; press `Ctrl+Shift+X` to verify the emergency stop.

## Environment variables

| Variable | Purpose |
| :--- | :--- |
| `AI_PC_BRIDGE_RUNTIME_FILE` | Gateway runtime info file (default `~/.ai-pc-bridge/runtime.json`) |
| `AI_PC_BRIDGE_DESKTOP_CONFIG` | Desktop config (mode/whitelist/shortcut) path |
| `AI_PC_BRIDGE_DAEMON_CLI` | Override the daemon entry (development) |
| `PC_BRIDGE_UIA_EXE` / `PC_BRIDGE_UIA_SCRIPT` / `PC_BRIDGE_UIA_PYTHON` | Override the desktop sidecar executable / script / interpreter |
| `AI_PC_BRIDGE_SMOKE_EXIT_MS` | Gracefully exit the desktop app after N ms (smoke testing) |
| `CHROME_PATH` | Chrome path used by the web E2E |
| `AI_PC_BRIDGE_LOCALE` | daemon message language (`zh` / `en`, passed automatically by the desktop app) |

Before release, complete signing, review materials, and user onboarding per [RELEASE_CHECKLIST.md](./RELEASE_CHECKLIST.md). See [WORKFLOW.md](./WORKFLOW.md) for the step-by-step development workflow. Chinese usage notes and FAQ are in [USAGE.md](./USAGE.md).
