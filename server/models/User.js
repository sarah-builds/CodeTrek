// server/models/User.js
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const userSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    trim: true,
  },
  email: {
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    trim: true,
  },
  passwordHash: {
    type: String,
    required: true,
  },
}, { timestamps: true });

// Instance method to compare plain password with stored hash
userSchema.methods.isValidPassword = function (password) {
  return bcrypt.compare(password, this.passwordHash);
};

// Static helper to create a user with hashed password
userSchema.statics.register = async function ({ name, email, password }) {
  const salt = await bcrypt.genSalt(12);
  const hash = await bcrypt.hash(password, salt);
  const user = await this.create({ name, email, passwordHash: hash });
  return user;
};

module.exports = mongoose.model('User', userSchema);
