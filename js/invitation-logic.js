/*
 * Pure invitation helpers shared by the frontend and Node tests.
 *
 * Security note: the raw invitation token only ever travels in the invite
 * link emailed to the teacher. The server stores only a SHA-256 hash of the
 * token and compares hashes, so a leaked spreadsheet does not leak usable
 * links. Hashing is intentionally NOT done here — this module has no crypto
 * dependency and runs in the browser; the Apps Script backend owns hashing.
 * tests/invitation.test.js demonstrates the hash properties with node:crypto.
 *
 * UMD wrapper so Node tests can require() this file with no build step.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.InvitationLogic = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Error codes mirroring the Apps Script backend responses.
  var ERROR_CODES = {
    INVALID: 'INVITATION_INVALID',
    REVOKED: 'INVITATION_REVOKED',
    ALREADY_ACCEPTED: 'INVITATION_ALREADY_ACCEPTED',
    EXPIRED: 'INVITATION_EXPIRED',
    EMAIL_MISMATCH: 'INVITATION_EMAIL_MISMATCH'
  };

  var STATUSES = ['pending', 'accepted', 'revoked', 'expired'];

  // URL-safe tokens: 32-128 chars of [A-Za-z0-9_-] (base64url-style).
  var TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

  /** Trim + lowercase an email; non-strings become ''. */
  function normalizeEmail(email) {
    return typeof email === 'string' ? email.trim().toLowerCase() : '';
  }

  /** Case-insensitive email equality; empty addresses never match. */
  function emailsMatch(a, b) {
    var left = normalizeEmail(a);
    var right = normalizeEmail(b);
    return left !== '' && left === right;
  }

  function isValidTokenFormat(token) {
    return typeof token === 'string' && TOKEN_PATTERN.test(token);
  }

  /**
   * Build the invite link for an app URL: trailing slashes are stripped and
   * the token is URL-encoded into the `invite` query parameter. If appUrl
   * already carries a query string, the parameter is appended with '&'.
   */
  function buildInviteUrl(appUrl, token) {
    var base = String(appUrl == null ? '' : appUrl).trim().replace(/\/+$/, '');
    var separator = '?';
    if (base.indexOf('?') !== -1) {
      separator = /[?&]$/.test(base) ? '' : '&';
    }
    return base + separator + 'invite=' + encodeURIComponent(String(token == null ? '' : token));
  }

  /**
   * Extract the `invite` token from a query string ('?invite=…', 'invite=…')
   * or a full URL. Returns the raw (decoded) token, or null when absent or
   * empty. Format validation is isValidTokenFormat's job, so a malformed
   * token still surfaces here and can be reported as invalid by the caller.
   */
  function parseInviteToken(searchString) {
    if (typeof searchString !== 'string' || !searchString) return null;
    var query = searchString;
    var hashIndex = query.indexOf('#');
    if (hashIndex !== -1) query = query.slice(0, hashIndex);
    var questionIndex = query.indexOf('?');
    if (questionIndex !== -1) query = query.slice(questionIndex + 1);
    var pairs = query.split('&');
    for (var i = 0; i < pairs.length; i++) {
      var eq = pairs[i].indexOf('=');
      if (eq === -1) continue;
      var key = pairs[i].slice(0, eq);
      if (key !== 'invite') continue;
      var value = pairs[i].slice(eq + 1);
      try {
        value = decodeURIComponent(value.replace(/\+/g, ' '));
      } catch (err) {
        return null;
      }
      value = value.trim();
      return value === '' ? null : value;
    }
    return null;
  }

  function toTime(value) {
    if (value instanceof Date) return value.getTime();
    if (typeof value === 'number') return value;
    if (typeof value === 'string' && value.trim() !== '') return Date.parse(value);
    return NaN;
  }

  /**
   * ISO timestamp `days` after fromDate (Date, ISO string, or epoch ms).
   * Returns null for an invalid date or a non-finite day count.
   */
  function invitationExpiryDate(fromDate, days) {
    var start = toTime(fromDate);
    var count = Number(days);
    if (!isFinite(start) || !isFinite(count)) return null;
    return new Date(start + count * 24 * 60 * 60 * 1000).toISOString();
  }

  /**
   * The status an invitation effectively has right now: a pending invitation
   * at or past its expiry counts as 'expired' (exactly at expiry = expired);
   * every other status is returned unchanged. Returns null when there is no
   * invitation or no recognizable status.
   */
  function effectiveInvitationStatus(invitation, now) {
    if (!invitation || STATUSES.indexOf(invitation.status) === -1) return null;
    if (invitation.status !== 'pending') return invitation.status;
    var expiresAt = toTime(invitation.expiresAt);
    var at = now === undefined ? Date.now() : toTime(now);
    if (isFinite(expiresAt) && isFinite(at) && expiresAt <= at) return 'expired';
    return 'pending';
  }

  /**
   * Decide whether an invitation can be accepted by the signed-in, verified
   * email. Returns { ok: true } or { ok: false, code } with a code mirroring
   * the server: INVITATION_INVALID / _REVOKED / _ALREADY_ACCEPTED / _EXPIRED /
   * _EMAIL_MISMATCH. Status problems are reported before email mismatch, so a
   * revoked or expired link never reveals which email it was issued to.
   * The invited address is read from invitation.email (or invitedEmail).
   */
  function isInvitationAcceptable(invitation, now, verifiedEmail) {
    var status = effectiveInvitationStatus(invitation, now);
    if (status === null) return { ok: false, code: ERROR_CODES.INVALID };
    if (status === 'revoked') return { ok: false, code: ERROR_CODES.REVOKED };
    if (status === 'accepted') return { ok: false, code: ERROR_CODES.ALREADY_ACCEPTED };
    if (status === 'expired') return { ok: false, code: ERROR_CODES.EXPIRED };

    var invitedEmail = invitation.email != null ? invitation.email : invitation.invitedEmail;
    if (normalizeEmail(invitedEmail) !== '' && !emailsMatch(invitedEmail, verifiedEmail)) {
      return { ok: false, code: ERROR_CODES.EMAIL_MISMATCH };
    }
    return { ok: true };
  }

  return {
    ERROR_CODES: ERROR_CODES,
    STATUSES: STATUSES,
    TOKEN_PATTERN: TOKEN_PATTERN,
    normalizeEmail: normalizeEmail,
    emailsMatch: emailsMatch,
    isValidTokenFormat: isValidTokenFormat,
    buildInviteUrl: buildInviteUrl,
    parseInviteToken: parseInviteToken,
    invitationExpiryDate: invitationExpiryDate,
    effectiveInvitationStatus: effectiveInvitationStatus,
    isInvitationAcceptable: isInvitationAcceptable
  };
});
