const configuredApi = process.env.GROOT_API_ORIGIN;
const apiOrigin = configuredApi ? new URL(configuredApi) : null;
if (apiOrigin && !['http:', 'https:'].includes(apiOrigin.protocol)) {
  throw new Error('GROOT_API_ORIGIN must use HTTP or HTTPS.');
}

function browserSecurity(req, res, next) {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  });
  if (process.env.NODE_ENV === 'production') {
    res.set('Content-Security-Policy', [
      "default-src 'self'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
      "object-src 'none'",
      "form-action 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com",
      "img-src 'self' data: blob:",
      `connect-src 'self'${apiOrigin ? ' ' + apiOrigin.origin : ''}`,
    ].join('; '));
    if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000');
  }
  next();
}

module.exports = browserSecurity;
