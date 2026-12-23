/**
 * One synthetic session: a fresh page of mermaid and the editor's journey code, driven through a
 * weighted mix of runs that end in each outcome the journey specs define. Everything goes through
 * the real instrumentation, so Sentry gets the same spans, errors, logs and metrics as from users.
 */
import * as editor from '../js/journey.js';

const mermaid = globalThis.mermaid.default ?? globalThis.mermaid;
const stage = document.getElementById('stage');
const params = new URLSearchParams(location.search);
const session = Number(params.get('session') ?? 0);
const scale = Number(params.get('scale') ?? 1);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const jitter = (min, max) => sleep(min + Math.random() * (max - min));
const pick = (weighted) => {
  const total = weighted.reduce((sum, [weight]) => sum + weight, 0);
  let roll = Math.random() * total;
  for (const [weight, value] of weighted) {
    roll -= weight;
    if (roll < 0) {
      return value;
    }
  }
  return weighted.at(-1)[1];
};
const attempt = async (callback) => {
  try {
    await callback();
  } catch {
    // Failures are the point: the instrumentation has already recorded them.
  }
};

// Valid diagrams of the built-in types. mindmap and architecture load lazily (`render.load`).
const VALID = {
  flowchart: 'flowchart LR\n  A[Start] --> B{Check}\n  B -->|yes| C[Done]\n  B -->|no| D[Retry]',
  sequence: 'sequenceDiagram\n  Alice->>Bob: Hello\n  Bob-->>Alice: Hi',
  class: 'classDiagram\n  Animal <|-- Duck\n  Animal : +int age',
  state: 'stateDiagram-v2\n  [*] --> Idle\n  Idle --> Busy\n  Busy --> [*]',
  pie: 'pie title Pets\n  "Dogs" : 40\n  "Cats" : 35\n  "Rats" : 25',
  gantt:
    'gantt\n  dateFormat YYYY-MM-DD\n  section A\n  Task one :a1, 2026-01-01, 3d\n  Task two :after a1, 2d',
  er: 'erDiagram\n  CUSTOMER ||--o{ ORDER : places',
  journey: 'journey\n  title Day\n  section Work\n  Code: 5: Me',
  mindmap: 'mindmap\n  root((Plan))\n    Goals\n    Risks',
  gitGraph: 'gitGraph\n  commit\n  branch dev\n  commit\n  checkout main\n  merge dev',
};
const INVALID_SYNTAX = [
  'flowchart LR\n  A --> --> B',
  'sequenceDiagram\n  Alice->>: missing target',
  'classDiagram\n  class {',
  'pie title\n  "Dogs" : forty',
];
// A typo of `flowchart`, on purpose. cspell:disable-next-line
const UNKNOWN_TYPE = 'flowchat LR\n  A --> B';
const INVALID_CONFIG = '---\nconfig: [unclosed\n---\nflowchart LR\n  A --> B';
const TOO_LARGE = `flowchart LR\n${'  A --> B\n'.repeat(6000)}`;

// External diagram types, each built to end its runs a known way.
const drawText = (id, label) => {
  const svg = document.getElementById(id);
  svg.innerHTML = `<text x="10" y="20">${label}</text>`;
  svg.setAttribute('viewBox', '0 0 200 40');
};
const externalDiagram = (keyword, overrides = {}) => ({
  id: keyword,
  detector: (text) => text.trimStart().startsWith(keyword),
  loader: async () => {
    await jitter(30, 250);
    if (overrides.loadFails) {
      throw new Error('Failed to fetch dynamically imported module');
    }
    return {
      id: keyword,
      diagram: {
        db: { clear: () => undefined },
        parser: {
          parse: (text) => {
            if (overrides.parserCrashes) {
              // A bug in the plugin, not in the diagram text.
              return undefined.lines;
            }
            return text;
          },
        },
        renderer: {
          draw: (_text, id) => {
            if (overrides.drawFails) {
              throw new Error('Cannot read layout of an empty graph');
            }
            drawText(id, keyword);
          },
        },
        ...(overrides.activationFails && {
          injectUtils: () => {
            throw new Error('Plugin built for another mermaid version');
          },
        }),
      },
    };
  },
});
const EXTERNALS = {
  ok: externalDiagram('zenuml-lite'),
  crash: externalDiagram('c4-plus', { parserCrashes: true }),
  draw: externalDiagram('venn', { drawFails: true }),
  missing: externalDiagram('wardley', { loadFails: true }),
  activation: externalDiagram('bpmn', { activationFails: true }),
  // Registered and never used, as with lazy loading: its run never finishes.
  unused: externalDiagram('fishbone'),
};
const externalText = (definition) => `${definition.id}\n  node one\n  node two`;

const anyValid = () => {
  const types = Object.keys(VALID);
  return VALID[types[Math.floor(Math.random() * types.length)]];
};

let renderCount = 0;
const render = async (text) => {
  const id = `synthetic-${session}-${renderCount++}`;
  // A third of renders go through `mermaid.run`, the only path with the `render.insert` step.
  if (Math.random() < 0.33) {
    const element = document.createElement('pre');
    element.className = 'mermaid';
    element.textContent = text;
    stage.replaceChildren(element);
    await mermaid.run({ nodes: [element], suppressErrors: true });
    return element.querySelector('svg') ? 'svg' : undefined;
  }
  const { svg } = await mermaid.render(id, text);
  return svg;
};

const RENDER_SCENARIOS = [
  [68, () => anyValid()],
  [10, () => INVALID_SYNTAX[Math.floor(Math.random() * INVALID_SYNTAX.length)]],
  [4, () => UNKNOWN_TYPE],
  [3, () => INVALID_CONFIG],
  [2, () => TOO_LARGE],
  [5, () => externalText(EXTERNALS.ok)],
  [3, () => externalText(EXTERNALS.crash)],
  [3, () => externalText(EXTERNALS.draw)],
  [1.5, () => externalText(EXTERNALS.missing)],
  [0.5, () => externalText(EXTERNALS.activation)],
];

const VALIDATE_SCENARIOS = [
  [74, () => anyValid()],
  [16, () => INVALID_SYNTAX[Math.floor(Math.random() * INVALID_SYNTAX.length)]],
  [5, () => UNKNOWN_TYPE],
  [3, () => INVALID_CONFIG],
  [2, () => externalText(EXTERNALS.crash)],
];

const domError = (name) => new DOMException('storage', name);

/** One editor run, following the order the editor UI calls the journey steps in. */
const EDITOR_SCENARIOS = [
  [62, 'completed'],
  [8, 'storage_full'],
  [4, 'storage_unavailable'],
  [9, 'edit_discarded'],
  [3, 'diagram_missing'],
  [6, 'never_finished'],
];
const editorRun = async (kind) => {
  const text = anyValid();
  if (Math.random() < 0.2) {
    editor.createInNewRun(() => undefined);
    await jitter(100, 600);
  }
  editor.recordEdit();
  const endPreview = editor.startPreview();
  await attempt(() => render(text));
  endPreview(text.split(/\s/)[0]);
  await jitter(150, 900);

  const save = (error) => () => {
    if (error) {
      throw error;
    }
  };
  const viaAutosave = Math.random() < 0.6;
  const persist = (error) =>
    viaAutosave ? editor.autosave(() => editor.persist(save(error))) : editor.persist(save(error));

  switch (kind) {
    case 'completed':
      await attempt(() => persist());
      break;
    case 'storage_full':
      await attempt(() => persist(domError('QuotaExceededError')));
      break;
    case 'storage_unavailable':
      await attempt(() => persist(domError('SecurityError')));
      break;
    case 'edit_discarded':
      editor.discardUnsavedEdit();
      break;
    case 'diagram_missing':
      editor.autosave(() => editor.reportMissingDiagram());
      break;
    case 'never_finished':
      // The tab closes before the save: the run sends its steps but never its root span.
      editor.dropRun();
      break;
  }
  if (Math.random() < 0.15) {
    editor.trackExport(() => Math.random() < 0.9);
  }
};

const runSession = async () => {
  mermaid.initialize({ startOnLoad: false });
  // External journey: one run per registered type, ended by its first use.
  await mermaid.registerExternalDiagrams(Object.values(EXTERNALS));

  const renders = Math.round(14 * scale);
  const validations = Math.round(8 * scale);
  const editorRuns = Math.round(4 * scale);
  const tasks = [
    ...Array.from({ length: renders }, () => async () => {
      await attempt(() => render(pick(RENDER_SCENARIOS)()));
    }),
    ...Array.from({ length: validations }, () => async () => {
      await attempt(() => mermaid.parse(pick(VALIDATE_SCENARIOS)()));
    }),
    ...Array.from({ length: editorRuns }, () => () => editorRun(pick(EDITOR_SCENARIOS))),
  ].sort(() => Math.random() - 0.5);

  for (const task of tasks) {
    await task();
    await jitter(20, 200);
  }
  // Logs and metrics are sent in batches every few seconds.
  await sleep(7000);
  // The SDK sends with its own copy of `fetch`, so count its requests from resource timings.
  const envelopes = performance
    .getEntriesByType('resource')
    .filter(({ name }) => name.includes('/envelope/'));
  parent.postMessage(
    {
      type: 'synthetic-session-done',
      session,
      runs: { render: renders, validate: validations, editor: editorRuns, external: 6 },
      sent: envelopes.length,
      accepted: envelopes.filter(({ responseStatus }) => responseStatus === 200).length,
    },
    '*'
  );
};

runSession().catch((error) => {
  parent.postMessage({ type: 'synthetic-session-error', session, error: String(error) }, '*');
});
