/**
 * Build-time Sentry settings, read from the environment and from a local `.env` file, which is
 * gitignored: keep DSNs and auth tokens there. Without a DSN nothing is sent, and the SDK is
 * tree-shaken out of every bundle that includes its dependencies.
 */
import { sentryEsbuildPlugin } from '@sentry/esbuild-plugin';
import type { Plugin } from 'esbuild';
import { config } from 'dotenv';

config({ quiet: true });

const DEFAULT_TRACES_SAMPLE_RATE = 1;
/** Session Replay, in the local editor only: mermaid runs inside other people's pages. */
const DEFAULT_REPLAYS_SAMPLE_RATE = 1;

const sampleRate = (variable: string, fallback = DEFAULT_TRACES_SAMPLE_RATE): number => {
  const value = process.env[variable];
  if (!value) {
    return fallback;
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
  'injected.sentryTracesSampleRate': `${sampleRate('MERMAID_SENTRY_TRACES_SAMPLE_RATE')}`,
});

/** Values for the constants in `packages/mermaid-local-editor/sentry.js`. */
export const editorSentryDefine = (version: string) => ({
  'injected.sentryDsn': JSON.stringify(process.env.MERMAID_EDITOR_SENTRY_DSN ?? ''),
  'injected.sentryTracesSampleRate': `${sampleRate('MERMAID_EDITOR_SENTRY_TRACES_SAMPLE_RATE')}`,
  'injected.sentryReplaysSessionSampleRate': `${sampleRate('MERMAID_EDITOR_SENTRY_REPLAYS_SESSION_SAMPLE_RATE', DEFAULT_REPLAYS_SAMPLE_RATE)}`,
  'injected.sentryReplaysOnErrorSampleRate': `${sampleRate('MERMAID_EDITOR_SENTRY_REPLAYS_ON_ERROR_SAMPLE_RATE', DEFAULT_REPLAYS_SAMPLE_RATE)}`,
  'injected.version': JSON.stringify(version),
});

/**
 * Uploads the source maps of a build to Sentry, for builds made with `SENTRY_AUTH_TOKEN`.
 * `SENTRY_ORG` and `SENTRY_PROJECT` name the project, `team-se/ido-mermaid` by default.
 */
export const sentrySourceMapPlugins = (release: string): Plugin[] => {
  const authToken = process.env.SENTRY_AUTH_TOKEN;
  if (!authToken) {
    return [];
  }
  return [
    sentryEsbuildPlugin({
      org: process.env.SENTRY_ORG ?? 'team-se',
      project: process.env.SENTRY_PROJECT ?? 'ido-mermaid',
      authToken,
      // The SDK sets its own release, so the plugin only names the one it uploads to.
      release: { name: release, inject: false },
      telemetry: false,
    }) as Plugin,
  ];
};
