/**
 * Markdown 链接只放行 http(s)、mailto 和站内相对地址，其他协议（javascript: 等）换成 #。
 * 浏览器解析网址时会删掉中间的制表符、换行和首尾的控制字符：java<Tab>script: 照样是 javascript:，所以先按同样的规则清理，
 * 再用 URL 解析出真正的协议来判断
 */
export function safeHref(href: string, base = "http://localhost/"): string {
  // 网址规范：去掉所有 Tab / LF / CR，去掉首尾的 C0 控制字符和空格
  const h = href.replace(/[\t\n\r]/g, "").replace(/^[\u0000- ]+|[\u0000- ]+$/g, "");
  if (h.startsWith("#")) return h;
  let protocol: string;
  try {
    protocol = new URL(h, base).protocol;
  } catch {
    return "#";
  }
  return protocol === "http:" || protocol === "https:" || protocol === "mailto:" ? h : "#";
}
