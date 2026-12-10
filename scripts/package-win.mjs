import { spawn, spawnSync } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync, renameSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const desktopDir = path.join(rootDir, "apps/desktop");
const daemonDir = path.join(rootDir, "apps/daemon");
const extensionDir = path.join(rootDir, "apps/extension");
const releaseDir = path.join(rootDir, "release");
const appDir = path.join(releaseDir, "app");
const isWindows = process.platform === "win32";
const pnpmBin = isWindows ? "pnpm.cmd" : "pnpm";

function run(label, command, args, options = {}) {
  return new Promise((resolve, reject) => {
    console.log(`\n▶ ${label}`);
    console.log(`  $ ${command} ${args.join(" ")}`);
    const child = spawn(command, args, {
      cwd: options.cwd ?? rootDir,
      stdio: "inherit",
      shell: options.shell ?? false,
      env: { ...process.env, ...(options.env ?? {}) },
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${label} 失败（退出码 ${code}）`));
      }
    });
  });
}

function requireFrom(packageDir, id) {
  return createRequire(path.join(packageDir, "package.json"))(id);
}

function resolveFrom(packageDir, id) {
  return createRequire(path.join(packageDir, "package.json")).resolve(id);
}

async function readJson(filePath) {
  return JSON.parse(await readFile(filePath, "utf8"));
}

async function main() {
  await run("1/7 构建全部工作区", pnpmBin, ["-r", "build"], { shell: isWindows });

  const desktopPkg = await readJson(path.join(desktopDir, "package.json"));
  const extensionManifestSrc = path.join(extensionDir, "dist", "manifest.json");
  if (!existsSync(extensionManifestSrc)) {
    throw new Error("缺少扩展构建产物：请确认 pnpm -r build 已成功生成 apps/extension/dist");
  }
  const extensionManifest = await readJson(extensionManifestSrc);

  console.log("\n▶ 2/7 准备 release/app 目录");
  await rm(appDir, { recursive: true, force: true });
  await mkdir(path.join(appDir, "main"), { recursive: true });
  await mkdir(path.join(appDir, "resources", "daemon"), { recursive: true });
  await mkdir(path.join(appDir, "resources", "sidecar"), { recursive: true });

  console.log("▶ 3/7 打包 Electron 主进程（ESM，bundled，external: electron）");
  const esbuild = requireFrom(desktopDir, "esbuild");
  await esbuild.build({
    entryPoints: [path.join(desktopDir, "dist/main/index.js")],
    outfile: path.join(appDir, "main/index.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    external: ["electron"],
    legalComments: "none",
    logLevel: "warning",
    banner: {
      js: "import { createRequire as __esbuildCreateRequire } from 'node:module';\nconst require = __esbuildCreateRequire(import.meta.url);",
    },
  });

  await cp(path.join(desktopDir, "dist/preload"), path.join(appDir, "preload"), { recursive: true });
  await cp(path.join(desktopDir, "dist/renderer"), path.join(appDir, "renderer"), { recursive: true });
  await writeFile(
    path.join(appDir, "package.json"),
    `${JSON.stringify(
      {
        name: "ai-pc-bridge",
        productName: "AI PC Bridge",
        version: desktopPkg.version,
        description: "Bridge between web-based AI assistants and the local Windows PC",
        main: "main/index.mjs",
        author: "AI PC Bridge",
        license: "UNLICENSED",
      },
      null,
      2,
    )}\n`,
    "utf8",
  );

  console.log("▶ 4/7 打包本地网关（ESM，bundled）");
  await esbuild.build({
    entryPoints: [path.join(daemonDir, "dist/cli/gateway.js")],
    outfile: path.join(appDir, "resources/daemon/gateway.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    legalComments: "none",
    logLevel: "warning",
    banner: {
      js: "import { createRequire as __esbuildCreateRequire } from 'node:module';\nconst require = __esbuildCreateRequire(import.meta.url);",
    },
  });

  console.log("▶ 5/7 PyInstaller 构建 uia_bridge.exe");
  const sidecarExe = path.join(appDir, "resources/sidecar/uia_bridge.exe");
  if (process.env.SKIP_PYINSTALLER === "1" && existsSync(sidecarExe)) {
    console.log("  SKIP_PYINSTALLER=1 且已有 exe，跳过");
  } else {
    const pyiRoot = path.join(releaseDir, ".pyinstaller");
    await mkdir(pyiRoot, { recursive: true });
    const pyiPython = process.env.PYTHON ?? "python";
    // PyInstaller 只在构建环境的 site-packages 里打包依赖；缺库时会静默产出坏 exe，必须前置检查
    await run(
      "  检查 Python 依赖",
      pyiPython,
      ["-c", "import uiautomation, PIL; print('uiautomation', uiautomation.VERSION)"],
      { cwd: rootDir },
    );
    await run(
      "  PyInstaller",
      pyiPython,
      [
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--onefile",
        "--name",
        "uia_bridge",
        "--distpath",
        path.join(appDir, "resources/sidecar"),
        "--workpath",
        path.join(pyiRoot, "build"),
        "--specpath",
        pyiRoot,
        "--collect-all",
        "uiautomation",
        "--collect-all",
        "PIL",
        path.join(rootDir, "sidecars/win-uia/uia_bridge.py"),
      ],
      { cwd: rootDir },
    );
    if (!existsSync(sidecarExe)) {
      throw new Error(`PyInstaller 未生成 ${sidecarExe}`);
    }
  }

  console.log("▶ 6/7 打包 Chrome 扩展 zip");
  const extensionZip = path.join(
    releaseDir,
    `ai-pc-bridge-extension-${extensionManifest.version ?? desktopPkg.version}.zip`,
  );
  await rm(extensionZip, { force: true });
  await run(
    "  Compress-Archive",
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `Compress-Archive -Path '${path.join(extensionDir, "dist")}\\*' -DestinationPath '${extensionZip}' -Force`,
    ],
  );

  console.log("▶ 7/7 electron-builder 生成 NSIS 安装包与 win-unpacked");
  const electronDist = path.join(desktopDir, "node_modules/electron/dist");
  if (!existsSync(path.join(electronDist, "electron.exe"))) {
    throw new Error(`缺少本地 Electron 运行时：${electronDist}（请先 pnpm install）`);
  }
  const builderPkgPath = resolveFrom(rootDir, "electron-builder/package.json");
  const builderCliPath = path.join(path.dirname(builderPkgPath), "out/cli/cli.js");
  const builderConfig = {
    appId: "com.aipcbridge.desktop",
    productName: "AI PC Bridge",
    copyright: "Copyright © 2026 AI PC Bridge",
    directories: { output: ".." },
    asar: false,
    files: ["main/**", "preload/**", "renderer/**", "package.json"],
    extraResources: [{ from: "resources", to: "." }],
    win: {
      target: [
        { target: "nsis", arch: ["x64"] },
        { target: "dir", arch: ["x64"] },
      ],
    },
    nsis: {
      oneClick: false,
      perMachine: false,
      allowToChangeInstallationDirectory: true,
      shortcutName: "AI PC Bridge",
      artifactName: "AI-PC-Bridge-Setup-${version}.${ext}",
    },
    electronVersion: requireFrom(desktopDir, "electron/package.json").version,
    electronDist,
    npmRebuild: false,
    buildDependenciesFromSource: false,
  };
  const configPath = path.join(releaseDir, "electron-builder.json");
  await writeFile(configPath, `${JSON.stringify(builderConfig, null, 2)}\n`, "utf8");
  const buildInto = async (outputDir) => {
    await run(
      `  electron-builder（输出 ${outputDir}）`,
      process.execPath,
      [
        builderCliPath,
        "--win",
        "--x64",
        "--config",
        configPath,
        `-c.directories.output=${outputDir}`,
        "--projectDir",
        appDir,
      ],
      { cwd: appDir },
    );
  };
  let outputDir = releaseDir;
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  // 编辑器/索引器常把上一轮的 default_app.asar 句柄留住，固定目录会反复 EBUSY；
  // 最后兜底到本轮时间戳目录，保证总能产出，历史目录可手动清理
  const fallbackDirs = [
    path.join(releaseDir, "build"),
    path.join(releaseDir, "bundle"),
    path.join(releaseDir, "dist"),
    path.join(releaseDir, `out-${stamp}`),
  ];
  // electron-builder 会先清空 release/win-unpacked 再写 exe；若用户正运行旧实例或遗留句柄
  // 锁住 default_app.asar，清理阶段就会失败并把目录清空。提前探测，命中时直接跳过根目录输出。
  const lockedProbe = path.join(releaseDir, "win-unpacked", "resources", "default_app.asar");
  const rootLocked = (() => {
    if (!isWindows || !existsSync(lockedProbe)) {
      return false;
    }
    const probe = `${lockedProbe}.probe-${process.pid}`;
    try {
      renameSync(lockedProbe, probe);
      renameSync(probe, lockedProbe);
      return false;
    } catch {
      try {
        if (existsSync(probe) && !existsSync(lockedProbe)) {
          renameSync(probe, lockedProbe);
        }
      } catch {
        // 探测文件改名失败说明锁确实存在，无需恢复
      }
      return true;
    }
  })();
  const appRunning = (() => {
    if (!isWindows) {
      return false;
    }
    const result = spawnSync("tasklist", ["/FI", "IMAGENAME eq AI PC Bridge.exe", "/NH"], {
      encoding: "utf8",
    });
    return typeof result.stdout === "string" && result.stdout.includes("AI PC Bridge.exe");
  })();
  const skipRoot = appRunning || rootLocked;
  if (skipRoot) {
    console.warn(
      `\n[package:win] ${appRunning ? "检测到 AI PC Bridge 正在运行" : "release/win-unpacked 存在被占用的遗留文件"}，跳过 release 根目录，直接输出到 release/build`,
    );
  }
  const primaryDirs = skipRoot ? fallbackDirs : [releaseDir, ...fallbackDirs];
  for (const dir of primaryDirs) {
    try {
      await buildInto(dir);
      outputDir = dir;
      break;
    } catch (error) {
      if (dir === fallbackDirs[fallbackDirs.length - 1]) {
        throw error;
      }
      console.warn(
        `\n[package:win] 输出目录被占用（${error instanceof Error ? error.message : String(error)}），回退到下一个输出目录`,
      );
      console.warn("通常是编辑器/杀软持有旧产物句柄；关闭占用程序后重新打包即可恢复标准路径。");
    }
  }

  const candidates = [outputDir, releaseDir, ...fallbackDirs];
  const findArtifact = (name) => candidates.map((dir) => path.join(dir, name)).find(existsSync) ?? null;
  const installer = findArtifact(`AI-PC-Bridge-Setup-${desktopPkg.version}.exe`);
  const unpacked = findArtifact(path.join("win-unpacked", "AI PC Bridge.exe"));
  const problems = [];
  if (installer === null) {
    problems.push("未找到 NSIS 安装包");
  }
  if (unpacked === null) {
    problems.push("未找到 win-unpacked 主程序");
  }
  console.log("\n════════ 打包产物 ════════");
  for (const [label, file] of [
    ["NSIS 安装包", installer],
    ["免安装主程序", unpacked],
    ["桌面侧车 exe", sidecarExe],
    ["Chrome 扩展 zip", extensionZip],
  ]) {
    console.log(`${file !== null && existsSync(file) ? "✓" : "✗"} ${label}: ${file ?? "(缺失)"}`);
  }
  if (problems.length > 0) {
    throw new Error(problems.join("；"));
  }
  console.log("\n打包完成。可运行 pnpm smoke:win 验证免安装产物。");
}

main().catch((error) => {
  console.error(`\n[package:win] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
