import { test } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/storage/sqlite.js";
import { Vault } from "../src/security/encryption.js";
import { Auth } from "../src/security/auth.js";
import { ConnectionManager } from "../src/database/manager.js";
import { Gateway } from "../src/services/gateway.js";
import { permissions } from "../src/security/permissions.js";
import { boundResultRows } from "../src/database/adapter.js";
import type { SessionHandle } from "../src/database/adapter.js";
import { VERSION } from "../src/version.js";

function tempStore() {
  const directory = mkdtempSync(join(tmpdir(), "dbmux-improvements-"));
  const vault = new Vault(randomBytes(32));
  const store = new Store(directory, vault);
  return { directory, store, vault };
}

test("package version matches the runtime VERSION constant", () => {
  const pkg = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { version: string };
  assert.equal(pkg.version, VERSION);
});

test("vault opens pre-versioning ciphertext and previous keys", () => {
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([
    cipher.update(JSON.stringify({ legacy: true })),
    cipher.final(),
  ]);
  const legacy = Buffer.concat([iv, cipher.getAuthTag(), body]).toString(
    "base64",
  );
  assert.deepEqual(new Vault(key).open(legacy), { legacy: true });
  const sealed = new Vault(key).seal({ modern: true });
  assert.ok(sealed.startsWith("v1:"));
  assert.deepEqual(new Vault(randomBytes(32), [key]).open(sealed), {
    modern: true,
  });
  assert.throws(() => new Vault(randomBytes(32)).open(sealed));
});

test("audit integrity hashes verify and detect tampering", () => {
  const { directory, store } = tempStore();
  try {
    const id = store.audit("owner-1", "app", "db_query", { sql: "SELECT 1" });
    store.finishAudit(id, "success", { sql: "SELECT 1", rows: 1 });
    const before = store.verifyAuditIntegrity();
    assert.equal(before.checked, 1);
    assert.equal(before.ok, true);
    store.db
      .prepare("UPDATE audit_log SET payload='tampered' WHERE id=?")
      .run(id);
    const after = store.verifyAuditIntegrity();
    assert.equal(after.ok, false);
    assert.deepEqual(after.failures, [id]);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("vault rotation re-seals records and audit rows", () => {
  const { directory, store, vault: oldVault } = tempStore();
  try {
    store.put("connection", "app", {
      sealed: oldVault.seal({ password: "synthetic" }),
    });
    const auditId = store.audit("owner-1", "app", "db_query", {
      sql: "SELECT 1",
    });
    store.finishAudit(auditId, "success", { sql: "SELECT 1" });
    const newVault = new Vault(randomBytes(32));
    const result = store.rotateVault(newVault);
    assert.equal(result.records, 1);
    assert.equal(result.audits, 1);
    const resealed = store.get<{ sealed: string }>("connection", "app")!.sealed;
    assert.deepEqual(newVault.open(resealed), { password: "synthetic" });
    assert.throws(() => oldVault.open(resealed));
    assert.equal(store.verifyAuditIntegrity().ok, true);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("retention purge removes aged rows and expired records only", () => {
  const { directory, store } = tempStore();
  try {
    const activityId = store.startActivity({
      kind: "mcp",
      actorId: "a",
      actorName: "A",
      operation: "POST /mcp",
      source: "127.0.0.1",
      requestId: "req-1",
    });
    const auditId = store.audit("o", "app", "db_query", { sql: "SELECT 1" });
    store.finishAudit(auditId, "success", { sql: "SELECT 1" });
    store.put("confirmation", "expired", {
      expiresAt: Date.now() - 1000,
      sealed: "x",
    });
    store.put("confirmation", "fresh", {
      expiresAt: Date.now() + 60000,
      sealed: "x",
    });
    store.put("session", "expired", { expiresAt: Date.now() - 1000 });
    const old = "2000-01-01T00:00:00.000Z";
    store.db
      .prepare("UPDATE activity_log SET timestamp=? WHERE id=?")
      .run(old, activityId);
    store.db
      .prepare("UPDATE audit_log SET timestamp=? WHERE id=?")
      .run(old, auditId);
    const report = store.purgeExpired({ activityDays: 30, auditDays: 30 });
    assert.equal(report.activity, 1);
    assert.equal(report.audit, 1);
    assert.equal(report.expiredRecords, 2);
    assert.equal(store.get("confirmation", "expired"), undefined);
    assert.ok(store.get("confirmation", "fresh"));
    assert.equal(store.activity({ limit: 10, offset: 0 }).total, 0);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("result row bounding caps serialized size but keeps a row", () => {
  const rows = Array.from({ length: 100 }, () => ({
    data: "x".repeat(20000),
  }));
  const bounded = boundResultRows(rows);
  assert.equal(bounded.truncated, true);
  assert.ok(bounded.rows.length < 100);
  assert.ok(bounded.rows.length >= 1);
  const single = boundResultRows([{ data: "x".repeat(2000000) }]);
  assert.equal(single.rows.length, 1);
});

async function setup() {
  const directory = mkdtempSync(join(tmpdir(), "dbmux-improvements-"));
  const store = new Store(directory, new Vault(randomBytes(32)));
  const auth = new Auth(store);
  auth.setup("admin", "synthetic-administrator-password");
  const manager = new ConnectionManager(store, {
    QUERY_TIMEOUT_SECONDS: 30,
    DDL_TIMEOUT_SECONDS: 60,
  });
  await manager.save({
    id: "app",
    name: "App",
    engine: "postgres",
    host: "localhost",
    port: 5432,
    database: "dev",
    username: "dev",
    password: "synthetic-password",
    enabled: true,
    permissions: permissions("full-development"),
    policy: { allowedSchemas: ["public"] },
  });
  const gateway = new Gateway(manager, auth, 300, () => undefined, 1800);
  const alice = auth.resolve(
    auth.create("Alice", ["app"], permissions("full-development"), 1).token,
  );
  return { directory, store, manager, gateway, alice };
}

test("connection config cache cannot be mutated through returned copies", async () => {
  const { directory, store, manager, gateway } = await setup();
  try {
    const first = manager.configFor("app");
    first.password = "mutated-by-caller";
    assert.equal(manager.configFor("app").password, "synthetic-password");
  } finally {
    await gateway.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("closing connection runtime releases pinned sessions", async () => {
  const { directory, store, manager, gateway, alice } = await setup();
  try {
    const adapter = manager.adapter("app");
    let closed = false;
    const handle: SessionHandle = {
      query: async () => {
        throw new Error("unused");
      },
      execute: async () => {
        throw new Error("unused");
      },
      close: async () => {
        closed = true;
      },
    };
    adapter.beginSession = (async () => handle) as typeof adapter.beginSession;
    const opened = await gateway.openSession(alice, "app", "db_open_session");
    await gateway.closeConnectionRuntime("app");
    assert.equal(closed, true);
    assert.throws(() => gateway.sessions.get(opened.sessionId, alice.id));
  } finally {
    await gateway.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("previewWithExplain attaches plans only for explainable statements", async () => {
  const { directory, store, manager, gateway, alice } = await setup();
  try {
    const adapter = manager.adapter("app");
    adapter.explain = (async () => ({
      columns: [{ name: "plan" }],
      rows: [{ plan: "Seq Scan" }],
      rowCount: 1,
      executionMs: 1,
      truncated: false,
    })) as typeof adapter.explain;
    const read = await gateway.previewWithExplain(
      alice,
      "app",
      "db_preview_change",
      "SELECT 1",
      [],
    );
    assert.ok("explain" in read);
    const write = await gateway.previewWithExplain(
      alice,
      "app",
      "db_preview_change",
      "INSERT INTO public.t VALUES (1)",
      [],
    );
    assert.equal(write.category, "INSERT");
    assert.ok(!("explain" in write));
  } finally {
    await gateway.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
