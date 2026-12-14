const mongoose = require("mongoose");
const { Schema } = mongoose;

const RepositorySchema = new Schema(
  {
    name: {
      type: String,
      required: true,
      unique: true,
    },
    description: {
      type: String,
    },
    content: [
      {
        type: String,
      },
    ],
    visibility: {
      type: Boolean,
    },
    owner: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    collaborators: [{ type: Schema.Types.ObjectId, ref: "User", select: false }],
    contributors: [{ type: Schema.Types.ObjectId, ref: "User", select: false }],
    invitations: {
      type: [{
        recipient: { type: Schema.Types.ObjectId, ref: 'User', required: true },
        createdAt: { type: Date, default: Date.now },
      }],
      select: false,
    },
    issues: [
      {
        type: Schema.Types.ObjectId,
        ref: "Issue",
      },
    ],
  },
  { timestamps: true }
);

RepositorySchema.index({ "invitations.recipient": 1 });

const Repository = mongoose.model("Repository", RepositorySchema);
module.exports = Repository;