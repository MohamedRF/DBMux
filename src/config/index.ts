import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const config = z
    .object({
      PORT: z.coerce.number().int().min(1).max(65535).default(3000),
      DATA_DIR: z.string().default("./data"),
      PUBLIC_URL: z.url().default("http://localhost:3000"),
      SETUP_TOKEN: z.string().min(24),
      QUERY_TIMEOUT_SECONDS: z.coerce
        .number()
        .int()
        .min(1)
        .max(300)
        .default(30),
      DDL_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(600).default(60),
      TRANSACTION_TIMEOUT_SECONDS: z.coerce
        .number()
        .int()
        .min(1)
        .max(3600)
        .default(300),
      DB_SESSION_IDLE_TTL_SECONDS: z.coerce
        .number()
        .int()
        .min(1)
        .max(86400)
        .default(1800),
      // "0"/"false" forces this process read-only, even over saved policy.
      DB_MCP_READ_ONLY: z
        .string()
        .trim()
        .transform((v) => ["0", "false"].includes(v.toLowerCase()))
        .default(false),
      // Only trust X-Forwarded-* when a reverse proxy you control sets them.
      TRUST_PROXY: z
        .string()
        .trim()
        .transform((v) => ["1", "true"].includes(v.toLowerCase()))
        .default(false),
      // 0 disables automatic purging of aged log rows (manual retention).
      ACTIVITY_LOG_RETENTION_DAYS: z.coerce
        .number()
        .int()
        .min(0)
        .max(3650)
        .default(0),
      AUDIT_LOG_RETENTION_DAYS: z.coerce
        .number()
        .int()
        .min(0)
        .max(3650)
        .default(0),
    })
    .parse(env);
  const key = (
    env.MCP_MASTER_KEY ??
    readFileSync(
      resolve(env.MCP_MASTER_KEY_FILE ?? "./secrets/mcp_master_key.txt"),
      "utf8",
    )
  ).trim();
  if (!/^[a-f\d]{64}$/i.test(key))
    throw new Error(
      "Master key must contain exactly 64 hexadecimal characters",
    );
  return { ...config, key: Buffer.from(key, "hex") };
}
export type Config = ReturnType<typeof loadConfig>;
