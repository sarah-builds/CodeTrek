// server/routes/repository.js
const router = require('express').Router();
const asyncHandler = require('express-async-handler');
const { authenticate } = require('../middleware/auth');
const controller = require('../controllers/repositoryController');

router.use(authenticate);

router.post('/', asyncHandler(controller.createRepository));
router.get('/', asyncHandler(controller.listRepositories));
router.get('/:id', asyncHandler(controller.getRepository));
router.get('/:id/tree', asyncHandler(controller.getRepositoryTree));
router.get('/:id/files/content', asyncHandler(controller.getFileContent));
router.post('/:id/rag/reindex', asyncHandler(controller.reindexRag));
router.delete('/:id', asyncHandler(controller.deleteRepository));

module.exports = router;
