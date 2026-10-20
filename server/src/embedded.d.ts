export const ADMIN_FILES: Record<string, string>;
export const MIGRATIONS: {
  journal: { entries: { tag: string }[] } & Record<string, unknown>;
  sql: Record<string, string>;
};
