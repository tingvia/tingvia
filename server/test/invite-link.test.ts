import { expect, test } from "bun:test";
import { inviteParams, trustedAddresses } from "../web/src/inviteLink";

test("邀请参数：# 里的优先，老链接的 ? 也认", () => {
  expect(inviteParams("", "#url=https%3A%2F%2Fa.example&code=K7Q2").get("code")).toBe("K7Q2");
  expect(inviteParams("?code=OLD1", "").get("code")).toBe("OLD1");
  expect(inviteParams("?code=OLD1", "#code=NEW1").get("code")).toBe("NEW1");
});

test("App 加入链接只带服务器自己报过的地址；被改成别处的地址丢掉，用页面自己的地址", () => {
  const here = "https://audio.example.com";
  const known = ["https://audio.example.com", "http://192.168.1.5:8080"];
  expect(trustedAddresses(["https://audio.example.com/", "http://192.168.1.5:8080"], known, here)).toEqual(["https://audio.example.com/", "http://192.168.1.5:8080"]);
  expect(trustedAddresses(["https://evil.example", "http://192.168.1.5:8080"], known, here)).toEqual(["http://192.168.1.5:8080"]);
  expect(trustedAddresses(["https://evil.example"], known, here)).toEqual([here]);
  expect(trustedAddresses([], [], here)).toEqual([here]);
});
