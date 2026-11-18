import { connectHost, HostRequestError } from '@openchamber/sdk';
import { buildGenerateStoryPrompt } from '../src/prompts.ts';
import type { CritPanelState } from '../src/types.ts';

const host = connectHost();

host.onAction(async (item) => {
  if (item.kind === 'session' && item.action === 'generate-story') {
    let allowUnauthenticatedNetwork = false;
    try {
      const stateRes = await host.serviceRequest({
        method: 'POST',
        path: '/state',
        body: JSON.stringify({ directory: item.directory }),
      });
      if (stateRes.status < 400) {
        const state = JSON.parse(stateRes.body || '{}') as Partial<CritPanelState>;
        allowUnauthenticatedNetwork = state.prefs?.allowUnauthenticatedNetwork === true;
      }
    } catch {
      // Fall back to default network flag if service is not yet reachable.
    }

    const promptText = buildGenerateStoryPrompt({ allowUnauthenticatedNetwork });
    try {
      const result = await host.prompt({ text: promptText, send: true });
      if (result.sent === 'sent') {
        await host.toast({
          kind: 'success',
          message: 'Started Crit story generation in chat.',
        });
        return;
      }
    } catch (err) {
      if (err instanceof HostRequestError && err.code === 'SESSION_BUSY') {
        await host.compose({ text: promptText, mode: 'replace' });
        await host.toast({
          kind: 'info',
          message: 'Session is busy — placed $crit-story prompt in the composer.',
        });
        return;
      }
      throw err;
    }

    await host.compose({ text: promptText, mode: 'replace' });
    await host.toast({
      kind: 'info',
      message: 'Placed $crit-story prompt in the composer.',
    });
    return;
  }

  if (item.kind !== 'file' || item.action !== 'review-file') {
    await host.toast({
      kind: 'info',
      message: 'Select a file in Files or a session to run a Crit action.',
    });
    return;
  }

  if (item.isDirectory) {
    // Directories can also be passed to `crit <dir>`, so forward directly.
  }

  const response = await host.serviceRequest({
    method: 'POST',
    path: '/action/review-file',
    body: JSON.stringify({
      directory: item.directory,
      path: item.path,
    }),
  });

  const parsed = JSON.parse(response.body || '{}') as {
    ok?: boolean;
    url?: string | null;
    message?: string;
  };

  if (response.status >= 400 || !parsed.ok) {
    throw new Error(parsed.message || 'Could not start Crit review.');
  }

  if (parsed.url) {
    try {
      await host.openUrl(parsed.url);
    } catch {
      // Ignore if host cannot open URL directly; toast still provides copyable URL.
    }
    await host.toast({
      kind: 'success',
      message: `Crit review ready at ${parsed.url}`,
      copy: { text: parsed.url },
    });
    return;
  }

  await host.toast({
    kind: 'success',
    message: parsed.message || 'Crit review started.',
  });
});
