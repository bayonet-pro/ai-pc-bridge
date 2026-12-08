const PAYMENT_TEXT =
  /(支付|付款|结算|收银台|立即购买|去结算|确认订单|pay\s*now|checkout|place\s*order)/i;
const CAPTCHA_TEXT = /(captcha|验证码|人机验证|安全验证)/i;
const PAYMENT_URL = /(^|[/?&.-])(pay|payment|checkout|billing|settle|cashier)([/?&.-]|$)/i;

const INTERACTIVE = "button, a[href], input[type=submit], input[type=button], [role=button]";

function interactiveTexts(doc: Document): string {
  const parts: string[] = [];
  let count = 0;
  for (const element of doc.querySelectorAll(INTERACTIVE)) {
    const text = (element.getAttribute("aria-label") ?? element.textContent ?? "").trim();
    if (text !== "" && text.length <= 40) {
      parts.push(text);
    }
    count += 1;
    if (count >= 200) {
      break;
    }
  }
  return parts.join(" | ");
}

export function detectSensitive(doc: Document, url: string): string[] {
  const tags = new Set<string>();
  try {
    if (doc.querySelector('input[type="password"]') !== null) {
      tags.add("password");
    }
  } catch {
    // 被隔离的跨域文档可能不可查询，忽略
  }
  if (PAYMENT_URL.test(url) || PAYMENT_TEXT.test(interactiveTexts(doc))) {
    tags.add("payment");
  }
  let captchaElement = false;
  try {
    captchaElement =
      doc.querySelector(
        '[class*="captcha" i], [id*="captcha" i], [data-testid*="captcha" i], img[src*="captcha" i], input[name*="captcha" i], input[placeholder*="验证码"]',
      ) !== null;
  } catch {
    captchaElement = false;
  }
  if (captchaElement) {
    tags.add("captcha");
  } else {
    const text = (doc.body?.textContent ?? "").slice(0, 20000);
    if (CAPTCHA_TEXT.test(text)) {
      tags.add("captcha");
    }
  }
  return [...tags];
}
