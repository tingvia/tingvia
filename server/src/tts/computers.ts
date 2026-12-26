import { and, desc, eq, isNull } from "drizzle-orm";
import type { DB } from "../db";
import { agentTokens, ttsComputers } from "../db/schema";
import { agentByHeader, type AgentRow } from "../agents/tokens";
import { newId, randomToken, sha256 } from "../lib/crypto";
import type { StoredVoice, TtsSource, Voice } from "./providers";

// 帮忙转有声书的机器：它们主动连上来领句子，服务器不去连它们。
//   computer：后台「添加一台电脑」建的，自己的 tvc_ 令牌
//   agent：有 convert 权限的 Agent，用它的 tvk_ 令牌；第一次领书时建一行，id 就是 Agent 的 id

export type ComputerRow = typeof ttsComputers.$inferSelect;
export const COMPUTER_TOKEN_PREFIX = "tvc_";
/** 排队时没指定哪台：先来领的空闲电脑拿走，之后固定下来 */
export const ANY_ID = "any";

const LAST_SEEN_THROTTLE_MS = 30_000;
const CLIENT_NAMES: Record<AgentRow["client"], string> = { "claude-code": "Claude Code", codex: "Codex", "claude-desktop": "Claude", other: "Agent" };
export const agentLabel = (a: Pick<AgentRow, "client" | "name">) => a.name ?? CLIENT_NAMES[a.client];

export function addComputer(db: DB, name: string, now = Date.now()): { computer: ComputerRow; token: string } {
  const token = COMPUTER_TOKEN_PREFIX + randomToken();
  const id = newId();
  db.insert(ttsComputers).values({ id, kind: "computer", name, tokenHash: sha256(token), createdAt: now }).run();
  return { computer: computer(db, id)!, token };
}

export const computer = (db: DB, id: string): ComputerRow | undefined => db.select().from(ttsComputers).where(eq(ttsComputers.id, id)).get();

/** 后台添加的、没断开的电脑（不含 Agent） */
export const listComputers = (db: DB): ComputerRow[] =>
  db.select().from(ttsComputers).where(and(eq(ttsComputers.kind, "computer"), isNull(ttsComputers.revokedAt))).orderBy(desc(ttsComputers.createdAt)).all();

/** Agent 对应的那一行；没有就建 */
export function agentComputer(db: DB, agent: AgentRow, now = Date.now()): ComputerRow {
  db.insert(ttsComputers).values({ id: agent.id, kind: "agent", name: agentLabel(agent), createdAt: now }).onConflictDoNothing().run();
  return computer(db, agent.id)!;
}

/** 这台机器还能不能用：Agent 看它的令牌断开没有 */
export function isConnectedComputer(db: DB, c: ComputerRow): boolean {
  if (c.revokedAt != null) return false;
  if (c.kind === "computer") return true;
  return db.select({ id: agentTokens.id }).from(agentTokens).where(and(eq(agentTokens.id, c.id), isNull(agentTokens.revokedAt))).get() != null;
}

/** 当成一个合成来源 */
export const computerSource = (c: ComputerRow): TtsSource => ({ id: c.id, name: c.name, kind: c.kind, baseUrl: "", apiKey: null, model: c.model, voice: null, createdAt: c.createdAt });

/** 「任意一台电脑」：谁先来领，来源、声音就按谁的写 */
export const anySource = (): TtsSource => ({ id: ANY_ID, name: "", kind: "computer", baseUrl: "", apiKey: null, model: null, voice: null, createdAt: 0 });

/** `Authorization: Bearer` 对应的机器；令牌不对、断开了是 401，Agent 没有转书权限是 403 */
export function computerByHeader(db: DB, header: string | undefined, now = Date.now()): ComputerRow | 401 | 403 {
  const token = /^Bearer\s+(\S+)\s*$/i.exec(header ?? "")?.[1];
  if (token?.startsWith(COMPUTER_TOKEN_PREFIX)) {
    return db.select().from(ttsComputers).where(and(eq(ttsComputers.tokenHash, sha256(token)), isNull(ttsComputers.revokedAt))).get() ?? 401;
  }
  const agent = agentByHeader(db, header, now);
  if (!agent) return 401;
  return agent.permissions.includes("convert") ? agentComputer(db, agent, now) : 403;
}

export function seenComputer(db: DB, c: ComputerRow, now = Date.now()) {
  if (c.lastSeenAt && now - c.lastSeenAt < LAST_SEEN_THROTTLE_MS) return;
  db.update(ttsComputers).set({ lastSeenAt: now }).where(eq(ttsComputers.id, c.id)).run();
}

export const updateComputer = (db: DB, id: string, set: Partial<Pick<ComputerRow, "name" | "model" | "voices" | "program" | "version" | "revokedAt">>) =>
  db.update(ttsComputers).set(set).where(eq(ttsComputers.id, id)).run();

/** 声音列表，名字按语言取 */
export const voicesOf = (c: ComputerRow, lang = "en"): Voice[] =>
  c.voices.map(({ names, ...v }: StoredVoice) => ({ ...v, name: (lang.startsWith("zh") ? names?.zh : names?.en) ?? v.name }));

/** 会念这种语言的声音；没写语言的当成都会 */
export const voiceFor = (voices: Voice[], language: string | null): Voice | undefined => voices.find((v) => !v.language || !language || v.language.toLowerCase().startsWith(language));
