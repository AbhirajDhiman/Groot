const { createHmac } = require('node:crypto');
const RateLimit = require('../models/rateLimitModel');
const { JWT_SECRET } = require('../utils/authUtils');

const minute = 60_000;
const byAccount = (req) => req.user.id;
const byLogin = (req) => {
  const identity = [req.body?.email, req.body?.username].find((value) => typeof value === 'string' && value.trim());
  return JSON.stringify([req.ip, identity?.trim().toLowerCase().slice(0, 254) || '']);
};

function rateLimit(bucket, max, duration, identity = (req) => req.ip) {
  return async (req, res, next) => {
    const expiresAt = (Math.floor(Date.now() / duration) + 1) * duration;
    const id = createHmac('sha256', JWT_SECRET)
      .update(JSON.stringify([bucket, expiresAt, identity(req)]))
      .digest('hex');
    const collection = RateLimit.collection;
    const filter = { _id: id };
    // Saturate at max + 1 so a blocked stream cannot grow the counter.
    const update = [{
      $set: {
        expiresAt: new Date(expiresAt),
        count: { $min: [max + 1, { $add: [{ $ifNull: ['$count', 0] }, 1] }] },
      },
    }];

    let result;
    try {
      try {
        result = await collection.findOneAndUpdate(filter, update, { upsert: true, returnDocument: 'after' });
      } catch (err) {
        // Two replicas may race to insert a counter at the start of a window.
        if (err.code !== 11000) throw err;
        result = await collection.findOneAndUpdate(filter, update, { returnDocument: 'after' });
      }
      if (!result) throw new Error('Rate limit counter unavailable');
    } catch (err) {
      console.warn('Groot rate limit storage unavailable', err.name);
      res.set('Cache-Control', 'no-store');
      return res.status(503).json({ error: 'This action is temporarily unavailable. Please try again.' });
    }

    const seconds = Math.max(1, Math.ceil((expiresAt - Date.now()) / 1000));
    res.set({
      'RateLimit-Limit': String(max),
      'RateLimit-Remaining': String(Math.max(0, max - result.count)),
      'RateLimit-Reset': String(seconds),
    });
    if (result.count > max) {
      res.set({ 'Cache-Control': 'no-store', 'Retry-After': String(seconds) });
      return res.status(429).json({ error: 'Too many requests. Try again shortly.' });
    }
    next();
  };
}

module.exports = {
  loginIp: rateLimit('login-ip', 90, 15 * minute),
  loginAccount: rateLimit('login-account', 12, 15 * minute, byLogin),
  signup: rateLimit('signup', 8, 60 * minute),
  usernameLookup: rateLimit('username-lookup', 90, minute),
  publicList: rateLimit('public-list', 120, minute),
  accountChange: rateLimit('account-change', 8, 15 * minute, byAccount),
  invite: rateLimit('invite', 12, 10 * minute, byAccount),
  repoCreate: rateLimit('repo-create', 20, 10 * minute, byAccount),
  issueCreate: rateLimit('issue-create', 40, 10 * minute, byAccount),
  commit: rateLimit('commit', 240, minute, byAccount),
};
