import { t, type Key } from "../i18n";
import type { AgentClient } from "../types";

export const CLIENT_LABEL: Record<AgentClient, Key> = { "claude-code": "Claude Code", codex: "Codex", "claude-desktop": "Claude 桌面版", other: "其他|助手" };

/** 改动记录里显示是谁改的。名字是用户自己起的 */
export const agentName = (a: { client: AgentClient; name: string | null } | null) => (!a ? "Agent" : a.client === "other" ? (a.name ?? t("其他助手")) : t(CLIENT_LABEL[a.client]));
