const { Schema, model } = require('mongoose');

const commitSchema = new Schema({
  repository: { type: Schema.Types.ObjectId, ref: 'Repository', required: true },
  author: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  authorName: { type: String, required: true },
  message: { type: String, required: true, maxlength: 120 },
  changes: [{
    _id: false,
    path: { type: String, required: true, maxlength: 160 },
    text: { type: String, maxlength: 50000 },
    digest: String,
  }],
  date: { type: Date, required: true },
  publishedAt: Date,
  predecessors: { type: [String], default: undefined, select: false },
  requestDigest: { type: String, select: false },
  sample: { type: Boolean, default: false },
});

commitSchema.index({ repository: 1, date: -1, _id: -1 });
// Each file revision can have only one successor in a repository.
commitSchema.index({ repository: 1, predecessors: 1 }, {
  name: 'unique_file_successor',
  unique: true,
  partialFilterExpression: { 'predecessors.0': { $exists: true } },
});
commitSchema.index({ repository: 1, 'changes.path': 1 });
commitSchema.index({ author: 1, date: -1 });

module.exports = model('Commit', commitSchema);
