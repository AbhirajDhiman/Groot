const mongoose = require("mongoose");
const { Schema } = mongoose;
const { usernameCollation } = require('../utils/usernames');

const UserSchema = new Schema(
  {
    username: {
      type: String,
      required: true,
      unique: true,
    },
    email: {
      type: String,
      required: true,
      unique: true,
    },
    password: {
      type: String,
    },
    sessionVersion: { type: Number, default: 0, select: false },
    avatar: { type: Buffer, select: false },
    avatarType: { type: String, select: false },
    avatarVersion: String,
    repositories: [
      {
        type: Schema.Types.ObjectId,
        ref: "Repository",
        default: [],
      },
    ],
    followedUsers: [
      {
        type: Schema.Types.ObjectId,
        ref: "User",
        default: [],
      },
    ],
    starRepos: [
      {
        type: Schema.Types.ObjectId,
        ref: "Repository",
        default: [],
      },
    ],
  },
  { timestamps: true }
);

UserSchema.index({ username: 1 }, { name: 'username_case_insensitive', unique: true, collation: usernameCollation });

const User = mongoose.model("User", UserSchema);

module.exports = User;  