// server/routes/auth.js
const express = require('express');
const jwt = require('jsonwebtoken');
const Joi = require('joi');
const User = require('../models/User');
const config = require('../config');
const asyncHandler = require('express-async-handler');

const router = express.Router();

// Validation schemas
const registerSchema = Joi.object({
  name: Joi.string().min(1).max(100).required(),
  email: Joi.string().email().required(),
  password: Joi.string().min(8).max(128).required(),
});

const loginSchema = Joi.object({
  email: Joi.string().email().required(),
  password: Joi.string().required(),
});

// Helper to issue JWT cookie
function setJwtCookie(res, userId) {
  const token = jwt.sign({ sub: userId }, config.jwtSecret, { expiresIn: '7d' });
  // HttpOnly, SameSite=Strict, Secure only in prod (env var not set here)
  res.cookie('token', token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
    path: '/',
  });
}

// Register endpoint
router.post(
  '/register',
  asyncHandler(async (req, res) => {
    const { error, value } = registerSchema.validate(req.body);
    if (error) {
      return res.status(400).json({ message: error.details[0].message });
    }
    const { name, email, password } = value;
    const existing = await User.findOne({ email });
    if (existing) {
      return res.status(409).json({ message: 'Email already in use' });
    }
    const user = await User.register({ name, email, password });
    setJwtCookie(res, user._id);
    res.status(201).json({ id: user._id, name: user.name, email: user.email });
  })
);

// Login endpoint
router.post(
  '/login',
  asyncHandler(async (req, res) => {
    const { error, value } = loginSchema.validate(req.body);
    if (error) {
      return res.status(400).json({ message: error.details[0].message });
    }
    const { email, password } = value;
    const user = await User.findOne({ email });
    if (!user) {
      return res.status(401).json({ message: 'Invalid credentials' });
    }
    const valid = await user.isValidPassword(password);
    if (!valid) {
      return res.status(401).json({ message: 'Invalid credentials' });
    }
    setJwtCookie(res, user._id);
    res.json({ id: user._id, name: user.name, email: user.email });
  })
);

// Logout endpoint – clear cookie
router.post(
  '/logout',
  (req, res) => {
    res.clearCookie('token', { path: '/' });
    res.json({ message: 'Logged out' });
  }
);

// Get current user – protected route
router.get(
  '/me',
  // authenticate user via JWT cookie
  require('../middleware/auth').authenticate,
  asyncHandler(async (req, res) => {
    const userId = req.userId; // set by auth middleware
    const user = await User.findById(userId).select('-passwordHash');
    if (!user) {
      // Authentication succeeded but user record missing – treat as unauthorized
      return res.status(401).json({ message: 'Unauthorized' });
    }
    res.json({ id: user._id, name: user.name, email: user.email });
  })
);

module.exports = router;
