// client/src/api/axios.js
import axios from 'axios';

// Vite exposes env vars prefixed with VITE_
const baseURL = import.meta.env.VITE_API_URL || 'http://localhost:5000';

const api = axios.create({
  baseURL,
  withCredentials: true, // send HttpOnly JWT cookie automatically
});

export default api;
