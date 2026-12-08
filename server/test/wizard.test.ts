import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLACEHOLDER_PASSWORDS } from "../src/context";

// NAS 安装 / 设置 / 升级向导和套件脚本拒绝的占位密码要和服务端弃用的是同一份名单（去掉首尾空白、不分大小写），
// 不然向导能填过去、服务端却悄悄改用随机密码或不重设

const DEPLOY = join(import.meta.dir, "..", "..", "deploy");
const placeholders = [...PLACEHOLDER_PASSWORDS];
/** 每个占位密码再加几种写法：全大写、首字母大写、前后带空格 */
const variants = placeholders.flatMap((p) => [p, p.toUpperCase(), p[0]!.toUpperCase() + p.slice(1), `  ${p} `]);
const good = ["correct horse 1", "my-password-1", "passwords", "changemenow", "it's a $secret`x`"];

/** DSM 向导的 regex.expr 是 "/…/" 形式的字符串 */
const dsmRegex = (expr: string) => new RegExp(expr.replace(/^\/(.*)\/$/, "$1"));

function passwordRegexes(): Array<[string, RegExp]> {
  const out: Array<[string, RegExp]> = [];
  for (const name of ["install", "config"]) {
    const steps = JSON.parse(readFileSync(join(DEPLOY, "fnos", "wizard", name), "utf8"));
    for (const item of steps.flatMap((s: { items: unknown[] }) => s.items) as Array<{ type: string; rules?: Array<{ pattern?: string }> }>) {
      if (item.type !== "password") continue;
      const rule = item.rules?.find((r) => r.pattern);
      expect(rule).toBeDefined();
      out.push([`fnos/wizard/${name}`, new RegExp(rule!.pattern!)]);
    }
  }
  for (const name of ["install_uifile", "install_uifile_chs", "install_uifile_cht"]) {
    const steps = JSON.parse(readFileSync(join(DEPLOY, "synology", "WIZARD_UIFILES", name), "utf8"));
    for (const item of steps.flatMap((s: { items: unknown[] }) => s.items) as Array<{ type: string; subitems: Array<{ validator?: { regex?: { expr: string } } }> }>) {
      if (item.type !== "password") continue;
      const expr = item.subitems[0]?.validator?.regex?.expr;
      expect(expr).toBeDefined();
      out.push([`synology/${name}`, dsmRegex(expr!)]);
    }
  }
  // 升级向导是脚本生成的 JSON
  const dir = mkdtempSync(join(tmpdir(), "tingvia-wizard-"));
  try {
    const file = join(dir, "upgrade.json");
    const r = Bun.spawnSync(["sh", join(DEPLOY, "synology", "WIZARD_UIFILES", "upgrade_uifile.sh")], { env: { ...process.env, SYNOPKG_TEMP_LOGFILE: file } });
    expect(r.exitCode).toBe(0);
    const steps = JSON.parse(readFileSync(file, "utf8"));
    const pw = steps[0].items.find((i: { type: string }) => i.type === "password");
    out.push(["synology/upgrade_uifile.sh", dsmRegex(pw.subitems[0].validator.regex.expr)]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return out;
}

describe("NAS 向导拒绝占位密码", () => {
  const regexes = passwordRegexes();

  test("每个密码输入框都有校验", () => {
    // 飞牛安装 + 设置、群晖三种语言的安装向导 + 升级向导
    expect(regexes.length).toBe(6);
  });

  for (const [name, re] of regexes) {
    test(name, () => {
      for (const p of variants) expect({ p, ok: re.test(p) }).toEqual({ p, ok: false });
      for (const p of good) expect({ p, ok: re.test(p) }).toEqual({ p, ok: true });
    });
  }
});

describe("NAS 套件脚本拒绝占位密码", () => {
  const scripts: Array<[string, string, string, Record<string, string>]> = [
    ["fnos/cmd/install_init", "bash", "wizard_admin_password", { wizard_port: "8080" }],
    ["fnos/cmd/config_init", "bash", "wizard_reset_password", {}],
    ["synology/scripts/preinst", "sh", "wizard_admin_password", { wizard_port: "8080" }],
    ["synology/scripts/preupgrade", "sh", "wizard_reset_password", {}],
  ];
  const run = (script: string, shell: string, env: Record<string, string>) =>
    Bun.spawnSync([shell, join(DEPLOY, script)], { env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...env } }).exitCode;

  for (const [script, shell, key, extra] of scripts) {
    test(script, () => {
      for (const p of variants.filter((v) => v.trim().length >= 8)) expect({ p, code: run(script, shell, { ...extra, [key]: p }) }).toEqual({ p, code: 1 });
      expect(run(script, shell, { ...extra, [key]: "short" })).toBe(1);
      for (const p of good) expect({ p, code: run(script, shell, { ...extra, [key]: p }) }).toEqual({ p, code: 0 });
    });
  }
});
