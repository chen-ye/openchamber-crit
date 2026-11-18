export const buildGenerateStoryPrompt = (options?: {
  allowUnauthenticatedNetwork?: boolean;
}): string => {
  const base = 'Use $crit-story to generate and open a Crit story for the current changes.';
  if (options?.allowUnauthenticatedNetwork) {
    return `${base} Pass CRIT_ALLOW_UNAUTHENTICATED_NETWORK=1 in the environment when running crit story and crit.`;
  }
  return base;
};
