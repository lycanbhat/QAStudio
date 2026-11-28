import { beforeEach, describe, expect, it } from 'vitest';
import { emptyMockRule, useEvidence } from './store';

describe('evidence store', () => {
  beforeEach(() => {
    useEvidence.getState().clearLive();
    useEvidence.setState({ history: null, sessionMocks: [], projectMocks: [] });
  });

  it('tracks live console, errors and network request->response updates', () => {
    const st = useEvidence.getState();
    st.onConsole({
      sessionId: 's1',
      level: 'warn',
      text: 'slow',
      url: 'http://x',
      line: 10,
      column: 2,
      timestamp: 100,
    });
    st.onError({
      sessionId: 's1',
      name: 'TypeError',
      message: 'boom',
      stack: 'at f',
      timestamp: 101,
    });
    st.onNetwork({
      sessionId: 's1',
      requestId: 'r1',
      phase: 'request',
      method: 'GET',
      url: 'http://x/api',
      resourceType: 'fetch',
      status: null,
      statusText: null,
      requestHeaders: {},
      responseHeaders: {},
      postData: null,
      responseBody: null,
      responseBodyTruncated: false,
      mimeType: null,
      durationMs: null,
      sizeBytes: null,
      errorText: null,
      mocked: false,
      timestamp: 102,
    });
    st.onNetwork({
      sessionId: 's1',
      requestId: 'r1',
      phase: 'response',
      method: 'GET',
      url: 'http://x/api',
      resourceType: 'fetch',
      status: 200,
      statusText: 'OK',
      requestHeaders: {},
      responseHeaders: { 'content-type': 'application/json' },
      postData: null,
      responseBody: '{"ok":true}',
      responseBodyTruncated: false,
      mimeType: 'application/json',
      durationMs: 12,
      sizeBytes: 11,
      errorText: null,
      mocked: true,
      timestamp: 102,
    });

    const cur = useEvidence.getState();
    expect(cur.console).toHaveLength(1);
    expect(cur.errors).toHaveLength(1);
    expect(cur.network).toHaveLength(1);
    expect(cur.network[0]?.status).toBe(200);
    expect(cur.network[0]?.mocked).toBe(true);
  });

  it('creates default mock rules', () => {
    const r = emptyMockRule({ url: '**/login', status: 401 });
    expect(r.enabled).toBe(true);
    expect(r.url).toBe('**/login');
    expect(r.status).toBe(401);
  });
});
