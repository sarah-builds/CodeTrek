const config = require('./config'); // Load validated config
const express = require('express');
const cookieParser = require('cookie-parser');
const cors = require('cors');
const mongoose = require('mongoose');
const authRouter = require('./routes/auth');
const profileRouter = require('./routes/profile');
const repositoryRouter = require('./routes/repository');
const askRouter = require('./routes/ask');
const analysisRouter = require('./routes/analysis');
const demoRouter = require('./routes/demo');
const { logger } = require('./utils/logger');
const { errorHandler } = require('./middleware/errorHandler');
const { recoverInterruptedRagJobs } = require('./jobs/ragJobRunner');

const app = express();
app.set('trust proxy', config.trustProxy);
const PORT = config.port;

// Middleware
app.use(express.json());
app.use(cookieParser());
app.use(cors({
  origin: config.clientOrigin,
  credentials: true,
}));

// Connect to MongoDB with graceful shutdown handling
mongoose
  .connect(config.mongoUri, {
    useNewUrlParser: true,
    useUnifiedTopology: true,
  })
  .then(() => {
    logger.info('MongoDB connected');
    if (require.main === module) {
      recoverInterruptedRagJobs().catch((err) => {
        logger.warn('Failed to recover interrupted RAG jobs: %s', err.message);
      });
    }
  })
  .catch((err) => {
    logger.error('MongoDB connection error', err);
    process.exit(1);
  });

// Routes
app.use('/api/auth', authRouter);
app.use('/api/profile', profileRouter);
app.use('/api/repositories/:id/analysis', analysisRouter);
app.use('/api/repositories', repositoryRouter);
app.use('/api/repositories/:id/ask', askRouter);
app.use('/api/demo', demoRouter);

let lastQdrantKeepAliveAt = 0;
let lastQdrantStatus = 'skipped';
const QDRANT_KEEPALIVE_INTERVAL_MS = 5 * 60 * 1000;

app.get('/api/health', async (req, res) => {
  const payload = { status: 'ok' };
  if (config.qdrantUrl && process.env.NODE_ENV !== 'test') {
    const now = Date.now();
    if (now - lastQdrantKeepAliveAt >= QDRANT_KEEPALIVE_INTERVAL_MS) {
      lastQdrantKeepAliveAt = now;
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3000);
        const qRes = await fetch(
          `${config.qdrantUrl.replace(/\/+$/, '')}/collections/${encodeURIComponent(config.qdrantCollection)}`,
          {
            headers: config.qdrantApiKey ? { 'api-key': config.qdrantApiKey } : {},
            signal: controller.signal,
          }
        );
        clearTimeout(timer);
        lastQdrantStatus = qRes.ok || qRes.status === 404 ? 'ok' : 'degraded';
      } catch (_) {
        lastQdrantStatus = 'degraded';
      }
    }
    payload.qdrant = lastQdrantStatus;
  }
  res.json(payload);
});

// Centralized error handling (must be after routes)
// Catch-all for unknown API routes
app.use('/api/*', (req, res) => {
  res.status(404).json({ message: 'Not Found' });
});

// Production static file serving
if (process.env.NODE_ENV === 'production') {
  const path = require('path');
  const staticPath = path.join(__dirname, '..', 'client', 'dist');
  // Ensure the static directory exists
  const fs = require('fs');
  if (!fs.existsSync(staticPath)) {
    console.error('Static assets not found at', staticPath);
    process.exit(1);
  }
  app.use(express.static(staticPath));
  // Fallback to index.html for React Router (excluding API paths)
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(staticPath, 'index.html'));
  });
}

// Centralized error handling (must be after routes)
app.use(errorHandler);

if (require.main === module) {
  const server = app.listen(PORT, () => {
    logger.info(`Server listening on port ${PORT}`);
  });

  // Graceful shutdown
  function gracefulShutdown() {
    logger.info('Received shutdown signal, closing server...');
    server.close(() => {
      logger.info('HTTP server closed');
      mongoose.disconnect().then(() => {
        logger.info('MongoDB connection closed');
        process.exit(0);
      });
    });
  }
  process.on('SIGINT', gracefulShutdown);
  process.on('SIGTERM', gracefulShutdown);

  module.exports = { app, server };
} else {
  // Export app only for tests
  module.exports = { app };
}
