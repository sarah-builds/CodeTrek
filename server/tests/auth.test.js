// tests/auth.test.js
const request = require('supertest');
const { app } = require('../index'); // Express app
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const User = require('../models/User');
const { close: closeWorkerPool } = require('../services/analysisWorkerPool');

let mongo;

beforeAll(async () => {
  // Start in-memory MongoDB
  mongo = await MongoMemoryServer.create();
  const uri = mongo.getUri();
  await mongoose.disconnect();
  await mongoose.connect(uri, { useNewUrlParser: true, useUnifiedTopology: true });
});

afterAll(async () => {
  await closeWorkerPool();
  await mongoose.connection.dropDatabase();
  await mongoose.connection.close();
  await mongo.stop();
  // No server to close – app is just Express instance
});

afterEach(async () => {
  await User.deleteMany({});
});

describe('Auth API', () => {
  test('Register a new user', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Alice', email: 'alice@example.com', password: 'Password123' })
      .expect(201);
    expect(res.body).toHaveProperty('id');
    expect(res.body).toHaveProperty('email', 'alice@example.com');
    const cookies = res.headers['set-cookie'];
    expect(cookies.some(c => c.startsWith('token='))).toBe(true);
  });

  test('Reject duplicate email', async () => {
    await User.create({ name: 'Bob', email: 'bob@example.com', passwordHash: 'hash' });
    const res = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Bob2', email: 'bob@example.com', password: 'Pass12345' })
      .expect(409);
    expect(res.body).toHaveProperty('message', 'Email already in use');
  });

  test('Login with correct credentials', async () => {
    await request(app)
      .post('/api/auth/register')
      .send({ name: 'Carol', email: 'carol@example.com', password: 'Secret123' })
      .expect(201);
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'carol@example.com', password: 'Secret123' })
      .expect(200);
    expect(loginRes.body).toHaveProperty('email', 'carol@example.com');
    const cookies = loginRes.headers['set-cookie'];
    expect(cookies.some(c => c.startsWith('token='))).toBe(true);
  });

  test('Login fails with wrong password', async () => {
    await request(app)
      .post('/api/auth/register')
      .send({ name: 'Dave', email: 'dave@example.com', password: 'RightPass1' })
      .expect(201);
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'dave@example.com', password: 'WrongPass' })
      .expect(401);
    expect(res.body).toHaveProperty('message', 'Invalid credentials');
  });

  test('Access protected profile route', async () => {
    const registerRes = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Eve', email: 'eve@example.com', password: 'Secret123' })
      .expect(201);
    const cookie = registerRes.headers['set-cookie'];
    const profileRes = await request(app)
      .get('/api/profile/')
      .set('Cookie', cookie)
      .expect(200);
    expect(profileRes.body).toHaveProperty('email', 'eve@example.com');
  });

  test('Access protected route after logout returns 401', async () => {
    const registerRes = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Grace', email: 'grace@example.com', password: 'Secret123' })
      .expect(201);
    const cookie = registerRes.headers['set-cookie'];
    await request(app)
      .post('/api/auth/logout')
      .set('Cookie', cookie)
      .expect(200);
    await request(app)
      .get('/api/profile/')
      .expect(401);
  });
});
