// server/services/embeddingProvider.js
/**
 * Embedding Provider Abstraction – supports 'gemini' and 'jina'.
 */

'use strict';

const config = require('../config');
const geminiService = require('./geminiEmbeddingService');
const jinaService = require('./jinaEmbeddingService');

function getEmbeddingProvider({ provider, model, dimensions } = {}) {
  const resolvedProvider = (provider || config.embeddingProvider || 'gemini').toLowerCase();

  if (resolvedProvider === 'jina') {
    const resolvedModel = model || (config.embeddingProvider === 'jina' ? config.embeddingModel : jinaService.DEFAULT_JINA_MODEL);
    const resolvedDims = dimensions || config.embeddingDimensions || 768;
    return {
      name: 'jina',
      model: resolvedModel,
      dimensions: resolvedDims,
      isConfigured: () => Boolean(config.jinaApiKey),
      embedDocuments: (texts, options = {}) =>
        jinaService.embedTexts(texts, {
          ...options,
          model: resolvedModel,
          dimensions: resolvedDims,
          task: 'retrieval.passage',
        }),
      embedQuery: (text, options = {}) =>
        jinaService.embedText(text, {
          ...options,
          model: resolvedModel,
          dimensions: resolvedDims,
          task: 'retrieval.query',
        }),
    };
  }

  if (resolvedProvider === 'gemini') {
    const resolvedModel = model || (config.embeddingProvider === 'gemini' ? config.embeddingModel : config.geminiEmbeddingModel) || 'gemini-embedding-001';
    const resolvedDims = dimensions || config.embeddingDimensions || config.geminiEmbeddingDimensions || 768;
    return {
      name: 'gemini',
      model: resolvedModel,
      dimensions: resolvedDims,
      isConfigured: () => Boolean(config.geminiApiKey),
      embedDocuments: (texts, options = {}) =>
        geminiService.embedTexts(texts, {
          ...options,
          model: resolvedModel,
          dimensions: resolvedDims,
          taskType: 'RETRIEVAL_DOCUMENT',
        }),
      embedQuery: (text, options = {}) =>
        geminiService.embedText(text, {
          ...options,
          model: resolvedModel,
          dimensions: resolvedDims,
          taskType: 'RETRIEVAL_QUERY',
        }),
    };
  }

  const err = new Error(`Unsupported embedding provider: ${resolvedProvider}`);
  err.code = 'UnsupportedEmbeddingProvider';
  err.status = 400;
  throw err;
}

module.exports = {
  getEmbeddingProvider,
};
