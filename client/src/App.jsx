// client/src/App.jsx
import React from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import LandingPage from './pages/LandingPage';
import Login from './pages/Login';
import Register from './pages/Register';
import Dashboard from './pages/Dashboard';
import FileExplorer from './pages/FileExplorer';
import CodebaseExplorer from './pages/CodebaseExplorer';
import DependencyGraphPage from './pages/DependencyGraphPage';
import ProtectedRoute from './components/ProtectedRoute';
import { ThemeProvider } from './context/ThemeContext';

function App() {
  return (
    <Router>
      <ThemeProvider>
        <AuthProvider>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/demo/:id" element={<CodebaseExplorer demoMode />} />
          <Route path="/demo/:id/graph" element={<DependencyGraphPage demoMode />} />
          <Route path="/login" element={<Login />} />
          <Route path="/register" element={<Register />} />
          <Route
            path="/dashboard"
            element={
              <ProtectedRoute>
                <Dashboard />
              </ProtectedRoute>
            }
          />
          <Route
            path="/repositories/:id/files"
            element={
              <ProtectedRoute>
                <FileExplorer />
              </ProtectedRoute>
            }
          />
          <Route
            path="/repositories/:id/explorer"
            element={
              <ProtectedRoute>
                <CodebaseExplorer />
              </ProtectedRoute>
            }
          />
          <Route
            path="/repositories/:id/graph"
            element={
              <ProtectedRoute>
                <DependencyGraphPage />
              </ProtectedRoute>
            }
          />
          {/* Default redirect */}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </AuthProvider>
      </ThemeProvider>
    </Router>
  );
}

export default App;
