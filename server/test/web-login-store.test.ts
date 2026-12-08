import { describe, expect, test } from "bun:test";
import { MAX_PENDING_PER_OWNER, WebLoginStore } from "../src/lib/web-login";

describe("WebLoginStore", () => {
  test("同一来源最多同时有几个等待中的请求，再建返回 null，不淘汰已有的", () => {
    const store = new WebLoginStore();
    const ids = Array.from({ length: MAX_PENDING_PER_OWNER }, () => store.create("", false, "1.2.3.4")!.request.id);
    expect(store.create("", false, "1.2.3.4")).toBeNull();
    for (const id of ids) expect(store.get(id)).toBeDefined();
    // 别的来源不受影响
    expect(store.create("", false, "5.6.7.8")).not.toBeNull();
  });

  test("看不出真实来源（owner 为 null）时不按来源限", () => {
    const store = new WebLoginStore();
    for (let i = 0; i < MAX_PENDING_PER_OWNER + 3; i++) expect(store.create("", false, null)).not.toBeNull();
  });

  test("总数满了返回 null", () => {
    const store = new WebLoginStore();
    for (let i = 0; i < 1000; i++) store.create("", false, `owner-${i}`);
    expect(store.create("", false, "someone-else")).toBeNull();
  });
});
