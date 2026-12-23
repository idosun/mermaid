/**
 * Reports to Sentry whether edits get saved. A run starts at New or at the first edit, and ends
 * when the edited source is in `localStorage`.
 *
 * `globalThis.Sentry` only exists in builds with a DSN (see `sentry.js`). Never pass diagram
 * text, diagram names or error messages to it.
 */
const SPAN_STATUS_ERROR = 2;

const { Sentry } = globalThis;

/** The run in progress: `{ root, edited, previewed, diagramType, step, failed }`. */
let run;

/** An SDK failure must not reach the editor. */
function safely(callback) {
  if (!Sentry) {
    return undefined;
  }
  try {
    return callback();
  } catch {
    return undefined;
  }
}

function startSpan(name, parentSpan) {
  return safely(() => Sentry.startInactiveSpan({ name, parentSpan }));
}

function startRootSpan(name) {
  return safely(() => Sentry.startNewTrace(() => startSpan(name, null)));
}

function endSpan(span, failed = false) {
  safely(() => {
    if (failed) {
      span?.setStatus({ code: SPAN_STATUS_ERROR });
    }
    span?.end();
  });
}

function startRun() {
  run = {
    root: startRootSpan('editor'),
    edited: false,
    previewed: false,
    diagramType: 'unknown',
    step: undefined,
    failed: false,
  };
}

function finishRun(outcome, reason, error) {
  if (!run) {
    return;
  }
  const { root, diagramType, step } = run;
  run.failed = outcome === 'failed';
  run = undefined;

  const failureAttributes = {
    ...(reason && { 'editor.failure_reason': reason }),
    'editor.diagram_type': diagramType,
  };
  const attributes = { 'editor.outcome': outcome, ...failureAttributes };

  safely(() => {
    root?.setAttributes({
      ...attributes,
      'journey.instrumented_by': 'sentry-instrument-journeys',
    });
    Sentry.withActiveSpan(root ?? null, () => {
      if (reason) {
        Sentry.captureException(new Error('editor failed'), {
          tags: { 'editor.failure_reason': reason },
          fingerprint: ['editor', reason],
        });
        Sentry.logger.error('editor failed', {
          ...failureAttributes,
          'editor.step': step,
          ...(error && { 'error.type': error.name }),
        });
      }
      Sentry.metrics.count('editor.runs', 1, { attributes });
    });
  });
  endSpan(root, outcome === 'failed');
}

function getFailureReason(error) {
  if (!(error instanceof DOMException)) {
    return 'unexpected_error';
  }
  return error.name === 'QuotaExceededError' || error.name === 'NS_ERROR_DOM_QUOTA_REACHED'
    ? 'storage_full'
    : 'storage_unavailable';
}

/** Runs `callback`, and ends the run as failed if it throws. */
export function failRunOnError(callback) {
  try {
    callback();
  } catch (error) {
    finishRun('failed', getFailureReason(error), error);
    throw error;
  }
}

/** Runs `callback` as a step of the run in progress. */
function runStep(name, callback) {
  const currentRun = run;
  currentRun.step = name;
  const span = startSpan(`editor.${name}`, currentRun.root);
  try {
    failRunOnError(callback);
  } finally {
    endSpan(span, currentRun.failed);
  }
}

/** The user confirmed New. */
export function createInNewRun(create) {
  discardUnsavedEdit();
  startRun();
  runStep('create', create);
}

/** The user changed the source. */
export function recordEdit() {
  if (!run) {
    startRun();
  }
  run.edited = true;
}

/** The source is about to be replaced. An edit that autosave has not saved yet is lost. */
export function discardUnsavedEdit() {
  if (run?.edited) {
    run.step = 'autosave';
    finishRun('failed', 'edit_discarded');
  }
}

/** The user deleted the diagram, so there is nothing left to save. */
export function dropRun() {
  run = undefined;
}

/** Runs `callback` as the autosave step. */
export function autosave(callback) {
  // The timer can still fire after the edit was saved with the button, or discarded.
  if (run?.edited) {
    runStep('autosave', callback);
  } else {
    callback();
  }
}

/** Saves the source. That completes the run if there was an edit to save. */
export function persist(save) {
  if (run?.edited) {
    runStep('persist', save);
    finishRun('completed');
  } else {
    save();
  }
}

/** Autosave found no diagram to save the edit to. */
export function reportMissingDiagram() {
  finishRun('failed', 'diagram_missing');
}

/** Starts the preview step, for the first preview of a run. Call the result when it ends. */
export function startPreview() {
  if (!run || run.previewed) {
    return () => undefined;
  }
  const previewedRun = run;
  previewedRun.previewed = true;
  previewedRun.step = 'preview';
  const span = startSpan('editor.preview', previewedRun.root);
  let ended = false;
  return (diagramType) => {
    if (ended) {
      return;
    }
    ended = true;
    if (diagramType) {
      previewedRun.diagramType = diagramType;
    }
    endSpan(span, !diagramType);
  };
}

/** Runs the export, which is not part of a run. `exportFile` returns whether it exported. */
export function trackExport(exportFile) {
  const span = startRootSpan('editor.export');
  let exported = false;
  try {
    exported = exportFile();
  } finally {
    endSpan(span, !exported);
  }
}
