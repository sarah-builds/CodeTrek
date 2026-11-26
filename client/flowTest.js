const axios = require('axios');

const baseURL = process.env.VITE_API_URL || 'http://localhost:5000';

// Simple cookie storage
let cookieJar = '';

function setCookieFromResponse(res) {
  const setCookie = res.headers['set-cookie'];
  if (setCookie) {
    // Take first cookie (token) and store it
    cookieJar = setCookie.map(c => c.split(';')[0]).join('; ');
  }
}

function axiosInstance() {
  return axios.create({
    baseURL,
    withCredentials: true,
    headers: cookieJar ? { Cookie: cookieJar } : undefined,
  });
}

async function run() {
  try {
    console.log('--- Registration ---');
    const regRes = await axios.create({ baseURL, withCredentials: true }).post('/api/auth/register', {
      name: 'FlowUser',
      email: 'flow@example.com',
      password: 'Pass1234',
    });
    setCookieFromResponse(regRes);
    console.log('Registered, cookie stored:', cookieJar);

    console.log('--- Logout (clear session) ---');
    const logoutRes = await axiosInstance().post('/api/auth/logout');
    setCookieFromResponse(logoutRes);
    console.log('Logout response Set-Cookie header:', logoutRes.headers['set-cookie']);

    console.log('--- Login ---');
    const loginRes = await axios.create({ baseURL, withCredentials: true }).post('/api/auth/login', {
      email: 'flow@example.com',
      password: 'Pass1234',
    });
    setCookieFromResponse(loginRes);
    console.log('Logged in, cookie now:', cookieJar);

    console.log('--- Get current user (dashboard) ---');
    const me = await axiosInstance().get('/api/auth/me');
    console.log('Current user:', me.data);

    console.log('--- Simulate page refresh (call me again) ---');
    const me2 = await axiosInstance().get('/api/auth/me');
    console.log('After refresh:', me2.data);

    console.log('--- Logout ---');
    const finalLogout = await axiosInstance().post('/api/auth/logout');
    console.log('Logout Set-Cookie header:', finalLogout.headers['set-cookie']);

    console.log('--- Access protected route after logout (should fail) ---');
    try {
      await axiosInstance().get('/api/auth/me');
    } catch (err) {
      console.log('Expected error status:', err.response?.status, 'message:', err.response?.data?.message);
    }
  } catch (err) {
    console.error('Flow test error:', err);
  }
}

run();
