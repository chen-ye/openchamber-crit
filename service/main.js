// service/main.ts
import fs2 from "node:fs";
import http from "node:http";
import os2 from "node:os";
import path2 from "node:path";
// node_modules/@openchamber/sdk/dist/scrollbar-style.js
var GUEST_SCROLLING_ATTRIBUTE = "data-oc-scrolling";
var GUEST_SCROLLBAR_CSS = `
:root {
  /* Quiet at rest like the app's own thumbs; hover gives a clear grab target. */
  --oc-scrollbar-thumb: color-mix(in srgb, var(--oc-muted, currentColor) 18%, transparent);
  --oc-scrollbar-thumb-hover: color-mix(in srgb, var(--oc-muted, currentColor) 36%, transparent);
  scrollbar-gutter: stable;
}
* {
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
}
:hover, [${GUEST_SCROLLING_ATTRIBUTE}] {
  scrollbar-color: var(--oc-scrollbar-thumb) transparent;
}
/* Chromium's standard scrollbar properties otherwise override its pseudo-elements. */
@supports selector(::-webkit-scrollbar) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-width: auto; scrollbar-color: auto; }
  ::-webkit-scrollbar { width: 6px; height: 6px; background: transparent; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb {
    background: transparent;
    border-radius: 999px;
    min-width: 24px;
    min-height: 24px;
  }
  :hover::-webkit-scrollbar-thumb, [${GUEST_SCROLLING_ATTRIBUTE}]::-webkit-scrollbar-thumb { background: var(--oc-scrollbar-thumb); }
  ::-webkit-scrollbar-thumb:hover { background: var(--oc-scrollbar-thumb-hover); }
  ::-webkit-scrollbar-corner { background: transparent; }
  ::-webkit-scrollbar-button { display: none; width: 0; height: 0; }
}
@media (forced-colors: active) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-color: auto; }
  ::-webkit-scrollbar-thumb, ::-webkit-scrollbar-thumb:hover { background: CanvasText; }
}
`;
function installGuestScrollbarActivity(doc) {
  const root = doc.documentElement;
  if (root.hasAttribute("data-oc-scrollbar-activity"))
    return;
  root.setAttribute("data-oc-scrollbar-activity", "");
  const timers = new WeakMap;
  doc.addEventListener("scroll", (event) => {
    const target = event.target === doc ? root : event.target;
    if (!(target instanceof Element))
      return;
    if (!target.hasAttribute("data-oc-scrolling"))
      target.setAttribute("data-oc-scrolling", "");
    const pending = timers.get(target);
    if (pending !== undefined)
      clearTimeout(pending);
    timers.set(target, setTimeout(() => {
      timers.delete(target);
      target.removeAttribute("data-oc-scrolling");
    }, 1000));
  }, { capture: true, passive: true });
}
var GUEST_SCROLLBAR_SCRIPT = `(${installGuestScrollbarActivity.toString()})(document);`;
// node_modules/@openchamber/sdk/dist/manifest.js
var GUEST_PROVIDER_LOGO_BYTES_MAX = 1024 * 1024;
var TRACKER_URL_TOKENS = ["{id}", "{segment}", "{segments+}"];
var TRACKER_URL_TOKEN_SET = new Set(TRACKER_URL_TOKENS);
// node_modules/@openchamber/sdk/dist/session-events.js
var GUEST_SESSION_EVENT_TYPES = [
  "turn-finished",
  "turn-failed",
  "permission-asked",
  "question-asked",
  "turn-started",
  "session-created",
  "session-archived",
  "session-deleted"
];
var SESSION_EVENTS_IDLE_MS = 10 * 60000;
var EVENT_TYPES = new Set(GUEST_SESSION_EVENT_TYPES);
// node_modules/@openchamber/sdk/dist/service-host.js
var SERVICE_HOST_PATH = "/service/call";
var OPENCHAMBER_HOST_CALLBACK_URL_ENV = "OPENCHAMBER_HOST_CALLBACK_URL";
var SERVICE_MARKS_MAX = 200;
var SERVICE_HOST_TIMEOUT_MS = 30000;
var SERVICE_SCHEDULE_IDLE_MS = 10 * 60000;
var MENTIONS_SEARCH_PATH = "/mentions/search";
var MENTIONS_RESOLVE_PATH = "/mentions/resolve";
var MENTIONS_IDLE_MS = 10 * 60000;
class ServiceHostError extends Error {
  code;
  status;
  constructor(message, code, status) {
    super(message);
    this.name = "ServiceHostError";
    this.code = code;
    this.status = status;
  }
}
var createServiceHost = ({ env }) => {
  const call = async (method, input) => {
    const base = env[OPENCHAMBER_HOST_CALLBACK_URL_ENV];
    const token = env.OPENCHAMBER_SERVICE_TOKEN;
    if (!base || !token)
      throw new ServiceHostError("This service was not started by OpenChamber.", "HOST_UNAVAILABLE", 0);
    let response;
    try {
      response = await fetch(`${base.replace(/\/+$/, "")}${SERVICE_HOST_PATH}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ method, input }),
        signal: AbortSignal.timeout(SERVICE_HOST_TIMEOUT_MS)
      });
    } catch {
      throw new ServiceHostError("OpenChamber did not answer.", "HOST_UNAVAILABLE", 0);
    }
    const body = await response.json().catch(() => null);
    if (response.ok && body?.result !== undefined)
      return body.result;
    throw new ServiceHostError(body?.error?.message ?? `OpenChamber answered HTTP ${response.status}.`, body?.error?.code ?? "HOST_UNAVAILABLE", response.status);
  };
  return {
    sessions: {
      start: (input) => call("sessions.start", input),
      send: (sessionId, prompt) => call("sessions.send", { sessionId, prompt }),
      retry: (sessionId) => call("sessions.retry", { sessionId }),
      status: (sessionId) => call("sessions.status", { sessionId }),
      lastReply: (sessionId) => call("sessions.lastReply", { sessionId }),
      stop: (sessionId) => call("sessions.stop", { sessionId }),
      answerPermission: (sessionId, requestId, answer) => call("sessions.answerPermission", { sessionId, requestId, ...answer }),
      answerForm: (sessionId, formId, values, message) => call("sessions.answerForm", { sessionId, formId, values, ...message === undefined ? {} : { message } })
    },
    setInstructions: (directory, text) => call("instructions.set", { directory, text }),
    emit: (topic, data) => call("panels.emit", { topic, data }),
    readSettings: () => call("settings.read", {}).then(({ settings }) => settings),
    needsConfiguration: (message) => call("status.set", { needsConfiguration: message }),
    setMark: (target, mark) => call("marks.set", { target, mark }),
    providerAccounts: {
      list: () => call("providerAccounts.list", {}).then(({ providers }) => providers),
      activate: (input) => call("providerAccounts.activate", input)
    }
  };
};
// node_modules/@openchamber/sdk/dist/file-editor.js
var patternExpressions = new Map;
// node_modules/@openchamber/sdk/dist/contract.js
var GUEST_FILE_STAT_KINDS = ["file", "directory", "other", "missing"];
var GUEST_GENERATE_LATE_KEEP_MS = 60 * 60000;
var HOST_REQUEST_ERROR_CODES = [
  "HOST_UNAVAILABLE",
  "HOST_TIMEOUT",
  "HOST_REJECTED",
  "DISCONNECTED",
  "DISABLED",
  "BAD_PATH",
  "NO_INTEGRATION",
  "NO_SERVICE",
  "SERVICE_FAILED",
  "REQUEST_FAILED",
  "RESPONSE_TOO_LARGE",
  "NO_SESSION",
  "SESSION_BUSY",
  "NOT_GRANTED",
  "NO_DIRECTORY",
  "NOT_FOUND",
  "FILE_TOO_LARGE",
  "DENIED",
  "NO_MODEL",
  "MODEL_FAILED",
  "UNSUPPORTED"
];
var SERVICE_STATUS_VALUES = ["stopped", "starting", "ready", "failed"];
var hostRequestErrorCodeSet = new Set(HOST_REQUEST_ERROR_CODES);
var serviceStatusSet = new Set(SERVICE_STATUS_VALUES);
var fileStatKindSet = new Set(GUEST_FILE_STAT_KINDS);
var HOST_PUSH_TYPES = new Set([
  "workspace",
  "shells",
  "ready",
  "directory",
  "session",
  "connection",
  "settings",
  "session-lifecycle",
  "item",
  "resolve",
  "action",
  "service-event",
  "status-control-event",
  "popover-closed",
  "file-open",
  "file-snapshot",
  "file-saved",
  "generate-late",
  "microphone-audio",
  "microphone-ended"
]);
// node_modules/@openchamber/sdk/dist/service-providers.js
var BROWSER_CONTROL_ACTIONS = [
  "browser.open",
  "browser.snapshot",
  "browser.click",
  "browser.type",
  "browser.select",
  "browser.scroll",
  "browser.back",
  "browser.forward",
  "browser.inspect",
  "browser.capture",
  "browser.resize",
  "browser.close"
];
var BROWSER_PROVIDER_IDLE_MS = 10 * 60000;
var CONTROL_ACTIONS = new Set(BROWSER_CONTROL_ACTIONS);
var SOURCE_CONTROL_PROVIDER_IDLE_MS = 10 * 60000;
var OPENCHAMBER_SERVICE_DATA_DIR = "OPENCHAMBER_SERVICE_DATA_DIR";
var NOTIFICATIONS_PROVIDER_IDLE_MS = 10 * 60000;
var TRACKER_PROVIDER_IDLE_MS = 10 * 60000;
var QUOTA_PROVIDER_IDLE_MS = 10 * 60000;
// node_modules/@openchamber/sdk/dist/service-surface.js
var SURFACE_CONTROLLERS = ["none", "agent", "user"];
var CONTROLLERS = new Set(SURFACE_CONTROLLERS);
// src/crit-cli.ts
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
var CRIT_ENV = {
  ...process.env,
  CRIT_NO_UPDATE_CHECK: "1",
  CRIT_NO_INTEGRATION_CHECK: "1",
  NO_COLOR: "1"
};
var ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/g;
var stripAnsi = (value) => value.replace(ANSI_RE, "");
var isLoopbackHost = (host) => {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return normalized === "" || normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1" || normalized === "0.0.0.0" || normalized === "::" || normalized.endsWith(".localhost");
};
var isLoopbackUrl = (rawUrl) => {
  try {
    return isLoopbackHost(new URL(rawUrl).hostname);
  } catch {
    return false;
  }
};
var buildDaemonUrl = (port, host) => {
  if (!port)
    return null;
  if (host && !isLoopbackHost(host)) {
    const cleanHost = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
    return `http://${cleanHost}:${port}`;
  }
  return `http://localhost:${port}`;
};
var truncate = (value, max) => {
  const clean = value.replace(/\s+/g, " ").trim();
  if (clean.length <= max)
    return clean;
  if (max <= 1)
    return clean.slice(0, max);
  return `${clean.slice(0, max - 1)}…`;
};
var formatCommentLocation = (comment) => {
  if (comment.scope === "review" || !comment.path)
    return "General";
  if (comment.scope === "file" || !comment.start_line || comment.start_line <= 0) {
    return comment.path;
  }
  const end = comment.end_line && comment.end_line > comment.start_line ? `-${comment.end_line}` : "";
  return `${comment.path}:${comment.start_line}${end}`;
};
var parseReviewFile = (raw) => {
  const data = JSON.parse(raw);
  const comments = [];
  for (const rc of data.review_comments ?? []) {
    comments.push({
      id: rc.id,
      scope: "review",
      body: rc.body,
      author: rc.author,
      resolved: rc.resolved === true,
      replies: rc.replies
    });
  }
  const fileEntries = Object.entries(data.files ?? {}).sort(([a], [b]) => a.localeCompare(b));
  for (const [filePath, fileData] of fileEntries) {
    for (const fc of fileData.comments ?? []) {
      const startLine = fc.start_line ?? 0;
      const scope = startLine > 0 ? "line" : "file";
      comments.push({
        id: fc.id,
        scope,
        path: filePath,
        start_line: startLine,
        end_line: fc.end_line ?? startLine,
        body: fc.body,
        quote: fc.quote,
        anchor: fc.anchor,
        drifted: fc.drifted,
        author: fc.author,
        resolved: fc.resolved === true,
        replies: fc.replies
      });
    }
  }
  return {
    comments,
    round: typeof data.review_round === "number" && data.review_round > 0 ? data.review_round : 1,
    shareUrl: typeof data.share_url === "string" && data.share_url.length > 0 ? data.share_url : null,
    branch: typeof data.branch === "string" ? data.branch : ""
  };
};
var parseResumeList = (stdout, cwd, homeDir = os.homedir(), sessionsById = new Map) => {
  const lines = stripAnsi(stdout).split(/\r?\n/);
  const items = [];
  for (let i = 0;i < lines.length; i += 1) {
    const header = lines[i];
    if (!header)
      continue;
    const match = /^ {2}([a-f0-9]{6,32})\s{2,}(.+)$/.exec(header);
    if (!match)
      continue;
    const id = match[1];
    const branch = match[2].trim();
    let directory = null;
    let age = "";
    let openCount = 0;
    const metaLine = lines[i + 1];
    if (metaLine && /^ {4}\S/.test(metaLine)) {
      const parts = metaLine.trim().split(" · ").map((p) => p.trim());
      const rawDir = parts[0] ?? "";
      if (rawDir === "current directory") {
        directory = cwd;
      } else if (rawDir === "~") {
        directory = homeDir;
      } else if (rawDir.startsWith("~/")) {
        directory = path.join(homeDir, rawDir.slice(2));
      } else if (rawDir.startsWith("/")) {
        directory = rawDir;
      }
      for (const part of parts.slice(1)) {
        const openMatch = /^(\d+)\s+open\s+comments?$/.exec(part);
        if (openMatch) {
          openCount = Number(openMatch[1]);
        } else if (!age) {
          age = part;
        }
      }
      i += 1;
    }
    const runningSession = sessionsById.get(id);
    if (!directory && runningSession?.cwd) {
      directory = runningSession.cwd;
    }
    const reviewFile = path.join(homeDir, ".crit", "reviews", id, "review.json");
    let round = 1;
    try {
      if (fs.existsSync(reviewFile)) {
        const parsed = parseReviewFile(fs.readFileSync(reviewFile, "utf8"));
        round = parsed.round;
        const actualOpen = parsed.comments.filter((c) => !c.resolved).length;
        openCount = actualOpen;
      }
    } catch {}
    const port = runningSession?.port ?? null;
    items.push({
      id,
      branch,
      directory,
      age,
      openCount,
      round,
      reviewFile,
      running: Boolean(runningSession),
      port,
      url: buildDaemonUrl(port, runningSession?.host)
    });
  }
  return items;
};
var formatCritError = (raw) => {
  const clean = stripAnsi(raw).trim();
  if (!clean)
    return "Crit command failed.";
  if (clean.includes("refusing unauthenticated network exposure")) {
    return "Crit refused to start: ~/.crit.config.json exposes host/public_url without --allow-unauthenticated-network.";
  }
  if (clean.includes("ENOENT")) {
    return "crit binary not found on PATH. Install from https://github.com/tomasz-tomczyk/crit";
  }
  const firstLines = clean.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, 2).join(" ");
  return truncate(firstLines, 260);
};
var formatInstructions = (state) => {
  if (!state.critAvailable || state.unresolvedCount <= 0)
    return "";
  const branchLabel = state.branch ? ` on branch ${state.branch}` : "";
  return `Active Crit review${branchLabel} (round ${state.round}): ${state.unresolvedCount} unresolved comment(s). Run \`crit comments --json\` to inspect them and \`crit comment --reply-to <id> '...'\` to reply (do not pass --resolve unless the user asks).`;
};
var formatStatusView = (state, options) => {
  if (!state.critAvailable) {
    return {
      rows: [
        {
          kind: "note",
          id: "crit-missing",
          text: "crit CLI not found on PATH. Install crit to start reviews.",
          tone: "warning"
        }
      ],
      controls: [{ kind: "button", id: "refresh", label: "Refresh" }]
    };
  }
  const allowUnauth = Boolean(options?.allowUnauthenticatedNetwork);
  const rows = [];
  if (state.lastError) {
    rows.push({
      kind: "note",
      id: "crit-error",
      text: truncate(state.lastError, 280),
      tone: "error"
    });
  }
  const reviewDot = state.daemonRunning ? state.unresolvedCount > 0 ? "warning" : "success" : state.unresolvedCount > 0 ? "warning" : "muted";
  const reviewBadge = state.daemonRunning ? { label: `Round ${state.round}`, tone: "info" } : state.reviewFileExists ? { label: `Round ${state.round}`, tone: "default" } : { label: "Idle", tone: "muted" };
  rows.push({
    kind: "line",
    id: "crit-daemon",
    label: state.branch ? truncate(state.branch, 32) : "Crit review",
    icon: "chat-check",
    dot: reviewDot,
    badge: reviewBadge,
    content: state.daemonUrl ? {
      kind: "chips",
      chips: [
        {
          id: "open-ui",
          label: state.daemonPort ? `:${state.daemonPort}` : "Open UI",
          tone: "accent",
          url: state.daemonUrl
        }
      ]
    } : {
      kind: "text",
      text: state.reviewFileExists ? "Daemon stopped" : "No active review",
      tone: "muted"
    },
    actions: [
      state.daemonRunning ? {
        kind: "button",
        id: "stop",
        label: "Stop",
        variant: "outline"
      } : {
        kind: "button",
        id: "start",
        label: "Start",
        variant: "default"
      }
    ]
  });
  const openTone = state.unresolvedCount > 0 ? "warning" : state.reviewFileExists ? "success" : "muted";
  const commentActions = [];
  if (state.reviewFileExists && (state.unresolvedCount > 0 || state.resolvedCount > 0)) {
    commentActions.push({
      kind: "button",
      id: "clear",
      label: "Clear",
      variant: "destructive",
      confirm: "Clear all Crit comments?"
    });
  }
  rows.push({
    kind: "line",
    id: "crit-comments-summary",
    label: "Comments",
    icon: "chat-3",
    value: `${state.unresolvedCount} open`,
    valueTone: openTone,
    content: state.resolvedCount > 0 ? { kind: "text", text: `${state.resolvedCount} resolved`, tone: "muted" } : undefined,
    actions: commentActions.length > 0 ? commentActions : undefined
  });
  const unresolved = state.comments.filter((c) => !c.resolved);
  const previewLimit = 5;
  for (let i = 0;i < Math.min(unresolved.length, previewLimit); i += 1) {
    const comment = unresolved[i];
    const loc = formatCommentLocation(comment);
    const safeId = `comment-${i}-${comment.id.toLowerCase().replace(/[^a-z0-9-]/g, "-")}`.slice(0, 40);
    rows.push({
      kind: "line",
      id: safeId,
      label: truncate(loc, 36),
      dot: "warning",
      content: {
        kind: "text",
        text: truncate(comment.body, 120)
      },
      tooltip: comment.author ? `${comment.author}: ${comment.body}` : comment.body
    });
  }
  if (unresolved.length > previewLimit) {
    rows.push({
      kind: "note",
      id: "crit-more",
      text: `+${unresolved.length - previewLimit} more open comment(s) — open the Crit panel or run crit comments.`,
      tone: "muted"
    });
  }
  rows.push({
    kind: "line",
    id: "crit-unauth-network",
    label: "Network exposure",
    icon: "global",
    content: {
      kind: "text",
      text: allowUnauth ? "Allowed (unauthenticated)" : "Loopback only",
      tone: allowUnauth ? "warning" : "muted"
    },
    tooltip: "Allow Crit to start when ~/.crit.config.json exposes host or public_url without authentication (sets CRIT_ALLOW_UNAUTHENTICATED_NETWORK=1).",
    actions: [
      {
        kind: "switch",
        id: "toggle-unauth-network",
        label: "Allow unauthenticated network",
        checked: allowUnauth
      }
    ]
  });
  const controls = [
    { kind: "button", id: "refresh", label: "Refresh" }
  ];
  if (state.vcs === "git") {
    controls.push({ kind: "button", id: "pull", label: "Pull PR/MR" });
  }
  return { rows: rows.slice(0, 16), controls };
};
var formatMentionItems = (query, state, storedReviews) => {
  const q = query.trim().toLowerCase();
  const items = [];
  if (state && state.unresolvedCount > 0) {
    const branchText = state.branch || "current branch";
    const title = truncate(`All unresolved Crit comments (${state.unresolvedCount})`, 120);
    const subtitle = truncate(`Branch ${branchText} · Round ${state.round}`, 120);
    if (!q || title.toLowerCase().includes(q) || subtitle.toLowerCase().includes(q) || "all comments".includes(q)) {
      items.push({
        id: `active:${state.directory ?? ""}`,
        title,
        subtitle,
        url: state.daemonUrl ?? undefined
      });
    }
    for (const c of state.comments) {
      if (c.resolved)
        continue;
      const loc = formatCommentLocation(c);
      const titleCandidate = truncate(`${loc} — ${c.body}`, 120);
      const subtitleCandidate = truncate(`${c.author ? `${c.author} · ` : ""}${c.id}${c.quote ? ` · "${c.quote}"` : ""}`, 120);
      if (!q || titleCandidate.toLowerCase().includes(q) || subtitleCandidate.toLowerCase().includes(q) || c.body.toLowerCase().includes(q)) {
        items.push({
          id: `comment:${state.reviewFile}:${c.id}`,
          title: titleCandidate,
          subtitle: subtitleCandidate,
          url: state.daemonUrl ?? undefined
        });
      }
      if (items.length >= 20)
        return items;
    }
  }
  for (const rev of storedReviews) {
    if (state && rev.reviewFile === state.reviewFile && state.unresolvedCount > 0)
      continue;
    const title = truncate(`Crit review: ${rev.branch || rev.id}`, 120);
    const dirLabel = rev.directory ?? "unknown directory";
    const subtitle = truncate(`${rev.openCount} open · ${rev.age ? `${rev.age} · ` : ""}${dirLabel}`, 120);
    if (!q || title.toLowerCase().includes(q) || subtitle.toLowerCase().includes(q)) {
      items.push({
        id: `review:${rev.id}`,
        title,
        subtitle,
        url: rev.url ?? undefined
      });
    }
    if (items.length >= 20)
      break;
  }
  return items.slice(0, 20);
};
var formatCommentsMarkdown = (heading, comments, reviewFile) => {
  const unresolved = comments.filter((c) => !c.resolved);
  if (unresolved.length === 0) {
    return `${heading}

No unresolved comments.`;
  }
  const lines = [heading];
  if (reviewFile)
    lines.push(`Review file: ${reviewFile}`);
  lines.push("");
  for (const c of unresolved) {
    const loc = formatCommentLocation(c);
    const meta = [c.id, c.author].filter(Boolean).join(" · ");
    lines.push(`- **${loc}** (${meta})`);
    if (c.quote) {
      lines.push(`  > ${c.quote.replace(/\n+/g, " ")}`);
    }
    lines.push(`  ${c.body.replace(/\n/g, `
  `)}`);
    for (const r of c.replies ?? []) {
      lines.push(`  - *${r.author ?? "Reply"}*: ${r.body.replace(/\n/g, `
    `)}`);
    }
  }
  return lines.join(`
`).slice(0, 15500);
};
var buildDesiredMarks = (storedReviews, runningSessions) => {
  const byKey = new Map;
  for (const rev of storedReviews) {
    if (!rev.directory || !rev.branch)
      continue;
    if (rev.openCount <= 0 && !rev.running)
      continue;
    const key = `${rev.directory}\x00${rev.branch}`;
    const text = rev.openCount > 0 ? `${rev.openCount} open Crit comment${rev.openCount === 1 ? "" : "s"}${rev.running ? " (running)" : ""}` : "Crit review running";
    byKey.set(key, {
      key,
      target: { directory: rev.directory, branch: rev.branch },
      mark: {
        icon: rev.openCount > 0 ? "chat-3" : "chat-check",
        tone: rev.openCount > 0 ? "warning" : "info",
        text: truncate(text, 200)
      }
    });
  }
  for (const session of runningSessions) {
    if (!session.cwd || !session.branch)
      continue;
    const key = `${session.cwd}\x00${session.branch}`;
    if (byKey.has(key))
      continue;
    byKey.set(key, {
      key,
      target: { directory: session.cwd, branch: session.branch },
      mark: {
        icon: "chat-check",
        tone: "info",
        text: "Crit review running"
      }
    });
  }
  return [...byKey.values()];
};
var execCrit = (args, cwd, timeoutMs = 15000) => new Promise((resolve) => {
  execFile("crit", args, { cwd, env: CRIT_ENV, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
    if (!error) {
      resolve({ code: 0, stdout, stderr });
      return;
    }
    const errObj = error;
    const numericCode = typeof errObj.code === "number" ? errObj.code : 1;
    const extra = errObj.code === "ENOENT" ? "ENOENT: crit binary not found" : "";
    resolve({
      code: numericCode,
      stdout: stdout ?? "",
      stderr: [stderr ?? "", extra].filter(Boolean).join(`
`)
    });
  });
});
var readRunningSessions = (homeDir = os.homedir()) => {
  const dir = path.join(homeDir, ".crit", "sessions");
  if (!fs.existsSync(dir))
    return [];
  const results = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".json"))
      continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
      if (parsed && typeof parsed.pid === "number" && typeof parsed.port === "number") {
        try {
          process.kill(parsed.pid, 0);
          results.push(parsed);
        } catch {}
      }
    } catch {}
  }
  return results;
};
var resolveCritProjectState = async (directory, lastError = null) => {
  const res = await execCrit(["status", "--json"], directory, 8000);
  if (res.code !== 0 && res.stderr.includes("ENOENT")) {
    return {
      directory,
      critAvailable: false,
      vcs: "",
      branch: "",
      daemonRunning: false,
      daemonPort: null,
      daemonUrl: null,
      sessionId: null,
      reviewFile: "",
      reviewFileExists: false,
      round: 1,
      shareUrl: null,
      comments: [],
      unresolvedCount: 0,
      resolvedCount: 0,
      lastError: formatCritError(res.stderr)
    };
  }
  let statusJson = null;
  try {
    statusJson = JSON.parse(res.stdout);
  } catch {
    return {
      directory,
      critAvailable: true,
      vcs: "",
      branch: "",
      daemonRunning: false,
      daemonPort: null,
      daemonUrl: null,
      sessionId: null,
      reviewFile: "",
      reviewFileExists: false,
      round: 1,
      shareUrl: null,
      comments: [],
      unresolvedCount: 0,
      resolvedCount: 0,
      lastError: lastError ?? formatCritError(res.stderr || res.stdout)
    };
  }
  const runningSession = statusJson.sessions?.[0] ?? null;
  const daemonRunning = Boolean(statusJson.daemon?.running);
  const daemonPort = statusJson.daemon?.port ?? runningSession?.port ?? null;
  const sessionId = runningSession?.id ?? null;
  const sessionFile = daemonRunning && sessionId ? readRunningSessions().find((s) => path.basename(s.review_path || "") === sessionId) : undefined;
  const daemonUrl = daemonRunning ? buildDaemonUrl(daemonPort, sessionFile?.host) : null;
  const reviewFile = statusJson.review_file || runningSession?.review_file || "";
  const reviewFileExists = Boolean(statusJson.review_file_exists || reviewFile && fs.existsSync(reviewFile));
  let comments = [];
  let round = 1;
  let shareUrl = null;
  if (reviewFile && fs.existsSync(reviewFile)) {
    try {
      const parsed = parseReviewFile(fs.readFileSync(reviewFile, "utf8"));
      comments = parsed.comments;
      round = parsed.round;
      shareUrl = parsed.shareUrl;
    } catch {}
  }
  const unresolvedCount = comments.filter((c) => !c.resolved).length;
  const resolvedCount = comments.filter((c) => c.resolved).length;
  return {
    directory,
    critAvailable: true,
    vcs: statusJson.vcs || "",
    branch: statusJson.branch || "",
    daemonRunning,
    daemonPort,
    daemonUrl,
    sessionId,
    reviewFile,
    reviewFileExists,
    round,
    shareUrl,
    comments,
    unresolvedCount,
    resolvedCount,
    lastError
  };
};
var listStoredReviews = async (cwd) => {
  const sessions = readRunningSessions();
  const byId = new Map;
  for (const s of sessions) {
    const id = path.basename(s.review_path || "");
    if (id)
      byId.set(id, s);
  }
  const res = await execCrit(["resume", "--list"], cwd, 8000);
  if (res.code !== 0)
    return [];
  return parseResumeList(res.stdout, cwd, os.homedir(), byId);
};
var startCritProcess = async (directory, args, dataDir, options) => {
  const logPath = path.join(dataDir, "last-start.log");
  fs.mkdirSync(dataDir, { recursive: true });
  const fd = fs.openSync(logPath, "w");
  let exited = false;
  let exitCode = null;
  const env = options?.allowUnauthenticatedNetwork ? { ...CRIT_ENV, CRIT_ALLOW_UNAUTHENTICATED_NETWORK: "1" } : CRIT_ENV;
  const child = spawn("crit", args, {
    cwd: directory,
    env,
    detached: true,
    stdio: ["ignore", fd, fd]
  });
  fs.closeSync(fd);
  child.on("exit", (code) => {
    exited = true;
    exitCode = code;
  });
  child.on("error", () => {
    exited = true;
    exitCode = 1;
  });
  child.unref();
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 150));
    let logText = "";
    try {
      logText = fs.readFileSync(logPath, "utf8");
    } catch {}
    const urlMatch = /(?:Started|Connected to)(?: existing)? crit daemon at (https?:\/\/\S+)(?: \(session ([a-f0-9]+))?/i.exec(stripAnsi(logText));
    if (urlMatch) {
      const rawUrl = urlMatch[1];
      const sessionId = urlMatch[2] ?? null;
      const sessions = sessionId ? readRunningSessions() : [];
      const matchedSession = sessionId ? sessions.find((s) => path.basename(s.review_path || "") === sessionId) : undefined;
      const portMatch = /:(\d+)/.exec(rawUrl);
      const port = matchedSession?.port ?? (portMatch ? Number(portMatch[1]) : null);
      const resolvedUrl = isLoopbackUrl(rawUrl) ? buildDaemonUrl(port, matchedSession?.host) ?? rawUrl : rawUrl;
      return {
        ok: true,
        url: resolvedUrl,
        sessionId,
        port
      };
    }
    if (exited) {
      if (exitCode === 0) {
        const state = await resolveCritProjectState(directory);
        return {
          ok: true,
          url: state.daemonUrl,
          sessionId: state.sessionId,
          port: state.daemonPort
        };
      }
      return { ok: false, message: formatCritError(logText) };
    }
  }
  const state = await resolveCritProjectState(directory);
  if (state.daemonRunning) {
    return {
      ok: true,
      url: state.daemonUrl,
      sessionId: state.sessionId,
      port: state.daemonPort
    };
  }
  let tailLog = "";
  try {
    tailLog = fs.readFileSync(logPath, "utf8");
  } catch {}
  return {
    ok: false,
    message: tailLog.trim() ? formatCritError(tailLog) : "Timed out waiting for Crit daemon to start."
  };
};

// service/main.ts
var loadPrefs = (dataDir) => {
  try {
    const raw = fs2.readFileSync(path2.join(dataDir, "prefs.json"), "utf8");
    const parsed = JSON.parse(raw);
    return {
      allowUnauthenticatedNetwork: parsed.allowUnauthenticatedNetwork === true
    };
  } catch {
    return { allowUnauthenticatedNetwork: false };
  }
};
var savePrefs = (dataDir, prefs) => {
  fs2.mkdirSync(dataDir, { recursive: true });
  const target = path2.join(dataDir, "prefs.json");
  const tmp = `${target}.tmp`;
  fs2.writeFileSync(tmp, JSON.stringify(prefs, null, 2));
  fs2.renameSync(tmp, target);
};
var createCritServiceHandler = (options) => {
  const { host, dataDir } = options;
  let prefs = loadPrefs(dataDir);
  const projectStateCache = new Map;
  const lastErrorByDir = new Map;
  const lastInstructionsByDir = new Map;
  const lastMarksByKey = new Map;
  let cachedStoredReviews = [];
  let lastStoredAt = 0;
  const syncInstructionsForState = async (state) => {
    if (!host || !state.directory)
      return;
    const nextText = formatInstructions(state);
    const prevText = lastInstructionsByDir.get(state.directory) ?? "";
    if (nextText === prevText)
      return;
    lastInstructionsByDir.set(state.directory, nextText);
    try {
      await host.setInstructions(state.directory, nextText);
    } catch {}
  };
  const syncAllMarks = async () => {
    if (!host)
      return;
    const baseDir = [...projectStateCache.keys()][0] ?? os2.homedir();
    const stored = await listStoredReviews(baseDir);
    cachedStoredReviews = stored;
    lastStoredAt = Date.now();
    const running = readRunningSessions();
    const desired = buildDesiredMarks(stored, running).slice(0, SERVICE_MARKS_MAX);
    const desiredMap = new Map(desired.map((entry) => [entry.key, entry]));
    for (const [key, prev] of lastMarksByKey.entries()) {
      if (!desiredMap.has(key)) {
        lastMarksByKey.delete(key);
        try {
          await host.setMark(prev.target, null);
        } catch {}
      }
    }
    for (const next of desired) {
      const prev = lastMarksByKey.get(next.key);
      if (prev && prev.mark.icon === next.mark.icon && prev.mark.tone === next.mark.tone && prev.mark.text === next.mark.text) {
        continue;
      }
      lastMarksByKey.set(next.key, next);
      try {
        await host.setMark(next.target, next.mark);
      } catch {}
    }
  };
  const refreshDirectory = async (directory) => {
    const state = await resolveCritProjectState(directory, lastErrorByDir.get(directory) ?? null);
    projectStateCache.set(directory, state);
    syncInstructionsForState(state);
    return state;
  };
  const refreshStored = async (cwd) => {
    if (Date.now() - lastStoredAt < 3000 && cachedStoredReviews.length > 0) {
      return cachedStoredReviews;
    }
    const stored = await listStoredReviews(cwd);
    cachedStoredReviews = stored;
    lastStoredAt = Date.now();
    return stored;
  };
  const emitStateChanged = async (directory) => {
    if (!host)
      return;
    try {
      await host.emit("state-changed", { directory });
    } catch {}
  };
  const handleRequest = async (method, pathname, searchParams, rawBody) => {
    if (pathname === "/health") {
      return { status: 200, body: {} };
    }
    const parseBody = () => {
      if (!rawBody.trim())
        return {};
      return JSON.parse(rawBody);
    };
    if (pathname === "/status" && method === "GET") {
      const directory = searchParams.get("directory");
      if (!directory) {
        return {
          status: 200,
          body: {
            rows: [
              {
                kind: "note",
                id: "no-project",
                text: "Open a project to inspect Crit reviews.",
                tone: "muted"
              }
            ]
          }
        };
      }
      const state = await refreshDirectory(directory);
      return {
        status: 200,
        body: formatStatusView(state, {
          allowUnauthenticatedNetwork: prefs.allowUnauthenticatedNetwork
        })
      };
    }
    if (pathname === "/status" && method === "POST") {
      const body = parseBody();
      const directory = searchParams.get("directory") || body.directory;
      if (body.id === "toggle-unauth-network") {
        prefs = {
          ...prefs,
          allowUnauthenticatedNetwork: body.value === "on"
        };
        savePrefs(dataDir, prefs);
        if (directory) {
          lastErrorByDir.set(directory, null);
          await refreshDirectory(directory);
        }
        await emitStateChanged(directory ?? null);
        return { status: 200, body: { ok: true, prefs } };
      }
      if (!directory) {
        return { status: 400, body: { message: "No project directory is open." } };
      }
      if (body.id === "refresh") {
        lastErrorByDir.set(directory, null);
        await refreshDirectory(directory);
        await syncAllMarks();
        await emitStateChanged(directory);
        return { status: 200, body: { ok: true } };
      }
      if (body.id === "start") {
        lastErrorByDir.set(directory, null);
        const started = await startCritProcess(directory, ["--no-open"], dataDir, {
          allowUnauthenticatedNetwork: prefs.allowUnauthenticatedNetwork
        });
        if (!started.ok) {
          lastErrorByDir.set(directory, started.message);
          return { status: 400, body: { message: started.message } };
        }
        await refreshDirectory(directory);
        await syncAllMarks();
        await emitStateChanged(directory);
        return { status: 200, body: { ok: true, url: started.url } };
      }
      if (body.id === "stop") {
        lastErrorByDir.set(directory, null);
        const res = await execCrit(["stop"], directory);
        if (res.code !== 0) {
          const msg = formatCritError(res.stderr || res.stdout);
          lastErrorByDir.set(directory, msg);
          return { status: 400, body: { message: msg } };
        }
        await refreshDirectory(directory);
        await syncAllMarks();
        await emitStateChanged(directory);
        return { status: 200, body: { ok: true } };
      }
      if (body.id === "pull") {
        lastErrorByDir.set(directory, null);
        const res = await execCrit(["pull"], directory, 20000);
        if (res.code !== 0) {
          const msg = formatCritError(res.stderr || res.stdout);
          lastErrorByDir.set(directory, msg);
          return { status: 400, body: { message: msg } };
        }
        await refreshDirectory(directory);
        await syncAllMarks();
        await emitStateChanged(directory);
        return { status: 200, body: { ok: true } };
      }
      if (body.id === "clear") {
        lastErrorByDir.set(directory, null);
        const res = await execCrit(["comment", "--clear"], directory);
        if (res.code !== 0) {
          const msg = formatCritError(res.stderr || res.stdout);
          lastErrorByDir.set(directory, msg);
          return { status: 400, body: { message: msg } };
        }
        await refreshDirectory(directory);
        await syncAllMarks();
        await emitStateChanged(directory);
        return { status: 200, body: { ok: true } };
      }
      return { status: 404, body: { message: `Unknown status action: ${body.id ?? ""}` } };
    }
    if (pathname === MENTIONS_SEARCH_PATH && method === "POST") {
      const req = parseBody();
      const dir = req.directory;
      const state = dir ? projectStateCache.get(dir) ?? await refreshDirectory(dir) : null;
      const stored = await refreshStored(dir || os2.homedir());
      return {
        status: 200,
        body: {
          items: formatMentionItems(req.query ?? "", state, stored)
        }
      };
    }
    if (pathname === MENTIONS_RESOLVE_PATH && method === "POST") {
      const req = parseBody();
      const id = req.id ?? "";
      if (id.startsWith("active:")) {
        const dir = id.slice("active:".length) || [...projectStateCache.keys()][0] || os2.homedir();
        const state = await refreshDirectory(dir);
        const heading = `Crit review comments (${state.branch || "current branch"}, round ${state.round})`;
        return {
          status: 200,
          body: {
            text: formatCommentsMarkdown(heading, state.comments, state.reviewFile)
          }
        };
      }
      if (id.startsWith("comment:")) {
        const rest = id.slice("comment:".length);
        const sep = rest.lastIndexOf(":");
        const reviewFile = sep >= 0 ? rest.slice(0, sep) : "";
        const commentId = sep >= 0 ? rest.slice(sep + 1) : rest;
        if (reviewFile && fs2.existsSync(reviewFile)) {
          const parsed = parseReviewFile(fs2.readFileSync(reviewFile, "utf8"));
          const match = parsed.comments.find((c) => c.id === commentId);
          if (match) {
            return {
              status: 200,
              body: {
                text: formatCommentsMarkdown(`Crit comment ${match.id}`, [match], reviewFile)
              }
            };
          }
        }
        return { status: 200, body: { text: `Crit comment ${commentId} is no longer present.` } };
      }
      if (id.startsWith("review:")) {
        const key = id.slice("review:".length);
        const reviewFile = path2.join(os2.homedir(), ".crit", "reviews", key, "review.json");
        if (fs2.existsSync(reviewFile)) {
          const parsed = parseReviewFile(fs2.readFileSync(reviewFile, "utf8"));
          const heading = `Crit review ${key} (${parsed.branch || "unknown branch"}, round ${parsed.round})`;
          return {
            status: 200,
            body: {
              text: formatCommentsMarkdown(heading, parsed.comments, reviewFile)
            }
          };
        }
        return { status: 200, body: { text: `Crit review ${key} not found on disk.` } };
      }
      return { status: 404, body: { message: "Unknown Crit mention id." } };
    }
    if (pathname === "/state" && method === "POST") {
      const req = parseBody();
      const directory = req.directory ?? null;
      const project = directory ? await refreshDirectory(directory) : {
        directory: null,
        critAvailable: true,
        vcs: "",
        branch: "",
        daemonRunning: false,
        daemonPort: null,
        daemonUrl: null,
        sessionId: null,
        reviewFile: "",
        reviewFileExists: false,
        round: 1,
        shareUrl: null,
        comments: [],
        unresolvedCount: 0,
        resolvedCount: 0,
        lastError: null
      };
      const storedReviews = await listStoredReviews(directory || os2.homedir());
      cachedStoredReviews = storedReviews;
      lastStoredAt = Date.now();
      const payload = { project, storedReviews, prefs };
      return { status: 200, body: payload };
    }
    if (pathname === "/action/prefs" && method === "POST") {
      const req = parseBody();
      prefs = {
        ...prefs,
        allowUnauthenticatedNetwork: req.allowUnauthenticatedNetwork === true
      };
      savePrefs(dataDir, prefs);
      if (req.directory) {
        lastErrorByDir.set(req.directory, null);
      }
      await emitStateChanged(req.directory ?? null);
      return { status: 200, body: { ok: true, prefs } };
    }
    if (pathname === "/action/review-file" && method === "POST") {
      const req = parseBody();
      const targetPath = req.path?.trim();
      if (!targetPath) {
        return { status: 400, body: { ok: false, message: "No file path provided." } };
      }
      const directory = req.directory || path2.dirname(targetPath);
      const ext = path2.extname(targetPath).toLowerCase();
      const relOrAbs = req.directory && targetPath.startsWith(req.directory + path2.sep) ? path2.relative(req.directory, targetPath) : targetPath;
      const args = ext === ".html" || ext === ".htm" ? ["preview", "--no-open", relOrAbs] : ["--no-open", relOrAbs];
      const started = await startCritProcess(directory, args, dataDir, {
        allowUnauthenticatedNetwork: prefs.allowUnauthenticatedNetwork
      });
      if (!started.ok) {
        return { status: 400, body: { ok: false, message: started.message } };
      }
      await refreshDirectory(directory);
      await syncAllMarks();
      await emitStateChanged(directory);
      return {
        status: 200,
        body: {
          ok: true,
          url: started.url,
          sessionId: started.sessionId,
          message: started.url ? `Crit opened at ${started.url}` : "Crit review started."
        }
      };
    }
    if (pathname === "/action/comment" && method === "POST") {
      const req = parseBody();
      const directory = req.directory;
      const commentBody = req.body?.trim();
      if (!directory) {
        return { status: 400, body: { ok: false, message: "Open a project before commenting." } };
      }
      if (!commentBody) {
        return { status: 400, body: { ok: false, message: "Comment text cannot be empty." } };
      }
      const args = ["comment"];
      if (req.sessionId) {
        args.push("--session", req.sessionId);
      }
      if (req.replyTo) {
        args.push("--reply-to", req.replyTo);
        if (req.path)
          args.push("--path", req.path);
        if (req.resolve)
          args.push("--resolve");
        args.push(commentBody);
      } else if (req.path) {
        const cleanPath = req.path.startsWith(directory + path2.sep) ? path2.relative(directory, req.path) : req.path;
        if (req.startLine && req.startLine > 0) {
          const end = req.endLine && req.endLine > req.startLine ? `-${req.endLine}` : "";
          args.push(`${cleanPath}:${req.startLine}${end}`, commentBody);
        } else {
          args.push(cleanPath, commentBody);
        }
      } else {
        args.push(commentBody);
      }
      const res = await execCrit(args, directory);
      if (res.code !== 0) {
        return {
          status: 400,
          body: { ok: false, message: formatCritError(res.stderr || res.stdout) }
        };
      }
      lastErrorByDir.set(directory, null);
      await refreshDirectory(directory);
      await syncAllMarks();
      await emitStateChanged(directory);
      return { status: 200, body: { ok: true, message: "Crit comment saved." } };
    }
    if (pathname === "/action/resume" && method === "POST") {
      const req = parseBody();
      if (!req.sessionId) {
        return { status: 400, body: { ok: false, message: "Missing session ID." } };
      }
      const cwd = req.directory || os2.homedir();
      const started = await startCritProcess(cwd, ["resume", req.sessionId, "--no-open"], dataDir, {
        allowUnauthenticatedNetwork: prefs.allowUnauthenticatedNetwork
      });
      if (!started.ok) {
        return { status: 400, body: { ok: false, message: started.message } };
      }
      if (req.directory)
        await refreshDirectory(req.directory);
      await syncAllMarks();
      await emitStateChanged(req.directory ?? null);
      return {
        status: 200,
        body: { ok: true, url: started.url, message: "Crit review resumed." }
      };
    }
    if (pathname === "/action/stop" && method === "POST") {
      const req = parseBody();
      const cwd = req.directory || os2.homedir();
      const res = await execCrit(["stop"], cwd);
      if (res.code !== 0) {
        return { status: 400, body: { ok: false, message: formatCritError(res.stderr || res.stdout) } };
      }
      if (req.directory)
        await refreshDirectory(req.directory);
      await syncAllMarks();
      await emitStateChanged(req.directory ?? null);
      return { status: 200, body: { ok: true, message: "Crit daemon stopped." } };
    }
    if (pathname === "/action/pull" && method === "POST") {
      const req = parseBody();
      if (!req.directory) {
        return { status: 400, body: { ok: false, message: "Open a project first." } };
      }
      const res = await execCrit(["pull"], req.directory, 20000);
      if (res.code !== 0) {
        return { status: 400, body: { ok: false, message: formatCritError(res.stderr || res.stdout) } };
      }
      await refreshDirectory(req.directory);
      await syncAllMarks();
      await emitStateChanged(req.directory);
      return { status: 200, body: { ok: true, message: "Pulled PR/MR comments into Crit." } };
    }
    if (pathname === "/action/push" && method === "POST") {
      const req = parseBody();
      if (!req.directory) {
        return { status: 400, body: { ok: false, message: "Open a project first." } };
      }
      const res = await execCrit(["push"], req.directory, 20000);
      if (res.code !== 0) {
        return { status: 400, body: { ok: false, message: formatCritError(res.stderr || res.stdout) } };
      }
      return { status: 200, body: { ok: true, message: "Pushed Crit comments to PR/MR." } };
    }
    if (pathname === "/action/start" && method === "POST") {
      const req = parseBody();
      if (!req.directory) {
        return { status: 400, body: { ok: false, message: "Open a project first." } };
      }
      lastErrorByDir.set(req.directory, null);
      const started = await startCritProcess(req.directory, ["--no-open"], dataDir, {
        allowUnauthenticatedNetwork: prefs.allowUnauthenticatedNetwork
      });
      if (!started.ok) {
        lastErrorByDir.set(req.directory, started.message);
        return { status: 400, body: { ok: false, message: started.message } };
      }
      await refreshDirectory(req.directory);
      await syncAllMarks();
      await emitStateChanged(req.directory);
      return {
        status: 200,
        body: { ok: true, url: started.url, message: "Crit review started." }
      };
    }
    return { status: 404, body: { message: "Not found" } };
  };
  return {
    handleRequest,
    syncAllMarks,
    refreshDirectory
  };
};
var startServer = () => {
  const token = process.env.OPENCHAMBER_SERVICE_TOKEN;
  const port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
  const dataDir = process.env[OPENCHAMBER_SERVICE_DATA_DIR] || path2.join(os2.homedir(), ".local", "share", "crit-openchamber-service");
  const host = createServiceHost({ env: process.env });
  const service = createCritServiceHandler({ host, dataDir });
  const server = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401).end();
      return;
    }
    const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      service.handleRequest(req.method ?? "GET", parsedUrl.pathname, parsedUrl.searchParams, body).then((answer) => {
        res.writeHead(answer.status, { "Content-Type": "application/json" }).end(JSON.stringify(answer.body ?? {}));
      }, (err) => {
        const msg = err instanceof Error ? err.message : "Internal service error";
        res.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ message: msg }));
      });
    });
  });
  server.listen(port, "127.0.0.1", () => {
    service.syncAllMarks();
  });
  let reconcileTimer = null;
  const scheduleReconcile = () => {
    if (reconcileTimer)
      clearTimeout(reconcileTimer);
    reconcileTimer = setTimeout(() => {
      service.syncAllMarks();
    }, 350);
  };
  const watchDirs = [
    path2.join(os2.homedir(), ".crit", "reviews"),
    path2.join(os2.homedir(), ".crit", "sessions")
  ];
  for (const dir of watchDirs) {
    try {
      if (fs2.existsSync(dir)) {
        fs2.watch(dir, { recursive: true }, scheduleReconcile);
      }
    } catch {
      try {
        if (fs2.existsSync(dir)) {
          fs2.watch(dir, scheduleReconcile);
        }
      } catch {}
    }
  }
  const interval = setInterval(() => {
    service.syncAllMarks();
  }, 20000);
  interval.unref();
};
if (process.env.OPENCHAMBER_SERVICE_PORT) {
  startServer();
}
export {
  createCritServiceHandler
};
