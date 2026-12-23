/**
 * Build-time Sentry settings, read from the environment. Without a DSN nothing is sent, and
 * the SDK is tree-shaken out of every bundle that includes its dependencies.
 */
const DEFAULT_TRACES_SAMPLE_RATE = 0.05;

const tracesSampleRate = (variable: string): number => {
  const value = process.env[variable];
  if (!value) {
    return DEFAULT_TRACES_SAMPLE_RATE;
  }
  const rate = Number(value);
  if (!(rate >= 0 && rate <= 1)) {
    throw new Error(`${variable} must be a number from 0 to 1, got "${value}"`);
  }
  return rate;
};

/** Values for the `injected.sentry*` constants of the mermaid library. */
export const librarySentryDefine = () => ({
  'injected.sentryDsn': JSON.stringify(process.env.MERMAID_SENTRY_DSN ?? ''),
  'injected.sentryTracesSampleRate': `${tracesSampleRate('MERMAID_SENTRY_TRACES_SAMPLE_RATE')}`,
});

/** Values for the constants in `packages/mermaid-local-editor/sentry.js`. */
export const editorSentryDefine = (version: string) => ({
  'injected.sentryDsn': JSON.stringify(process.env.MERMAID_EDITOR_SENTRY_DSN ?? ''),
  'injected.sentryTracesSampleRate': `${tracesSampleRate('MERMAID_EDITOR_SENTRY_TRACES_SAMPLE_RATE')}`,
  'injected.version': JSON.stringify(version),
});
