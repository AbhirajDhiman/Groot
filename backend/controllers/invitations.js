const mongoose = require('mongoose');
const Repository = require('../models/repoModel');
const { usernameCollation } = require('../utils/usernames');
const User = require('../models/userModel');

async function invite(req, res) {
  const { id } = req.params;
  const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  if (!mongoose.isObjectIdOrHexString(id) || !username) {
    return res.status(400).json({ error: 'Enter a registered Groot username.' });
  }
  const filter = { _id: id, owner: req.user.id };
  if (!await Repository.exists(filter)) return res.status(404).json({ error: 'Repository not found.' });

  const recipient = await User.findOne({ username }).collation(usernameCollation).select('username avatarVersion').lean();
  if (!recipient || String(recipient._id) === req.user.id) {
    return res.status(400).json({ error: 'Enter another registered Groot user’s username.' });
  }
  const invitation = { _id: new mongoose.Types.ObjectId(), recipient: recipient._id, createdAt: new Date() };
  const result = await Repository.updateOne({
    ...filter, collaborators: { $ne: recipient._id }, 'invitations.recipient': { $ne: recipient._id },
  }, { $push: { invitations: invitation } });

  if (!result.modifiedCount) {
    return res.status(409).json({ error: 'This user already has access or a pending invitation.' });
  }
  res.status(201).json({ ...invitation, recipient });
}

async function inbox(req, res) {
  const repositories = await Repository.find({ 'invitations.recipient': req.user.id })
    .select('name owner +invitations').populate('owner', 'username avatarVersion').lean();
  const invitations = repositories.flatMap((repo) => repo.invitations
    .filter(({ recipient }) => String(recipient) === req.user.id)
    .map(({ _id, createdAt }) => ({
      _id, createdAt, repository: { _id: repo._id, name: repo.name }, inviter: repo.owner,
    })));
  invitations.sort((a, b) => b.createdAt - a.createdAt);
  res.set('Cache-Control', 'no-store').json(invitations);
}

async function respond(req, res) {
  const { id, invitationId } = req.params;
  const decision = req.body?.decision;
  if (!mongoose.isObjectIdOrHexString(id) || !mongoose.isObjectIdOrHexString(invitationId) ||
      !['accept', 'decline'].includes(decision)) {
    return res.status(400).json({ error: 'Choose to accept or decline this invitation.' });
  }

  const invitation = { _id: invitationId, recipient: req.user.id };
  const update = { $pull: { invitations: invitation } };
  if (decision === 'accept') update.$addToSet = { collaborators: req.user.id, contributors: req.user.id };
  const result = await Repository.updateOne({ _id: id, invitations: { $elemMatch: invitation } }, update);
  if (!result.modifiedCount) return res.status(404).json({ error: 'This invitation is no longer pending.' });
  res.sendStatus(204);
}

async function cancel(req, res) {
  const { id, invitationId } = req.params;
  if (!mongoose.isObjectIdOrHexString(id) || !mongoose.isObjectIdOrHexString(invitationId)) {
    return res.status(404).json({ error: 'Invitation not found.' });
  }
  const result = await Repository.updateOne({
    _id: id, owner: req.user.id, 'invitations._id': invitationId,
  }, { $pull: { invitations: { _id: invitationId } } });
  if (!result.modifiedCount) return res.status(404).json({ error: 'This invitation is no longer pending.' });
  res.sendStatus(204);
}

module.exports = { invite, inbox, respond, cancel };
