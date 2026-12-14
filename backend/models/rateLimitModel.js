const { Schema, model } = require('mongoose');

const schema = new Schema({
  _id: String,
  count: Number,
  expiresAt: Date,
}, { versionKey: false });

schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = model('RateLimit', schema);
