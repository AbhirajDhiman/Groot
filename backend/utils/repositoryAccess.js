const mongoose = require('mongoose');

function readableRepositories(userId) {
  if (!mongoose.isValidObjectId(userId)) return { visibility: true };

  return {
    $or: [{ visibility: true }, { owner: userId }, { collaborators: userId }],
  };
}

module.exports = readableRepositories;
