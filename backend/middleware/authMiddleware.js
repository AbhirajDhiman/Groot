const mongoose = require('mongoose');
const User = require('../models/userModel');
const { verifyToken } = require('../utils/authUtils');

async function currentAccount(req) {
  const header = req.get('authorization') || req.get('x-access-token');
  if (!header) return null;

  let claims;
  try {
    claims = verifyToken(header.replace(/^Bearer /i, '').trim());
  } catch {
    return null;
  }
  if (!mongoose.isObjectIdOrHexString(claims?.id)) return null;
  const user = await User.findById(claims.id).select('username +sessionVersion').lean();
  const version = user?.sessionVersion ?? 0;
  if (!user || (claims.sessionVersion ?? 0) !== version) return null;
  return { id: String(user._id), username: user.username };
}

async function authenticateToken(req, res, next) {
  req.user = await currentAccount(req);
  if (!req.user) return res.status(401).json({ error: 'Sign in with a valid session.' });
  next();
}

async function optionalAuthentication(req, res, next) {
  res.set('Cache-Control', 'no-store');
  req.user = await currentAccount(req);
  next();
}

module.exports = authenticateToken;
module.exports.optionalAuthentication = optionalAuthentication;
