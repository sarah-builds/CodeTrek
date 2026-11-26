// server/routes/ask.js
/**
 * POST /api/repositories/:id/ask
 * Repository Q&A endpoint.
 */
const express = require('express');
const router = express.Router({ mergeParams: true });
const { authenticate } = require('../middleware/auth');
const Repository = require('../models/Repository');
const ragRetrievalService = require('../services/ragRetrievalService'); // existing service
const ragAnswerService = require('../services/ragAnswerService'); // existing service

// Helper to send uniform error responses
function errorResponse(res, status, message) {
  return res.status(status).json({ error: message });
}

router.post('/', authenticate, async (req, res) => {
  const userId = req.userId;
  const repoId = req.params.id;
  const { question } = req.body;

  // 1. Basic validation
  if (!question || typeof question !== 'string') {
    return errorResponse(res, 400, 'Question is required and must be a string');
  }
  const trimmed = question.trim();
  if (trimmed.length === 0) {
    return errorResponse(res, 400, 'Question cannot be empty');
  }
  if (trimmed.length > 500) {
    return errorResponse(res, 400, 'Question exceeds maximum length of 500 characters');
  }

  // 2. Verify repository ownership and RAG version
  let repository;
  try {
    repository = await Repository.findById(repoId);
  } catch (e) {
    return errorResponse(res, 400, 'Invalid repository id');
  }
  if (!repository) {
    return errorResponse(res, 404, 'Repository not found');
  }
  if (String(repository.ownerId) !== String(userId)) {
    return errorResponse(res, 403, 'You do not have access to this repository');
  }
  if (!repository.ragVersionId) {
    return errorResponse(res, 409, 'RAG indexing not yet published for this repository');
  }

  // 3. Retrieve relevant chunks (handle possible service errors)
  let retrieved;
  try {
    retrieved = await ragRetrievalService.retrieve({
      repositoryId: repoId,
      userId,
      ragVersionId: repository.ragVersionId,
      question: trimmed,
    });
  } catch (e) {
    console.error('RAG retrieval error', e);
    return errorResponse(res, 502, 'Failed to retrieve context');
  }

  // 4. If no context or insufficient, forward flag
  const insufficientContext = !retrieved || retrieved.chunks.length === 0;

  // 5. Generate grounded answer
  let answerResult;
  try {
    answerResult = await ragAnswerService.generateAnswer({
      question: trimmed,
      chunks: retrieved.chunks,
      ragVersionId: repository.ragVersionId,
    });
  } catch (e) {
    console.error('RAG answer generation error', e);
    return errorResponse(res, 502, 'Failed to generate answer');
  }

  // 6. Build citation list – already validated by answer service
  const response = {
    answer: answerResult.answer,
    citations: answerResult.citations || [],
    insufficientContext,
    ragVersionId: repository.ragVersionId,
  };

  return res.json(response);
});

module.exports = router;
