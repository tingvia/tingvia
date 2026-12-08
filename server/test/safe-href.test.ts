import { expect, test } from "bun:test";
import { safeHref } from "../web/src/reader/safeHref";

test("Markdown 链接：只放行 http(s)、mailto、站内地址；夹了制表符、换行、控制字符的 javascript: 也挡住", () => {
  expect(safeHref("https://example.com/a")).toBe("https://example.com/a");
  expect(safeHref("mailto:a@example.com")).toBe("mailto:a@example.com");
  expect(safeHref("#chapter-2")).toBe("#chapter-2");
  expect(safeHref("notes/2.md")).toBe("notes/2.md");
  expect(safeHref("javascript:alert(1)")).toBe("#");
  expect(safeHref("java\tscript:alert(1)")).toBe("#");
  expect(safeHref("java\nscript:alert(1)")).toBe("#");
  expect(safeHref("\u0001javascript:alert(1)")).toBe("#");
  expect(safeHref(" JavaScript:alert(1)")).toBe("#");
  expect(safeHref("data:text/html,<script>")).toBe("#");
});
