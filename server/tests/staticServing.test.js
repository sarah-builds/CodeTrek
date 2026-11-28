const request = require('supertest');
const path = require('path');
const mongoose = require('mongoose');
const { close: closeWorkerPool } = require('../services/analysisWorkerPool');

// Ensure production mode for static serving
process.env.NODE_ENV = 'production';

// Require the app after setting env
const { app } = require('../index');

afterAll(async () => {
  await closeWorkerPool();
  await mongoose.disconnect();
});

describe('Static serving in production', () => {
  test('GET / returns index.html', async () => {
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    expect(res.header['content-type']).toMatch(/html/);
    // basic check that response contains the built index marker
    expect(res.text).toContain('<!DOCTYPE html>');
  });

  test('GET deep link returns index.html', async () => {
    const res = await request(app).get('/some/deep/link');
    expect(res.status).toBe(200);
    expect(res.header['content-type']).toMatch(/html/);
    expect(res.text).toContain('<!DOCTYPE html>');
  });

  test('GET static asset returns file', async () => {
    // Assuming a built CSS asset exists; fallback to any asset present
    const assetPath = '/assets/index-CFNuRdcb.css';
    const res = await request(app).get(assetPath);
    expect(res.status).toBe(200);
    expect(res.header['content-type']).toMatch(/css/);
  });

  test('Unknown API route returns JSON 404', async () => {
    const res = await request(app).get('/api/unknown');
    expect(res.status).toBe(404);
    expect(res.body).toHaveProperty('message', 'Not Found');
  });

  test('Existing API health endpoint works', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('status', 'ok');
  });
});
