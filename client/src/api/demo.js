// client/src/api/demo.js
import api from './axios';

export async function listDemoRepositories(signal) {
  const res = await api.get('/api/demo/repositories', { signal });
  return res.data;
}

export async function getDemoRepository(repoId, signal) {
  const res = await api.get(`/api/demo/repositories/${repoId}`, { signal });
  return res.data;
}

export async function getDemoRepositoryTree(repoId, signal) {
  const res = await api.get(`/api/demo/repositories/${repoId}/tree`, { signal });
  return res.data;
}

export async function getDemoFileContent(repoId, path, signal) {
  const res = await api.get(`/api/demo/repositories/${repoId}/files/content`, {
    params: { path },
    signal,
  });
  return res.data;
}

export async function getDemoAnalysisStatus(repoId, signal) {
  const res = await api.get(`/api/demo/repositories/${repoId}/analysis/status`, { signal });
  return res.data;
}

export async function getDemoFileAnalysis(repoId, path, signal) {
  const res = await api.get(`/api/demo/repositories/${repoId}/analysis/files`, {
    params: { path },
    signal,
  });
  return res.data;
}

export async function getDemoSymbols(repoId, { kind, page = 1, limit = 50 } = {}, signal) {
  const params = { page, limit };
  if (kind) params.kind = kind;
  const res = await api.get(`/api/demo/repositories/${repoId}/analysis/symbols`, {
    params,
    signal,
  });
  return res.data;
}

export async function getDemoDependencies(repoId, { resolved, page = 1, limit = 100 } = {}, signal) {
  const params = { page, limit };
  if (resolved === 'true' || resolved === 'false') {
    params.resolved = resolved;
  }
  const res = await api.get(`/api/demo/repositories/${repoId}/analysis/dependencies`, {
    params,
    signal,
  });
  return res.data;
}

export async function getDemoCalls(repoId, { callee, callType, resolved, page = 1, limit = 50 } = {}, signal) {
  const params = { page, limit };
  if (callee && callee.trim()) params.callee = callee.trim();
  if (callType) params.callType = callType;
  if (resolved === 'true' || resolved === 'false') params.resolved = resolved;
  const res = await api.get(`/api/demo/repositories/${repoId}/analysis/calls`, {
    params,
    signal,
  });
  return res.data;
}

export async function getDemoSuggestedQuestions(repoId, signal) {
  const res = await api.get(`/api/demo/repositories/${repoId}/suggested-questions`, { signal });
  return res.data;
}

export async function askDemoRepository(repoId, question) {
  const res = await api.post(`/api/demo/repositories/${repoId}/ask`, { question });
  return res.data;
}

export async function askDemoRepositoryStream(repoId, question, { onDelta } = {}) {
  const baseURL = api.defaults.baseURL || '';
  const url = `${baseURL}/api/demo/repositories/${repoId}/ask?stream=true`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({ question }),
  });

  if (!response.ok) {
    let errData = {};
    try { errData = await response.json(); } catch {}
    const err = new Error(errData.error || errData.message || `Request failed (${response.status})`);
    err.response = { status: response.status, data: errData };
    throw err;
  }

  const ct = response.headers.get('content-type') || '';
  if (!ct.includes('text/event-stream') || !response.body?.getReader) {
    return response.json();
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalData = null;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() || '';
    for (const block of blocks) {
      let eventType = 'message';
      let dataStr = '';
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) eventType = line.slice(6).trim();
        else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
      }
      if (!dataStr) continue;
      const parsed = JSON.parse(dataStr);
      if (eventType === 'delta' && parsed.text && typeof onDelta === 'function') {
        onDelta(parsed.text);
      } else if (eventType === 'done') {
        finalData = parsed;
      } else if (eventType === 'error') {
        const err = new Error(parsed.error || 'Streaming failed');
        err.response = { status: 502, data: parsed };
        throw err;
      }
    }
  }

  return finalData || { answer: '', citations: [], insufficientContext: false };
}
