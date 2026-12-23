import * as Sentry from '@sentry/browser';
import mermaid from './mermaid.js';
import { registerDiagram } from './diagram-api/diagramAPI.js';
import type { DiagramDefinition } from './diagram-api/types.js';

const SECRET = 'SecretLabel';

type Attributes = Record<string, { value: unknown }>;
interface Item {
  type: string;
  payload: any;
}

const values = (attributes: Attributes) =>
  Object.fromEntries(Object.entries(attributes).map(([key, { value }]) => [key, value]));

const fakeDiagram = (overrides: Partial<DiagramDefinition> = {}): DiagramDefinition => ({
  db: {},
  parser: { parse: () => undefined },
  renderer: { draw: () => undefined },
  styles: () => '',
  ...overrides,
});

const fakeType = (id: string, loader: () => Promise<{ id: string; diagram: DiagramDefinition }>) =>
  mermaid.registerExternalDiagrams([
    { id, detector: (text) => text.trimStart().startsWith(id), loader },
  ]);

describe('journeys', () => {
  let requests: string[];

  /** Everything sent so far. Hiding the page makes the SDK flush its buffers. */
  const flush = async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(() => expect(requests.join('')).toContain('"trace_metric"'));
    const items: Item[] = requests.flatMap((body) => {
      const [, ...lines] = body.split('\n').filter(Boolean);
      const parsed = lines.map((line) => JSON.parse(line));
      return parsed.flatMap((header, i) => {
        if (i % 2 === 1) {
          return [];
        }
        const payloads = parsed[i + 1].items ?? [parsed[i + 1]];
        return payloads.map((payload: any) => ({ type: header.type, payload }));
      });
    });
    const ofType = (type: string) =>
      items.filter((item) => item.type === type).map((item) => item.payload);
    return {
      raw: requests.join('\n'),
      spans: ofType('span'),
      events: ofType('event'),
      logs: ofType('log'),
      metrics: ofType('trace_metric'),
    };
  };

  const rootOf = (spans: any[], name: string) => {
    const roots = spans.filter((span) => span.name === name);
    expect(roots).toHaveLength(1);
    return values(roots[0].attributes);
  };

  beforeEach(() => {
    requests = [];
    injected.sentryDsn = 'https://public@o1.ingest.sentry.io/1';
    injected.sentryTracesSampleRate = 1;
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, { body }: { body: string | Uint8Array }) => {
        requests.push(typeof body === 'string' ? body : new TextDecoder().decode(body));
        return Promise.resolve(new Response('{}'));
      })
    );
  });

  afterEach(() => {
    injected.sentryDsn = '';
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('sends nothing without a DSN', async () => {
    injected.sentryDsn = '';
    await mermaid.parse('flowchart LR\n a --> b');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reports a valid diagram as completed', async () => {
    await mermaid.parse(`flowchart LR\n a[${SECRET}] --> b`);
    const { spans, events, logs, metrics, raw } = await flush();

    expect(spans.map(({ name }) => name).sort()).toEqual([
      'validate',
      'validate.detect',
      'validate.parse',
      'validate.preprocess',
    ]);
    expect(new Set(spans.map(({ trace_id }) => trace_id)).size).toBe(1);
    expect(rootOf(spans, 'validate')).toMatchObject({
      'validate.outcome': 'completed',
      'validate.diagram_type': 'flowchart-v2',
      'journey.instrumented_by': 'sentry-instrument-journeys',
    });
    expect(metrics.map(({ name }) => name).sort()).toEqual(['validate.duration', 'validate.runs']);
    expect(events).toEqual([]);
    expect(logs).toEqual([]);
    expect(raw).not.toContain(SECRET);
  });

  it.each([
    ['invalid_syntax', `flowchart LR\n a[${SECRET}`],
    ['unknown_diagram_type', `nonsense ${SECRET}`],
    ['invalid_config', `---\ntitle: [${SECRET}\n---\nflowchart LR\n a --> b`],
  ])('reports %s as rejected, also with suppressErrors', async (reason, text) => {
    await expect(mermaid.parse(text, { suppressErrors: true })).resolves.toBe(false);
    const { spans, events, logs, raw } = await flush();

    expect(rootOf(spans, 'validate')).toMatchObject({
      'validate.outcome': 'rejected',
      'validate.failure_reason': reason,
    });
    expect(events).toEqual([]);
    expect(logs).toEqual([]);
    expect(raw).not.toContain(SECRET);
  });

  it('tells a parser crash from invalid syntax and never sends its message', async () => {
    await fakeType('crashing', () =>
      Promise.resolve({
        id: 'crashing',
        diagram: fakeDiagram({
          parser: {
            parse: (text) => {
              throw new TypeError(`cannot read ${text}`);
            },
          },
        }),
      })
    );
    await expect(mermaid.parse(`crashing ${SECRET}`)).rejects.toThrow(TypeError);
    const { spans, events, logs, raw } = await flush();

    expect(rootOf(spans, 'validate')).toMatchObject({
      'validate.outcome': 'failed',
      'validate.failure_reason': 'parser_crashed',
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      exception: { values: [{ type: 'Error', value: 'validate failed' }] },
      fingerprint: ['validate', 'parser_crashed'],
      tags: { 'validate.failure_reason': 'parser_crashed' },
    });
    expect(logs).toHaveLength(1);
    expect(logs[0].body).toBe('validate failed');
    expect(values(logs[0].attributes)).toMatchObject({
      'validate.step': 'parse',
      'error.type': 'TypeError',
    });
    expect(raw).not.toContain(SECRET);
  });

  it('keeps the data of the host page out', async () => {
    const hostScope = Sentry.getIsolationScope();
    hostScope.setUser({ id: 'host-user', email: 'host@example.com' });
    hostScope.setTag('host-tag', 'host-value');
    hostScope.setAttributes({ hostAttribute: 'host-attribute' });
    await fakeType('hosted', () =>
      Promise.resolve({
        id: 'hosted',
        diagram: fakeDiagram({
          parser: {
            parse: () => {
              throw new TypeError();
            },
          },
        }),
      })
    );
    await expect(mermaid.parse('hosted')).rejects.toThrow(TypeError);
    const { events, logs, metrics, spans, raw } = await flush();

    for (const sent of [events, logs, metrics, spans]) {
      expect(sent).not.toEqual([]);
    }
    expect(raw).not.toMatch(/host-|host@|hostAttribute/);
  });

  describe('render', () => {
    const element = (text: string) => {
      const node = document.createElement('div');
      node.textContent = text;
      document.body.append(node);
      return node;
    };

    it('gives each diagram of mermaid.run one run that ends after the insert', async () => {
      const nodes = [element('info'), element('info')];
      await mermaid.run({
        nodes,
        postRenderCallback: () => {
          throw new Error('host page error');
        },
        suppressErrors: true,
      });
      const { spans, events } = await flush();

      const roots = spans.filter(({ name }) => name === 'render');
      expect(roots).toHaveLength(2);
      expect(new Set(roots.map(({ trace_id }) => trace_id)).size).toBe(2);
      for (const { attributes } of roots) {
        expect(values(attributes)).toMatchObject({
          'render.outcome': 'completed',
          'render.diagram_type': 'info',
        });
      }
      const last = spans.filter(({ trace_id }) => trace_id === roots[1].trace_id);
      expect(last.map(({ name }) => name).sort()).toEqual([
        'render',
        'render.detect',
        'render.draw',
        'render.insert',
        'render.parse',
        'render.sanitize',
      ]);
      expect(events).toEqual([]);
    });

    it('ends a direct render when it resolves, without an insert step', async () => {
      await mermaid.render('direct', 'info');
      const { spans } = await flush();
      expect(rootOf(spans, 'render')['render.outcome']).toBe('completed');
      expect(spans.map(({ name }) => name)).not.toContain('render.insert');
    });

    it('does not count the error diagram as a drawing step', async () => {
      await expect(mermaid.render('invalid', 'info unknown')).rejects.toThrow();
      const { spans } = await flush();
      expect(rootOf(spans, 'render')).toMatchObject({
        'render.outcome': 'rejected',
        'render.failure_reason': 'invalid_syntax',
        'render.diagram_type': 'info',
      });
      expect(spans.map(({ name }) => name)).not.toContain('render.draw');
    });

    it('reports text over maxTextSize as rejected', async () => {
      // Drawing the replacement flowchart needs SVG features that jsdom does not have.
      await mermaid.render('large', `info\n%% \n${' '.repeat(60_000)}x`).catch(() => undefined);
      const { spans } = await flush();
      expect(rootOf(spans, 'render')).toMatchObject({
        'render.outcome': 'rejected',
        'render.failure_reason': 'text_too_large',
      });
    });

    it('reports a renderer error as failed', async () => {
      await fakeType('undrawable', () =>
        Promise.resolve({
          id: 'undrawable',
          diagram: fakeDiagram({
            renderer: {
              draw: () => {
                throw new Error(SECRET);
              },
            },
          }),
        })
      );
      await expect(mermaid.render('broken', 'undrawable')).rejects.toThrow(SECRET);
      const { spans, raw } = await flush();
      expect(rootOf(spans, 'render')).toMatchObject({
        'render.outcome': 'failed',
        'render.failure_reason': 'draw_failed',
      });
      expect(spans.find(({ name }) => name === 'render.draw').status).toBe('error');
      expect(raw).not.toContain(SECRET);
    });
  });

  describe('external', () => {
    it('stays open until a lazy diagram is activated', async () => {
      await fakeType('lazy', () => Promise.resolve({ id: 'lazy', diagram: fakeDiagram() }));
      await mermaid.parse('info');
      expect((await flush()).spans.map(({ name }) => name)).not.toContain('external');

      await mermaid.parse('lazy');
      await mermaid.parse('lazy');
      const { spans, metrics } = await flush();
      expect(rootOf(spans, 'external')).toMatchObject({
        'external.outcome': 'completed',
        'external.diagram_type': 'lazy',
      });
      expect(spans.map(({ name }) => name)).toEqual(
        expect.arrayContaining(['external.add_detector', 'external.load', 'external.activate'])
      );
      expect(metrics.filter(({ name }) => name === 'external.runs')).toHaveLength(1);
    });

    it('reports a failed eager load', async () => {
      await expect(
        mermaid.registerExternalDiagrams(
          [{ id: 'eager', detector: () => false, loader: () => Promise.reject(new Error(SECRET)) }],
          { lazyLoad: false }
        )
      ).rejects.toThrow('Failed to load 1 external diagrams');
      const { spans, raw } = await flush();
      expect(rootOf(spans, 'external')).toMatchObject({
        'external.outcome': 'failed',
        'external.failure_reason': 'module_load_failed',
      });
      expect(raw).not.toContain(SECRET);
    });

    it('completes when the diagram is already active', async () => {
      registerDiagram('active', fakeDiagram());
      await fakeType('active', () => Promise.reject(new Error('must not load')));
      await mermaid.parse('active');
      const { spans } = await flush();
      expect(rootOf(spans, 'external')['external.outcome']).toBe('completed');
      expect(spans.map(({ name }) => name)).not.toContain('external.load');
    });
  });
});
