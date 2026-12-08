import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildSnapshot } from "./snapshot.js";

const RECT = {
  x: 0,
  y: 0,
  top: 10,
  left: 10,
  right: 200,
  bottom: 50,
  width: 190,
  height: 40,
  toJSON: () => ({}),
} as DOMRect;

beforeAll(() => {
  Element.prototype.getBoundingClientRect = () => RECT;
});

describe("buildSnapshot", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    document.title = "Mock 页面";
  });

  it("只为可视可交互元素分配句柄并返回精简语义", () => {
    document.body.innerHTML = `
      <button id="submit-form">提交表单</button>
      <input id="name" placeholder="请输入姓名" value="张三" />
      <input type="password" id="password" value="secret" />
      <select id="plan"><option value="basic">基础版</option><option value="pro">专业版</option></select>
      <a href="http://127.0.0.1/business.html" aria-label="业务页">业务页</a>
      <p>普通文本</p>
    `;
    const { result, handles } = buildSnapshot(document, 80);
    expect(result.count).toBe(5);
    expect(result.truncated).toBe(false);
    expect(handles.get("e1")).toBe(document.querySelector("#submit-form"));

    const [first, second, third, fourth, fifth] = result.elements;
    expect(first).toMatchObject({ handle: "e1", kind: "button", text: "提交表单" });
    expect(second).toMatchObject({ handle: "e2", kind: "input", label: "请输入姓名", value: "张三" });
    expect(third?.kind).toBe("input");
    expect(third?.type).toBe("password");
    expect(third?.value).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain("secret");
    expect(fourth).toMatchObject({ kind: "select", value: "basic" });
    expect(fourth?.options?.[1]).toEqual({ value: "pro", text: "专业版" });
    expect(fifth).toMatchObject({ kind: "link", href: "http://127.0.0.1/business.html" });
  });

  it("受 maxElements 截断时标记 truncated 并保留 total", () => {
    document.body.innerHTML = `
      <button>一</button><button>二</button><button>三</button>
    `;
    const { result } = buildSnapshot(document, 2);
    expect(result.count).toBe(2);
    expect(result.total).toBe(3);
    expect(result.truncated).toBe(true);
  });

  it("跳过隐藏元素与状态条内部元素", () => {
    document.body.innerHTML = `
      <button hidden>隐藏按钮</button>
      <button style="display:none">display 按钮</button>
      <div id="pc-bridge-ai-bar"><button>我来接管</button></div>
      <button>可见按钮</button>
    `;
    const { result } = buildSnapshot(document, 80);
    expect(result.count).toBe(1);
    expect(result.elements[0]?.text).toBe("可见按钮");
  });
});
