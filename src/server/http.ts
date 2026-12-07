import { randomUUID } from "node:crypto";
import { requestActivity } from "../services/activity.js";
import express from "express";
import { pino } from "pino";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { authInfoFor, createMcpFactory } from "./mcp.js";
import { dirname, resolve } from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import compression from "compression";
import type { Gateway } from "../services/gateway.js";
import type { Config } from "../config/index.js";
import { adminRouter, bearer } from "../api/admin.js";
import { GatewayError, safeError } from "../security/errors.js";
import { ZodError } from "zod";

const logger = pino({
  redact: ["password", "token", "authorization", "key"],
});

export function foundationApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "2mb" }));
  app.get("/health", (_req, res) => res.json({ status: "ok", mcp: true }));
  app.get("/ready", (_req, res) => res.json({ status: "ready" }));
  app.post("/mcp", (_req, res) =>
    res
      .status(401)
      .setHeader(
        "WWW-Authenticate",
        'Bearer realm="dbmux", error="invalid_token"',
      )
      .json({
        error: {
          code: "UNAUTHORIZED",
          message: "Bearer authentication required",
        },
      }),
  );
  return app;
}
// Serve the admin UI relative to this module so the workspace works no
// matter where the process is launched from (dev tsx, compiled dist, Docker).
const here = dirname(fileURLToPath(import.meta.url));
const uiDir = [
  resolve(here, "../ui"),
  resolve(here, "../../src/ui"),
  resolve(here, "../../../src/ui"),
].find(existsSync);
if (!uiDir) throw new Error("Admin UI assets not found next to the server");
const staticUiDir: string = uiDir;

// Build a safe, actionable message from validation issues without echoing
// raw driver errors, bodies or credentials.
function invalidInput(error: ZodError) {
  const details = (error.issues ?? []).slice(0, 10).map((issue) => ({
    path: (issue.path ?? []).map((part) => String(part)).join("."),
    message: issue.message,
  }));
  const summary = details
    .slice(0, 3)
    .map((detail) =>
      detail.path ? `${detail.path}: ${detail.message}` : detail.message,
    )
    .join("; ");
  return {
    code: "INVALID_INPUT",
    message: summary
      ? `Invalid input — ${summary}`
      : "Input validation failed.",
    issues: details,
  };
}
export function createApp(gateway: Gateway, config: Config) {
  const app = express();
  app.disable("x-powered-by");
  // Trust X-Forwarded-* only when an operator-configured proxy sets them;
  // otherwise every client behind a proxy would share one rate-limit bucket.
  app.set("trust proxy", config.TRUST_PROXY);
  // Never compress /mcp: an SSE-upgraded MCP response must flush each frame
  // immediately, not wait for the compression buffer to fill.
  app.use(
    compression({
      filter: (req, res) => req.path !== "/mcp" && compression.filter(req, res),
    }),
  );
  // Single dual-era MCP endpoint (protocol revisions 2026-07-28 and 2025-era
  // stateless). The handler performs no token verification itself; the
  // Express layer authenticates the bearer and passes a validated AuthInfo
  // through (`req.auth`), which the factory turns into a freshly resolved
  // identity per request. Legacy clients keep working through the SDK's
  // built-in stateless fallback.
  const mcpHandler = createMcpHandler(createMcpFactory(gateway), {
    onerror: (error) =>
      logger.warn({ err: error.message }, "MCP request failed"),
  });
  const mcpNodeHandler = toNodeHandler(mcpHandler, {
    onerror: (error) =>
      logger.warn({ err: error.message }, "MCP adapter error"),
  });
  app.use((req, res, next) => {
    if (!(
      req.path === "/mcp" ||
      req.path === "/api" ||
      req.path.startsWith("/api/")
    ))
      return next();
    let actorId = "anonymous",
      actorName = "Unauthenticated";
    try {
      if (req.path === "/mcp") {
        const token = gateway.auth.resolve(bearer(req));
        actorId = token.id;
        actorName = token.name;
      } else {
        gateway.auth.admin(bearer(req));
        actorId = "admin";
        actorName =
          gateway.manager.store.get<{ name: string }>("admin", "singleton")
            ?.name ?? "Administrator";
      }
    } catch (error) {
      if (!(error instanceof GatewayError)) return next(error);
    }
    // Do not trust forwarded headers or persist arbitrary paths, queries or bodies.
    const path = req.path
      .replace(/^(\/api\/(?:tokens|connections))\/[^/]+/, "$1/:id")
      .replace(
        /^\/api\/activity\/requests\/[^/]+$/,
        "/api/activity/requests/:requestId",
      )
      .replace(/^\/api\/audit\/\d+$/, "/api/audit/:id");
    const operation =
      /^(?:\/mcp|\/api\/(?:setup|login|logout|status|dashboard|connections(?:\/:id(?:\/test)?)?|tokens(?:\/:id(?:\/(?:rotate|remove))?)?|audit(?:\/(?:export|:id))?|activity(?:\/(?:export|requests\/:requestId))?|installation))$/.test(
        path,
      )
        ? req.method + " " + path
        : req.method + " unknown route";
    const context: {
      source: string;
      requestId: string;
      activityId?: number;
      errorCode?: string;
    } = {
      source: req.ip ?? req.socket.remoteAddress ?? "unknown",
      requestId: randomUUID(),
    };
    const id = gateway.manager.store.startActivity({
      kind: req.path === "/mcp" ? "mcp" : "api",
      actorId,
      actorName,
      operation,
      ...context,
    });
    context.activityId = id;
    const start = Date.now();
    let completed = false;
    res.once("finish", () => {
      completed = true;
      gateway.manager.store.finishActivity(
        id,
        res.statusCode >= 400 ? "error" : "success",
        Date.now() - start,
        res.statusCode,
        context.errorCode,
      );
    });
    res.once("close", () => {
      if (!completed)
        gateway.manager.store.finishActivity(
          id,
          "aborted",
          Date.now() - start,
          res.statusCode,
        );
    });
    requestActivity.run(context, next);
  });
  const expected = new URL(config.PUBLIC_URL);
  const attempts = new Map<string, { count: number; until: number }>();
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
    if (
      req.hostname !== expected.hostname &&
      req.hostname !== "127.0.0.1" &&
      req.hostname !== "localhost"
    )
      return res.status(403).json({
        error: { code: "HOST_DENIED", message: "Host is not configured." },
      });
    if (req.headers.origin && req.headers.origin !== expected.origin)
      return res.status(403).json({
        error: {
          code: "ORIGIN_DENIED",
          message: "Origin is not configured.",
        },
      });
    const isLogin = ["/api/login", "/api/setup"].includes(req.path);
    const key =
      (req.ip ?? req.socket.remoteAddress ?? "unknown") +
      (isLogin ? ":auth" : "");
    const now = Date.now();
    // Sweep expired buckets only when the map grows large; per-key window
    // reset below keeps limits correct without an O(n) scan per request.
    if (attempts.size > 4096)
      for (const [k, v] of attempts) if (v.until < now) attempts.delete(k);
    let entry = attempts.get(key);
    if (!entry || entry.until <= now) {
      entry = { count: 0, until: now + 60000 };
      attempts.set(key, entry);
    }
    if (++entry.count > (isLogin ? 10 : 300))
      return res.status(429).json({
        error: {
          code: "RATE_LIMIT",
          message: "Too many requests; retry after one minute.",
        },
      });
    attempts.set(key, entry);
    next();
  });
  // /mcp tool schemas allow scripts up to 1M characters; give that route a
  // matching body budget while admin API bodies stay tightly capped.
  const mcpJson = express.json({ limit: "2mb" });
  const apiJson = express.json({ limit: "512kb" });
  app.use((req, res, next) =>
    (req.path === "/mcp" ? mcpJson : apiJson)(req, res, next),
  );
  app.get("/health", (_req, res) => res.json({ status: "ok", mcp: true }));
  app.get("/ready", (_req, res) => {
    gateway.manager.store.db.prepare("SELECT 1").get();
    res.json({ status: "ready" });
  });
  app.use("/api", adminRouter(gateway, config));
  app.post("/mcp", async (req, res) => {
    const raw = bearer(req);
    const identity = gateway.auth.resolve(raw);
    (req as express.Request & { auth?: ReturnType<typeof authInfoFor> }).auth =
      authInfoFor(raw, identity);
    await mcpNodeHandler(req, res, req.body);
  });
  app.all("/mcp", (req, res) => {
    gateway.auth.resolve(bearer(req));
    res.setHeader("Allow", "POST");
    res.status(405).json({
      error: {
        code: "METHOD_NOT_ALLOWED",
        message: "Stateless Streamable HTTP accepts POST.",
      },
    });
  });
  app.use(
    express.static(staticUiDir, {
      setHeaders(res, filePath) {
        // Fingerprinted-enough asset types may be cached briefly; HTML stays
        // no-store so the workspace always boots the current build.
        if (/\.(?:js|css|svg|png|ico|woff2?)$/.test(filePath))
          res.setHeader(
            "Cache-Control",
            "public, max-age=300, must-revalidate",
          );
        else res.setHeader("Cache-Control", "no-store");
      },
    }),
  );
  app.use(
    (
      error: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      const safe =
        error instanceof ZodError ? invalidInput(error) : safeError(error);
      const status =
        error instanceof GatewayError
          ? error.status
          : error instanceof ZodError
            ? 400
            : 500;
      const activity = requestActivity.getStore();
      if (activity) activity.errorCode = safe.code;
      if (res.headersSent) return;
      if (status === 401 && _req.path === "/mcp")
        res.setHeader(
          "WWW-Authenticate",
          'Bearer realm="dbmux", error="invalid_token"',
        );
      res.status(status).json({ success: false, error: safe });
    },
  );
  return app;
}
