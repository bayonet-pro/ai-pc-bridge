import { copyFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build, context } from "esbuild";
import { generateIcons } from "./icon.mjs";

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(scriptsDir, "..");
const distDir = path.join(packageRoot, "dist");
const sharedSource = path.resolve(packageRoot, "../../packages/shared/src/index.ts");
const watch = process.argv.includes("--watch");

async function copyStatic() {
  await mkdir(path.join(distDir, "popup"), { recursive: true });
  await copyFile(path.join(packageRoot, "manifest.json"), path.join(distDir, "manifest.json"));
  await copyFile(
    path.join(packageRoot, "src/popup/index.html"),
    path.join(distDir, "popup/index.html"),
  );
  await generateIcons(path.join(distDir, "icons"));
  for (const locale of ["en", "zh_CN"]) {
    await mkdir(path.join(distDir, "_locales", locale), { recursive: true });
    await copyFile(
      path.join(packageRoot, "_locales", locale, "messages.json"),
      path.join(distDir, "_locales", locale, "messages.json"),
    );
  }
}

let staticCopy = Promise.resolve();

function queueStaticCopy() {
  staticCopy = staticCopy.then(copyStatic, copyStatic);
  return staticCopy;
}

const staticPlugin = {
  name: "pc-bridge-static",
  setup(builder) {
    builder.onEnd(async (result) => {
      if (result.errors.length > 0) {
        return;
      }
      await queueStaticCopy();
    });
  },
};

const common = {
  bundle: true,
  platform: "browser",
  target: ["chrome116"],
  legalComments: "none",
  logLevel: "info",
  alias: { "@ai-pc-bridge/shared": sharedSource },
  plugins: [staticPlugin],
};

const targets = [
  {
    ...common,
    entryPoints: [path.join(packageRoot, "src/background/index.ts")],
    outfile: path.join(distDir, "background.js"),
    format: "esm",
  },
  {
    ...common,
    entryPoints: [path.join(packageRoot, "src/content/index.ts")],
    outfile: path.join(distDir, "content.js"),
    format: "iife",
  },
  {
    ...common,
    entryPoints: [path.join(packageRoot, "src/automation/index.ts")],
    outfile: path.join(distDir, "automation.js"),
    format: "iife",
  },
  {
    ...common,
    entryPoints: [path.join(packageRoot, "src/popup/index.ts")],
    outfile: path.join(distDir, "popup/index.js"),
    format: "iife",
  },
];

await rm(distDir, { recursive: true, force: true });
await mkdir(distDir, { recursive: true });

if (watch) {
  const contexts = await Promise.all(targets.map((options) => context(options)));
  await Promise.all(contexts.map((ctx) => ctx.watch()));
  console.log("[extension] 监听源码变化中，按 Ctrl+C 结束");
} else {
  await Promise.all(targets.map((options) => build(options)));
  await queueStaticCopy();
  console.log(`[extension] 构建完成 → ${distDir}`);
}
