/*
 * Stale-while-revalidate read cache for رفيق القرآن.
 *
 * Purpose: Apps Script + Sheets reads take seconds. The bundled
 * appBootstrap payload (dashboard + students + teachers + all profiles)
 * is kept in memory and localStorage so every screen renders instantly,
 * then a background version check replaces it when another teacher
 * wrote. Entries are scoped to the signed-in teacher, carry a
 * timestamp, expire after MAX_AGE_MS, and are wiped on sign-out and on
 * a definitive auth rejection; a successful mutation drops the
 * persisted copy and marks the in-memory bundle dirty for refetch.
 *
 * Security: ONLY read payloads already returned to this teacher are stored.
 * Never store ID tokens, session tokens, invitation/bootstrap codes, or
 * anything secret here. The service worker still never caches API traffic.
 * Student data on a shared device is the accepted trade-off for speed;
 * sign-out clears it.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DataCache = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var PREFIX = 'rafiq-data-cache-v1:';
  var MAX_AGE_MS = 12 * 60 * 60 * 1000; // render stale up to 12h, then drop
  var FRESH_MS = 10000; // skip network if revalidated <10s ago (nav bounce)
  var MAX_ENTRIES = 32;
  // The bundle holds every profile, so allow up to ~4MB persisted
  // (localStorage quota is typically 5MB+); larger bundles stay
  // memory-only and are refetched in one call on the next open.
  var MAX_BYTES = 4000000;

  // Mutations after which cached reads may be stale. Language/session
  // actions are deliberately absent: they do not change cached payloads.
  var INVALIDATING_ACTIONS = {
    createStudent: 1, updateStudent: 1,
    addMemorizationSession: 1, addMemorizationUpdate: 1,
    updateMemorizationSession: 1, deleteMemorizationSession: 1,
    updateRecitationSession: 1, deleteRecitationSession: 1,
    createKhatma: 1, updateKhatma: 1, completeKhatma: 1,
    updateTeacher: 1, updateSettings: 1,
    createInvitation: 1, revokeInvitation: 1, resendInvitation: 1,
    createMigrationInvitation: 1, acceptInvitation: 1, bootstrapAdmin: 1
  };

  function stableStringify(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) {
      return '[' + value.map(stableStringify).join(',') + ']';
    }
    return '{' + Object.keys(value).sort().map(function (k) {
      return JSON.stringify(k) + ':' + stableStringify(value[k]);
    }).join(',') + '}';
  }

  function createCache(storage, nowFn) {
    var memory = {}; // key -> {at, data}
    var inflight = {}; // key -> Promise (dedupe concurrent refreshes)
    var now = nowFn || function () { return Date.now(); };

    function fullKey(scope, key) { return PREFIX + scope + ':' + key; }

    function readStored(scope, key) {
      if (!storage) return null;
      try {
        var raw = storage.getItem(fullKey(scope, key));
        if (!raw) return null;
        var entry = JSON.parse(raw);
        if (!entry || typeof entry.at !== 'number' || !('data' in entry)) {
          storage.removeItem(fullKey(scope, key));
          return null;
        }
        return entry;
      } catch (e) { return null; }
    }

    function prune(scope) {
      if (!storage) return;
      try {
        var prefix = PREFIX + scope + ':';
        var entries = [];
        var total = 0;
        for (var i = 0; i < storage.length; i++) {
          var k = storage.key(i);
          if (!k || k.indexOf(prefix) !== 0) continue;
          var raw = storage.getItem(k) || '';
          var at = 0;
          try { at = JSON.parse(raw).at || 0; } catch (e) { /* drop below */ }
          entries.push({ key: k, at: at, bytes: raw.length });
          total += raw.length;
        }
        entries.sort(function (a, b) { return b.at - a.at; }); // newest first
        entries.forEach(function (entry, idx) {
          var expired = now() - entry.at > MAX_AGE_MS;
          if (expired || idx >= MAX_ENTRIES || total > MAX_BYTES) {
            storage.removeItem(entry.key);
            total -= entry.bytes;
            delete memory[entry.key];
          }
        });
      } catch (e) { /* cache is an optimization; never break the app */ }
    }

    function get(scope, key) {
      if (!scope) return null;
      var fk = fullKey(scope, key);
      var entry = memory[fk] || readStored(scope, key);
      if (!entry) return null;
      if (now() - entry.at > MAX_AGE_MS) {
        delete memory[fk];
        try { if (storage) storage.removeItem(fk); } catch (e) { /* ignore */ }
        return null;
      }
      memory[fk] = entry;
      return entry; // {at, data}
    }

    function set(scope, key, data) {
      if (!scope || data === undefined) return;
      var entry = { at: now(), data: data };
      var fk = fullKey(scope, key);
      memory[fk] = entry;
      if (!storage) return;
      try {
        var raw = JSON.stringify(entry);
        if (raw.length > MAX_BYTES) return; // memory-only for huge payloads
        storage.setItem(fk, raw);
        prune(scope);
      } catch (e) {
        // Quota/private mode: drop persisted copies, keep memory cache.
        try { prune(scope); storage.setItem(fk, JSON.stringify(entry)); }
        catch (e2) { /* memory only */ }
      }
    }

    function clear(scope) {
      Object.keys(memory).forEach(function (k) {
        if (!scope || k.indexOf(PREFIX + scope + ':') === 0) delete memory[k];
      });
      inflight = {};
      if (!storage) return;
      try {
        var doomed = [];
        for (var i = 0; i < storage.length; i++) {
          var k = storage.key(i);
          if (k && k.indexOf(PREFIX) === 0 &&
              (!scope || k.indexOf(PREFIX + scope + ':') === 0)) doomed.push(k);
        }
        doomed.forEach(function (k) { storage.removeItem(k); });
      } catch (e) { /* ignore */ }
    }

    /*
     * SWR fetch: onCached(entry) fires synchronously when a usable entry
     * exists; the network refresh then runs (unless very fresh) and
     * onFresh(data) fires. Resolves {data, fromCache, refreshed} or
     * rejects only when there is nothing cached to show. When a refresh
     * fails but stale data was shown, resolves with refreshError set so
     * the caller can keep the stale screen instead of blanking it.
     */
    function fetchSWR(scope, key, fetcher, hooks) {
      hooks = hooks || {};
      var cached = get(scope, key);
      if (cached && hooks.onCached) hooks.onCached(cached);
      if (cached && now() - cached.at < FRESH_MS && !hooks.force) {
        return Promise.resolve({ data: cached.data, fromCache: true, refreshed: false });
      }
      var fk = fullKey(scope, key);
      if (!inflight[fk]) {
        inflight[fk] = Promise.resolve().then(fetcher).then(function (data) {
          set(scope, key, data);
          return data;
        }).finally(function () { delete inflight[fk]; });
      }
      return inflight[fk].then(function (data) {
        if (hooks.onFresh) hooks.onFresh(data);
        return { data: data, fromCache: false, refreshed: true };
      }, function (err) {
        if (cached) {
          return { data: cached.data, fromCache: true, refreshed: false,
            refreshError: err };
        }
        throw err;
      });
    }

    return {
      get: get, set: set, clear: clear, fetchSWR: fetchSWR,
      keyFor: function (action, payload) {
        return action + ':' + stableStringify(payload || {});
      },
      invalidates: function (action) { return !!INVALIDATING_ACTIONS[action]; }
    };
  }

  return {
    createCache: createCache,
    stableStringify: stableStringify,
    PREFIX: PREFIX, MAX_AGE_MS: MAX_AGE_MS, FRESH_MS: FRESH_MS,
    INVALIDATING_ACTIONS: INVALIDATING_ACTIONS
  };
});
