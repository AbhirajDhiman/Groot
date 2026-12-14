const mongoose = require('mongoose');
const { withLatestCommit } = require('../utils/repositoryCommits');
const readableRepositories = require('../utils/repositoryAccess');
const { usernameCollation, usernamePattern, usernameHelp } = require('../utils/usernames');
const User = require('../models/userModel');
const { hashPassword, comparePassword, generateToken } = require('../utils/authUtils');

// Public dummy hash used to do comparable password work for unknown accounts.
const unknownAccountHash = '$2a$10$IX1roHVRWxQ3cQsp8ybEBes06e93XRIwL8OykvDgppS9QJ6QUX5Fa';

/**
 * Registers a new user.
 */
async function signup(req, res) {
  res.set('Cache-Control', 'no-store');
  const { username: requestedUsername, email: requestedEmail, password, website } = req.body || {};
  if (website !== undefined && website !== '') {
    return res.status(400).json({ error: 'Could not process this signup.' });
  }
  const username = typeof requestedUsername === 'string' ? requestedUsername.trim() : '';
  const email = typeof requestedEmail === 'string' ? requestedEmail.trim().toLowerCase() : '';
  if (!usernamePattern.test(username)) return res.status(400).json({ error: usernameHelp });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return res.status(400).json({ error: 'Enter a valid email address.' });
  }
  if (typeof password !== 'string' || password.length < 8 || Buffer.byteLength(password) > 72) {
    return res.status(400).json({ error: 'Use a password of at least 8 characters and at most 72 bytes.' });
  }

  try {
    await User.init();
    if (await User.exists({ username }).collation(usernameCollation)) {
      return res.status(409).json({ error: 'Username is already taken', field: 'username' });
    }
    if (await User.exists({ email }).collation(usernameCollation)) {
      return res.status(409).json({ error: 'Email is already registered', field: 'email' });
    }

    const hashedPassword = await hashPassword(password);
    const newUser = new User({
      username,
      email,
      password: hashedPassword,
      repositories: [],
      followedUsers: [],
      starRepos: [],
    });

    const savedUser = await newUser.save();
    const token = generateToken({ id: savedUser._id, username: savedUser.username });

    res.status(201).json({
      message: 'User registered successfully!',
      token,
      userId: savedUser._id,
      user: {
        id: savedUser._id,
        username: savedUser.username,
        email: savedUser.email,
      },
    });
  } catch (err) {
    if (err.code === 11000 && (err.keyPattern?.username || err.keyPattern?.email)) {
      const field = err.keyPattern.username ? 'username' : 'email';
      return res.status(409).json({
        error: field === 'username' ? 'Username is already taken' : 'Email is already registered', field,
      });
    }
    console.error('Account creation failed', err.name);
    res.status(500).json({ error: 'Could not create your account.' });
  }
}

/**
 * Authenticates user credentials and returns a JWT token.
 */
async function login(req, res) {
  res.set('Cache-Control', 'no-store');
  const { email, username, password } = req.body || {};

  try {
    if ((typeof email !== 'string' && typeof username !== 'string') || typeof password !== 'string' || !password) {
      return res.status(400).json({ error: 'Email or username and password are required' });
    }

    const query = typeof email === 'string' && email.trim() ? { email: email.trim() } : { username: typeof username === 'string' ? username.trim() : '' };
    if (!(query.email || query.username)) return res.status(400).json({ error: 'Enter your email or username.' });
    const user = await User.findOne(query).select('+sessionVersion') ||
      await User.findOne(query).collation(usernameCollation).select('+sessionVersion');

    if (!user) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const isMatch = await comparePassword(password, user.password);
    if (!isMatch) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const token = generateToken({ id: user._id, username: user.username, sessionVersion: user.sessionVersion ?? 0 });
    res.json({
      message: 'Login successful!',
      token,
      userId: user._id,
      user: {
        id: user._id,
        username: user.username,
        email: user.email,
      },
    });
  } catch (err) {
    console.error('Login failed', err.name);
    res.status(500).json({ error: 'Could not sign in. Please try again.' });
  }
}

/**
 * Fetches all registered users (excluding sensitive password data).
 */
async function getAllUsers(req, res) {
  try {
    const users = await User.find({})
      .select('username avatarVersion repositories')
      .populate({ path: 'repositories', select: 'name description visibility', match: { visibility: true } });

    res.json(users);
  } catch (err) {
    console.error('Error fetching users:', err);
    res.status(500).json({ error: 'Server error fetching users', details: err.message });
  }
}

/**
 * Fetches user profile by user ID.
 */
async function getUserProfile(req, res) {
  const { id } = req.params;

  try {
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: 'Invalid User ID format' });
    }

    const user = await User.findById(id)
      .select(req.user?.id === id ? '-password' : '-password -email')
      .populate({ path: 'repositories', match: readableRepositories(req.user?.id) })
      .populate('followedUsers', 'username avatarVersion')
      .populate({ path: 'starRepos', match: readableRepositories(req.user?.id) }).lean();

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    user.repositories = await withLatestCommit(user.repositories);
    res.json(user);
  } catch (err) {
    console.error('Error fetching user profile:', err);
    res.status(500).json({ error: 'Server error fetching user profile', details: err.message });
  }
}

/**
 * Updates user profile information.
 */
async function updateUserProfile(req, res) {
  const { id } = req.params;
  if (id !== req.user.id) return res.status(403).json({ error: 'You can only manage your own account' });
  const { email, password, currentPassword } = req.body || {};

  try {
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: 'Invalid User ID format' });
    }

    const account = await User.findById(id).select('password');
    if (email === undefined && password === undefined) {
      return res.status(400).json({ error: 'Provide an email or a new password.' });
    }
    if (!account || typeof currentPassword !== 'string' || !await comparePassword(currentPassword, account.password)) {
      return res.status(403).json({ error: 'Enter your current password to change account details.' });
    }

    const updateFields = {};
    if (email !== undefined) {
      const normalized = typeof email === 'string' ? email.trim().toLowerCase() : '';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) || normalized.length > 254) {
        return res.status(400).json({ error: 'Enter a valid email address.' });
      }
      if (await User.exists({ email: normalized, _id: { $ne: id } }).collation(usernameCollation)) {
        return res.status(409).json({ error: 'Email is already registered.' });
      }
      updateFields.email = normalized;
    }
    if (password !== undefined) {
      if (typeof password !== 'string' || password.length < 8 || Buffer.byteLength(password) > 72) {
        return res.status(400).json({ error: 'Use a password of at least 8 characters and at most 72 bytes.' });
      }
      updateFields.password = await hashPassword(password);
    }

    const updatedUser = await User.findOneAndUpdate(
      { _id: id, password: account.password },
      { $set: updateFields, ...(password !== undefined ? { $inc: { sessionVersion: 1 } } : {}) },
      { new: true, runValidators: true }
    ).select('username email avatarVersion +sessionVersion').lean();

    if (!updatedUser) return res.status(409).json({ error: 'Your account changed. Please try again.' });

    const { sessionVersion, ...user } = updatedUser;
    const token = password === undefined ? undefined : generateToken({
      id: user._id, username: user.username, sessionVersion,
    });
    res.set('Cache-Control', 'no-store').json({ message: 'Profile updated successfully', user, token });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ error: 'Email is already registered.' });
    console.error('Could not update account', err.name);
    res.status(500).json({ error: 'Could not update your profile.' });
  }
}

/**
 * Deletes user account and profile.
 */
async function deleteUserProfile(req, res) {
  const { id } = req.params;
  if (id !== req.user.id) return res.status(403).json({ error: 'You can only manage your own account' });

  try {
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: 'Invalid User ID format' });
    }

    const account = await User.findById(id).select('password');
    const { currentPassword } = req.body || {};
    if (!account || typeof currentPassword !== 'string' || !await comparePassword(currentPassword, account.password)) {
      return res.status(403).json({ error: 'Enter your current password to delete the account.' });
    }

    const deleted = await User.findOneAndDelete({ _id: id, password: account.password });
    if (!deleted) {
      return res.status(404).json({ error: 'User not found' });
    }

    res.json({ message: 'User profile deleted successfully' });
  } catch (err) {
    console.error('Could not delete account', err.name);
    res.status(500).json({ error: 'Could not delete your profile.' });
  }
}

async function usernameAvailability(req, res) {
  const username = typeof req.query.username === 'string' ? req.query.username.trim() : '';
  if (!usernamePattern.test(username)) return res.status(400).json({ error: usernameHelp });
  const exists = await User.exists({ username }).collation(usernameCollation);
  res.set('Cache-Control', 'no-store').json({ available: !exists });
}

function session(req, res) {
  res.set('Cache-Control', 'no-store').json({ userId: req.user.id, username: req.user.username });
}

module.exports = {
  usernameAvailability,
  session,
  signup,
  login,
  getAllUsers,
  getUserProfile,
  updateUserProfile,
  deleteUserProfile,
};
