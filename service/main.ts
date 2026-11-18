import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  createServiceHost,
  MENTIONS_RESOLVE_PATH,
  MENTIONS_SEARCH_PATH,
  OPENCHAMBER_SERVICE_DATA_DIR,
  SERVICE_MARKS_MAX,
  type MentionsResolveRequest,
  type MentionsSearchRequest,
  type ServiceHost,
} from '@openchamber/sdk';
import {
  buildDesiredMarks,
  execCrit,
  formatCommentsMarkdown,
  formatCritError,
  formatInstructions,
  formatMentionItems,
  formatStatusView,
  listStoredReviews,
  parseReviewFile,
  readRunningSessions,
  resolveCritProjectState,
  startCritProcess,
  type ComputedMark,
} from '../src/crit-cli.ts';
import type {
  CritPanelState,
  CritProjectState,
  CritServicePrefs,
  StoredReviewSummary,
} from '../src/types.ts';

type JsonResult = {
  status: number;
  body: unknown;
};

const loadPrefs = (dataDir: string): CritServicePrefs => {
  try {
    const raw = fs.readFileSync(path.join(dataDir, 'prefs.json'), 'utf8');
    const parsed = JSON.parse(raw) as Partial<CritServicePrefs>;
    return {
      allowUnauthenticatedNetwork: parsed.allowUnauthenticatedNetwork === true,
    };
  } catch {
    return { allowUnauthenticatedNetwork: false };
  }
};

const savePrefs = (dataDir: string, prefs: CritServicePrefs): void => {
  fs.mkdirSync(dataDir, { recursive: true });
  const target = path.join(dataDir, 'prefs.json');
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(prefs, null, 2));
  fs.renameSync(tmp, target);
};

export const createCritServiceHandler = (options: {
  host: Pick<ServiceHost, 'setInstructions' | 'setMark' | 'emit'> | null;
  dataDir: string;
}) => {
  const { host, dataDir } = options;

  let prefs = loadPrefs(dataDir);
  const projectStateCache = new Map<string, CritProjectState>();
  const lastErrorByDir = new Map<string, string | null>();
  const lastInstructionsByDir = new Map<string, string>();
  const lastMarksByKey = new Map<string, ComputedMark>();
  let cachedStoredReviews: StoredReviewSummary[] = [];
  let lastStoredAt = 0;

  const syncInstructionsForState = async (state: CritProjectState) => {
    if (!host || !state.directory) return;
    const nextText = formatInstructions(state);
    const prevText = lastInstructionsByDir.get(state.directory) ?? '';
    if (nextText === prevText) return;
    lastInstructionsByDir.set(state.directory, nextText);
    try {
      await host.setInstructions(state.directory, nextText);
    } catch {
      // Host may reject if capability is not yet approved or callback is unavailable.
    }
  };

  const syncAllMarks = async () => {
    if (!host) return;
    const baseDir = [...projectStateCache.keys()][0] ?? os.homedir();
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
        } catch {
          // Ignore host mark refusal.
        }
      }
    }

    for (const next of desired) {
      const prev = lastMarksByKey.get(next.key);
      if (
        prev &&
        prev.mark.icon === next.mark.icon &&
        prev.mark.tone === next.mark.tone &&
        prev.mark.text === next.mark.text
      ) {
        continue;
      }
      lastMarksByKey.set(next.key, next);
      try {
        await host.setMark(next.target, next.mark);
      } catch {
        // Ignore host mark refusal.
      }
    }
  };

  const refreshDirectory = async (directory: string): Promise<CritProjectState> => {
    const state = await resolveCritProjectState(directory, lastErrorByDir.get(directory) ?? null);
    projectStateCache.set(directory, state);
    void syncInstructionsForState(state);
    return state;
  };

  const refreshStored = async (cwd: string): Promise<StoredReviewSummary[]> => {
    if (Date.now() - lastStoredAt < 3000 && cachedStoredReviews.length > 0) {
      return cachedStoredReviews;
    }
    const stored = await listStoredReviews(cwd);
    cachedStoredReviews = stored;
    lastStoredAt = Date.now();
    return stored;
  };

  const emitStateChanged = async (directory: string | null) => {
    if (!host) return;
    try {
      await host.emit('state-changed', { directory });
    } catch {
      // Ignore if no panel is open.
    }
  };

  const handleRequest = async (
    method: string,
    pathname: string,
    searchParams: URLSearchParams,
    rawBody: string,
  ): Promise<JsonResult> => {
    if (pathname === '/health') {
      return { status: 200, body: {} };
    }

    const parseBody = <T>(): T => {
      if (!rawBody.trim()) return {} as T;
      return JSON.parse(rawBody) as T;
    };

    if (pathname === '/status' && method === 'GET') {
      const directory = searchParams.get('directory');
      if (!directory) {
        return {
          status: 200,
          body: {
            rows: [
              {
                kind: 'note',
                id: 'no-project',
                text: 'Open a project to inspect Crit reviews.',
                tone: 'muted',
              },
            ],
          },
        };
      }
      const state = await refreshDirectory(directory);
      return {
        status: 200,
        body: formatStatusView(state, {
          allowUnauthenticatedNetwork: prefs.allowUnauthenticatedNetwork,
        }),
      };
    }

    if (pathname === '/status' && method === 'POST') {
      const body = parseBody<{ id?: string; value?: string; directory?: string }>();
      const directory = searchParams.get('directory') || body.directory;

      if (body.id === 'toggle-unauth-network') {
        prefs = {
          ...prefs,
          allowUnauthenticatedNetwork: body.value === 'on',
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
        return { status: 400, body: { message: 'No project directory is open.' } };
      }

      if (body.id === 'refresh') {
        lastErrorByDir.set(directory, null);
        await refreshDirectory(directory);
        await syncAllMarks();
        await emitStateChanged(directory);
        return { status: 200, body: { ok: true } };
      }

      if (body.id === 'start') {
        lastErrorByDir.set(directory, null);
        const started = await startCritProcess(directory, ['--no-open'], dataDir, {
          allowUnauthenticatedNetwork: prefs.allowUnauthenticatedNetwork,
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

      if (body.id === 'stop') {
        lastErrorByDir.set(directory, null);
        const res = await execCrit(['stop'], directory);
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

      if (body.id === 'pull') {
        lastErrorByDir.set(directory, null);
        const res = await execCrit(['pull'], directory, 20000);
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

      if (body.id === 'clear') {
        lastErrorByDir.set(directory, null);
        const res = await execCrit(['comment', '--clear'], directory);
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

      return { status: 404, body: { message: `Unknown status action: ${body.id ?? ''}` } };
    }

    if (pathname === MENTIONS_SEARCH_PATH && method === 'POST') {
      const req = parseBody<MentionsSearchRequest>();
      const dir = req.directory;
      const state = dir
        ? projectStateCache.get(dir) ?? (await refreshDirectory(dir))
        : null;
      const stored = await refreshStored(dir || os.homedir());
      return {
        status: 200,
        body: {
          items: formatMentionItems(req.query ?? '', state, stored),
        },
      };
    }

    if (pathname === MENTIONS_RESOLVE_PATH && method === 'POST') {
      const req = parseBody<MentionsResolveRequest>();
      const id = req.id ?? '';

      if (id.startsWith('active:')) {
        const dir = id.slice('active:'.length) || [...projectStateCache.keys()][0] || os.homedir();
        const state = await refreshDirectory(dir);
        const heading = `Crit review comments (${state.branch || 'current branch'}, round ${state.round})`;
        return {
          status: 200,
          body: {
            text: formatCommentsMarkdown(heading, state.comments, state.reviewFile),
          },
        };
      }

      if (id.startsWith('comment:')) {
        const rest = id.slice('comment:'.length);
        const sep = rest.lastIndexOf(':');
        const reviewFile = sep >= 0 ? rest.slice(0, sep) : '';
        const commentId = sep >= 0 ? rest.slice(sep + 1) : rest;
        if (reviewFile && fs.existsSync(reviewFile)) {
          const parsed = parseReviewFile(fs.readFileSync(reviewFile, 'utf8'));
          const match = parsed.comments.find((c) => c.id === commentId);
          if (match) {
            return {
              status: 200,
              body: {
                text: formatCommentsMarkdown(`Crit comment ${match.id}`, [match], reviewFile),
              },
            };
          }
        }
        return { status: 200, body: { text: `Crit comment ${commentId} is no longer present.` } };
      }

      if (id.startsWith('review:')) {
        const key = id.slice('review:'.length);
        const reviewFile = path.join(os.homedir(), '.crit', 'reviews', key, 'review.json');
        if (fs.existsSync(reviewFile)) {
          const parsed = parseReviewFile(fs.readFileSync(reviewFile, 'utf8'));
          const heading = `Crit review ${key} (${parsed.branch || 'unknown branch'}, round ${parsed.round})`;
          return {
            status: 200,
            body: {
              text: formatCommentsMarkdown(heading, parsed.comments, reviewFile),
            },
          };
        }
        return { status: 200, body: { text: `Crit review ${key} not found on disk.` } };
      }

      return { status: 404, body: { message: 'Unknown Crit mention id.' } };
    }

    if (pathname === '/state' && method === 'POST') {
      const req = parseBody<{ directory?: string | null }>();
      const directory = req.directory ?? null;
      const project: CritProjectState = directory
        ? await refreshDirectory(directory)
        : {
            directory: null,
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
            lastError: null,
          };
      const storedReviews = await listStoredReviews(directory || os.homedir());
      cachedStoredReviews = storedReviews;
      lastStoredAt = Date.now();
      const payload: CritPanelState = { project, storedReviews, prefs };
      return { status: 200, body: payload };
    }

    if (pathname === '/action/prefs' && method === 'POST') {
      const req = parseBody<Partial<CritServicePrefs> & { directory?: string | null }>();
      prefs = {
        ...prefs,
        allowUnauthenticatedNetwork: req.allowUnauthenticatedNetwork === true,
      };
      savePrefs(dataDir, prefs);
      if (req.directory) {
        lastErrorByDir.set(req.directory, null);
      }
      await emitStateChanged(req.directory ?? null);
      return { status: 200, body: { ok: true, prefs } };
    }

    if (pathname === '/action/review-file' && method === 'POST') {
      const req = parseBody<{ directory?: string | null; path?: string }>();
      const targetPath = req.path?.trim();
      if (!targetPath) {
        return { status: 400, body: { ok: false, message: 'No file path provided.' } };
      }
      const directory = req.directory || path.dirname(targetPath);
      const ext = path.extname(targetPath).toLowerCase();
      const relOrAbs = req.directory && targetPath.startsWith(req.directory + path.sep)
        ? path.relative(req.directory, targetPath)
        : targetPath;

      const args =
        ext === '.html' || ext === '.htm'
          ? ['preview', '--no-open', relOrAbs]
          : ['--no-open', relOrAbs];

      const started = await startCritProcess(directory, args, dataDir, {
        allowUnauthenticatedNetwork: prefs.allowUnauthenticatedNetwork,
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
          message: started.url ? `Crit opened at ${started.url}` : 'Crit review started.',
        },
      };
    }

    if (pathname === '/action/comment' && method === 'POST') {
      const req = parseBody<{
        directory?: string | null;
        path?: string;
        startLine?: number;
        endLine?: number;
        body?: string;
        replyTo?: string;
        resolve?: boolean;
        sessionId?: string | null;
      }>();
      const directory = req.directory;
      const commentBody = req.body?.trim();
      if (!directory) {
        return { status: 400, body: { ok: false, message: 'Open a project before commenting.' } };
      }
      if (!commentBody) {
        return { status: 400, body: { ok: false, message: 'Comment text cannot be empty.' } };
      }

      const args = ['comment'];
      if (req.sessionId) {
        args.push('--session', req.sessionId);
      }

      if (req.replyTo) {
        args.push('--reply-to', req.replyTo);
        if (req.path) args.push('--path', req.path);
        if (req.resolve) args.push('--resolve');
        args.push(commentBody);
      } else if (req.path) {
        const cleanPath = req.path.startsWith(directory + path.sep)
          ? path.relative(directory, req.path)
          : req.path;
        if (req.startLine && req.startLine > 0) {
          const end = req.endLine && req.endLine > req.startLine ? `-${req.endLine}` : '';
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
          body: { ok: false, message: formatCritError(res.stderr || res.stdout) },
        };
      }

      lastErrorByDir.set(directory, null);
      await refreshDirectory(directory);
      await syncAllMarks();
      await emitStateChanged(directory);
      return { status: 200, body: { ok: true, message: 'Crit comment saved.' } };
    }

    if (pathname === '/action/resume' && method === 'POST') {
      const req = parseBody<{ sessionId?: string; directory?: string | null }>();
      if (!req.sessionId) {
        return { status: 400, body: { ok: false, message: 'Missing session ID.' } };
      }
      const cwd = req.directory || os.homedir();
      const started = await startCritProcess(cwd, ['resume', req.sessionId, '--no-open'], dataDir, {
        allowUnauthenticatedNetwork: prefs.allowUnauthenticatedNetwork,
      });
      if (!started.ok) {
        return { status: 400, body: { ok: false, message: started.message } };
      }
      if (req.directory) await refreshDirectory(req.directory);
      await syncAllMarks();
      await emitStateChanged(req.directory ?? null);
      return {
        status: 200,
        body: { ok: true, url: started.url, message: 'Crit review resumed.' },
      };
    }

    if (pathname === '/action/stop' && method === 'POST') {
      const req = parseBody<{ directory?: string | null }>();
      const cwd = req.directory || os.homedir();
      const res = await execCrit(['stop'], cwd);
      if (res.code !== 0) {
        return { status: 400, body: { ok: false, message: formatCritError(res.stderr || res.stdout) } };
      }
      if (req.directory) await refreshDirectory(req.directory);
      await syncAllMarks();
      await emitStateChanged(req.directory ?? null);
      return { status: 200, body: { ok: true, message: 'Crit daemon stopped.' } };
    }

    if (pathname === '/action/pull' && method === 'POST') {
      const req = parseBody<{ directory?: string | null }>();
      if (!req.directory) {
        return { status: 400, body: { ok: false, message: 'Open a project first.' } };
      }
      const res = await execCrit(['pull'], req.directory, 20000);
      if (res.code !== 0) {
        return { status: 400, body: { ok: false, message: formatCritError(res.stderr || res.stdout) } };
      }
      await refreshDirectory(req.directory);
      await syncAllMarks();
      await emitStateChanged(req.directory);
      return { status: 200, body: { ok: true, message: 'Pulled PR/MR comments into Crit.' } };
    }

    if (pathname === '/action/push' && method === 'POST') {
      const req = parseBody<{ directory?: string | null }>();
      if (!req.directory) {
        return { status: 400, body: { ok: false, message: 'Open a project first.' } };
      }
      const res = await execCrit(['push'], req.directory, 20000);
      if (res.code !== 0) {
        return { status: 400, body: { ok: false, message: formatCritError(res.stderr || res.stdout) } };
      }
      return { status: 200, body: { ok: true, message: 'Pushed Crit comments to PR/MR.' } };
    }

    if (pathname === '/action/start' && method === 'POST') {
      const req = parseBody<{ directory?: string | null }>();
      if (!req.directory) {
        return { status: 400, body: { ok: false, message: 'Open a project first.' } };
      }
      lastErrorByDir.set(req.directory, null);
      const started = await startCritProcess(req.directory, ['--no-open'], dataDir, {
        allowUnauthenticatedNetwork: prefs.allowUnauthenticatedNetwork,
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
        body: { ok: true, url: started.url, message: 'Crit review started.' },
      };
    }

    return { status: 404, body: { message: 'Not found' } };
  };

  return {
    handleRequest,
    syncAllMarks,
    refreshDirectory,
  };
};

const startServer = () => {
  const token = process.env.OPENCHAMBER_SERVICE_TOKEN;
  const port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
  const dataDir =
    process.env[OPENCHAMBER_SERVICE_DATA_DIR] ||
    path.join(os.homedir(), '.local', 'share', 'crit-openchamber-service');

  const host = createServiceHost({ env: process.env });
  const service = createCritServiceHandler({ host, dataDir });

  const server = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401).end();
      return;
    }

    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      service
        .handleRequest(req.method ?? 'GET', parsedUrl.pathname, parsedUrl.searchParams, body)
        .then(
          (answer) => {
            res
              .writeHead(answer.status, { 'Content-Type': 'application/json' })
              .end(JSON.stringify(answer.body ?? {}));
          },
          (err) => {
            const msg = err instanceof Error ? err.message : 'Internal service error';
            res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ message: msg }));
          },
        );
    });
  });

  server.listen(port, '127.0.0.1', () => {
    void service.syncAllMarks();
  });

  let reconcileTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleReconcile = () => {
    if (reconcileTimer) clearTimeout(reconcileTimer);
    reconcileTimer = setTimeout(() => {
      void service.syncAllMarks();
    }, 350);
  };

  const watchDirs = [
    path.join(os.homedir(), '.crit', 'reviews'),
    path.join(os.homedir(), '.crit', 'sessions'),
  ];
  for (const dir of watchDirs) {
    try {
      if (fs.existsSync(dir)) {
        fs.watch(dir, { recursive: true }, scheduleReconcile);
      }
    } catch {
      // Recursive fs.watch may not be supported on some Linux kernels/subtrees; fallback timer covers it.
      try {
        if (fs.existsSync(dir)) {
          fs.watch(dir, scheduleReconcile);
        }
      } catch {
        // Ignore watch errors.
      }
    }
  }

  const interval = setInterval(() => {
    void service.syncAllMarks();
  }, 20000);
  interval.unref();
};

if (process.env.OPENCHAMBER_SERVICE_PORT) {
  startServer();
}
