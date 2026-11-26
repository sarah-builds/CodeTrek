// client/src/api/analysis.js
import api from './axios';

export async function getAnalysisStatus(repoId, signal) {
  const res = await api.get(`/api/repositories/${repoId}/analysis/status`, { signal });
  return res.data;
}

export async function getFileAnalysis(repoId, path, signal) {
  const res = await api.get(`/api/repositories/${repoId}/analysis/files`, {
    params: { path },
    signal,
  });
  return res.data;
}

export async function getSymbols(repoId, { kind, page = 1, limit = 50 } = {}, signal) {
  const params = { page, limit };
  if (kind) params.kind = kind;
  const res = await api.get(`/api/repositories/${repoId}/analysis/symbols`, {
    params,
    signal,
  });
  return res.data;
}

export async function getDependencies(repoId, { resolved, page = 1, limit = 100 } = {}, signal) {
  const params = { page, limit };
  if (resolved === 'true' || resolved === 'false') {
    params.resolved = resolved;
  }
  const res = await api.get(`/api/repositories/${repoId}/analysis/dependencies`, {
    params,
    signal,
  });
  return res.data;
}

export async function getCalls(repoId, { callee, callType, resolved, page = 1, limit = 50 } = {}, signal) {
  const params = { page, limit };
  if (callee && callee.trim()) params.callee = callee.trim();
  if (callType) params.callType = callType;
  if (resolved === 'true' || resolved === 'false') params.resolved = resolved;
  const res = await api.get(`/api/repositories/${repoId}/analysis/calls`, {
    params,
    signal,
  });
  return res.data;
}
