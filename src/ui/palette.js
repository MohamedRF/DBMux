/**
 * Quick-find (command palette) model.
 *
 * Pure helpers only — no DOM — so the ranking and keyboard navigation can be
 * unit-tested under Node's test runner like installation.js and theme.js.
 * app.js owns the dialog rendering and turns a chosen command into the same
 * page/edit actions the mouse-driven lists already use.
 */

export const PAGE_COMMANDS = [
  { kind: "page", page: "dashboard", label: "Dashboard", hint: "Overview" },
  {
    kind: "page",
    page: "connections",
    label: "Connections",
    hint: "Add, test and enable databases",
  },
  {
    kind: "page",
    page: "tokens",
    label: "MCP access",
    hint: "Developer tokens",
  },
  {
    kind: "page",
    page: "activity",
    label: "Investigation — activity",
    hint: "Requests, tools and timelines",
  },
  {
    kind: "page",
    page: "audit",
    label: "Investigation — database history",
    hint: "Audited SQL operations",
  },
  {
    kind: "page",
    page: "installation",
    label: "MCP installation",
    hint: "Client setup and copy-paste config",
  },
];

/**
 * Build the flat command list: pages first (always available), then one
 * jump-to-edit command per connection and token the admin can access.
 */
export function buildCommands({ connections = [], tokens = [] } = {}) {
  return [
    ...PAGE_COMMANDS,
    ...connections.map((connection) => ({
      kind: "connection",
      connectionId: connection.id,
      label: connection.name,
      hint: `${connection.id} · ${connection.engine} · ${connection.enabled ? "MCP enabled" : "MCP disabled"}`,
    })),
    ...tokens.map((token) => ({
      kind: "token",
      tokenId: token.id,
      label: token.name,
      hint: `${token.connections.join(", ")} · ${token.revoked ? "revoked" : "token"}`,
    })),
  ];
}

function scoreCommand(command, query) {
  const label = command.label.toLowerCase();
  const hint = command.hint.toLowerCase();
  if (label === query) return 0;
  if (label.startsWith(query)) return 1;
  if (label.includes(query)) return 2;
  if (hint.includes(query)) return 3;
  return -1;
}

/**
 * Rank commands for a query. An empty query returns the page commands first
 * followed by connections/tokens in their existing order, so opening the
 * palette with no typing still offers useful jumps.
 */
export function filterCommands(commands, query, limit = 8) {
  const normalized = String(query ?? "")
    .trim()
    .toLowerCase();
  if (!normalized) return commands.slice(0, limit);
  return commands
    .map((command, index) => ({
      command,
      index,
      score: scoreCommand(command, normalized),
    }))
    .filter((entry) => entry.score >= 0)
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .slice(0, limit)
    .map((entry) => entry.command);
}

/** Move the palette selection by one, wrapping at both ends. */
export function moveSelection(current, delta, length) {
  if (!Number.isInteger(length) || length <= 0) return -1;
  const start = Number.isInteger(current) && current >= 0 ? current : 0;
  return (start + delta + length) % length;
}
