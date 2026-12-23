/* global injected */

/**
 * Bundled to `vendor/sentry.min.js` by `pnpm build:editor-sentry`, because the editor has no
 * bundler and loads nothing from a CDN. Without `MERMAID_EDITOR_SENTRY_DSN` the bundle is
 * empty and the editor sends nothing.
 */
import {
  captureException,
  init,
  logger,
  metrics,
  startInactiveSpan,
  startNewTrace,
  withActiveSpan,
} from '@sentry/browser';

// These would send console text, page URLs (`?graph=`) or raw error messages, which can hold
// diagram text. `Dedupe` would drop the error of a run that fails like the run before it.
const EXCLUDED_INTEGRATIONS = [
  'Breadcrumbs',
  'Console',
  'HttpContext',
  'GlobalHandlers',
  'BrowserApiErrors',
  'Dedupe',
];

if (injected.sentryDsn) {
  init({
    dsn: injected.sentryDsn,
    release: `mermaid-local-editor@${injected.version}`,
    tracesSampleRate: injected.sentryTracesSampleRate,
    integrations: (defaults) =>
      defaults.filter(({ name }) => !EXCLUDED_INTEGRATIONS.includes(name)),
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
    },
  });
  globalThis.Sentry = {
    captureException,
    logger,
    metrics,
    startInactiveSpan,
    startNewTrace,
    withActiveSpan,
  };
}
