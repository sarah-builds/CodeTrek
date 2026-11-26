// server/routes/analysis.js
/**
 * Analysis Routes – Milestone 3, Phase 7.
 *
 * Mounted under /api/repositories/:id/analysis in server/index.js.
 * Requires authentication for all endpoints.
 */

'use strict';

const router = require('express').Router({ mergeParams: true });
const asyncHandler = require('express-async-handler');
const { authenticate } = require('../middleware/auth');
const controller = require('../controllers/analysisController');

// All analysis endpoints require authentication
router.use(authenticate);

// A. Analysis status
router.get('/status', asyncHandler(controller.getAnalysisStatus));

// B. File analysis
router.get('/files', asyncHandler(controller.getFileAnalysis));

// C. Symbols
router.get('/symbols', asyncHandler(controller.getSymbols));

// D. Dependencies
router.get('/dependencies', asyncHandler(controller.getDependencies));

// E. Call sites
router.get('/calls', asyncHandler(controller.getCalls));

module.exports = router;
