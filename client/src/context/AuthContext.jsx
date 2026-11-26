// client/src/context/AuthContext.jsx
import React, { createContext, useState, useEffect } from 'react';
import api from '../api/axios';
import { useNavigate } from 'react-router-dom';

export const AuthContext = createContext();

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const navigate = useNavigate();

  // Restore session on mount
  useEffect(() => {
    const restore = async () => {
      try {
        const res = await api.get('/api/auth/me');
        setUser(res.data);
      } catch (err) {
        // Not authenticated – keep user null
        setUser(null);
      } finally {
        setLoading(false);
      }
    };
    restore();
  }, []);

  const register = async (data) => {
    // data: { name, email, password }
    const res = await api.post('/api/auth/register', data);
    setUser(res.data);
    return res.data;
  };

  const login = async (data) => {
    // data: { email, password }
    const res = await api.post('/api/auth/login', data);
    setUser(res.data);
    return res.data;
  };

  const logout = async () => {
    await api.post('/api/auth/logout');
    setUser(null);
    navigate('/login');
  };

  return (
    <AuthContext.Provider
      value={{ user, loading, register, login, logout }}
    >
      {children}
    </AuthContext.Provider>
  );
};
