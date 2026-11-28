// client/src/api/axios.js
import axios from 'axios';

// Vite exposes env vars prefixed with VITE_
// In production (served by Express on the same origin), default to relative URLs ('') when VITE_API_URL is unset.
const baseURL = import.meta.env.VITE_API_URL || (import.meta.env.PROD ? '' : 'http://localhost:5000');

const api = axios.create({
  baseURL,
  withCredentials: true, // send HttpOnly JWT cookie automatically
});

export default api;
