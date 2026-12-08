import { beforeEach, describe, expect, it } from "vitest";
import { detectSensitive } from "./sensitive.js";

function mount(html: string): Document {
  document.body.innerHTML = html;
  return document;
}

describe("detectSensitive", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("识别密码输入框", () => {
    const doc = mount('<input type="text" /><input type="password" />');
    expect(detectSensitive(doc, "http://127.0.0.1/business.html")).toContain("password");
  });

  it("识别支付按钮文案", () => {
    const doc = mount('<button>立即支付</button><button>普通按钮</button>');
    expect(detectSensitive(doc, "http://127.0.0.1/business.html")).toContain("payment");
  });

  it("识别支付相关 URL", () => {
    const doc = mount("<p>普通页面</p>");
    expect(detectSensitive(doc, "https://shop.example.com/checkout?order=1")).toContain(
      "payment",
    );
  });

  it("识别验证码输入框", () => {
    const doc = mount('<input type="text" placeholder="请输入验证码" />');
    expect(detectSensitive(doc, "http://127.0.0.1/business.html")).toContain("captcha");
  });

  it("普通页面不返回敏感标记", () => {
    const doc = mount(
      '<form><input id="name" type="text" placeholder="姓名" /><button>提交表单</button></form>',
    );
    expect(detectSensitive(doc, "http://127.0.0.1/business.html")).toEqual([]);
  });
});
