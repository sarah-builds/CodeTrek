// server/routes/profile.js
const express = require('express');
const asyncHandler = require('express-async-handler');
const User = require('../models/User');
const { authenticate } = require('../middleware/auth');

const router = express.Router();

// Protected route to get current user profile (id, name, email)
router.get(
  '/',
  authenticate,
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.userId).select('-passwordHash');
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }
    res.json({ id: user._id, name: user.name, email: user.email });
  })
);

module.exports = router;
