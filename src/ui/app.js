import {
  clients,
  clientConfiguration,
  shellCommands,
  teamHandoff,
} from "./installation.js";
import { copyText } from "./clipboard.js";
import {
  presetPermissions as grant,
  permissionEditor,
  effectivePermissions,
  accessDescription,
} from "./access-controls.js";
import { renderDashboard } from "./dashboard.js";
import { createTimeline, hasRequestTimeline } from "./timeline.js";
import { formatDateTime } from "./format.js";
import { buildCommands, filterCommands, moveSelection } from "./palette.js";
import {
  clampStep,
  nextStep,
  previousStep,
  validateStepFields,
} from "./wizard.js";
import { confirmAction } from "./confirm.js";
const SESSION_KEY = "dbmux.admin.session";
const SESSION_NAME_KEY = "dbmux.admin.name";
function readStored(key) {
  try {
    if (typeof localStorage === "undefined") return "";
    return localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}
function storeSession(value, name) {
  try {
    if (typeof localStorage === "undefined") return;
    if (value) {
      localStorage.setItem(SESSION_KEY, value);
      if (name) localStorage.setItem(SESSION_NAME_KEY, name);
      return;
    }
    localStorage.removeItem(SESSION_KEY);
    localStorage.removeItem(SESSION_NAME_KEY);
  } catch {
    /* Storage is unavailable; the session stays in memory for this tab. */
  }
}
let session = readStored(SESSION_KEY);
let adminName = readStored(SESSION_NAME_KEY);
let setup = false;
let editing = false;
let oneTimeToken = "";
let installationUrl = "";
let history = [];
let editingToken = "";
let messageTimer;
let activityOffset = 0;
let activityFilters = new URLSearchParams();
const AUDIT_LIMIT = 100;
let auditOffset = 0;
let selectedClient = "Codex";
let cachedConnections = [];
let cachedTokens = [];
let selectedConnections = new Set();
let dashboardGeneration = 0;
const $ = (id) => document.getElementById(id);
const fields = (form) => Object.fromEntries(new FormData(form));
const csv = (s) =>
  s
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
const PAGES = [
  "dashboard",
  "connections",
  "tokens",
  "activity",
  "audit",
  "installation",
];
let lastActivated = null;
function hashPage() {
  const page = location.hash.replace(/^#/, "");
  return PAGES.includes(page) ? page : null;
}
function activatePage(page) {
  page = PAGES.includes(page) ? page : "dashboard";
  if (page === lastActivated) return;
  lastActivated = page;
  for (const id of PAGES) $(id).hidden = id !== page;
  const section = $(page);
  section.querySelector("h1").tabIndex = -1;
  section.querySelector("h1").focus({ preventScroll: true });
  $("workspaceOverview").hidden = page !== "dashboard";
  if (page !== "activity") timeline.clear();
  if (page === "dashboard") loadDashboard().catch(report);
  if (page === "activity") loadActivity().catch(report);
  if (page !== "tokens") clearToken();
  document.querySelectorAll("[data-page]").forEach((tab) => {
    if (tab.dataset.page === page) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  });
}
function openPage(page) {
  page = PAGES.includes(page) ? page : "dashboard";
  if (hashPage() !== page) location.hash = page;
  activatePage(page); // Activate immediately; the matching hashchange is a no-op.
}
window.addEventListener("hashchange", () =>
  activatePage(hashPage() ?? "dashboard"),
);
document.addEventListener("keydown", (event) => {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const index = Number(event.key);
  if (!Number.isInteger(index) || index < 1 || index > PAGES.length) return;
  if ($("workspace").hidden) return;
  event.preventDefault();
  openPage(PAGES[index - 1]);
});
async function api(path, method = "GET", body, token = session) {
  const adminRequest = Boolean(session && token === session);
  const r = await fetch("/api" + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + token,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const value = await r.json();
  if (adminRequest && token !== session)
    throw new Error("Session changed. Sign in again.");
  if (
    r.status === 401 &&
    value.error?.message === "Administrator authentication required." &&
    session &&
    token === session
  ) {
    endSession();
    throw new Error("Your session expired. Sign in again.");
  }
  if (!r.ok) {
    const error = new Error(value.error?.message ?? "Request failed");
    if (Array.isArray(value.error?.issues)) error.issues = value.error.issues;
    throw error;
  }
  return value;
}
function showLogin() {
  $("workspace").hidden = true;
  $("authentication").hidden = false;
  $("logout").hidden = true;
  $("sessionState").hidden = true;
  if ($("openPalette")) $("openPalette").hidden = true;
}
function showWorkspace() {
  $("authentication").hidden = true;
  $("workspace").hidden = false;
  $("logout").hidden = false;
  $("sessionState").hidden = false;
  if ($("openPalette")) $("openPalette").hidden = false;
  $("sessionName").textContent = adminName || "Administrator";
}
function endSession() {
  session = "";
  adminName = "";
  storeSession("");
  clearPrivateViews();
  showLogin();
}
async function loadInstallation() {
  installationUrl = (await api("/installation")).url;
  $("endpoint").textContent = installationUrl;
  showClient("Codex");
}
async function restoreSession() {
  const candidate = session;
  if (!candidate) {
    showLogin();
    return;
  }
  try {
    await api("/status", "GET", undefined, candidate);
    if (session !== candidate) return;
    showWorkspace();
    await refresh();
    await loadInstallation();
    openPage(hashPage() ?? "dashboard");
    report("Session restored.");
  } catch (error) {
    if (session === candidate) endSession();
    if (error instanceof Error && /session expired/i.test(error.message))
      report(error);
    else
      report(
        new Error(
          "Your session expired or the gateway could not be reached. Sign in again.",
        ),
      );
  }
}
function report(e) {
  clearTimeout(messageTimer);
  const isError = e instanceof Error;
  if (!isError)
    messageTimer = setTimeout(() => {
      $("message").textContent = "";
    }, 6000);
  $("message").textContent = e.message ?? String(e);
  $("message").classList.toggle("error", isError);
  $("message").setAttribute("role", isError ? "alert" : "status");
}
function button(label, fn) {
  const b = document.createElement("button");
  b.textContent = label;
  b.type = "button";
  if (/^(Delete|Revoke)/.test(label)) b.classList.add("danger");
  else if (/^(Save|Create|Enable)/.test(label)) b.classList.add("primary");
  b.onclick = async () => {
    b.disabled = true;
    try {
      await fn();
    } catch (error) {
      report(error);
    } finally {
      b.disabled = false;
    }
  };
  return b;
}
function item(text) {
  const a = document.createElement("article");
  const p = document.createElement("div");
  const [title, ...metadata] = text.split(" · ");
  const strong = document.createElement("strong");
  strong.className = "card-title";
  strong.textContent = title;
  const detail = document.createElement("span");
  detail.className = "card-meta";
  detail.textContent = metadata.join(" · ");
  p.append(strong, detail);
  a.append(p);
  return a;
}
async function refresh() {
  const connections = await api("/connections");
  cachedConnections = connections;
  renderConnectionPicker();
  $("connectionCount").textContent = connections.length;
  $("enabledCount").textContent = connections.filter((c) => c.enabled).length;
  $("connectionOptions").replaceChildren(
    ...connections.map((c) => {
      const option = document.createElement("option");
      option.value = c.id;
      option.label = c.name;
      return option;
    }),
  );
  const auditSelect = $("auditConnection");
  if (auditSelect) {
    const previous = auditSelect.value;
    auditSelect.replaceChildren(
      ...(connections.length
        ? connections.map((c) => {
            const option = new Option(`${c.name} (${c.id})`, c.id);
            return option;
          })
        : [new Option("No connections yet", "")]),
    );
    if (connections.some((c) => c.id === previous))
      auditSelect.value = previous;
    else auditOffset = 0;
  }
  $("connectionList").replaceChildren(
    ...connections.map((c) => {
      const a = item(
        `${c.name} · ${c.engine} · ${c.enabled ? "MCP enabled" : "MCP disabled"} · ${c.id}`,
      );
      a.dataset.mcp = c.enabled ? "enabled" : "disabled";
      const health = c.health;
      const badge = document.createElement("span");
      badge.className =
        "health-badge " +
        (!health ? "is-unknown" : health.connected ? "is-ok" : "is-bad");
      const dot = document.createElement("span");
      dot.className = "health-dot";
      const label = document.createElement("span");
      label.textContent = !health
        ? "Not tested"
        : health.connected
          ? `Tested ${formatDateTime(health.checkedAt)}${
              Number.isFinite(health.latencyMs)
                ? ` · ${Math.round(health.latencyMs)} ms`
                : ""
            }`
          : `Test failed${health.errorCode ? ` · ${health.errorCode}` : ""}`;
      badge.append(dot, label);
      a.append(badge);
      a.append(
        button("Copy connection ID", () => copyText(c.id, null, report)),
        button("Test", async () => {
          try {
            const result = await api("/connections/" + c.id + "/test", "POST");
            report(
              result.connected
                ? `${c.name} connected successfully${Number.isFinite(result.latencyMs) ? ` in ${Math.round(result.latencyMs)} ms` : ""}.`
                : "Connection test did not confirm connectivity.",
            );
          } finally {
            // The server records every test result; re-render so the badge
            // flips immediately instead of going stale until a reload.
            await refresh();
          }
        }),
        button(c.enabled ? "Disable MCP" : "Enable MCP", async () => {
          await api("/connections/" + c.id, "PUT", { enabled: !c.enabled });
          await refresh();
        }),
        button("Edit policy", () => {
          editing = true;
          const f = $("connectionForm");
          f.reset();
          setWizardStep(0);
          $("connectionHeading").textContent = "Edit connection: " + c.name;
          f.elements.id.value = c.id;
          f.elements.id.readOnly = true;
          f.elements.name.value = c.name;
          for (const key of [
            "host",
            "port",
            "database",
            "username",
            "poolMin",
            "poolMax",
          ])
            f.elements[key].value = c[key];
          f.elements.ssl.checked = c.ssl;
          if (f.elements.sslCa) f.elements.sslCa.value = c.sslCa ?? "";
          updateEngineFields();
          f.elements.sid.checked = c.sid;
          f.elements.engine.value = c.engine;
          f.elements.schemas.value = c.policy.allowedSchemas.join(",");
          f.elements.enabled.checked = c.enabled;
          f.elements.access.value =
            ["read-only", "development-write", "full-development"].find(
              (level) =>
                Object.keys(c.permissions).every(
                  (key) => grant(level)[key] === c.permissions[key],
                ),
            ) ?? "custom";
          connectionPermissions.set(c.permissions);
          updateEngineFields();
          f.elements.protectedSchemas.value =
            c.policy.protectedSchemas.join(",");
          f.elements.requireWhereForUpdate.checked =
            c.policy.requireWhereForUpdate;
          f.elements.requireWhereForDelete.checked =
            c.policy.requireWhereForDelete;
          f.elements.disabledTools.value = c.policy.disabledTools.join(",");
          f.elements.blockedTables.value = c.policy.blockedTables.join(",");
          f.elements.blockedColumns.value = c.policy.blockedColumns.join(",");
          report(
            "Editing " +
              c.id +
              ". Credentials remain on the server; leave password empty to retain it.",
          );
          f.scrollIntoView({ behavior: "smooth", block: "start" });
        }),
        button("Delete connection", async () => {
          const ok = await confirmAction({
            title: `Delete “${c.name}”?`,
            body: "This removes the saved connection configuration. MCP tokens keep their other connection access. This cannot be undone.",
            confirmLabel: "Delete connection",
          });
          if (!ok) return;
          await api("/connections/" + c.id, "DELETE");
          await refresh();
        }),
      );
      return a;
    }),
  );
  const emptyState = (strong, detail) => {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    const a = document.createElement("strong");
    a.textContent = strong;
    const b = document.createElement("span");
    b.textContent = detail;
    empty.append(a, b);
    return empty;
  };
  if (!$("connectionList").children.length)
    $("connectionList").append(
      emptyState(
        "No connections yet",
        "Add your first development database below, then test connectivity and enable MCP.",
      ),
    );
  const tokens = await api("/tokens");
  cachedTokens = tokens;
  const tokenRank = (t) => (t.revoked ? 2 : t.expiresAt <= Date.now() ? 1 : 0);
  tokens.sort(
    (a, b) => tokenRank(a) - tokenRank(b) || a.expiresAt - b.expiresAt,
  );
  $("tokenCount").textContent = tokens.filter(
    (t) => !t.revoked && t.expiresAt > Date.now(),
  ).length;
  $("tokenList").replaceChildren(
    ...tokens.map((t) => {
      const a = item(
        `${t.name} · ${t.connections.join(", ")} · ${t.revoked ? "revoked" : t.expiresAt <= Date.now() ? "expired " + formatDateTime(t.expiresAt) : "expires " + formatDateTime(t.expiresAt)}`,
      );
      const active = !t.revoked && t.expiresAt > Date.now();
      if (active && t.expiresAt - Date.now() <= 7 * 86400000) {
        const chip = document.createElement("span");
        chip.className = "token-expiring";
        chip.textContent = "Expires within 7 days";
        a.append(chip);
      }
      const access = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = "Effective access by connection";
      const content = document.createElement("div");
      renderAccess(content, t.access ?? []);
      access.append(summary, content);
      a.append(access);
      a.append(
        button("Copy connection IDs", () =>
          copyText(t.connections.join(", "), null, report),
        ),
      );
      a.dataset.status = t.revoked
        ? "revoked"
        : t.expiresAt <= Date.now()
          ? "expired"
          : "active";
      if (active) a.append(button("Edit token", () => editToken(t)));
      if (!active)
        a.append(
          button("Delete token", async () => {
            const ok = await confirmAction({
              title: `Delete “${t.name}”?`,
              body: "This removes the inactive token permanently. Its activity logs are retained for review.",
              confirmLabel: "Delete token",
            });
            if (!ok) return;
            await api(
              "/tokens/" + encodeURIComponent(t.id) + "/remove",
              "POST",
            );
            if (editingToken === t.id) resetToken();
            report("Token deleted. Activity logs retained.");
            await refresh();
          }),
        );
      if (active)
        a.append(
          button("Revoke", async () => {
            const ok = await confirmAction({
              title: `Revoke “${t.name}”?`,
              body: "Its owner loses access immediately. Database passwords are not changed; issue or rotate a new token to restore access.",
              confirmLabel: "Revoke token",
            });
            if (!ok) return;
            await api("/tokens/" + t.id, "DELETE");
            if (editingToken === t.id) resetToken();
            report("Token revoked. Access removed immediately.");
            await refresh();
          }),
          button("Rotate", async () => {
            const ok = await confirmAction({
              title: `Replace “${t.name}”?`,
              body: "The existing token stops working immediately. The replacement appears in the reveal box; deliver it privately to its owner.",
              confirmLabel: "Rotate token",
            });
            if (!ok) return;
            const value = await api("/tokens/" + t.id + "/rotate", "POST");
            if (editingToken === t.id) resetToken();
            revealToken(value.token);
            report("Token rotated. Copy the replacement now.");
            await refresh();
          }),
        );
      return a;
    }),
  );
  for (const id of ["connectionSearch", "tokenSearch", "tokenStatus"])
    $(id).dispatchEvent(new Event("input"));
  if (!$("tokenList").children.length)
    $("tokenList").append(
      emptyState(
        "No developer tokens yet",
        "Create a personal token with explicit connection access.",
      ),
    );
}
const POLICY_FIELD_MAP = { allowedSchemas: "schemas" };
function fieldNameForPath(path) {
  const parts = String(path ?? "")
    .split(".")
    .filter(Boolean);
  if (!parts.length) return null;
  if (parts[0] === "permissions") return null;
  const last = parts[parts.length - 1];
  if (parts[0] === "policy") return POLICY_FIELD_MAP[last] ?? last;
  return last;
}
function clearFieldErrors(form) {
  for (const el of form.querySelectorAll(".field-invalid"))
    el.classList.remove("field-invalid");
  for (const el of form.querySelectorAll(".field-error")) el.remove();
}
function showFieldErrors(form, issues) {
  if (!form || !Array.isArray(issues)) return;
  clearFieldErrors(form);
  for (const issue of issues.slice(0, 10)) {
    const name = fieldNameForPath(issue?.path);
    if (!name) continue;
    const control = form.elements[name];
    if (!(control instanceof HTMLElement)) continue;
    control.classList.add("field-invalid");
    control.setAttribute("aria-invalid", "true");
    const label = control.closest("label");
    if (label && !label.querySelector(".field-error")) {
      const hint = document.createElement("small");
      hint.className = "field-error";
      hint.textContent = issue?.message ?? "Invalid value.";
      label.append(hint);
    }
  }
}
$("login").onsubmit = async (e) => {
  e.preventDefault();
  try {
    const a = fields(e.target);
    if (setup) {
      await api(
        "/setup",
        "POST",
        { name: a.name, password: a.password },
        a.setupToken,
      );
      setup = false;
      $("bootstrap").hidden = true;
      $("loginButton").textContent = "Sign in";
    }
    session = (
      await api("/login", "POST", { name: a.name, password: a.password }, "")
    ).session;
    adminName = a.name.trim();
    storeSession(session, adminName);
    e.target.reset();
    showWorkspace();
    report("Signed in.");
    await refresh();
    await loadInstallation();
    openPage(hashPage() ?? "dashboard");
  } catch (error) {
    report(error);
  }
};
$("logout").onclick = async () => {
  try {
    await api("/logout", "POST");
  } catch (error) {
    report(error);
  } finally {
    endSession();
  }
};
for (const b of document.querySelectorAll("[data-page]"))
  b.addEventListener("click", () => openPage(b.dataset.page));
$("connectionForm").onsubmit = async (e) => {
  e.preventDefault();
  try {
    const f = e.target;
    const a = fields(f);
    if (Number(a.poolMin) > Number(a.poolMax)) {
      const invalid = new Error("Pool minimum exceeds maximum.");
      invalid.issues = [
        { path: "poolMin", message: "Pool minimum exceeds pool maximum." },
        {
          path: "poolMax",
          message: "Pool maximum must be at least the pool minimum.",
        },
      ];
      throw invalid;
    }
    const input = {
      id: a.id,
      name: a.name,
      engine: a.engine,
      host: a.host,
      port: Number(a.port),
      database: a.database,
      username: a.username,
      password: a.password,
      connectString: a.connectString || undefined,
      sid: f.elements.sid.checked,
      ssl: f.elements.ssl.checked,
      sslCa: a.sslCa?.trim() || undefined,
      poolMin: Number(a.poolMin),
      poolMax: Number(a.poolMax),
      enabled: f.elements.enabled.checked,
      permissions: connectionPermissions.values(),
      policy: {
        allowedSchemas: csv(a.schemas),
        protectedSchemas: csv(a.protectedSchemas),
        requireWhereForUpdate: f.elements.requireWhereForUpdate.checked,
        requireWhereForDelete: f.elements.requireWhereForDelete.checked,
        disabledTools: csv(a.disabledTools),
        blockedTables: csv(a.blockedTables),
        blockedColumns: csv(a.blockedColumns),
      },
    };
    await api(
      editing ? "/connections/" + a.id : "/connections",
      editing ? "PUT" : "POST",
      input,
    );
    editing = true;
    f.elements.id.readOnly = true;
    $("connectionHeading").textContent = "Edit connection: " + a.name;
    f.elements.password.value = "";
    report("Connection saved. Test before enabling MCP.");
    await refresh();
  } catch (error) {
    // A failed submit can name a field on an earlier wizard step; bring that
    // step back into view so the inline error is actually visible.
    const field = fieldNameForPath(error.issues?.[0]?.path);
    const control = field ? e.target.elements[field] : null;
    const stepElement = control?.closest?.("[data-wizard-step]");
    if (stepElement) setWizardStep(wizardStepElements().indexOf(stepElement));
    showFieldErrors(e.target, error.issues);
    report(error);
  }
};
for (const eventName of ["input", "change"])
  $("connectionForm").addEventListener(eventName, () =>
    clearFieldErrors($("connectionForm")),
  );
$("resetConnection").onclick = () => {
  editing = false;
  $("connectionForm").reset();
  setWizardStep(0);
  $("connectionForm").elements.id.readOnly = false;
  $("connectionHeading").textContent = "Add a connection";
  connectionPermissions.set(grant("read-only"));
  updateEngineFields();
};
$("removeInactiveTokens").onclick = async () => {
  const inactive = cachedTokens.filter(
    (t) => t.revoked || t.expiresAt <= Date.now(),
  );
  if (!inactive.length) {
    report("No inactive tokens to remove.");
    return;
  }
  if (
    !(await confirmAction({
      title: `Delete ${inactive.length} inactive token${inactive.length === 1 ? "" : "s"}?`,
      body: "These tokens stop working and are removed permanently. Their activity logs are retained.",
      confirmLabel: "Remove tokens",
    }))
  )
    return;
  const button = $("removeInactiveTokens");
  button.disabled = true;
  try {
    for (const t of inactive)
      await api("/tokens/" + encodeURIComponent(t.id) + "/remove", "POST");
    report(
      `Removed ${inactive.length} inactive token(s). Activity logs retained.`,
    );
    await refresh();
  } finally {
    button.disabled = false;
  }
};
$("tokenForm").onsubmit = async (e) => {
  e.preventDefault();
  try {
    const a = fields(e.target);
    const updating = Boolean(editingToken);
    if (!selectedConnections.size)
      throw new Error("Select at least one permitted connection.");
    const value = await api(
      updating ? "/tokens/" + encodeURIComponent(editingToken) : "/tokens",
      updating ? "PUT" : "POST",
      {
        name: a.name.trim(),
        connections: [...selectedConnections],
        permissions: tokenPermissions.values(),
        ...(a.days ? { days: Number(a.days) } : {}),
      },
    );
    resetToken();
    if (value.token) revealToken(value.token);
    report(
      updating
        ? "Token updated. Access changes apply immediately."
        : "Token created. Copy the secret now.",
    );
    await refresh();
  } catch (error) {
    report(error);
  }
};
$("copyToken").onclick = () => copyText(oneTimeToken, $("copyToken"), report);
function revealToken(token) {
  oneTimeToken = token;
  $("newToken").textContent = token;
  $("tokenReveal").hidden = false;
  $("copyToken").disabled = false;
  $("tokenReveal").scrollIntoView({ behavior: "smooth", block: "center" });
  $("newToken").focus({ preventScroll: true });
}
$("dismissToken").onclick = () => {
  clearToken();
  report("Token dismissed. It remains valid for its owner.");
};
function renderHistory() {
  const search = $("auditSearch").value.toLowerCase();
  $("auditList").replaceChildren(
    ...history
      .filter((r) => JSON.stringify(r).toLowerCase().includes(search))
      .map((r) => {
        const a = item(`${r.timestamp} · ${r.tool} · ${r.status} · ${r.owner}`);
        const d = document.createElement("details");
        const s = document.createElement("summary");
        s.textContent = "SQL, parameters and context";
        const p = document.createElement("pre");
        p.textContent = JSON.stringify(r.payload, null, 2);
        d.append(
          s,
          p,
          button("Copy details", () => copyText(p.textContent, null, report)),
        );
        if (typeof r.payload?.sql === "string")
          d.append(
            button("Copy SQL", () => copyText(r.payload.sql, null, report)),
          );
        a.append(d);
        return a;
      }),
  );
  if (!$("auditList").children.length)
    $("auditList").append(
      item(
        history.length
          ? "No history matches your search."
          : "No history found for this connection at this offset.",
      ),
    );
}
async function loadHistory() {
  const connectionId = $("auditConnection").value;
  if (!connectionId) {
    report(new Error("Choose a connection first."));
    return;
  }
  history = await api(
    "/audit?connectionId=" +
      encodeURIComponent(connectionId) +
      "&offset=" +
      auditOffset +
      "&limit=" +
      AUDIT_LIMIT,
  );
  renderHistory();
  $("downloadHistory").disabled = !history.length;
  $("auditPager").textContent =
    history.length === 0 && auditOffset === 0
      ? "No records"
      : `Offset ${auditOffset} · showing ${history.length}`;
  $("auditPrevious").disabled = auditOffset === 0;
  $("auditNext").disabled = history.length < AUDIT_LIMIT;
}
$("auditForm").onsubmit = async (e) => {
  e.preventDefault();
  try {
    auditOffset = 0;
    await loadHistory();
  } catch (error) {
    report(error);
  }
};
$("auditPrevious").onclick = async () => {
  auditOffset = Math.max(0, auditOffset - AUDIT_LIMIT);
  try {
    await loadHistory();
  } catch (error) {
    report(error);
  }
};
$("auditNext").onclick = async () => {
  auditOffset += AUDIT_LIMIT;
  try {
    await loadHistory();
  } catch (error) {
    report(error);
  }
};
$("auditSearch").oninput = renderHistory;
function showClient(client) {
  selectedClient = client;
  $("clientConfig").textContent = clientConfiguration(client, installationUrl);
  $("clientInstructions").textContent = clients[client].instructions;
  $("clientNote").textContent =
    client === "STDIO Bridge"
      ? "The bridge supports HTTPS or loopback HTTP only. It contains no database drivers."
      : "The configuration references your environment variable; it never includes your personal token.";
  $("clientDocs").hidden = !clients[client].docs;
  if (clients[client].docs) $("clientDocs").href = clients[client].docs;
  for (const tab of $("clientTabs").children)
    tab.setAttribute("aria-pressed", String(tab.textContent === client));
}
for (const name of Object.keys(clients))
  $("clientTabs").append(button(name, () => showClient(name)));
for (const [name, command] of Object.entries(shellCommands)) {
  const tab = button(name, () => {
    $("tokenCommand").textContent = command;
    $("shellLabel").textContent = name;
    for (const other of $("shellTabs").children)
      other.setAttribute("aria-pressed", String(other === tab));
  });
  $("shellTabs").append(tab);
}
$("shellTabs").firstElementChild.click();
$("copyConfig").onclick = () =>
  copyText($("clientConfig").textContent, $("copyConfig"), report);
$("copyHandoff").onclick = () =>
  copyText(
    teamHandoff(
      installationUrl,
      selectedClient,
      new URL("/guide.html#developers", location.href).href,
    ),
    $("copyHandoff"),
    report,
  );
document
  .querySelectorAll("[data-copy]")
  .forEach(
    (b) =>
      (b.onclick = () => copyText($(b.dataset.copy).textContent, b, report)),
  );
function updateEngineFields() {
  const f = $("connectionForm");
  const oracle = f.elements.engine.value === "oracle";
  for (const name of ["connectString", "sid"])
    f.elements[name].closest("label").hidden = !oracle;
  f.elements.ssl.closest("label").hidden = oracle;
  if (f.elements.sslCa)
    f.elements.sslCa.closest("label").hidden =
      oracle || !f.elements.ssl.checked;
}

$("connectionForm").elements.ssl.onchange = updateEngineFields;

$("connectionForm").elements.engine.onchange = () => {
  $("connectionForm").elements.port.value =
    $("connectionForm").elements.engine.value === "oracle" ? 1521 : 5432;
  updateEngineFields();
};
updateEngineFields();

/* ------------------------------------------------------------------ */
/* Connection wizard: details -> access & safeguards -> review.        */
/* The form keeps one DOM subtree (so FormData and permissionEditors   */
/* are untouched); only step visibility and progress are managed here. */
/* ------------------------------------------------------------------ */
let wizardStep = 0;
function wizardStepElements() {
  return [...$("connectionForm").querySelectorAll("[data-wizard-step]")];
}
function setWizardStep(step) {
  const steps = wizardStepElements();
  if (!steps.length) return;
  wizardStep = clampStep(Number.isInteger(step) ? step : 0, steps.length);
  steps.forEach((element, index) => {
    element.hidden = index !== wizardStep;
  });
  document.querySelectorAll("[data-wizard-goto]").forEach((tab) => {
    const target = Number(tab.dataset.wizardGoto);
    if (target === wizardStep) tab.setAttribute("aria-current", "step");
    else tab.removeAttribute("aria-current");
    tab.classList.toggle("is-complete", target < wizardStep);
    // Later steps unlock by validating forward, never by skipping ahead.
    tab.disabled = target > wizardStep;
  });
  if ($("wizardBack")) $("wizardBack").disabled = wizardStep === 0;
  if ($("wizardNext")) $("wizardNext").hidden = wizardStep === steps.length - 1;
  if ($("connectionSubmitRow"))
    $("connectionSubmitRow").hidden = wizardStep !== steps.length - 1;
}
function advanceWizard() {
  const stepElement = wizardStepElements()[wizardStep];
  if (!stepElement) return false;
  const results = [
    ...stepElement.querySelectorAll("input, select, textarea"),
  ].map((control) => ({
    name: control.name || control.id,
    control,
    skipped: Boolean(
      control.disabled ||
      control.closest("label")?.hidden ||
      control.closest("[hidden]"),
    ),
    // checkValidity throws for a pattern attribute Chrome cannot compile
    // in Unicode mode; the server validates the ID format authoritatively.
    valid: (() => {
      try {
        return control.checkValidity();
      } catch {
        return true;
      }
    })(),
  }));
  const { valid, firstInvalid } = validateStepFields(results);
  if (!valid) {
    const failed = results.find((entry) => entry.name === firstInvalid);
    failed?.control.reportValidity();
    failed?.control.focus();
    return false;
  }
  setWizardStep(nextStep(wizardStep, wizardStepElements().length));
  const nextElement = wizardStepElements()[wizardStep];
  nextElement
    ?.querySelector("input:not([disabled]), select, textarea")
    ?.focus();
  return true;
}
$("wizardNext")?.addEventListener("click", advanceWizard);
$("wizardBack")?.addEventListener("click", () =>
  setWizardStep(previousStep(wizardStep, wizardStepElements().length)),
);
document.querySelectorAll("[data-wizard-goto]").forEach((tab) =>
  tab.addEventListener("click", () => {
    const target = Number(tab.dataset.wizardGoto);
    if (target < wizardStep) setWizardStep(target);
  }),
);
$("connectionForm").addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  if (event.target instanceof HTMLTextAreaElement) return;
  const steps = wizardStepElements();
  if (
    event.target.closest?.("[data-wizard-step]") &&
    wizardStep < steps.length - 1
  ) {
    event.preventDefault();
    advanceWizard();
  }
});
setWizardStep(0);

/* ------------------------------------------------------------------ */
/* Quick find (Ctrl/Cmd+K): jump to a page, then edit a connection or  */
/* token by reusing the exact buttons the lists already render.       */
/* ------------------------------------------------------------------ */
let paletteIndex = 0;
let paletteCommands = [];
let paletteReturnFocus = null;
function renderPalette() {
  const input = $("paletteInput");
  const list = $("paletteList");
  if (!input || !list) return;
  paletteCommands = filterCommands(
    buildCommands({
      connections: cachedConnections,
      tokens: cachedTokens,
    }),
    input.value,
  );
  if (!paletteCommands.length) paletteIndex = -1;
  else
    paletteIndex = Math.min(
      Math.max(paletteIndex, 0),
      paletteCommands.length - 1,
    );
  list.replaceChildren(
    ...paletteCommands.map((command, index) => {
      const item = document.createElement("li");
      const choice = document.createElement("button");
      choice.type = "button";
      choice.className =
        "palette-item" + (index === paletteIndex ? " is-selected" : "");
      choice.setAttribute("role", "option");
      choice.id = `palette-option-${index}`;
      choice.setAttribute("aria-selected", String(index === paletteIndex));
      const label = document.createElement("strong");
      label.textContent = command.label;
      const hint = document.createElement("small");
      hint.textContent = command.hint;
      choice.append(label, hint);
      choice.addEventListener("mousedown", (event) => {
        event.preventDefault();
        runPaletteCommand(command);
      });
      item.append(choice);
      return item;
    }),
  );
  if (!paletteCommands.length) {
    const empty = document.createElement("li");
    empty.className = "palette-empty";
    empty.textContent = "No matches.";
    list.append(empty);
  } else {
    list.children[paletteIndex]?.scrollIntoView({ block: "nearest" });
  }
  input.setAttribute(
    "aria-activedescendant",
    paletteIndex >= 0 ? `palette-option-${paletteIndex}` : "",
  );
}
function openPalette() {
  if ($("workspace").hidden || !$("palette")) return;
  paletteReturnFocus = document.activeElement;
  paletteIndex = 0;
  $("palette").hidden = false;
  $("paletteInput").value = "";
  renderPalette();
  $("paletteInput").focus();
}
function closePalette() {
  if ($("palette")) $("palette").hidden = true;
  if (paletteReturnFocus instanceof HTMLElement)
    paletteReturnFocus.focus({ preventScroll: true });
  paletteReturnFocus = null;
}
function clickListButton(listId, text, label) {
  const card = [...$(listId).children].find(
    (entry) =>
      !entry.hidden && entry.firstElementChild?.textContent.includes(text),
  );
  if (!card) return false;
  card.scrollIntoView({ behavior: "smooth", block: "center" });
  [...card.querySelectorAll("button")]
    .find((entry) => entry.textContent === label)
    ?.click();
  return true;
}
function runPaletteCommand(command) {
  closePalette();
  if (command.kind === "page") {
    openPage(command.page);
  } else if (command.kind === "connection") {
    const connection = cachedConnections.find(
      (entry) => entry.id === command.connectionId,
    );
    openPage("connections");
    $("connectionSearch").value = "";
    $("connectionSearch").dispatchEvent(new Event("input"));
    if (connection)
      clickListButton("connectionList", connection.name, "Edit policy");
  } else if (command.kind === "token") {
    const token = cachedTokens.find((entry) => entry.id === command.tokenId);
    openPage("tokens");
    $("tokenSearch").value = "";
    $("tokenStatus").value = "all";
    $("tokenSearch").dispatchEvent(new Event("input"));
    $("tokenStatus").dispatchEvent(new Event("input"));
    if (token) clickListButton("tokenList", token.name, "Edit token");
  }
}
$("openPalette")?.addEventListener("click", openPalette);
document
  .querySelectorAll("[data-palette-close]")
  .forEach((element) => element.addEventListener("click", closePalette));
$("paletteInput")?.addEventListener("input", () => {
  paletteIndex = 0;
  renderPalette();
});
$("paletteInput")?.addEventListener("keydown", (event) => {
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    paletteIndex = moveSelection(
      paletteIndex,
      event.key === "ArrowDown" ? 1 : -1,
      paletteCommands.length,
    );
    renderPalette();
  } else if (event.key === "Enter") {
    event.preventDefault();
    const command = paletteCommands[paletteIndex];
    if (command) runPaletteCommand(command);
  }
});
document.addEventListener("keydown", (event) => {
  if (
    (event.ctrlKey || event.metaKey) &&
    !event.altKey &&
    event.key.toLowerCase() === "k"
  ) {
    if ($("workspace").hidden || !$("palette")) return;
    event.preventDefault();
    if ($("palette").hidden) openPalette();
    else closePalette();
  }
});

function updateActivityFilterCount() {
  const badge = $("activityFilterCount");
  if (!badge) return;
  const count = [...new FormData($("activityForm")).values()].filter((value) =>
    String(value).trim(),
  ).length;
  badge.textContent = count ? String(count) : "";
  badge.hidden = !count;
}

api("/setup")
  .then((value) => {
    setup = value.setupRequired;
    $("bootstrap").hidden = !setup;
    $("loginButton").textContent = setup ? "Create administrator" : "Sign in";
  })
  .catch(report);
restoreSession();
for (const form of document.querySelectorAll("form")) {
  const submit = form.onsubmit;
  if (!submit) continue;
  let pending = false;
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (pending) return;
    pending = true;
    const buttons = [...form.querySelectorAll("button")];
    buttons.forEach((b) => (b.disabled = true));
    try {
      await submit(event);
    } finally {
      pending = false;
      buttons.forEach((b) => (b.disabled = false));
    }
  };
}

function clearToken() {
  oneTimeToken = "";
  $("newToken").textContent = "";
  $("tokenReveal").hidden = true;
  $("copyToken").disabled = true;
}
function resetToken() {
  editingToken = "";
  $("tokenForm").reset();
  $("tokenForm").elements.days.required = true;
  $("tokenForm").elements.days.placeholder = "90";
  $("tokenHeading").textContent = "Create a developer token";
  $("saveToken").textContent = "Create token";
  selectedConnections = new Set();
  tokenPermissions.set(grant("read-only"));
  renderConnectionPicker();
  $("tokenEditNote").textContent =
    "Choose explicit connection access. Permissions also respect each connection’s policy.";
  clearToken();
}
function editToken(token) {
  resetToken();
  editingToken = token.id;
  const f = $("tokenForm");
  f.elements.name.value = token.name;
  selectedConnections = new Set(token.connections);
  renderConnectionPicker();
  f.elements.days.value = "";
  f.elements.days.required = false;
  f.elements.days.placeholder = "Keep current expiry";
  tokenPermissions.set(token.permissions);
  $("tokenHeading").textContent = "Edit token: " + token.name;
  $("saveToken").textContent = "Save changes";
  $("tokenEditNote").textContent =
    "The secret stays the same. Leave expiry blank to keep " +
    formatDateTime(token.expiresAt) +
    ". Enter days to set a new expiry from today.";
  f.scrollIntoView({ behavior: "smooth", block: "center" });
  f.elements.name.focus({ preventScroll: true });
}
$("resetToken").onclick = resetToken;
for (const id of ["connectionSearch", "tokenSearch", "tokenStatus"])
  $(id).oninput = () => {
    const list = $(id === "connectionSearch" ? "connectionList" : "tokenList");
    const search = $(
      id === "connectionSearch" ? "connectionSearch" : "tokenSearch",
    ).value.toLowerCase();
    for (const card of list.children) {
      const status = card.dataset.status;
      card.hidden =
        !card.firstElementChild.textContent.toLowerCase().includes(search) ||
        (status &&
          $("tokenStatus").value !== "all" &&
          $("tokenStatus").value !== status);
    }
  };
function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$("downloadHistory").onclick = () =>
  download(
    new Blob([JSON.stringify(history, null, 2)], { type: "application/json" }),
    "dbmux-history.json",
  );
let activityLoading = false;
async function loadActivity() {
  if (activityLoading) return;
  activityLoading = true;
  $("activitySummary").textContent = "Loading activity…";
  $("activityPrevious").disabled = true;
  $("activityNext").disabled = true;
  const controls = [...$("activityForm").elements, $("refreshActivity")];
  controls.forEach((control) => (control.disabled = true));
  try {
    const query = new URLSearchParams(activityFilters);
    query.set("offset", activityOffset);
    query.set("limit", 50);
    const data = await api("/activity?" + query);
    $("activityList").replaceChildren(
      ...data.rows.map((row) => {
        const tr = document.createElement("tr");
        tr.dataset.status = row.status;
        for (const value of [
          formatDateTime(row.timestamp) + " · " + row.status,
          row.actor_name + " · " + row.actor_id,
          row.operation +
            (row.connection_id ? " · " + row.connection_id : "") +
            (row.error_code ? " · " + row.error_code : ""),
          row.source + " · " + row.duration_ms + " ms",
        ]) {
          const td = document.createElement("td");
          td.textContent = value;
          tr.append(td);
        }
        const action = document.createElement("td");
        if (hasRequestTimeline(row.request_id))
          action.append(
            button("View timeline", () => openRequestTimeline(row.request_id)),
          );
        else action.textContent = "Older local call; no linked timeline";
        tr.append(action);
        tr.title = "Request: " + row.request_id;
        return tr;
      }),
    );
    $("activitySummary").textContent = data.total
      ? `${activityOffset + 1}–${activityOffset + data.rows.length} of ${data.total} matching records`
      : "No activity matches these filters.";
    $("activityPrevious").disabled = activityOffset === 0;
    $("activityNext").disabled =
      activityOffset + data.rows.length >= data.total;
  } catch (error) {
    $("activitySummary").textContent =
      "Activity could not be loaded. Refresh to retry.";
    throw error;
  } finally {
    activityLoading = false;
    controls.forEach((control) => (control.disabled = false));
  }
}
$("activityForm").onsubmit = async (event) => {
  event.preventDefault();
  if (activityLoading) return;
  const query = new URLSearchParams();
  try {
    for (const [key, value] of Object.entries(fields(event.target)))
      if (value)
        query.set(
          key,
          ["from", "to"].includes(key) ? new Date(value).toISOString() : value,
        );
    activityFilters = query;
    activityOffset = 0;
    updateActivityFilterCount();
    await loadActivity();
  } catch (error) {
    report(error);
  }
};
$("activityPrevious").onclick = () => {
  activityOffset = Math.max(0, activityOffset - 50);
  loadActivity().catch(report);
};
$("activityNext").onclick = () => {
  activityOffset += 50;
  loadActivity().catch(report);
};
$("refreshActivity").onclick = () => {
  activityOffset = 0;
  loadActivity().catch(report);
};
const pad2 = (n) => String(n).padStart(2, "0");
function toLocalInputValue(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}
function applyActivityPreset(kind) {
  const now = new Date();
  let from = null;
  if (kind === "hour") from = new Date(now.getTime() - 60 * 60 * 1000);
  else if (kind === "today") {
    from = new Date(now);
    from.setHours(0, 0, 0, 0);
  } else if (kind === "week") from = new Date(now.getTime() - 7 * 86400000);
  const form = $("activityForm");
  form.elements.from.value = from ? toLocalInputValue(from) : "";
  form.elements.to.value = "";
  form.requestSubmit();
}
for (const presetButton of document.querySelectorAll("[data-activity-preset]"))
  presetButton.addEventListener("click", () =>
    applyActivityPreset(presetButton.dataset.activityPreset),
  );
$("clearActivityFilters").onclick = () => {
  $("activityForm").reset();
  activityFilters = new URLSearchParams();
  activityOffset = 0;
  updateActivityFilterCount();
  loadActivity().catch(report);
};
$("downloadActivity").onclick = async () => {
  const b = $("downloadActivity");
  b.disabled = true;
  try {
    const response = await fetch("/api/activity/export?" + activityFilters, {
      headers: { Authorization: "Bearer " + session },
    });
    if (!response.ok)
      throw new Error("Log download failed. Check your session and filters.");
    download(await response.blob(), "dbmux-activity.ndjson");
    report("Downloaded all matching activity logs.");
  } catch (error) {
    report(error);
  } finally {
    b.disabled = false;
  }
};

$("downloadAllHistory").onclick = async () => {
  const connectionId = $("auditForm").elements.connectionId.value.trim();
  if (!connectionId) {
    report(new Error("Choose a connection before downloading its history."));
    return;
  }
  const b = $("downloadAllHistory");
  b.disabled = true;
  try {
    const response = await fetch(
      "/api/audit/export?connectionId=" + encodeURIComponent(connectionId),
      { headers: { Authorization: "Bearer " + session } },
    );
    if (!response.ok)
      throw new Error(
        "History download failed. Check the connection and your session.",
      );
    download(await response.blob(), "dbmux-history.ndjson");
    report("Downloaded all history for " + connectionId + ".");
  } catch (error) {
    report(error);
  } finally {
    b.disabled = false;
  }
};

const connectionPermissions = permissionEditor(
  $("connectionForm"),
  $("connectionPermissions"),
);
const tokenPermissions = permissionEditor(
  $("tokenForm"),
  $("tokenPermissions"),
  renderTokenPreview,
);
const timeline = createTimeline({
  root: $("requestTimeline"),
  api,
  button,
  report,
});
async function openRequestTimeline(requestId) {
  openPage("activity");
  await timeline.open(requestId);
}
function renderAccess(root, access) {
  root.replaceChildren();
  if (!access.length) {
    const p = document.createElement("p");
    p.textContent = "Select connections to preview effective access.";
    root.append(p);
  }
  for (const entry of access) {
    const row = document.createElement("div");
    row.className = "access-row";
    const title = document.createElement("strong");
    title.textContent = entry.name + " · " + entry.connectionId;
    const grants = document.createElement("p");
    grants.textContent = accessDescription(entry);
    const scope = document.createElement("small");
    scope.textContent =
      "Schemas: " +
      (entry.allowedSchemas.join(", ") || "none") +
      (entry.disabledTools?.length
        ? " · Disabled tools: " + entry.disabledTools.join(", ")
        : "") +
      (entry.requireWhereForUpdate ? " · UPDATE requires WHERE" : "") +
      (entry.requireWhereForDelete ? " · DELETE requires WHERE" : "");
    row.append(title, grants, scope);
    root.append(row);
  }
}
function renderTokenPreview() {
  const grants = tokenPermissions.values();
  renderAccess(
    $("tokenAccessPreview"),
    [...selectedConnections].map((id) => {
      const connection = cachedConnections.find(
        (connection) => connection.id === id,
      );
      return {
        connectionId: id,
        name: connection?.name ?? id,
        unavailable: !connection
          ? "Connection removed"
          : !connection.enabled
            ? "MCP disabled"
            : null,
        permissions: effectivePermissions(grants, connection),
        allowedSchemas: connection?.policy.allowedSchemas ?? [],
        disabledTools: connection?.policy.disabledTools ?? [],
        requireWhereForUpdate: connection?.policy.requireWhereForUpdate,
        requireWhereForDelete: connection?.policy.requireWhereForDelete,
      };
    }),
  );
}
function renderConnectionPicker() {
  const search = $("tokenConnectionSearch").value.toLowerCase();
  const options = [
    ...cachedConnections,
    ...[...selectedConnections]
      .filter(
        (id) => !cachedConnections.some((connection) => connection.id === id),
      )
      .map((id) => ({
        id,
        name: "Removed connection",
        engine: "unavailable",
        enabled: false,
      })),
  ];
  $("tokenConnectionPicker").replaceChildren(
    ...options.map((connection) => {
      const label = document.createElement("label");
      label.className = "connection-option";
      label.hidden = !`${connection.name} ${connection.id} ${connection.engine}`
        .toLowerCase()
        .includes(search);
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.value = connection.id;
      checkbox.checked = selectedConnections.has(connection.id);
      checkbox.onchange = () => {
        if (checkbox.checked) selectedConnections.add(connection.id);
        else selectedConnections.delete(connection.id);
        renderConnectionPicker();
        [...$("tokenConnectionPicker").querySelectorAll("input")]
          .find((input) => input.value === connection.id)
          ?.focus({ preventScroll: true });
      };
      const text = document.createElement("span");
      const title = document.createElement("strong");
      title.textContent = connection.name;
      const detail = document.createElement("small");
      detail.textContent = `${connection.id} · ${connection.engine} · ${connection.enabled ? "MCP enabled" : "MCP unavailable until enabled"}`;
      text.append(title, detail);
      label.append(checkbox, text);
      return label;
    }),
  );
  $("tokenConnectionSummary").textContent = options.length
    ? `${selectedConnections.size} selected · ${options.filter((connection) => `${connection.name} ${connection.id} ${connection.engine}`.toLowerCase().includes(search)).length} shown. Connection filters do not change selected access.`
    : "No connections yet. Add a connection before creating a token.";
  renderTokenPreview();
}
$("tokenConnectionSearch").oninput = renderConnectionPicker;
async function loadDashboard() {
  const current = ++dashboardGeneration;
  $("dashboardSummary").textContent = "Loading dashboard…";
  $("refreshDashboard").disabled = true;
  try {
    const data = await api(
      "/dashboard?timezoneOffset=" + -new Date().getTimezoneOffset(),
    );
    if (current !== dashboardGeneration) return;
    renderDashboard(data, {
      root: $("dashboardContent"),
      button,
      openPage,
      openTimeline: openRequestTimeline,
      testConnection: async (id) => {
        try {
          const result = await api(
            "/connections/" + encodeURIComponent(id) + "/test",
            "POST",
          );
          report(
            result.connected
              ? "Connection test passed."
              : "Connection test did not confirm connectivity.",
          );
        } finally {
          await loadDashboard();
        }
      },
      editToken: (id) => {
        const token = cachedTokens.find((token) => token.id === id);
        if (!token)
          throw new Error("Token list changed. Refresh the workspace.");
        openPage("tokens");
        editToken(token);
      },
    });
    $("dashboardSummary").textContent =
      "Updated " +
      formatDateTime(data.generatedAt) +
      ". Today uses your browser’s local timezone.";
  } catch (error) {
    if (current === dashboardGeneration)
      $("dashboardSummary").textContent =
        "Dashboard could not be loaded. Refresh to retry.";
    throw error;
  } finally {
    if (current === dashboardGeneration) $("refreshDashboard").disabled = false;
  }
}
$("refreshDashboard").onclick = () => loadDashboard().catch(report);
function clearPrivateViews() {
  dashboardGeneration++;
  lastActivated = null;
  timeline.clear();
  clearToken();
  history = [];
  cachedConnections = [];
  cachedTokens = [];
  selectedConnections = new Set();
  for (const id of [
    "connectionList",
    "tokenList",
    "auditList",
    "activityList",
    "dashboardContent",
  ])
    $(id).replaceChildren();
  $("connectionForm").reset();
  setWizardStep(0);
  updateActivityFilterCount();
  connectionPermissions.set(grant("read-only"));
  resetToken();
  $("downloadHistory").disabled = true;
}
