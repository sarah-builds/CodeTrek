// server/routes/demo.js
const express = require('express');
const asyncHandler = require('express-async-handler');
const {
  listDemoRepositories,
  getDemoRepository,
  getDemoTree,
  getDemoFiles,
  getDemoFileContent,
  getDemoAnalysisStatus,
  getDemoFileAnalysis,
  getDemoSymbols,
  getDemoDependencies,
  getDemoCalls,
  askDemoRepository,
  getDemoSuggestedQuestions,
} = require('../controllers/demoController');

const router = express.Router();

// Public, read-only demo endpoints (no auth; every controller verifies isDemo=true)
router.get('/repositories', asyncHandler(listDemoRepositories));
router.get('/repositories/:id', asyncHandler(getDemoRepository));
router.get('/repositories/:id/tree', asyncHandler(getDemoTree));
router.get('/repositories/:id/files', asyncHandler(getDemoFiles));
router.get('/repositories/:id/files/content', asyncHandler(getDemoFileContent));
router.get('/repositories/:id/graph', asyncHandler(getDemoDependencies));
router.get('/repositories/:id/analysis/status', asyncHandler(getDemoAnalysisStatus));
router.get('/repositories/:id/analysis/files', asyncHandler(getDemoFileAnalysis));
router.get('/repositories/:id/analysis/symbols', asyncHandler(getDemoSymbols));
router.get('/repositories/:id/analysis/dependencies', asyncHandler(getDemoDependencies));
router.get('/repositories/:id/analysis/calls', asyncHandler(getDemoCalls));
router.get('/repositories/:id/suggested-questions', asyncHandler(getDemoSuggestedQuestions));
router.post('/repositories/:id/ask', asyncHandler(askDemoRepository));

module.exports = router;
