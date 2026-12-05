import {
  connectHost,
  HostRequestError,
  type GuestDiffItem,
  type GuestItem,
  type HostReadyContext,
} from '@openchamber/sdk';
import { buildGenerateStoryPrompt } from '../src/prompts.ts';
import {
  applyHostReady,
  mountBadge,
  mountBanner,
  mountButton,
  mountCheckbox,
  mountEmpty,
  mountList,
  mountSpinner,
  mountSwitch,
  mountTabs,
  mountTextField,
  type BadgeProps,
  type Handle,
  type ListItem,
} from '@openchamber/sdk/ui';
import type {
  CritComment,
  CritPanelState,
  CritServicePrefs,
  StoredReviewSummary,
} from '../src/types.ts';

const host = connectHost();
const root = document.querySelector<HTMLElement>('#root')!;

let ctx: HostReadyContext | null = null;
let directory: string | null = null;
let state: CritPanelState | null = null;
let loading = false;
let busyAction = false;
let errorBanner: string | null = null;

let activeTab: 'comments' | 'new' | 'reviews' = 'comments';
let showResolved = false;
let selectedCommentId: string | null = null;
let replyDraft = '';

let newCommentPath = '';
let newCommentLine = '';
let newCommentBody = '';

let diffDraft = '';
let diffSubmitting = false;
let diffError: string | null = null;

const formatLoc = (c: CritComment): string => {
  if (c.scope === 'review' || !c.path) return 'General';
  if (c.scope === 'file' || !c.start_line || c.start_line <= 0) return c.path;
  const end = c.end_line && c.end_line > c.start_line ? `-${c.end_line}` : '';
  return `${c.path}:${c.start_line}${end}`;
};

const formatDiffItemTarget = (item: GuestDiffItem): string => {
  if (!item.startLine || item.startLine <= 0) return item.path;
  const end = item.endLine && item.endLine > item.startLine ? `-${item.endLine}` : '';
  return `${item.path}:${item.startLine}${end}`;
};

const isLoopbackUrl = (rawUrl: string): boolean => {
  try {
    const { hostname } = new URL(rawUrl);
    const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
    return (
      normalized === 'localhost' ||
      normalized === '127.0.0.1' ||
      normalized === '::1' ||
      normalized === '0.0.0.0' ||
      normalized === '::' ||
      normalized.endsWith('.localhost')
    );
  } catch {
    return false;
  }
};

const isPhoneHostOnlyUrl = (rawUrl: string | null | undefined): boolean =>
  Boolean(rawUrl && ctx?.device?.formFactor === 'phone' && isLoopbackUrl(rawUrl));

const openCritUiUrl = async (rawUrl: string): Promise<void> => {
  if (isPhoneHostOnlyUrl(rawUrl)) {
    await host.toast({
      kind: 'info',
      message: `Crit UI (${rawUrl}) is host-only (loopback). Configure host/public_url in ~/.crit.config.json to open it on your phone.`,
    });
    return;
  }
  await host.openUrl(rawUrl);
};

const isDiffCommentDialog = (ready: HostReadyContext | null): ready is HostReadyContext & { item: GuestDiffItem } =>
  Boolean(ready && ready.item && ready.item.kind === 'diff');

const callService = async <T>(path: string, body: unknown): Promise<T> => {
  const res = await host.serviceRequest({
    method: 'POST',
    path,
    body: JSON.stringify(body),
  });
  const parsed = JSON.parse(res.body || '{}') as T & { message?: string; ok?: boolean };
  if (res.status >= 400) {
    throw new Error(parsed.message || `Request failed (${res.status})`);
  }
  return parsed;
};

const loadState = async () => {
  loading = true;
  errorBanner = null;
  render();
  try {
    state = await callService<CritPanelState>('/state', { directory });
    if (state.project.lastError) {
      errorBanner = state.project.lastError;
    }
  } catch (err) {
    errorBanner = err instanceof Error ? err.message : 'Unable to reach Crit service.';
  } finally {
    loading = false;
    render();
  }
};

const attachCommentToChat = async (c: CritComment) => {
  const loc = formatLoc(c);
  const lines = [`Crit comment (${c.id}) on ${loc}`];
  if (c.author) lines.push(`Author: ${c.author}`);
  if (c.quote) lines.push(`> ${c.quote}`);
  lines.push('', c.body);
  for (const r of c.replies ?? []) {
    lines.push('', `- ${r.author ?? 'Reply'}: ${r.body}`);
  }
  await host.attach({
    providerId: 'crit',
    id: `comment:${c.id}`,
    title: `${loc} — ${c.body.slice(0, 80)}`,
    url: state?.project.daemonUrl ?? 'https://crit.md',
    text: lines.join('\n'),
    author: c.author,
  });
  await host.toast({ kind: 'success', message: 'Attached Crit comment to chat.' });
};

const attachAllUnresolvedToChat = async () => {
  if (!state) return;
  const open = state.project.comments.filter((c) => !c.resolved);
  if (open.length === 0) {
    await host.toast({ kind: 'info', message: 'No unresolved Crit comments to attach.' });
    return;
  }
  const lines = [
    `Crit review (${state.project.branch || 'current branch'}, round ${state.project.round})`,
    state.project.reviewFile ? `Review file: ${state.project.reviewFile}` : '',
    '',
    ...open.map((c) => `- **${formatLoc(c)}** (${c.id}${c.author ? ` · ${c.author}` : ''}): ${c.body}`),
  ].filter(Boolean);

  await host.attach({
    providerId: 'crit',
    id: `review:${state.project.branch || 'active'}`,
    title: `${open.length} open Crit comment${open.length === 1 ? '' : 's'}`,
    url: state.project.daemonUrl ?? 'https://crit.md',
    text: lines.join('\n'),
  });
  await host.toast({ kind: 'success', message: `Attached ${open.length} open comment(s) to chat.` });
};

const triggerGenerateStory = async () => {
  const promptText = buildGenerateStoryPrompt({
    allowUnauthenticatedNetwork: state?.prefs.allowUnauthenticatedNetwork === true,
  });
  try {
    const result = await host.prompt({ text: promptText, send: true });
    if (result.sent === 'sent') {
      await host.toast({ kind: 'success', message: 'Started Crit story generation in chat.' });
      return;
    }
    await host.compose({ text: promptText, mode: 'replace' });
    await host.toast({ kind: 'info', message: 'Placed $crit-story prompt in the composer.' });
  } catch (err) {
    if (err instanceof HostRequestError && err.code === 'SESSION_BUSY') {
      await host.compose({ text: promptText, mode: 'replace' });
      await host.toast({
        kind: 'info',
        message: 'Session is busy — placed $crit-story prompt in the composer.',
      });
      return;
    }
    if (err instanceof HostRequestError && err.code === 'NO_SESSION') {
      await host.toast({
        kind: 'info',
        message: 'Open a chat session first to generate a Crit story.',
      });
      return;
    }
    errorBanner = err instanceof Error ? err.message : 'Could not send story prompt.';
    render();
  }
};

const renderDiffDialog = (item: GuestDiffItem) => {
  root.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'cr-dialog';

  const head = document.createElement('div');
  head.className = 'cr-row-between';
  const title = document.createElement('h2');
  title.className = 'cr-title';
  title.textContent = 'Comment in Crit';
  head.appendChild(title);

  const badgeSlot = document.createElement('span');
  mountBadge(badgeSlot, { label: item.side === 'deletions' ? 'Base' : 'Head', tone: 'info' });
  head.appendChild(badgeSlot);
  wrap.appendChild(head);

  const pill = document.createElement('div');
  pill.className = 'cr-target-pill';
  pill.textContent = formatDiffItemTarget(item);
  wrap.appendChild(pill);

  if (diffError) {
    const errSlot = document.createElement('div');
    mountBanner(errSlot, {
      tone: 'error',
      title: 'Could not save comment',
      body: diffError,
    });
    wrap.appendChild(errSlot);
  }

  const fieldSlot = document.createElement('div');
  const field = mountTextField(fieldSlot, {
    label: 'Comment',
    value: diffDraft,
    multiline: true,
    rows: 4,
    placeholder: 'Leave feedback for Crit…',
    disabled: diffSubmitting,
    onChange: (val) => {
      diffDraft = val;
      field.update({ value: val });
      submitBtn.update({ disabled: diffSubmitting || !diffDraft.trim() });
    },
  });
  wrap.appendChild(fieldSlot);

  const footer = document.createElement('div');
  footer.className = 'cr-footer-end';

  const cancelSlot = document.createElement('span');
  mountButton(cancelSlot, {
    label: 'Cancel',
    variant: 'outline',
    disabled: diffSubmitting,
    onClick: () => {
      void host.close();
    },
  });
  footer.appendChild(cancelSlot);

  const submitSlot = document.createElement('span');
  const submitBtn = mountButton(submitSlot, {
    label: 'Add Crit Comment',
    variant: 'default',
    loading: diffSubmitting,
    disabled: diffSubmitting || !diffDraft.trim(),
    onClick: () => {
      if (!diffDraft.trim() || diffSubmitting) return;
      diffSubmitting = true;
      diffError = null;
      render();
      void callService<{ ok: boolean }>('/action/comment', {
        directory: item.directory ?? directory,
        path: item.path,
        startLine: item.startLine,
        endLine: item.endLine,
        body: diffDraft.trim(),
      })
        .then(async () => {
          diffDraft = '';
          diffSubmitting = false;
          await host.toast({
            kind: 'success',
            message: `Added Crit comment on ${formatDiffItemTarget(item)}.`,
          });
          await host.close();
        })
        .catch((err) => {
          diffSubmitting = false;
          diffError = err instanceof Error ? err.message : 'Failed to add comment.';
          render();
        });
    },
  });
  footer.appendChild(submitSlot);
  wrap.appendChild(footer);

  root.appendChild(wrap);
  requestAnimationFrame(() => {
    const textarea = fieldSlot.querySelector('textarea');
    textarea?.focus();
  });
};

const renderPanel = () => {
  root.innerHTML = '';

  const project = state?.project;
  const header = document.createElement('header');
  header.className = 'cr-header';

  const topRow = document.createElement('div');
  topRow.className = 'cr-header-top';

  const titleRow = document.createElement('div');
  titleRow.className = 'cr-title-row';
  const titleEl = document.createElement('h1');
  titleEl.className = 'cr-title';
  titleEl.textContent = 'Crit';
  titleRow.appendChild(titleEl);

  const badgeSlot = document.createElement('span');
  const badgeProps: BadgeProps = project?.daemonRunning
    ? { label: `Round ${project.round} · Live`, tone: 'success' }
    : project?.reviewFileExists
      ? { label: `Round ${project.round}`, tone: 'neutral' }
      : { label: 'Idle', tone: 'neutral' };
  mountBadge(badgeSlot, badgeProps);
  titleRow.appendChild(badgeSlot);
  topRow.appendChild(titleRow);

  const actionsRow = document.createElement('div');
  actionsRow.className = 'cr-actions';

  if (project?.daemonRunning && project.daemonUrl) {
    const hostOnly = isPhoneHostOnlyUrl(project.daemonUrl);
    const openBtn = document.createElement('span');
    mountButton(openBtn, {
      label: hostOnly ? 'Host-only UI' : 'Open UI',
      size: 'sm',
      variant: hostOnly ? 'outline' : 'default',
      onClick: () => {
        void openCritUiUrl(project.daemonUrl!);
      },
    });
    actionsRow.appendChild(openBtn);

    const stopBtn = document.createElement('span');
    mountButton(stopBtn, {
      label: 'Stop',
      size: 'sm',
      variant: 'outline',
      disabled: busyAction,
      onClick: () => {
        busyAction = true;
        render();
        void callService('/action/stop', { directory })
          .then(async () => {
            await host.toast({ kind: 'success', message: 'Crit daemon stopped.' });
            await loadState();
          })
          .catch((err) => {
            errorBanner = err instanceof Error ? err.message : 'Failed to stop Crit.';
          })
          .finally(() => {
            busyAction = false;
            render();
          });
      },
    });
    actionsRow.appendChild(stopBtn);
  } else if (directory) {
    const startBtn = document.createElement('span');
    mountButton(startBtn, {
      label: 'Start Review',
      size: 'sm',
      variant: 'default',
      loading: busyAction,
      disabled: busyAction,
      onClick: () => {
        busyAction = true;
        errorBanner = null;
        render();
        void callService<{ ok: boolean; url?: string | null }>('/action/start', { directory })
          .then(async (res) => {
            const hostOnly = isPhoneHostOnlyUrl(res.url);
            if (res.url && !hostOnly) {
              try {
                await host.openUrl(res.url);
              } catch {
                // ignore
              }
            }
            await host.toast({
              kind: 'success',
              message: hostOnly
                ? 'Crit review started on host (UI is localhost-only).'
                : 'Crit review started.',
            });
            await loadState();
          })
          .catch((err) => {
            errorBanner = err instanceof Error ? err.message : 'Failed to start Crit.';
          })
          .finally(() => {
            busyAction = false;
            render();
          });
      },
    });
    actionsRow.appendChild(startBtn);
  }

  if (directory) {
    const storyBtn = document.createElement('span');
    mountButton(storyBtn, {
      label: 'Generate Story',
      size: 'sm',
      variant: 'outline',
      disabled: busyAction,
      onClick: () => {
        void triggerGenerateStory();
      },
    });
    actionsRow.appendChild(storyBtn);
  }

  const refreshBtn = document.createElement('span');
  mountButton(refreshBtn, {
    label: 'Refresh',
    size: 'sm',
    variant: 'ghost',
    disabled: loading,
    onClick: () => {
      void loadState();
    },
  });
  actionsRow.appendChild(refreshBtn);

  topRow.appendChild(actionsRow);
  header.appendChild(topRow);

  const sub = document.createElement('p');
  sub.className = 'cr-subtitle';
  sub.textContent = directory
    ? `${project?.branch ? `${project.branch} · ` : ''}${directory}`
    : 'No project open';
  header.appendChild(sub);

  root.appendChild(header);

  const main = document.createElement('main');
  main.className = 'cr-main';

  if (errorBanner) {
    const bannerSlot = document.createElement('div');
    mountBanner(bannerSlot, {
      tone: 'error',
      title: 'Crit',
      body: errorBanner,
    });
    main.appendChild(bannerSlot);
    if (errorBanner.includes('unauthenticated network') || errorBanner.includes('.crit.config.json')) {
      main.appendChild(renderNetworkToggleCard());
    }
  }

  if (loading && !state) {
    const spinSlot = document.createElement('div');
    mountSpinner(spinSlot, { label: 'Loading Crit reviews…' });
    main.appendChild(spinSlot);
    root.appendChild(main);
    return;
  }

  const openCount = project?.unresolvedCount ?? 0;
  const storedCount = state?.storedReviews.length ?? 0;

  const tabsSlot = document.createElement('div');
  mountTabs(tabsSlot, {
    activeId: activeTab,
    trackBackground: true,
    items: [
      { id: 'comments', label: 'Comments', count: openCount },
      { id: 'new', label: 'Add' },
      { id: 'reviews', label: 'Reviews', count: storedCount },
    ],
    onChange: (next) => {
      activeTab = next as typeof activeTab;
      render();
    },
  });
  main.appendChild(tabsSlot);

  if (activeTab === 'comments') {
    if (!directory) {
      const emptySlot = document.createElement('div');
      mountEmpty(emptySlot, {
        title: 'No project open',
        body: 'Open a Git repository to inspect branch comments, or switch to the Reviews tab to resume a stored session.',
      });
      main.appendChild(emptySlot);
    } else {
      const bar = document.createElement('div');
      bar.className = 'cr-row-between';

      const toggleSlot = document.createElement('span');
      mountCheckbox(toggleSlot, {
        label: 'Show resolved',
        checked: showResolved,
        onChange: (checked) => {
          showResolved = checked;
          render();
        },
      });
      bar.appendChild(toggleSlot);

      if (openCount > 0) {
        const attachAllSlot = document.createElement('span');
        mountButton(attachAllSlot, {
          label: `Attach ${openCount} open`,
          size: 'xs',
          variant: 'outline',
          onClick: () => {
            void attachAllUnresolvedToChat();
          },
        });
        bar.appendChild(attachAllSlot);
      }
      main.appendChild(bar);

      const visible = (project?.comments ?? []).filter((c) => showResolved || !c.resolved);
      if (visible.length === 0) {
        const emptySlot = document.createElement('div');
        mountEmpty(emptySlot, {
          title: project?.reviewFileExists ? 'No open Crit comments' : 'No Crit review yet',
          body: 'Click Start Review above, or right-click diff lines / files to leave inline comments.',
        });
        main.appendChild(emptySlot);
      } else {
        const listItems: ListItem[] = visible.map((c) => ({
          id: c.id,
          leading: c.id,
          title: formatLoc(c),
          subtitle: c.body.replace(/\s+/g, ' ').trim(),
          meta: c.author || '',
          badge: c.resolved
            ? { label: 'resolved', tone: 'success' }
            : c.replies?.length
              ? { label: `${c.replies.length} repl${c.replies.length === 1 ? 'y' : 'ies'}`, tone: 'info' }
              : { label: 'open', tone: 'warning' },
        }));

        const listSlot = document.createElement('div');
        const activeSelection = visible.some((c) => c.id === selectedCommentId)
          ? selectedCommentId
          : visible[0]!.id;
        selectedCommentId = activeSelection;

        mountList(listSlot, {
          items: listItems,
          selectedId: activeSelection,
          ariaLabel: 'Crit comments',
          onSelect: (id) => {
            selectedCommentId = id;
            replyDraft = '';
            render();
          },
        });
        main.appendChild(listSlot);

        const selected = visible.find((c) => c.id === selectedCommentId);
        if (selected) {
          const card = document.createElement('section');
          card.className = 'cr-card';

          const cardHead = document.createElement('div');
          cardHead.className = 'cr-row-between';
          const locLabel = document.createElement('span');
          locLabel.className = 'cr-mono';
          locLabel.style.fontSize = '0.8125rem';
          locLabel.style.fontWeight = '600';
          locLabel.textContent = formatLoc(selected);
          cardHead.appendChild(locLabel);

          const attachSlot = document.createElement('span');
          mountButton(attachSlot, {
            label: 'Attach to Chat',
            size: 'xs',
            variant: 'outline',
            onClick: () => {
              void attachCommentToChat(selected);
            },
          });
          cardHead.appendChild(attachSlot);
          card.appendChild(cardHead);

          if (selected.quote) {
            const q = document.createElement('blockquote');
            q.className = 'cr-quote';
            q.textContent = selected.quote;
            card.appendChild(q);
          }

          const bodyEl = document.createElement('p');
          bodyEl.className = 'cr-comment-body';
          bodyEl.textContent = selected.body;
          card.appendChild(bodyEl);

          if (selected.replies && selected.replies.length > 0) {
            const repliesWrap = document.createElement('div');
            repliesWrap.className = 'cr-replies';
            for (const rep of selected.replies) {
              const row = document.createElement('div');
              row.className = 'cr-reply';
              const author = document.createElement('span');
              author.className = 'cr-reply-author';
              author.textContent = `${rep.author || 'Reply'}: `;
              const text = document.createElement('span');
              text.textContent = rep.body;
              row.append(author, text);
              repliesWrap.appendChild(row);
            }
            card.appendChild(repliesWrap);
          }

          const replyFieldSlot = document.createElement('div');
          let replyBtnHandle: Handle<{ disabled?: boolean; loading?: boolean }> | null = null;
          const replyField = mountTextField(replyFieldSlot, {
            label: 'Reply',
            value: replyDraft,
            multiline: true,
            rows: 2,
            placeholder: 'Write a reply in Crit…',
            onChange: (val) => {
              replyDraft = val;
              replyField.update({ value: val });
              replyBtnHandle?.update({ disabled: !replyDraft.trim() || busyAction });
            },
          });
          card.appendChild(replyFieldSlot);

          const replyActions = document.createElement('div');
          replyActions.className = 'cr-footer-end';
          const replyBtnSlot = document.createElement('span');
          replyBtnHandle = mountButton(replyBtnSlot, {
            label: 'Send Reply',
            size: 'sm',
            variant: 'default',
            disabled: !replyDraft.trim() || busyAction,
            onClick: () => {
              if (!replyDraft.trim() || busyAction) return;
              busyAction = true;
              render();
              void callService('/action/comment', {
                directory,
                path: selected.path,
                replyTo: selected.id,
                body: replyDraft.trim(),
              })
                .then(async () => {
                  replyDraft = '';
                  await host.toast({ kind: 'success', message: 'Reply saved in Crit.' });
                  await loadState();
                })
                .catch((err) => {
                  errorBanner = err instanceof Error ? err.message : 'Failed to reply.';
                })
                .finally(() => {
                  busyAction = false;
                  render();
                });
            },
          });
          replyActions.appendChild(replyBtnSlot);
          card.appendChild(replyActions);
          main.appendChild(card);
        }
      }
    }
  } else if (activeTab === 'new') {
    if (!directory) {
      const emptySlot = document.createElement('div');
      mountEmpty(emptySlot, {
        title: 'Open a project first',
        body: 'Crit stores new comments against the active project directory.',
      });
      main.appendChild(emptySlot);
    } else {
      const formCard = document.createElement('div');
      formCard.className = 'cr-card';

      const pathSlot = document.createElement('div');
      const pathField = mountTextField(pathSlot, {
        label: 'File path (optional)',
        value: newCommentPath,
        mono: true,
        placeholder: 'src/app.ts (leave empty for general review comment)',
        onChange: (val) => {
          newCommentPath = val;
          pathField.update({ value: val });
        },
      });
      formCard.appendChild(pathSlot);

      const lineSlot = document.createElement('div');
      const lineField = mountTextField(lineSlot, {
        label: 'Line or range (optional)',
        value: newCommentLine,
        mono: true,
        placeholder: '42 or 42-48',
        onChange: (val) => {
          newCommentLine = val;
          lineField.update({ value: val });
        },
      });
      formCard.appendChild(lineSlot);

      let submitBtnHandle: Handle<{ disabled?: boolean }> | null = null;
      const bodySlot = document.createElement('div');
      const bodyField = mountTextField(bodySlot, {
        label: 'Comment',
        value: newCommentBody,
        multiline: true,
        rows: 4,
        placeholder: 'Describe the issue or change needed…',
        onChange: (val) => {
          newCommentBody = val;
          bodyField.update({ value: val });
          submitBtnHandle?.update({ disabled: !newCommentBody.trim() || busyAction });
        },
      });
      formCard.appendChild(bodySlot);

      const submitRow = document.createElement('div');
      submitRow.className = 'cr-footer-end';
      const btnSlot = document.createElement('span');
      submitBtnHandle = mountButton(btnSlot, {
        label: 'Add Comment',
        variant: 'default',
        disabled: !newCommentBody.trim() || busyAction,
        onClick: () => {
          if (!newCommentBody.trim() || busyAction) return;
          const lineMatch = /^(\d+)(?:-(\d+))?$/.exec(newCommentLine.trim());
          const startLine = lineMatch ? Number(lineMatch[1]) : undefined;
          const endLine = lineMatch?.[2] ? Number(lineMatch[2]) : startLine;

          busyAction = true;
          errorBanner = null;
          render();
          void callService('/action/comment', {
            directory,
            path: newCommentPath.trim() || undefined,
            startLine,
            endLine,
            body: newCommentBody.trim(),
          })
            .then(async () => {
              newCommentBody = '';
              newCommentPath = '';
              newCommentLine = '';
              activeTab = 'comments';
              await host.toast({ kind: 'success', message: 'Crit comment saved.' });
              await loadState();
            })
            .catch((err) => {
              errorBanner = err instanceof Error ? err.message : 'Failed to save comment.';
            })
            .finally(() => {
              busyAction = false;
              render();
            });
        },
      });
      submitRow.appendChild(btnSlot);
      formCard.appendChild(submitRow);
      main.appendChild(formCard);
    }
  } else {
    main.appendChild(renderNetworkToggleCard());
    const reviews = state?.storedReviews ?? [];
    if (reviews.length === 0) {
      const emptySlot = document.createElement('div');
      mountEmpty(emptySlot, {
        title: 'No stored Crit reviews',
        body: 'Reviews you start with Crit appear here across projects so you can resume or attach them anytime.',
      });
      main.appendChild(emptySlot);
    } else {
      for (const rev of reviews) {
        main.appendChild(renderStoredReviewCard(rev));
      }
    }
  }

  root.appendChild(main);
};

const renderNetworkToggleCard = (): HTMLElement => {
  const card = document.createElement('div');
  card.className = 'cr-card';
  const checked = state?.prefs.allowUnauthenticatedNetwork ?? false;
  const slot = document.createElement('div');
  const sw = mountSwitch(slot, {
    label: 'Allow unauthenticated network',
    description:
      'Passes CRIT_ALLOW_UNAUTHENTICATED_NETWORK=1 when starting Crit (needed if ~/.crit.config.json sets host or public_url).',
    checked,
    disabled: busyAction,
    onChange: (next) => {
      sw.update({ checked: next, disabled: true });
      busyAction = true;
      void callService<{ ok: boolean; prefs: CritServicePrefs }>('/action/prefs', {
        allowUnauthenticatedNetwork: next,
        directory,
      })
        .then(async (res) => {
          if (state) state = { ...state, prefs: res.prefs };
          errorBanner = null;
          await host.toast({
            kind: 'info',
            message: next
              ? 'Crit unauthenticated network exposure allowed for Start/Resume.'
              : 'Crit network exposure restricted to loopback.',
          });
        })
        .catch((err) => {
          errorBanner = err instanceof Error ? err.message : 'Failed to update Crit preference.';
        })
        .finally(() => {
          busyAction = false;
          render();
        });
    },
  });
  card.appendChild(slot);
  return card;
};

const renderStoredReviewCard = (rev: StoredReviewSummary): HTMLElement => {
  const card = document.createElement('div');
  card.className = 'cr-card';

  const top = document.createElement('div');
  top.className = 'cr-row-between';

  const left = document.createElement('div');
  const title = document.createElement('div');
  title.style.fontWeight = '600';
  title.style.fontSize = '0.8125rem';
  title.textContent = rev.branch || rev.id;
  const sub = document.createElement('div');
  sub.className = 'cr-subtitle';
  sub.textContent = `${rev.id} · ${rev.openCount} open${rev.age ? ` · ${rev.age}` : ''}${rev.directory ? ` · ${rev.directory}` : ''}`;
  left.append(title, sub);
  top.appendChild(left);

  const badgeSlot = document.createElement('span');
  mountBadge(badgeSlot, {
    label: rev.running ? 'Running' : rev.openCount > 0 ? `${rev.openCount} open` : 'Clean',
    tone: rev.running ? 'success' : rev.openCount > 0 ? 'warning' : 'neutral',
  });
  top.appendChild(badgeSlot);
  card.appendChild(top);

  const btns = document.createElement('div');
  btns.className = 'cr-actions';

  if (rev.running && rev.url) {
    const hostOnly = isPhoneHostOnlyUrl(rev.url);
    const openSlot = document.createElement('span');
    mountButton(openSlot, {
      label: hostOnly ? 'Host-only UI' : 'Open UI',
      size: 'xs',
      variant: hostOnly ? 'outline' : 'default',
      onClick: () => {
        void openCritUiUrl(rev.url!);
      },
    });
    btns.appendChild(openSlot);
  } else {
    const resumeSlot = document.createElement('span');
    mountButton(resumeSlot, {
      label: 'Resume',
      size: 'xs',
      variant: 'outline',
      disabled: busyAction,
      onClick: () => {
        busyAction = true;
        render();
        void callService<{ ok: boolean; url?: string | null }>('/action/resume', {
          sessionId: rev.id,
          directory: rev.directory,
        })
          .then(async (res) => {
            const hostOnly = isPhoneHostOnlyUrl(res.url);
            if (res.url && !hostOnly) {
              try {
                await host.openUrl(res.url);
              } catch {
                // ignore
              }
            }
            await host.toast({
              kind: 'success',
              message: hostOnly
                ? `Resumed Crit review ${rev.id} on host (UI is localhost-only).`
                : `Resumed Crit review ${rev.id}.`,
            });
            await loadState();
          })
          .catch((err) => {
            errorBanner = err instanceof Error ? err.message : 'Failed to resume review.';
          })
          .finally(() => {
            busyAction = false;
            render();
          });
      },
    });
    btns.appendChild(resumeSlot);
  }

  card.appendChild(btns);
  return card;
};

const render = () => {
  if (isDiffCommentDialog(ctx)) {
    renderDiffDialog(ctx.item);
    return;
  }
  renderPanel();
};

const handleIncomingItem = (item: GuestItem | null) => {
  if (ctx) ctx = { ...ctx, item };
  if (item && item.kind === 'diff') {
    diffError = null;
    render();
  }
};

host.onReady((ready) => {
  applyHostReady(ready, document.documentElement);
  const firstMount = ctx === null;
  const dirChanged = directory !== ready.directory;
  ctx = ready;
  directory = ready.directory;

  if (isDiffCommentDialog(ready)) {
    render();
    return;
  }

  if (firstMount || dirChanged) {
    void loadState();
  } else {
    render();
  }
});

host.onDirectory((nextDir) => {
  if (nextDir === directory) return;
  directory = nextDir;
  if (!isDiffCommentDialog(ctx)) {
    void loadState();
  }
});

host.onItem((item) => {
  handleIncomingItem(item);
});

host.onServiceEvent((ev) => {
  if (ev.topic === 'state-changed' && !isDiffCommentDialog(ctx)) {
    void loadState();
  }
});
