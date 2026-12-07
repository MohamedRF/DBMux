import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (relative: string) =>
  readFileSync(new URL(relative, import.meta.url), "utf8");

const { buildCommands, filterCommands, moveSelection } = await import(
  new URL("../src/ui/palette.js", import.meta.url).href
);
const { clampStep, nextStep, previousStep, validateStepFields } = await import(
  new URL("../src/ui/wizard.js", import.meta.url).href
);
const { computeAttentionItems } = await import(
  new URL("../src/ui/dashboard.js", import.meta.url).href
);

test("palette builds page commands first, then connection and token jumps", () => {
  const commands = buildCommands({
    connections: [
      {
        id: "project-dev",
        name: "Project Dev",
        engine: "postgres",
        enabled: true,
      },
    ],
    tokens: [
      {
        id: "tok-1",
        name: "Ada",
        connections: ["project-dev"],
        revoked: false,
      },
    ],
  });
  assert.deepEqual(
    commands.slice(0, 3).map((command: { page?: string }) => command.page),
    ["dashboard", "connections", "tokens"],
  );
  const connection = commands.find(
    (command: { kind: string }) => command.kind === "connection",
  );
  assert.equal(connection?.connectionId, "project-dev");
  assert.match(connection?.hint ?? "", /MCP enabled/);
  const token = commands.find(
    (command: { kind: string }) => command.kind === "token",
  );
  assert.equal(token?.tokenId, "tok-1");
  assert.match(token?.hint ?? "", /project-dev/);
});

test("palette ranking prefers label matches and honors the limit", () => {
  const commands = buildCommands({
    connections: [
      { id: "alpha", name: "Alpha DB", engine: "oracle", enabled: false },
      { id: "beta", name: "Beta DB", engine: "postgres", enabled: true },
    ],
    tokens: [],
  });
  const alpha = filterCommands(commands, "alpha");
  assert.equal(alpha[0]?.connectionId, "alpha");
  // Hint-only matches (engine name) still rank, below label matches.
  const oracle = filterCommands(commands, "oracle");
  assert.equal(oracle[0]?.connectionId, "alpha");
  assert.deepEqual(filterCommands(commands, "zzz-no-match"), []);
  assert.equal(filterCommands(commands, "", 3).length, 3);
  assert.equal(filterCommands(commands, "  DASH  ")[0]?.page, "dashboard");
});

test("palette selection wraps and tolerates empty lists", () => {
  assert.equal(moveSelection(0, -1, 3), 2);
  assert.equal(moveSelection(2, 1, 3), 0);
  assert.equal(moveSelection(0, 1, 0), -1);
  assert.equal(moveSelection(undefined, 1, 3), 1);
});

test("wizard step arithmetic clamps at both ends", () => {
  assert.equal(clampStep(-1), 0);
  assert.equal(clampStep(99), 2);
  assert.equal(clampStep(1.5), 0);
  assert.equal(nextStep(0), 1);
  assert.equal(nextStep(2), 2);
  assert.equal(previousStep(2), 1);
  assert.equal(previousStep(0), 0);
});

test("wizard validation ignores engine-hidden fields and names the first invalid", () => {
  assert.deepEqual(
    validateStepFields([
      { name: "host", valid: true, skipped: false },
      { name: "sslCa", valid: false, skipped: true },
    ]),
    { valid: true, firstInvalid: null },
  );
  assert.deepEqual(
    validateStepFields([
      { name: "port", valid: false, skipped: false },
      { name: "host", valid: false, skipped: false },
    ]),
    { valid: false, firstInvalid: "port" },
  );
  assert.deepEqual(validateStepFields([]), {
    valid: true,
    firstInvalid: null,
  });
});

test("dashboard attention orders failures, expiries, untested, then usage signals", () => {
  const items = computeAttentionItems({
    connections: [
      {
        id: "ok",
        name: "OK DB",
        engine: "postgres",
        enabled: true,
        health: { connected: true, checkedAt: 1 },
      },
      {
        id: "bad",
        name: "Bad DB",
        engine: "oracle",
        enabled: true,
        health: { connected: false, checkedAt: 1, errorCode: "ORA-12541" },
      },
      {
        id: "new",
        name: "New DB",
        engine: "postgres",
        enabled: false,
        health: null,
      },
    ],
    expiringTokens: [{ id: "tok-1", name: "Ada", expiresAt: 2 }],
    metrics: { failedTools: 2, failedRequests: 1, slowTools: 3 },
    slowThresholdMs: 1000,
  });
  assert.deepEqual(
    items.map((item: { kind: string }) => item.kind),
    [
      "connection-failed",
      "token-expiring",
      "connection-untested",
      "tool-failures",
      "request-failures",
      "slow-tools",
    ],
  );
  assert.equal(items[0]?.action, "test");
  assert.equal(items[0]?.connectionId, "bad");
  assert.match(items[0]?.detail ?? "", /ORA-12541/);
  assert.equal(items[1]?.action, "edit-token");
  assert.equal(items[1]?.tokenId, "tok-1");
});

test("dashboard attention is empty for a healthy gateway", () => {
  assert.deepEqual(
    computeAttentionItems({
      connections: [
        {
          id: "ok",
          name: "OK DB",
          engine: "postgres",
          enabled: true,
          health: { connected: true, checkedAt: 1 },
        },
      ],
      expiringTokens: [],
      metrics: { failedTools: 0, failedRequests: 0, slowTools: 0 },
      slowThresholdMs: 1000,
    }),
    [],
  );
  assert.deepEqual(computeAttentionItems(null), []);
});

// Every element id app.js (or its modules) looks up must still exist after
// the redesign; losing one silently breaks a flow at runtime.
const REQUIRED_IDS = [
  "message",
  "authentication",
  "login",
  "bootstrap",
  "loginButton",
  "logout",
  "sessionState",
  "sessionName",
  "workspace",
  "workspaceOverview",
  "connectionCount",
  "enabledCount",
  "tokenCount",
  "dashboard",
  "refreshDashboard",
  "dashboardSummary",
  "dashboardContent",
  "connections",
  "connectionSearch",
  "connectionList",
  "connectionHeading",
  "connectionForm",
  "resetConnection",
  "connectionPermissions",
  "tokens",
  "tokenSearch",
  "tokenStatus",
  "removeInactiveTokens",
  "tokenList",
  "tokenHeading",
  "tokenForm",
  "tokenConnectionSearch",
  "tokenConnectionSummary",
  "tokenConnectionPicker",
  "tokenPermissions",
  "tokenAccessPreview",
  "saveToken",
  "resetToken",
  "tokenEditNote",
  "tokenReveal",
  "newToken",
  "copyToken",
  "dismissToken",
  "audit",
  "auditForm",
  "auditConnection",
  "auditPrevious",
  "auditPager",
  "auditNext",
  "auditSearch",
  "downloadAllHistory",
  "downloadHistory",
  "auditList",
  "activity",
  "activityForm",
  "activitySummary",
  "refreshActivity",
  "downloadActivity",
  "activityList",
  "activityPrevious",
  "activityNext",
  "requestTimeline",
  "clearActivityFilters",
  "activityFilterCount",
  "installation",
  "endpoint",
  "shellTabs",
  "shellLabel",
  "tokenCommand",
  "environmentName",
  "clientTabs",
  "clientInstructions",
  "clientConfig",
  "clientNote",
  "clientDocs",
  "copyConfig",
  "verifyPrompt",
  "copyHandoff",
  "connectionOptions",
  "confirmDialog",
  "confirmTitle",
  "confirmBody",
  "confirmCancel",
  "confirmAccept",
  "openPalette",
  "palette",
  "paletteInput",
  "paletteList",
  "wizardBack",
  "wizardNext",
  "connectionSubmitRow",
];

test("redesigned index preserves every id the application code looks up", () => {
  const html = read("../src/ui/index.html");
  for (const id of REQUIRED_IDS) assert.match(html, new RegExp(` id="${id}"`));
});

test("redesigned forms keep every field name the submit handlers read", () => {
  const html = read("../src/ui/index.html");
  for (const name of [
    "id",
    "name",
    "engine",
    "host",
    "port",
    "database",
    "username",
    "password",
    "connectString",
    "sid",
    "ssl",
    "sslCa",
    "poolMin",
    "poolMax",
    "schemas",
    "access",
    "enabled",
    "protectedSchemas",
    "requireWhereForUpdate",
    "requireWhereForDelete",
    "disabledTools",
    "blockedTables",
    "blockedColumns",
    "days",
    "q",
    "kind",
    "status",
    "actor",
    "actorId",
    "connectionId",
    "operation",
    "from",
    "to",
    "setupToken",
  ])
    assert.match(html, new RegExp(` name="${name}"`));
});

test("connection wizard has exactly three steps with gated indicator buttons", () => {
  const html = read("../src/ui/index.html");
  assert.equal([...html.matchAll(/data-wizard-step="/g)].length, 3);
  for (const step of ["0", "1", "2"])
    assert.match(html, new RegExp(`data-wizard-goto="${step}"`));
  // The one-time token reveal starts empty; secrets never ship in markup.
  assert.match(html, /<pre id="newToken" tabindex="-1"><\/pre>/);
  assert.match(
    html,
    /name="password"[\s\S]{0,120}type="password"[\s\S]{0,120}autocomplete="new-password"/,
  );
});

test("markup stays CSP-safe: external scripts only, no inline handlers", () => {
  const html = read("../src/ui/index.html");
  for (const tag of html.match(/<script[^>]*>/g) ?? [])
    assert.match(tag, /\ssrc="/, `inline script would break CSP: ${tag}`);
  assert.doesNotMatch(html, /\son(click|submit|input|change|keydown|keyup)=/i);
  // User-derived names/SQL are rendered with textContent, never innerHTML.
  for (const file of [
    "../src/ui/app.js",
    "../src/ui/dashboard.js",
    "../src/ui/timeline.js",
    "../src/ui/access-controls.js",
  ])
    assert.doesNotMatch(read(file), /innerHTML/);
});

test("stylesheet carries the new surfaces, focus, motion and print rules", () => {
  const css = read("../src/ui/style.css");
  for (const marker of [
    '[data-theme="light"]',
    ":focus-visible",
    "@media (prefers-reduced-motion: reduce)",
    "@media print",
    ".master-detail",
    ".wizard-step-btn",
    ".inv-tab",
    ".attention-panel",
    ".palette-panel",
    ".filter-panel",
    ".guide-layout",
  ])
    assert.ok(css.includes(marker), `missing ${marker}`);
  assert.match(css, /\[hidden\]\s*\{[^}]*display:\s*none !important/);
});

test("app wiring imports the new modules and keeps the same API endpoints", () => {
  const app = read("../src/ui/app.js");
  assert.match(app, /from "\.\/palette\.js"/);
  assert.match(app, /from "\.\/wizard\.js"/);
  for (const endpoint of [
    'api("/connections"',
    '"/connections/"',
    '"/tokens/"',
    'api("/installation")',
    '"/dashboard?timezoneOffset="',
    'api("/activity?',
    '"/api/audit/export?connectionId="',
  ])
    assert.ok(app.includes(endpoint), `missing endpoint ${endpoint}`);
});
