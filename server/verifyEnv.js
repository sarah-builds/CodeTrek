// server/verifyEnv.js
require('dotenv').config({ path: require('path').join(__dirname, '.env') });
const config = require('./config');
const mongoose = require('mongoose');

console.log('✅ Configuration loaded and validated.');
console.log('Port:', config.port);
// Mask potential credentials in the URI for safety (replace user:pass@ with ****@ if present)
const maskUri = uri => uri.replace(/\/\/([^@]+)@/, '//****@');
console.log('MongoDB URI (dev):', maskUri(config.mongoUri));
console.log('MongoDB URI (test):', maskUri(config.mongoUriTest));console.log('Client origin:', config.clientOrigin);
console.log('Log level:', config.logLevel);

// Verify dev DB connection
mongoose
  .connect(config.mongoUri, { useNewUrlParser: true, useUnifiedTopology: true })
  .then(() => {
    console.log('✅ Development MongoDB connection successful.');
    return mongoose.connection.close();
  })
  .catch(err => {
    console.error('❌ Development MongoDB connection failed:', err.message);
  })
  .finally(() => {
    // Verify test DB connection using mongodb-memory-server
    const { MongoMemoryServer } = require('mongodb-memory-server');
    MongoMemoryServer.create()
      .then(mongod => mongod.getUri())
      .then(uri => {
        console.log('✅ In‑memory test DB URI obtained.');
        return mongoose.connect(uri, { useNewUrlParser: true, useUnifiedTopology: true });
      })
      .then(() => {
        console.log('✅ Test MongoDB connection successful (in‑memory).');
        return mongoose.connection.close();
      })
      .catch(err => {
        console.error('❌ Test MongoDB connection failed:', err.message);
      });
  });
