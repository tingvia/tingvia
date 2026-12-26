import { and, desc, eq, isNull } from "drizzle-orm";
import type { DB } from "../db";
import { newId, randomToken, sha256 } from "../lib/crypto";
import { AGENT_PERMISSIONS, agentTokens, type AgentClient, type AgentPermission } from "./schema";

export type AgentRow = typeof agentTokens.$inferSelect;

/** 前缀让人（和密钥扫描工具）一眼看出是什么；和设备令牌、后台会话各在各的表里，互相不通用 */
export const TOKEN_PREFIX = "tvk_";
const LAST_USED_THROTTLE_MS = 60_000;

export function createAgent(db: DB, input: { client: AgentClient; name: string | null; permissions: AgentPermission[] }, now = Date.now()): { agent: AgentRow; token: string } {
  const token = TOKEN_PREFIX + randomToken();
  const id = newId();
  const permissions = AGENT_PERMISSIONS.filter((p) => input.permissions.includes(p));
  db.insert(agentTokens).values({ id, client: input.client, name: input.name, tokenHash: sha256(token), permissions, createdAt: now }).run();
  return { agent: db.select().from(agentTokens).where(eq(agentTokens.id, id)).get()!, token };
}

/** `Authorization: Bearer tvk_…` 对应的、没断开的 Agent；顺带记下最后使用时间 */
export function agentByHeader(db: DB, header: string | undefined, now = Date.now()): AgentRow | null {
  const token = /^Bearer\s+(\S+)\s*$/i.exec(header ?? "")?.[1];
  if (!token?.startsWith(TOKEN_PREFIX)) return null;
  const agent = db.select().from(agentTokens).where(and(eq(agentTokens.tokenHash, sha256(token)), isNull(agentTokens.revokedAt))).get();
  if (!agent) return null;
  if (!agent.lastUsedAt || now - agent.lastUsedAt > LAST_USED_THROTTLE_MS) {
    db.update(agentTokens).set({ lastUsedAt: now }).where(eq(agentTokens.id, agent.id)).run();
  }
  return agent;
}

/** 没断开的 Agent（一次性上传地址不带令牌，用时再查一次它还在不在） */
export const liveAgent = (db: DB, id: string): AgentRow | undefined => db.select().from(agentTokens).where(and(eq(agentTokens.id, id), isNull(agentTokens.revokedAt))).get();

export const listAgents = (db: DB): AgentRow[] => db.select().from(agentTokens).where(isNull(agentTokens.revokedAt)).orderBy(desc(agentTokens.createdAt)).all();

export function revokeAgent(db: DB, id: string, now = Date.now()): boolean {
  if (!liveAgent(db, id)) return false;
  db.update(agentTokens).set({ revokedAt: now }).where(eq(agentTokens.id, id)).run();
  return true;
}
