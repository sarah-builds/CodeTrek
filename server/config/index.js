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
  QDRANT_URL: Joi.string().uri().allow('').optional(),
  QDRANT_API_KEY: Joi.string().allow('').optional(),
  QDRANT_COLLECTION: Joi.string().default('code_chunks'),
  GITHUB_TOKEN: Joi.string().allow('').optional(),
}).unknown();

const { error, value: envVars } = envSchema.validate(process.env);
if (error) {
  // eslint-disable-next-line no-console
  console.error(`Config validation error: ${error.message}`);
  process.exit(1);
}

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
  qdrantUrl: envVars.QDRANT_URL || '',
  qdrantApiKey: envVars.QDRANT_API_KEY || '',
  qdrantCollection: envVars.QDRANT_COLLECTION,
  githubToken: envVars.GITHUB_TOKEN || '',
};
