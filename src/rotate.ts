import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Vault } from "./security/encryption.js";
import { Store } from "./storage/sqlite.js";

function parseKey(value: string, label: string): Buffer {
  const key = value.trim();
  if (!/^[a-f\d]{64}$/i.test(key))
    throw new Error(`${label} must contain exactly 64 hexadecimal characters`);
  return Buffer.from(key, "hex");
}
function oldKey(env: NodeJS.ProcessEnv): Buffer {
  return parseKey(
    env.MCP_MASTER_KEY ??
      readFileSync(
        resolve(env.MCP_MASTER_KEY_FILE ?? "./secrets/mcp_master_key.txt"),
        "utf8",
      ),
    "Current master key",
  );
}
function newKey(env: NodeJS.ProcessEnv): Buffer {
  const value =
    env.MCP_MASTER_KEY_NEW ??
    (env.MCP_MASTER_KEY_NEW_FILE
      ? readFileSync(resolve(env.MCP_MASTER_KEY_NEW_FILE), "utf8")
      : undefined);
  if (!value)
    throw new Error(
      "Set MCP_MASTER_KEY_NEW_FILE (or MCP_MASTER_KEY_NEW) to the replacement 64-hex-character key",
    );
  return parseKey(value, "Replacement master key");
}
// Offline master-key rotation: stop the gateway, point MCP_MASTER_KEY_FILE
// at the current key and MCP_MASTER_KEY_NEW_FILE at the replacement, then
// run `dbmcp rotate-key`. Every sealed record is re-encrypted and audit
// integrity hashes are recomputed under the new key. Keys are never printed.
export async function runRotateKey(
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  let store: Store | undefined;
  try {
    const current = oldKey(env);
    const replacement = newKey(env);
    if (current.equals(replacement)) {
      console.error("dbmcp rotate-key: replacement key equals the current key");
      return 2;
    }
    const dataDir = resolve(env.DATA_DIR ?? "./data");
    store = new Store(dataDir, new Vault(current, [replacement]));
    const result = store.rotateVault(new Vault(replacement));
    console.log(
      `dbmcp rotate-key: re-sealed ${result.records} record(s) and ${result.audits} audit row(s) under the replacement key. Update MCP_MASTER_KEY_FILE and restart the gateway.`,
    );
    return 0;
  } catch {
    console.error(
      "dbmcp rotate-key: rotation failed. Ensure the gateway is stopped, the current key matches the data directory, and retry.",
    );
    return 1;
  } finally {
    store?.close();
  }
}
