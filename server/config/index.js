// server/config/index.js
const Joi = require('joi');
require('dotenv').config();

// Define required environment variables and validation schema
const envSchema = Joi.object({
  PORT: Joi.number().default(5000),
  MONGODB_URI: Joi.string().uri().required(),
  MONGODB_URI_TEST: Joi.string().uri().required(),
  JWT_SECRET: Joi.string().min(32).required(),
  CLIENT_ORIGIN: Joi.string().uri().required(),
  LOG_LEVEL: Joi.string().default('info'),
  GEMINI_API_KEY: Joi.string().allow('').optional(),
  GEMINI_EMBEDDING_MODEL: Joi.string().default('gemini-embedding-001'),
  GEMINI_EMBEDDING_DIMENSIONS: Joi.number().integer().positive().default(768),
  GEMINI_CHAT_MODEL: Joi.string().default('gemini-3.5-flash-lite'),
  EMBEDDING_PROVIDER: Joi.string().valid('gemini', 'jina').default('gemini'),
  EMBEDDING_MODEL: Joi.string().allow('').optional(),
  EMBEDDING_DIMENSIONS: Joi.number().integer().positive().optional(),
  JINA_API_KEY: Joi.string().allow('').when('EMBEDDING_PROVIDER', {
    is: 'jina',
    then: Joi.string().min(1).required(),
    otherwise: Joi.optional(),
  }),
  QDRANT_URL: Joi.string().uri().allow('').optional(),
  QDRANT_API_KEY: Joi.string().allow('').optional(),
  QDRANT_COLLECTION: Joi.string().default('code_chunks'),
  RAG_TOP_K: Joi.number().integer().min(1).max(20).default(5),
  GITHUB_TOKEN: Joi.string().allow('').optional(),
  TRUST_PROXY: Joi.alternatives().try(Joi.boolean(), Joi.number().integer().min(0), Joi.string()).default(1),
  DEMO_ASK_RATE_LIMIT_MAX: Joi.number().integer().min(1).default(5),
  DEMO_ASK_RATE_LIMIT_WINDOW_MS: Joi.number().integer().min(1000).default(10 * 60 * 1000),
  DEMO_ASK_DAILY_CAP: Joi.number().integer().min(1).default(150),
  DEMO_ASK_MAX_QUESTION_LENGTH: Joi.number().integer().min(10).max(2000).default(500),
  DEMO_ASK_TOP_K: Joi.number().integer().min(1).max(20).default(5),
  DEMO_ASK_CACHE_TTL_MS: Joi.number().integer().min(1000).default(24 * 60 * 60 * 1000),
}).unknown();

function validateConfig(env = process.env) {
  return envSchema.validate(env);
}

const { error, value: envVars } = validateConfig(process.env);
if (error) {
  // eslint-disable-next-line no-console
  console.error(`Config validation error: ${error.message}`);
  process.exit(1);
}

const embeddingProvider = envVars.EMBEDDING_PROVIDER || 'gemini';
const embeddingModel =
  envVars.EMBEDDING_MODEL ||
  (embeddingProvider === 'jina' ? 'jina-embeddings-v3' : envVars.GEMINI_EMBEDDING_MODEL);
const embeddingDimensions = envVars.EMBEDDING_DIMENSIONS || envVars.GEMINI_EMBEDDING_DIMENSIONS;

module.exports = {
  port: envVars.PORT,
  mongoUri: envVars.MONGODB_URI,
  mongoUriTest: envVars.MONGODB_URI_TEST,
  jwtSecret: envVars.JWT_SECRET,
  clientOrigin: envVars.CLIENT_ORIGIN,
  logLevel: envVars.LOG_LEVEL,
  geminiApiKey: envVars.GEMINI_API_KEY || '',
  geminiEmbeddingModel: envVars.GEMINI_EMBEDDING_MODEL,
  geminiEmbeddingDimensions: envVars.GEMINI_EMBEDDING_DIMENSIONS,
  geminiChatModel: envVars.GEMINI_CHAT_MODEL,
  embeddingProvider,
  embeddingModel,
  embeddingDimensions,
  jinaApiKey: envVars.JINA_API_KEY || '',
  qdrantUrl: envVars.QDRANT_URL || '',
  qdrantApiKey: envVars.QDRANT_API_KEY || '',
  qdrantCollection: envVars.QDRANT_COLLECTION,
  ragTopK: envVars.RAG_TOP_K,
  githubToken: envVars.GITHUB_TOKEN || '',
  trustProxy: envVars.TRUST_PROXY,
  demoAskRateLimitMax: envVars.DEMO_ASK_RATE_LIMIT_MAX,
  demoAskRateLimitWindowMs: envVars.DEMO_ASK_RATE_LIMIT_WINDOW_MS,
  demoAskDailyCap: envVars.DEMO_ASK_DAILY_CAP,
  demoAskMaxQuestionLength: envVars.DEMO_ASK_MAX_QUESTION_LENGTH,
  demoAskTopK: envVars.DEMO_ASK_TOP_K,
  demoAskCacheTtlMs: envVars.DEMO_ASK_CACHE_TTL_MS,
  validateConfig,
};
