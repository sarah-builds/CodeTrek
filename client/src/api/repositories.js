// client/src/api/repositories.js
import api from './axios';

export async function listRepositories(signal) {
  const res = await api.get('/api/repositories', { signal });
  return res.data;
}

export async function createRepository(url) {
  const res = await api.post('/api/repositories', { url });
  return res.data;
}

export async function getRepository(repoId, signal) {
  const res = await api.get(`/api/repositories/${repoId}`, { signal });
  return res.data;
}

export async function getRepositoryTree(repoId, signal) {
  const res = await api.get(`/api/repositories/${repoId}/tree`, { signal });
  return res.data;
}

export async function getFileContent(repoId, path, signal) {
  const res = await api.get(`/api/repositories/${repoId}/files/content`, {
    params: { path },
    signal,
  });
  return res.data;
}

export async function deleteRepository(repoId) {
  await api.delete(`/api/repositories/${repoId}`);
}

/** Ask a question about a repository (non-streaming JSON) */
export async function askRepository(repoId, question) {
  const res = await api.post(`/api/repositories/${repoId}/ask`, { question });
  return res.data;
}

/** Ask a question with SSE streaming, falling back to non-streaming JSON if needed */
export async function askRepositoryStream(repoId, question, { onDelta } = {}) {
  const baseURL = api.defaults.baseURL || '';
  const url = `${baseURL}/api/repositories/${repoId}/ask?stream=true`;

  const response = await fetch(url, {
    method: 'POST',
    credentials: 'include',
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

/** Trigger safe RAG reindexing for a repository */
export async function reindexRepositoryRag(repoId) {
  const res = await api.post(`/api/repositories/${repoId}/rag/reindex`);
  return res.data;
}
