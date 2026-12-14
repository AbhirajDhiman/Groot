const usernameCollation = { locale: 'en', strength: 2 };
const usernamePattern = /^[a-z0-9][a-z0-9_-]{2,38}$/i;
const usernameHelp = 'Use 3–39 letters, numbers, hyphens, or underscores. Start with a letter or number.';

module.exports = { usernameCollation, usernamePattern, usernameHelp };
