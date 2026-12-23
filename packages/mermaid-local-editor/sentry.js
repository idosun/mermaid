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
  replayIntegration,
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

// A `?graph=` URL holds diagram text, and the synthetic traffic pages have nobody to watch.
const recordReplays =
  !globalThis.mermaidEditorNoReplay && !new URLSearchParams(location.search).has('graph');

/**
 * Records sessions with every text and input masked: the source, the preview and the diagram
 * names all hold diagram text. Only the toolbar buttons, whose labels are fixed, stay readable.
 */
const replay = () =>
  replayIntegration({
    maskAllText: true,
    maskAllInputs: true,
    blockAllMedia: true,
    unmask: ['#toolbar button'],
    networkDetailAllowUrls: [],
  });

if (injected.sentryDsn) {
  init({
    dsn: injected.sentryDsn,
    release: `mermaid-local-editor@${injected.version}`,
    tracesSampleRate: injected.sentryTracesSampleRate,
    replaysSessionSampleRate: recordReplays ? injected.sentryReplaysSessionSampleRate : 0,
    replaysOnErrorSampleRate: recordReplays ? injected.sentryReplaysOnErrorSampleRate : 0,
    integrations: (defaults) => [
      ...defaults.filter(({ name }) => !EXCLUDED_INTEGRATIONS.includes(name)),
      ...(recordReplays ? [replay()] : []),
    ],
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
