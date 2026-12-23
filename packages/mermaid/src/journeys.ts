/**
 * Reports to Sentry how each render, validation and external diagram registration ends.
 *
 * mermaid runs inside other people's pages, so it uses a client of its own instead of
 * `Sentry.init()`, and it is only active in builds made with `MERMAID_SENTRY_DSN`.
 *
 * Never pass diagram text to Sentry. That includes error messages, which can quote it.
 */
import {
  BrowserClient,
  captureException,
  defaultStackParser,
  getDefaultIntegrations,
  logger,
  makeFetchTransport,
  metrics,
  Scope,
  startInactiveSpan,
  startNewTrace,
  withActiveSpan,
  withScope,
} from '@sentry/browser';
import type { Span } from '@sentry/browser';
import { UnknownDiagramError } from './errors.js';

type Journey = 'render' | 'validate' | 'external';

/** Where a run is. A phase without a span is still used to tell failures apart. */
type Phase =
  | 'preprocess'
  | 'detect'
  | 'setup'
  | 'load'
  | 'activate'
  | 'parse'
  | 'draw'
  | 'sanitize'
  | 'insert'
  | 'add_detector';

type RejectedReason =
  | 'invalid_config'
  | 'unknown_diagram_type'
  | 'text_too_large'
  | 'invalid_syntax';

type FailedReason =
  | 'module_load_failed'
  | 'activation_failed'
  | 'parser_crashed'
  | 'draw_failed'
  | 'sanitize_failed'
  | 'insert_failed'
  | 'unexpected_error';

type FailureReason = RejectedReason | FailedReason;

const SPAN_STATUS_ERROR = 2;

const REJECTED_REASONS: ReadonlySet<FailureReason> = new Set<RejectedReason>([
  'invalid_config',
  'unknown_diagram_type',
  'text_too_large',
  'invalid_syntax',
]);

/** The step span each phase belongs to. Consecutive phases of one step share its span. */
const STEPS: Record<Journey, Partial<Record<Phase, string>>> = {
  render: {
    detect: 'detect',
    load: 'load',
    activate: 'load',
    parse: 'parse',
    draw: 'draw',
    sanitize: 'sanitize',
    insert: 'insert',
  },
  validate: {
    preprocess: 'preprocess',
    detect: 'detect',
    setup: 'parse',
    load: 'parse',
    activate: 'parse',
    parse: 'parse',
  },
  external: { add_detector: 'add_detector', load: 'load', activate: 'activate' },
};

// The first group is what Sentry's shared environments guide leaves out. `Console` and
// `HttpContext` would send console text and page URLs, which can hold diagram text. `Dedupe`
// would drop the error of a run that fails like the run before it.
const EXCLUDED_INTEGRATIONS = new Set([
  'BrowserApiErrors',
  'BrowserSession',
  'Breadcrumbs',
  'ConversationId',
  'GlobalHandlers',
  'FunctionToString',
  'Console',
  'HttpContext',
  'Dedupe',
]);

/**
 * When the host page uses the same SDK version, the SDK merges the page's user, tags and
 * attributes into everything mermaid sends. Only keep what the SDK and this file set.
 */
const OWN_ATTRIBUTE = /^(?:sentry|render|validate|external|journey)\.|^error\.type$/;

const ownEntries = <T extends object>(attributes: T | undefined): T =>
  Object.fromEntries(
    Object.entries(attributes ?? {}).filter(([key]) => OWN_ATTRIBUTE.test(key))
  ) as T;

const createScope = (): Scope => {
  const client = new BrowserClient({
    dsn: injected.sentryDsn,
    release: `mermaid@${injected.version}`,
    tracesSampleRate: injected.sentryTracesSampleRate,
    transport: makeFetchTransport,
    stackParser: defaultStackParser,
    integrations: getDefaultIntegrations({}).filter(({ name }) => !EXCLUDED_INTEGRATIONS.has(name)),
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
    },
    beforeSend: ({ contexts, tags, exception, ...event }) => ({
      ...event,
      // The stack only shows this file and its callers, and can name the host page's URL.
      exception: { values: exception?.values?.map(({ type, value }) => ({ type, value })) },
      contexts: { trace: contexts?.trace },
      tags: ownEntries(tags),
      user: undefined,
      extra: undefined,
      breadcrumbs: undefined,
      transaction: undefined,
      request: undefined,
    }),
    beforeSendSpan: (span) => ({ ...span, attributes: ownEntries(span.attributes) }),
    beforeSendLog: (log) => ({ ...log, attributes: ownEntries(log.attributes) }),
    beforeSendMetric: (metric) => ({ ...metric, attributes: ownEntries(metric.attributes) }),
  });
  const scope = new Scope();
  scope.setClient(client);
  client.init();
  return scope;
};

let sentryScope: Scope | undefined;

/** Runs `callback` against mermaid's own client. An SDK failure must not reach the caller. */
const withSentry = (callback: () => void) => {
  try {
    sentryScope ??= createScope();
    withScope(sentryScope, callback);
  } catch {
    // Losing telemetry is better than breaking a diagram.
  }
};

/** The parser threw because of a bug or a failed import, not because of the text. */
const isCrash = (error: unknown) =>
  error instanceof TypeError ||
  error instanceof ReferenceError ||
  error instanceof RangeError ||
  (error instanceof Error && error.name === 'ChunkLoadError');

const getFailureReason = (
  journey: Journey,
  phase: Phase | undefined,
  error: unknown
): FailureReason => {
  switch (phase) {
    case 'preprocess':
    case 'detect':
      if (error instanceof UnknownDiagramError) {
        return 'unknown_diagram_type';
      }
      return error instanceof Error && error.name === 'YAMLException'
        ? 'invalid_config'
        : 'unexpected_error';
    case 'load':
      return 'module_load_failed';
    case 'activate':
      return journey === 'external' ? 'activation_failed' : 'unexpected_error';
    case 'parse':
      return isCrash(error) ? 'parser_crashed' : 'invalid_syntax';
    case 'draw':
      return 'draw_failed';
    case 'sanitize':
      return 'sanitize_failed';
    case 'insert':
      return 'insert_failed';
    default:
      return 'unexpected_error';
  }
};

/** One run of a journey: a root span with one child span per step. */
class JourneyRun {
  private readonly startedAt = performance.now();
  private root?: Span;
  private step?: Span;
  private stepName?: string;
  private phase?: Phase;
  private diagramType = 'unknown';
  private finished = false;

  constructor(private readonly journey: Journey) {
    withSentry(() => {
      this.root = startNewTrace(() => startInactiveSpan({ name: journey, parentSpan: null }));
    });
  }

  setDiagramType(diagramType: string) {
    if (!this.finished) {
      this.diagramType = diagramType;
    }
  }

  /** Moves the run to its next phase, ending the current step span if the step changes. */
  enter(phase: Phase) {
    if (this.finished) {
      return;
    }
    this.phase = phase;
    const stepName = STEPS[this.journey][phase];
    if (stepName === this.stepName) {
      return;
    }
    withSentry(() => {
      this.step?.end();
      this.step = stepName
        ? startInactiveSpan({ name: `${this.journey}.${stepName}`, parentSpan: this.root })
        : undefined;
    });
    this.stepName = stepName;
  }

  complete() {
    this.finish('completed');
  }

  /** Ends the run. Only the first outcome counts, so later calls do nothing. */
  fail(error: unknown, reason = getFailureReason(this.journey, this.phase, error)) {
    this.finish(REJECTED_REASONS.has(reason) ? 'rejected' : 'failed', reason, error);
  }

  private finish(
    outcome: 'completed' | 'rejected' | 'failed',
    reason?: FailureReason,
    error?: unknown
  ) {
    if (this.finished) {
      return;
    }
    this.finished = true;
    const { journey, root, step } = this;
    const duration = performance.now() - this.startedAt;
    const failureAttributes = {
      ...(reason && { [`${journey}.failure_reason`]: reason }),
      [`${journey}.diagram_type`]: this.diagramType,
    };
    const attributes = { [`${journey}.outcome`]: outcome, ...failureAttributes };

    withSentry(() => {
      if (outcome === 'failed') {
        step?.setStatus({ code: SPAN_STATUS_ERROR });
        root?.setStatus({ code: SPAN_STATUS_ERROR });
      }
      step?.end();
      root?.setAttributes({
        ...attributes,
        'journey.instrumented_by': 'sentry-instrument-journeys',
      });

      withActiveSpan(root ?? null, () => {
        if (outcome === 'failed' && reason) {
          const message = `${journey} failed`;
          captureException(new Error(message), {
            tags: { [`${journey}.failure_reason`]: reason },
            fingerprint: [journey, reason],
          });
          logger.error(message, {
            ...failureAttributes,
            [`${journey}.step`]: this.phase,
            'error.type': error instanceof Error ? error.name : typeof error,
          });
        }
        metrics.count(`${journey}.runs`, 1, { attributes });
        // An external diagram loads when it is first used, so its duration is mostly waiting.
        if (journey !== 'external') {
          metrics.distribution(`${journey}.duration`, duration, {
            unit: 'millisecond',
            attributes: { [`${journey}.outcome`]: outcome },
          });
        }
      });
      root?.end();
    });
  }
}

export type { JourneyRun };

/** Starts a run, or returns `undefined` in builds without a DSN. */
export const startJourney = (journey: Journey): JourneyRun | undefined =>
  injected.sentryDsn ? new JourneyRun(journey) : undefined;

/** Runs of registered external diagrams, by diagram id, that wait for their first load. */
const externalRuns = new Map<string, JourneyRun>();

export const startExternalJourney = (id: string): JourneyRun | undefined => {
  const run = startJourney('external');
  if (run) {
    run.setDiagramType(id);
    externalRuns.set(id, run);
  }
  return run;
};

export const getExternalJourney = (id: string): JourneyRun | undefined => externalRuns.get(id);
