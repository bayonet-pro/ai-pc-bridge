(() => {
  "use strict";

  const messages = document.getElementById("messages");
  const input = document.getElementById("mock-input");
  const sendButton = document.getElementById("mock-send");
  const hint = document.getElementById("hint");
  const attachments = document.getElementById("mock-attachments");
  const fileInput = document.getElementById("mock-file");
  const workdir = typeof window.__MOCK_WORKDIR__ === "string" ? window.__MOCK_WORKDIR__ : "";

  const log = [];
  window.__mockLog = log;
  hint.textContent = `授权目录：${workdir}`;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function renderAttachmentChips(files) {
    if (!attachments) {
      return;
    }
    attachments.textContent = "";
    for (const file of files) {
      const chip = document.createElement("span");
      chip.className = "attachment";
      chip.textContent = `${file.name}（${file.size} 字节）`;
      attachments.append(chip);
    }
  }

  if (fileInput) {
    fileInput.addEventListener("change", () => {
      const files = Array.from(fileInput.files || []);
      log.push({
        type: "attach",
        files: files.map((file) => ({ name: file.name, size: file.size, type: file.type })),
      });
      renderAttachmentChips(files);
    });
  }

  function appendUser(text) {
    const node = document.createElement("div");
    node.className = "message user";
    node.textContent = text;
    messages.append(node);
  }

  function extractResultPayload(text) {
    const match = /```pc-bridge-result[ \t]*\r?\n([\s\S]*?)```/.exec(text);
    if (match === null) {
      return null;
    }
    try {
      const parsed = JSON.parse(match[1]);
      if (Array.isArray(parsed)) {
        return parsed.length > 0 ? parsed[0] : null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  function buildFinalAnswer(payload) {
    if (!payload || payload.ok !== true) {
      const message = payload && payload.error ? payload.error.message : "未拿到执行结果";
      return `工具调用失败：${message}`;
    }
    if (payload.tool === "fs_read_image") {
      const image = payload.data && typeof payload.data === "object" ? payload.data : {};
      return `已收到图片 ${image.fileName ?? "未知文件"}（${image.sizeBytes ?? 0} 字节），已作为附件回填。`;
    }
    const data = payload.data && typeof payload.data === "object" ? payload.data : {};
    const entries = Array.isArray(data.entries) ? data.entries : [];
    const files = entries.filter((entry) => entry.type === "file");
    const dirs = entries.filter((entry) => entry.type === "directory");
    const lines = [
      `已完成。授权目录下共 ${entries.length} 个条目：${files.length} 个文件、${dirs.length} 个文件夹。`,
    ];
    for (const entry of files.slice(0, 20)) {
      lines.push(`- 文件：${entry.name}`);
    }
    for (const entry of dirs.slice(0, 20)) {
      lines.push(`- 文件夹：${entry.name}`);
    }
    return lines.join("\n");
  }

  function decide(userText) {
    const payload = extractResultPayload(userText);
    if (payload !== null) {
      log.push({
        type: "result",
        ok: payload.ok === true,
        tool: payload.tool,
        hasRawBase64: /[A-Za-z0-9+/]{200,}/.test(JSON.stringify(payload)),
      });
      return { kind: "final", text: buildFinalAnswer(payload) };
    }
    if (userText.includes("pc-bridge-call")) {
      return { kind: "final", text: "已收到工具协议说明，我知道了。" };
    }
    if (/图片|看图|截图|image|png/i.test(userText)) {
      const call = { tool: "fs_read_image", args: { path: `${workdir}/sample.png` } };
      log.push({ type: "call", tool: call.tool });
      const intro = "我来看一下这张图片。";
      const raw = `${intro}\n\n\`\`\`pc-bridge-call\n${JSON.stringify(call, null, 2)}\n\`\`\``;
      return { kind: "call", intro, call, raw };
    }
    if (/文件|目录|file|folder|list/i.test(userText)) {
      const call = { tool: "fs_list_dir", args: { path: workdir, depth: 1 } };
      log.push({ type: "call", tool: call.tool });
      const intro = "我来看一下授权目录里有哪些内容。";
      const raw = `${intro}\n\n\`\`\`pc-bridge-call\n${JSON.stringify(call, null, 2)}\n\`\`\``;
      return { kind: "call", intro, call, raw };
    }
    return { kind: "plain", text: `这是 Mock 网页 AI 的模拟回复：${userText.slice(0, 40)}` };
  }

  async function streamInto(body, text) {
    const step = 14;
    for (let index = 0; index < text.length; index += step) {
      body.textContent = text.slice(0, index + step);
      await sleep(18);
    }
    body.textContent = text;
  }

  function renderFinal(body, plan) {
    body.textContent = "";
    if (plan.kind === "call") {
      const intro = document.createElement("p");
      intro.textContent = plan.intro;
      const pre = document.createElement("pre");
      const code = document.createElement("code");
      code.className = "language-pc-bridge-call";
      code.textContent = JSON.stringify(plan.call, null, 2);
      pre.append(code);
      body.append(intro, pre);
      return;
    }
    const paragraph = document.createElement("p");
    paragraph.textContent = plan.text;
    body.append(paragraph);
  }

  async function reply(userText) {
    appendUser(userText);
    const assistant = document.createElement("div");
    assistant.className = "message assistant";
    assistant.setAttribute("data-role", "assistant");
    const body = document.createElement("div");
    body.className = "body";
    const stop = document.createElement("button");
    stop.id = "mock-stop";
    stop.type = "button";
    stop.textContent = "停止";
    assistant.append(body, stop);
    messages.append(assistant);
    messages.scrollTop = messages.scrollHeight;

    const plan = decide(userText);
    await sleep(300);
    await streamInto(body, plan.kind === "call" ? plan.raw : plan.text);
    stop.remove();
    renderFinal(body, plan);
    messages.scrollTop = messages.scrollHeight;
  }

  let busy = false;
  sendButton.addEventListener("click", () => {
    if (busy) {
      return;
    }
    const text = input.value.trim();
    if (text === "") {
      return;
    }
    input.value = "";
    busy = true;
    void reply(text).finally(() => {
      busy = false;
    });
  });

  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendButton.click();
    }
  });
})();
