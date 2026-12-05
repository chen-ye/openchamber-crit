import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  GuestStatusRow,
  GuestStatusView,
  MentionsItem,
  ServiceMark,
  ServiceMarkTarget,
} from '@openchamber/sdk';
import type {
  CritComment,
  CritProjectState,
  CritReviewFileData,
  CritRunningSessionFile,
  CritStatusJson,
  StoredReviewSummary,
} from './types.ts';

const CRIT_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  CRIT_NO_UPDATE_CHECK: '1',
  CRIT_NO_INTEGRATION_CHECK: '1',
  NO_COLOR: '1',
};

const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/g;

export const stripAnsi = (value: string): string => value.replace(ANSI_RE, '');

const isLoopbackHost = (host: string): boolean => {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return (
    normalized === '' ||
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === '0.0.0.0' ||
    normalized === '::' ||
    normalized.endsWith('.localhost')
  );
};

export const isLoopbackUrl = (rawUrl: string): boolean => {
  try {
    return isLoopbackHost(new URL(rawUrl).hostname);
  } catch {
    return false;
  }
};

export const buildDaemonUrl = (port: number | null | undefined, host?: string | null): string | null => {
  if (!port) return null;
  if (host && !isLoopbackHost(host)) {
    const cleanHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
    return `http://${cleanHost}:${port}`;
  }
  return `http://localhost:${port}`;
};

export const truncate = (value: string, max: number): string => {
  const clean = value.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  if (max <= 1) return clean.slice(0, max);
  return `${clean.slice(0, max - 1)}…`;
};

export const formatCommentLocation = (comment: CritComment): string => {
  if (comment.scope === 'review' || !comment.path) return 'General';
  if (comment.scope === 'file' || !comment.start_line || comment.start_line <= 0) {
    return comment.path;
  }
  const end = comment.end_line && comment.end_line > comment.start_line ? `-${comment.end_line}` : '';
  return `${comment.path}:${comment.start_line}${end}`;
};

export const parseReviewFile = (raw: string): {
  comments: CritComment[];
  round: number;
  shareUrl: string | null;
  branch: string;
} => {
  const data = JSON.parse(raw) as CritReviewFileData;
  const comments: CritComment[] = [];

  for (const rc of data.review_comments ?? []) {
    comments.push({
      id: rc.id,
      scope: 'review',
      body: rc.body,
      author: rc.author,
      resolved: rc.resolved === true,
      replies: rc.replies,
    });
  }

  const fileEntries = Object.entries(data.files ?? {}).sort(([a], [b]) => a.localeCompare(b));
  for (const [filePath, fileData] of fileEntries) {
    for (const fc of fileData.comments ?? []) {
      const startLine = fc.start_line ?? 0;
      const scope = startLine > 0 ? 'line' : 'file';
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
        replies: fc.replies,
      });
    }
  }

  return {
    comments,
    round: typeof data.review_round === 'number' && data.review_round > 0 ? data.review_round : 1,
    shareUrl: typeof data.share_url === 'string' && data.share_url.length > 0 ? data.share_url : null,
    branch: typeof data.branch === 'string' ? data.branch : '',
  };
};

export const parseResumeList = (
  stdout: string,
  cwd: string,
  homeDir = os.homedir(),
  sessionsById = new Map<string, CritRunningSessionFile>(),
): StoredReviewSummary[] => {
  const lines = stripAnsi(stdout).split(/\r?\n/);
  const items: StoredReviewSummary[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const header = lines[i];
    if (!header) continue;
    const match = /^ {2}([a-f0-9]{6,32})\s{2,}(.+)$/.exec(header);
    if (!match) continue;
    const id = match[1]!;
    const branch = match[2]!.trim();

    let directory: string | null = null;
    let age = '';
    let openCount = 0;

    const metaLine = lines[i + 1];
    if (metaLine && /^ {4}\S/.test(metaLine)) {
      const parts = metaLine.trim().split(' · ').map((p) => p.trim());
      const rawDir = parts[0] ?? '';
      if (rawDir === 'current directory') {
        directory = cwd;
      } else if (rawDir === '~') {
        directory = homeDir;
      } else if (rawDir.startsWith('~/')) {
        directory = path.join(homeDir, rawDir.slice(2));
      } else if (rawDir.startsWith('/')) {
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

    const reviewFile = path.join(homeDir, '.crit', 'reviews', id, 'review.json');
    let round = 1;
    try {
      if (fs.existsSync(reviewFile)) {
        const parsed = parseReviewFile(fs.readFileSync(reviewFile, 'utf8'));
        round = parsed.round;
        const actualOpen = parsed.comments.filter((c) => !c.resolved).length;
        openCount = actualOpen;
      }
    } catch {
      // Keep parsed CLI count if file is mid-write.
    }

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
      url: buildDaemonUrl(port, runningSession?.host),
    });
  }

  return items;
};

export const formatCritError = (raw: string): string => {
  const clean = stripAnsi(raw).trim();
  if (!clean) return 'Crit command failed.';
  if (clean.includes('refusing unauthenticated network exposure')) {
    return 'Crit refused to start: ~/.crit.config.json exposes host/public_url without --allow-unauthenticated-network.';
  }
  if (clean.includes('ENOENT')) {
    return 'crit binary not found on PATH. Install from https://github.com/tomasz-tomczyk/crit';
  }
  const firstLines = clean
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 2)
    .join(' ');
  return truncate(firstLines, 260);
};

export { buildGenerateStoryPrompt } from './prompts.ts';

export const formatInstructions = (state: CritProjectState): string => {
  if (!state.critAvailable || state.unresolvedCount <= 0) return '';
  const branchLabel = state.branch ? ` on branch ${state.branch}` : '';
  return `Active Crit review${branchLabel} (round ${state.round}): ${state.unresolvedCount} unresolved comment(s). Run \`crit comments --json\` to inspect them and \`crit comment --reply-to <id> '...'\` to reply (do not pass --resolve unless the user asks).`;
};

export const formatStatusView = (
  state: CritProjectState,
  options?: { allowUnauthenticatedNetwork?: boolean },
): GuestStatusView => {
  if (!state.critAvailable) {
    return {
      rows: [
        {
          kind: 'note',
          id: 'crit-missing',
          text: 'crit CLI not found on PATH. Install crit to start reviews.',
          tone: 'warning',
        },
      ],
      controls: [{ kind: 'button', id: 'refresh', label: 'Refresh' }],
    };
  }

  const allowUnauth = Boolean(options?.allowUnauthenticatedNetwork);
  const rows: GuestStatusRow[] = [];

  if (state.lastError) {
    rows.push({
      kind: 'note',
      id: 'crit-error',
      text: truncate(state.lastError, 280),
      tone: 'error',
    });
  }

  const reviewDot = state.daemonRunning
    ? state.unresolvedCount > 0
      ? 'warning'
      : 'success'
    : state.unresolvedCount > 0
      ? 'warning'
      : 'muted';

  const reviewBadge = state.daemonRunning
    ? { label: `Round ${state.round}`, tone: 'info' as const }
    : state.reviewFileExists
      ? { label: `Round ${state.round}`, tone: 'default' as const }
      : { label: 'Idle', tone: 'muted' as const };

  rows.push({
    kind: 'line',
    id: 'crit-daemon',
    label: state.branch ? truncate(state.branch, 32) : 'Crit review',
    icon: 'chat-check',
    dot: reviewDot,
    badge: reviewBadge,
    content: state.daemonUrl
      ? {
          kind: 'chips',
          chips: [
            {
              id: 'open-ui',
              label: state.daemonPort ? `:${state.daemonPort}` : 'Open UI',
              tone: 'accent',
              url: state.daemonUrl,
            },
          ],
        }
      : {
          kind: 'text',
          text: state.reviewFileExists ? 'Daemon stopped' : 'No active review',
          tone: 'muted',
        },
    actions: [
      state.daemonRunning
        ? {
            kind: 'button',
            id: 'stop',
            label: 'Stop',
            variant: 'outline',
          }
        : {
            kind: 'button',
            id: 'start',
            label: 'Start',
            variant: 'default',
          },
    ],
  });

  const openTone =
    state.unresolvedCount > 0
      ? 'warning'
      : state.reviewFileExists
        ? 'success'
        : 'muted';

  const commentActions: NonNullable<Extract<GuestStatusRow, { kind: 'line' }>['actions']> = [];
  if (state.reviewFileExists && (state.unresolvedCount > 0 || state.resolvedCount > 0)) {
    commentActions.push({
      kind: 'button',
      id: 'clear',
      label: 'Clear',
      variant: 'destructive',
      confirm: 'Clear all Crit comments?',
    });
  }

  rows.push({
    kind: 'line',
    id: 'crit-comments-summary',
    label: 'Comments',
    icon: 'chat-3',
    value: `${state.unresolvedCount} open`,
    valueTone: openTone,
    content:
      state.resolvedCount > 0
        ? { kind: 'text', text: `${state.resolvedCount} resolved`, tone: 'muted' }
        : undefined,
    actions: commentActions.length > 0 ? commentActions : undefined,
  });

  const unresolved = state.comments.filter((c) => !c.resolved);
  const previewLimit = 5;
  for (let i = 0; i < Math.min(unresolved.length, previewLimit); i += 1) {
    const comment = unresolved[i]!;
    const loc = formatCommentLocation(comment);
    const safeId = `comment-${i}-${comment.id.toLowerCase().replace(/[^a-z0-9-]/g, '-')}`.slice(0, 40);
    rows.push({
      kind: 'line',
      id: safeId,
      label: truncate(loc, 36),
      dot: 'warning',
      content: {
        kind: 'text',
        text: truncate(comment.body, 120),
      },
      tooltip: comment.author ? `${comment.author}: ${comment.body}` : comment.body,
    });
  }

  if (unresolved.length > previewLimit) {
    rows.push({
      kind: 'note',
      id: 'crit-more',
      text: `+${unresolved.length - previewLimit} more open comment(s) — open the Crit panel or run crit comments.`,
      tone: 'muted',
    });
  }

  rows.push({
    kind: 'line',
    id: 'crit-unauth-network',
    label: 'Network exposure',
    icon: 'global',
    content: {
      kind: 'text',
      text: allowUnauth ? 'Allowed (unauthenticated)' : 'Loopback only',
      tone: allowUnauth ? 'warning' : 'muted',
    },
    tooltip:
      'Allow Crit to start when ~/.crit.config.json exposes host or public_url without authentication (sets CRIT_ALLOW_UNAUTHENTICATED_NETWORK=1).',
    actions: [
      {
        kind: 'switch',
        id: 'toggle-unauth-network',
        label: 'Allow unauthenticated network',
        checked: allowUnauth,
      },
    ],
  });

  const controls: GuestStatusView['controls'] = [
    { kind: 'button', id: 'refresh', label: 'Refresh' },
  ];
  if (state.vcs === 'git') {
    controls.push({ kind: 'button', id: 'pull', label: 'Pull PR/MR' });
  }

  return { rows: rows.slice(0, 16), controls };
};

export const formatMentionItems = (
  query: string,
  state: CritProjectState | null,
  storedReviews: StoredReviewSummary[],
): MentionsItem[] => {
  const q = query.trim().toLowerCase();
  const items: MentionsItem[] = [];

  if (state && state.unresolvedCount > 0) {
    const branchText = state.branch || 'current branch';
    const title = truncate(`All unresolved Crit comments (${state.unresolvedCount})`, 120);
    const subtitle = truncate(`Branch ${branchText} · Round ${state.round}`, 120);
    if (
      !q ||
      title.toLowerCase().includes(q) ||
      subtitle.toLowerCase().includes(q) ||
      'all comments'.includes(q)
    ) {
      items.push({
        id: `active:${state.directory ?? ''}`,
        title,
        subtitle,
        url: state.daemonUrl ?? undefined,
      });
    }

    for (const c of state.comments) {
      if (c.resolved) continue;
      const loc = formatCommentLocation(c);
      const titleCandidate = truncate(`${loc} — ${c.body}`, 120);
      const subtitleCandidate = truncate(
        `${c.author ? `${c.author} · ` : ''}${c.id}${c.quote ? ` · "${c.quote}"` : ''}`,
        120,
      );
      if (
        !q ||
        titleCandidate.toLowerCase().includes(q) ||
        subtitleCandidate.toLowerCase().includes(q) ||
        c.body.toLowerCase().includes(q)
      ) {
        items.push({
          id: `comment:${state.reviewFile}:${c.id}`,
          title: titleCandidate,
          subtitle: subtitleCandidate,
          url: state.daemonUrl ?? undefined,
        });
      }
      if (items.length >= 20) return items;
    }
  }

  for (const rev of storedReviews) {
    if (state && rev.reviewFile === state.reviewFile && state.unresolvedCount > 0) continue;
    const title = truncate(`Crit review: ${rev.branch || rev.id}`, 120);
    const dirLabel = rev.directory ?? 'unknown directory';
    const subtitle = truncate(
      `${rev.openCount} open · ${rev.age ? `${rev.age} · ` : ''}${dirLabel}`,
      120,
    );
    if (!q || title.toLowerCase().includes(q) || subtitle.toLowerCase().includes(q)) {
      items.push({
        id: `review:${rev.id}`,
        title,
        subtitle,
        url: rev.url ?? undefined,
      });
    }
    if (items.length >= 20) break;
  }

  return items.slice(0, 20);
};

export const formatCommentsMarkdown = (
  heading: string,
  comments: CritComment[],
  reviewFile?: string,
): string => {
  const unresolved = comments.filter((c) => !c.resolved);
  if (unresolved.length === 0) {
    return `${heading}\n\nNo unresolved comments.`;
  }
  const lines: string[] = [heading];
  if (reviewFile) lines.push(`Review file: ${reviewFile}`);
  lines.push('');

  for (const c of unresolved) {
    const loc = formatCommentLocation(c);
    const meta = [c.id, c.author].filter(Boolean).join(' · ');
    lines.push(`- **${loc}** (${meta})`);
    if (c.quote) {
      lines.push(`  > ${c.quote.replace(/\n+/g, ' ')}`);
    }
    lines.push(`  ${c.body.replace(/\n/g, '\n  ')}`);
    for (const r of c.replies ?? []) {
      lines.push(`  - *${r.author ?? 'Reply'}*: ${r.body.replace(/\n/g, '\n    ')}`);
    }
  }

  return lines.join('\n').slice(0, 15500);
};

export type ComputedMark = {
  key: string;
  target: ServiceMarkTarget;
  mark: ServiceMark;
};

export const buildDesiredMarks = (
  storedReviews: StoredReviewSummary[],
  runningSessions: CritRunningSessionFile[],
): ComputedMark[] => {
  const byKey = new Map<string, ComputedMark>();

  for (const rev of storedReviews) {
    if (!rev.directory || !rev.branch) continue;
    if (rev.openCount <= 0 && !rev.running) continue;
    const key = `${rev.directory}\0${rev.branch}`;
    const text =
      rev.openCount > 0
        ? `${rev.openCount} open Crit comment${rev.openCount === 1 ? '' : 's'}${rev.running ? ' (running)' : ''}`
        : 'Crit review running';
    byKey.set(key, {
      key,
      target: { directory: rev.directory, branch: rev.branch },
      mark: {
        icon: rev.openCount > 0 ? 'chat-3' : 'chat-check',
        tone: rev.openCount > 0 ? 'warning' : 'info',
        text: truncate(text, 200),
      },
    });
  }

  for (const session of runningSessions) {
    if (!session.cwd || !session.branch) continue;
    const key = `${session.cwd}\0${session.branch}`;
    if (byKey.has(key)) continue;
    byKey.set(key, {
      key,
      target: { directory: session.cwd, branch: session.branch },
      mark: {
        icon: 'chat-check',
        tone: 'info',
        text: 'Crit review running',
      },
    });
  }

  return [...byKey.values()];
};

export const execCrit = (
  args: string[],
  cwd: string,
  timeoutMs = 15000,
): Promise<{ code: number; stdout: string; stderr: string }> =>
  new Promise((resolve) => {
    execFile(
      'crit',
      args,
      { cwd, env: CRIT_ENV, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ code: 0, stdout, stderr });
          return;
        }
        const errObj = error as NodeJS.ErrnoException & { code?: number | string };
        const numericCode = typeof errObj.code === 'number' ? errObj.code : 1;
        const extra = errObj.code === 'ENOENT' ? 'ENOENT: crit binary not found' : '';
        resolve({
          code: numericCode,
          stdout: stdout ?? '',
          stderr: [stderr ?? '', extra].filter(Boolean).join('\n'),
        });
      },
    );
  });

export const readRunningSessions = (homeDir = os.homedir()): CritRunningSessionFile[] => {
  const dir = path.join(homeDir, '.crit', 'sessions');
  if (!fs.existsSync(dir)) return [];
  const results: CritRunningSessionFile[] = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as CritRunningSessionFile;
      if (parsed && typeof parsed.pid === 'number' && typeof parsed.port === 'number') {
        try {
          process.kill(parsed.pid, 0);
          results.push(parsed);
        } catch {
          // Stale session file whose PID is no longer alive.
        }
      }
    } catch {
      // Ignore unreadable session files.
    }
  }
  return results;
};

export const resolveCritProjectState = async (
  directory: string,
  lastError: string | null = null,
): Promise<CritProjectState> => {
  const res = await execCrit(['status', '--json'], directory, 8000);
  if (res.code !== 0 && res.stderr.includes('ENOENT')) {
    return {
      directory,
      critAvailable: false,
      vcs: '',
      branch: '',
      daemonRunning: false,
      daemonPort: null,
      daemonUrl: null,
      sessionId: null,
      reviewFile: '',
      reviewFileExists: false,
      round: 1,
      shareUrl: null,
      comments: [],
      unresolvedCount: 0,
      resolvedCount: 0,
      lastError: formatCritError(res.stderr),
    };
  }

  let statusJson: CritStatusJson | null = null;
  try {
    statusJson = JSON.parse(res.stdout) as CritStatusJson;
  } catch {
    return {
      directory,
      critAvailable: true,
      vcs: '',
      branch: '',
      daemonRunning: false,
      daemonPort: null,
      daemonUrl: null,
      sessionId: null,
      reviewFile: '',
      reviewFileExists: false,
      round: 1,
      shareUrl: null,
      comments: [],
      unresolvedCount: 0,
      resolvedCount: 0,
      lastError: lastError ?? formatCritError(res.stderr || res.stdout),
    };
  }

  const runningSession = statusJson.sessions?.[0] ?? null;
  const daemonRunning = Boolean(statusJson.daemon?.running);
  const daemonPort = statusJson.daemon?.port ?? runningSession?.port ?? null;
  const sessionId = runningSession?.id ?? null;
  const sessionFile =
    daemonRunning && sessionId
      ? readRunningSessions().find((s) => path.basename(s.review_path || '') === sessionId)
      : undefined;
  const daemonUrl = daemonRunning ? buildDaemonUrl(daemonPort, sessionFile?.host) : null;
  const reviewFile = statusJson.review_file || runningSession?.review_file || '';
  const reviewFileExists = Boolean(statusJson.review_file_exists || (reviewFile && fs.existsSync(reviewFile)));

  let comments: CritComment[] = [];
  let round = 1;
  let shareUrl: string | null = null;
  if (reviewFile && fs.existsSync(reviewFile)) {
    try {
      const parsed = parseReviewFile(fs.readFileSync(reviewFile, 'utf8'));
      comments = parsed.comments;
      round = parsed.round;
      shareUrl = parsed.shareUrl;
    } catch {
      // Fallback to crit comments --json if direct read failed.
    }
  }

  const unresolvedCount = comments.filter((c) => !c.resolved).length;
  const resolvedCount = comments.filter((c) => c.resolved).length;

  return {
    directory,
    critAvailable: true,
    vcs: statusJson.vcs || '',
    branch: statusJson.branch || '',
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
    lastError,
  };
};

export const listStoredReviews = async (cwd: string): Promise<StoredReviewSummary[]> => {
  const sessions = readRunningSessions();
  const byId = new Map<string, CritRunningSessionFile>();
  for (const s of sessions) {
    const id = path.basename(s.review_path || '');
    if (id) byId.set(id, s);
  }
  const res = await execCrit(['resume', '--list'], cwd, 8000);
  if (res.code !== 0) return [];
  return parseResumeList(res.stdout, cwd, os.homedir(), byId);
};

export const startCritProcess = async (
  directory: string,
  args: string[],
  dataDir: string,
  options?: { allowUnauthenticatedNetwork?: boolean },
): Promise<{ ok: true; url: string | null; sessionId: string | null; port: number | null } | { ok: false; message: string }> => {
  const logPath = path.join(dataDir, 'last-start.log');
  fs.mkdirSync(dataDir, { recursive: true });
  const fd = fs.openSync(logPath, 'w');

  let exited = false;
  let exitCode: number | null = null;

  const env: NodeJS.ProcessEnv = options?.allowUnauthenticatedNetwork
    ? { ...CRIT_ENV, CRIT_ALLOW_UNAUTHENTICATED_NETWORK: '1' }
    : CRIT_ENV;

  const child = spawn('crit', args, {
    cwd: directory,
    env,
    detached: true,
    stdio: ['ignore', fd, fd],
  });
  fs.closeSync(fd);

  child.on('exit', (code) => {
    exited = true;
    exitCode = code;
  });
  child.on('error', () => {
    exited = true;
    exitCode = 1;
  });
  child.unref();

  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 150));

    let logText = '';
    try {
      logText = fs.readFileSync(logPath, 'utf8');
    } catch {
      // ignore
    }

    const urlMatch = /(?:Started|Connected to)(?: existing)? crit daemon at (https?:\/\/\S+)(?: \(session ([a-f0-9]+))?/i.exec(stripAnsi(logText));
    if (urlMatch) {
      const rawUrl = urlMatch[1]!;
      const sessionId = urlMatch[2] ?? null;
      const sessions = sessionId ? readRunningSessions() : [];
      const matchedSession = sessionId
        ? sessions.find((s) => path.basename(s.review_path || '') === sessionId)
        : undefined;
      const portMatch = /:(\d+)/.exec(rawUrl);
      const port = matchedSession?.port ?? (portMatch ? Number(portMatch[1]) : null);
      const resolvedUrl = isLoopbackUrl(rawUrl)
        ? buildDaemonUrl(port, matchedSession?.host) ?? rawUrl
        : rawUrl;
      return {
        ok: true,
        url: resolvedUrl,
        sessionId,
        port,
      };
    }

    if (exited) {
      if (exitCode === 0) {
        const state = await resolveCritProjectState(directory);
        return {
          ok: true,
          url: state.daemonUrl,
          sessionId: state.sessionId,
          port: state.daemonPort,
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
      port: state.daemonPort,
    };
  }

  let tailLog = '';
  try {
    tailLog = fs.readFileSync(logPath, 'utf8');
  } catch {
    // ignore
  }
  return {
    ok: false,
    message: tailLog.trim() ? formatCritError(tailLog) : 'Timed out waiting for Crit daemon to start.',
  };
};
