import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { guestStatusViewSchema } from '@openchamber/sdk/schemas';
import {
  buildDaemonUrl,
  buildDesiredMarks,
  buildGenerateStoryPrompt,
  formatCommentsMarkdown,
  formatCritError,
  formatInstructions,
  formatMentionItems,
  formatStatusView,
  isLoopbackUrl,
  parseResumeList,
  parseReviewFile,
} from '../src/crit-cli.ts';
import { createCritServiceHandler } from '../service/main.ts';
import type { CritProjectState, CritRunningSessionFile, StoredReviewSummary } from '../src/types.ts';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crit-ext-test-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('parseReviewFile', () => {
  test('extracts review, file, and line comments with resolved status', () => {
    const raw = JSON.stringify({
      branch: 'feat/auth',
      review_round: 2,
      share_url: 'https://crit.md/r/abc',
      review_comments: [
        { id: 'r_1', body: 'Overall looks solid', author: 'Chen', resolved: false },
        { id: 'r_2', body: 'Already fixed', resolved: true },
      ],
      files: {
        'src/a.ts': {
          comments: [
            {
              id: 'c_1',
              start_line: 10,
              end_line: 14,
              body: 'Handle null token',
              quote: 'token.trim()',
              author: 'Chen',
              replies: [{ id: 'rp_1', body: 'Added guard', author: 'Agent' }],
            },
            {
              id: 'c_2',
              start_line: 0,
              end_line: 0,
              body: 'Split this module',
            },
          ],
        },
      },
    });

    const parsed = parseReviewFile(raw);
    expect(parsed.branch).toBe('feat/auth');
    expect(parsed.round).toBe(2);
    expect(parsed.shareUrl).toBe('https://crit.md/r/abc');
    expect(parsed.comments).toHaveLength(4);
    expect(parsed.comments[0]?.scope).toBe('review');
    expect(parsed.comments[0]?.resolved).toBe(false);
    expect(parsed.comments[1]?.resolved).toBe(true);
    expect(parsed.comments[2]?.scope).toBe('line');
    expect(parsed.comments[2]?.replies).toHaveLength(1);
    expect(parsed.comments[3]?.scope).toBe('file');
  });
});

describe('parseResumeList', () => {
  test('parses directories, ages, open counts, and running sessions', () => {
    const sample = [
      'Reviews you can resume: 2',
      '  34ef0e1f263e  feat/auth-flow',
      '    current directory · 45d ago · 17 open comments',
      '  00c09917b262  fix/parser-edge-case',
      '    ~/Projects/app · 50d ago',
      '',
      'Resume one with: crit resume <id>',
    ].join('\n');

    const sessions = new Map<string, CritRunningSessionFile>([
      [
        '00c09917b262',
        {
          pid: process.pid,
          port: 41234,
          host: '127.0.0.1',
          cwd: '/home/test/Projects/app',
          branch: 'fix/parser-edge-case',
          review_path: '/home/test/.crit/reviews/00c09917b262',
          started_at: '2026-11-14T00:00:00Z',
        },
      ],
    ]);

    const items = parseResumeList(sample, '/work/repo', '/home/test', sessions);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      id: '34ef0e1f263e',
      branch: 'feat/auth-flow',
      directory: '/work/repo',
      age: '45d ago',
      openCount: 17,
      running: false,
    });
    expect(items[1]).toMatchObject({
      id: '00c09917b262',
      branch: 'fix/parser-edge-case',
      directory: '/home/test/Projects/app',
      age: '50d ago',
      openCount: 0,
      running: true,
      port: 41234,
      url: 'http://localhost:41234',
    });
  });
});

describe('formatters', () => {
  const baseState: CritProjectState = {
    directory: '/repo',
    critAvailable: true,
    vcs: 'git',
    branch: 'feat/crit-ext',
    daemonRunning: true,
    daemonPort: 45123,
    daemonUrl: 'http://localhost:45123',
    sessionId: 'abc123',
    reviewFile: '/home/test/.crit/reviews/abc123/review.json',
    reviewFileExists: true,
    round: 2,
    shareUrl: null,
    comments: [
      { id: 'r_1', scope: 'review', body: 'Check error handling', resolved: false },
      { id: 'c_1', scope: 'line', path: 'src/app.ts', start_line: 12, end_line: 15, body: 'Validate input', resolved: false },
      { id: 'c_2', scope: 'line', path: 'src/app.ts', start_line: 30, end_line: 30, body: 'Done', resolved: true },
    ],
    unresolvedCount: 2,
    resolvedCount: 1,
    lastError: null,
  };

  test('formatInstructions returns empty when zero open comments and concise text when active', () => {
    expect(formatInstructions({ ...baseState, unresolvedCount: 0 })).toBe('');
    const text = formatInstructions(baseState);
    expect(text).toContain('feat/crit-ext');
    expect(text).toContain('2 unresolved comment(s)');
  });

  test('formatStatusView produces <= 16 rows with clickable port chip and comment lines', () => {
    const view = formatStatusView(baseState, { allowUnauthenticatedNetwork: false });
    expect(guestStatusViewSchema.safeParse(view).success).toBe(true);
    expect(view.rows.length).toBeLessThanOrEqual(16);
    expect(guestStatusViewSchema.safeParse(formatStatusView(baseState, { allowUnauthenticatedNetwork: true })).success).toBe(true);
    expect(guestStatusViewSchema.safeParse(formatStatusView({ ...baseState, critAvailable: false })).success).toBe(true);
    expect(guestStatusViewSchema.safeParse(formatStatusView({ ...baseState, daemonRunning: false, daemonUrl: null, daemonPort: null, lastError: 'Boom' })).success).toBe(true);
    expect(view.rows[0]).toMatchObject({
      kind: 'line',
      id: 'crit-daemon',
      content: {
        kind: 'chips',
        chips: [{ id: 'open-ui', label: ':45123', url: 'http://localhost:45123' }],
      },
    });
    expect(view.rows[1]).toMatchObject({
      kind: 'line',
      id: 'crit-comments-summary',
      value: '2 open',
    });
  });

  test('formatMentionItems includes all-open row, specific comments, and respects query', () => {
    const stored: StoredReviewSummary[] = [
      {
        id: 'other1',
        branch: 'other-branch',
        directory: '/other',
        age: '2d ago',
        openCount: 3,
        round: 1,
        reviewFile: '/tmp/other/review.json',
        running: false,
        port: null,
        url: null,
      },
    ];

    const all = formatMentionItems('', baseState, stored);
    expect(all.length).toBe(4);
    expect(all[0]?.id).toBe('active:/repo');
    expect(all[1]?.id).toBe(`comment:${baseState.reviewFile}:r_1`);

    const filtered = formatMentionItems('Validate', baseState, stored);
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.title).toContain('src/app.ts:12-15');
  });

  test('formatCommentsMarkdown formats unresolved comments cleanly', () => {
    const md = formatCommentsMarkdown('Crit review', baseState.comments);
    expect(md).toContain('**General** (r_1)');
    expect(md).toContain('**src/app.ts:12-15** (c_1)');
    expect(md).not.toContain('(c_2)');
  });

  test('buildDesiredMarks emits warning for open reviews and info for running clean reviews', () => {
    const stored: StoredReviewSummary[] = [
      {
        id: 'rev1',
        branch: 'feat/a',
        directory: '/repo-a',
        age: '1h ago',
        openCount: 4,
        round: 1,
        reviewFile: '/tmp/1/review.json',
        running: false,
        port: null,
        url: null,
      },
      {
        id: 'rev2',
        branch: 'feat/b',
        directory: '/repo-b',
        age: '1d ago',
        openCount: 0,
        round: 1,
        reviewFile: '/tmp/2/review.json',
        running: false,
        port: null,
        url: null,
      },
    ];
    const running: CritRunningSessionFile[] = [
      {
        pid: 999,
        port: 40001,
        host: '127.0.0.1',
        cwd: '/repo-c',
        branch: 'feat/c',
        review_path: '/tmp/3',
        started_at: '2026-11-14T00:00:00Z',
      },
    ];

    const marks = buildDesiredMarks(stored, running);
    expect(marks).toHaveLength(2);
    expect(marks[0]?.mark).toMatchObject({ tone: 'warning', text: '4 open Crit comments' });
    expect(marks[1]?.mark).toMatchObject({ tone: 'info', text: 'Crit review running' });
  });

  test('formatCritError summarizes unauthenticated network error concisely', () => {
    const msg = formatCritError('refusing unauthenticated network exposure (public URL "http://example.test")');
    expect(msg).toContain('~/.crit.config.json');
  });

  test('buildGenerateStoryPrompt reflects network exposure preference', () => {
    const plain = buildGenerateStoryPrompt({ allowUnauthenticatedNetwork: false });
    expect(plain).toContain('$crit-story');
    expect(plain).not.toContain('CRIT_ALLOW_UNAUTHENTICATED_NETWORK=1');

    const withNet = buildGenerateStoryPrompt({ allowUnauthenticatedNetwork: true });
    expect(withNet).toContain('$crit-story');
    expect(withNet).toContain('CRIT_ALLOW_UNAUTHENTICATED_NETWORK=1');
  });
  test('isLoopbackUrl and buildDaemonUrl distinguish host-only loopback from LAN/public hosts', () => {
    expect(isLoopbackUrl('http://localhost:45123')).toBe(true);
    expect(isLoopbackUrl('http://127.0.0.1:45123')).toBe(true);
    expect(isLoopbackUrl('http://[::1]:45123')).toBe(true);
    expect(isLoopbackUrl('http://192.168.1.25:45123')).toBe(false);
    expect(isLoopbackUrl('https://crit.tailnet.ts.net')).toBe(false);

    expect(buildDaemonUrl(45123, '127.0.0.1')).toBe('http://localhost:45123');
    expect(buildDaemonUrl(45123, '0.0.0.0')).toBe('http://localhost:45123');
    expect(buildDaemonUrl(45123, '192.168.1.25')).toBe('http://192.168.1.25:45123');
    expect(buildDaemonUrl(45123, 'crit.tailnet.ts.net')).toBe('http://crit.tailnet.ts.net:45123');
    expect(buildDaemonUrl(null, '192.168.1.25')).toBeNull();
  });
});

describe('createCritServiceHandler', () => {
  test('answers /health, /status, /mentions/search, and /mentions/resolve', async () => {
    const dataDir = makeTempDir();
    const handler = createCritServiceHandler({ host: null, dataDir });

    const health = await handler.handleRequest('GET', '/health', new URLSearchParams(), '');
    expect(health.status).toBe(200);

    const noDirStatus = await handler.handleRequest('GET', '/status', new URLSearchParams(), '');
    expect(noDirStatus.status).toBe(200);
    expect((noDirStatus.body as { rows: unknown[] }).rows.length).toBe(1);

    const search = await handler.handleRequest(
      'POST',
      '/mentions/search',
      new URLSearchParams(),
      JSON.stringify({ query: '', directory: null }),
    );
    expect(search.status).toBe(200);
    expect(Array.isArray((search.body as { items: unknown[] }).items)).toBe(true);

    const toggledOn = await handler.handleRequest(
      'POST',
      '/status',
      new URLSearchParams(),
      JSON.stringify({ id: 'toggle-unauth-network', value: 'on' }),
    );
    expect(toggledOn.status).toBe(200);
    expect((toggledOn.body as { prefs: { allowUnauthenticatedNetwork: boolean } }).prefs.allowUnauthenticatedNetwork).toBe(true);

    const persisted = createCritServiceHandler({ host: null, dataDir });
    const stateRes = await persisted.handleRequest('POST', '/state', new URLSearchParams(), JSON.stringify({ directory: null }));
    expect(stateRes.status).toBe(200);
    expect((stateRes.body as { prefs: { allowUnauthenticatedNetwork: boolean } }).prefs.allowUnauthenticatedNetwork).toBe(true);
  });
});
