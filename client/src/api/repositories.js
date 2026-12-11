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

/** New: Ask a question about a repository */
export async function askRepository(repoId, question) {
  const res = await api.post(`/api/repositories/${repoId}/ask`, { question });
  return res.data;
}

/** Trigger safe RAG reindexing for a repository */
export async function reindexRepositoryRag(repoId) {
  const res = await api.post(`/api/repositories/${repoId}/rag/reindex`);
  return res.data;
}
