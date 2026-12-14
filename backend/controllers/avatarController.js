const mongoose = require('mongoose');
const User = require('../models/userModel');

const avatarTypes = ['image/png', 'image/jpeg', 'image/webp'];

function detectImage(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) return null;
  if (buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (buffer.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg';
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

async function uploadAvatar(req, res) {
  const type = detectImage(req.body);
  if (!type || type !== req.get('Content-Type')) {
    return res.status(415).json({ error: 'Choose a PNG, JPEG, or WebP image.' });
  }

  const avatarVersion = new mongoose.Types.ObjectId().toString();
  const result = await User.updateOne({ _id: req.user.id }, {
    $set: { avatar: req.body, avatarType: type, avatarVersion },
  });
  if (!result.matchedCount) return res.status(404).json({ error: 'Account not found.' });
  res.json({ avatarVersion });
}

async function readAvatar(req, res) {
  if (!mongoose.isObjectIdOrHexString(req.params.id)) return res.sendStatus(404);
  const user = await User.findById(req.params.id).select('+avatar +avatarType');
  if (!user?.avatar) return res.sendStatus(404);
  res.set({
    'Cache-Control': 'public, max-age=300',
    'X-Content-Type-Options': 'nosniff',
    'Content-Type': user.avatarType,
  }).send(user.avatar);
}

module.exports = { avatarTypes, uploadAvatar, readAvatar };
