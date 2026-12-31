/*
 * Rafiq Al-Quran — frontend (bilingual Arabic/English, RTL/LTR).
 *
 * Security model: this code holds NO secrets. The Google ID token lives in
 * memory only (never localStorage), is sent with every API request, and the
 * Apps Script backend verifies it and authorizes the teacher server-side on
 * every call. Remembered sign-in: after Google sign-in the server issues an
 * opaque 30-day session token stored in localStorage (sheet holds only its
 * SHA-256 hash; rotated on each refresh, revoked on sign-out). The Google
 * ID token itself is NEVER stored. One Tap auto-select is only a fallback.
 * An invitation token from the URL is kept in sessionStorage
 * only until accepted, stripped from the address bar immediately, and never
 * stored long-term. The role shown here is display-only; the server
 * re-checks it. One bundled appBootstrap response (teacher, dashboard,
 * students, teachers, all profiles, activity) is cached on the device
 * (js/data-cache.js, teacher-scoped) so navigation renders instantly;
 * a background version check picks up other teachers' writes, and the
 * cache is wiped on sign-out. The service worker itself still never
 * caches API traffic or student data.
 * All user-visible strings come from js/i18n.js; server errors are
 * translated by their stable error code.
 */
(function () {
  'use strict';

  var config = window.RAFIQ_CONFIG || {};
  var Q = window.QuranData;
  var I18n = window.I18n;
  var Inv = window.InvitationLogic;
  var Progress = window.ProgressLogic;
  var dataCache = window.DataCache.createCache(window.localStorage);

  var LANG_STORAGE_KEY = 'rafiq-lang';
  var INVITE_STORAGE_KEY = 'rafiq-invite-token';
  // Remembered sign-in: ONLY the email (a login_hint for Google One Tap
  // auto-select) is stored — never the ID token or any credential.
  var REMEMBER_STORAGE_KEY = 'rafiq-remembered-email';
  var SESSION_STORAGE_KEY = 'rafiq-session-token';
  // Last teacher id (not a secret): lets resume find that teacher's
  // cached bundle version before the exchange response identifies them.
  var LAST_TEACHER_STORAGE_KEY = 'rafiq-last-teacher-id';
  var BUNDLE_SYNC_MS = 45000; // background version check interval
  var BUNDLE_FORCE_MS = 5 * 60 * 1000; // full refresh at least this often
  var BUNDLE_CHECK_THROTTLE_MS = 15000;

  function storedLanguage() {
    try {
      var saved = window.localStorage.getItem(LANG_STORAGE_KEY);
      if (I18n.isSupported(saved)) return saved;
    } catch (e) { /* private mode etc. — fall through to default */ }
    return I18n.DEFAULT_LANGUAGE;
  }

  var state = {
    lang: storedLanguage(),
    idToken: null,
    sessionToken: null,
    me: null,            // { teacherId, fullName, email, role, status, preferredLanguage }
    teachers: [],        // for filters / assignment dropdowns
    invitations: [],
    currentView: 'dashboard',
    currentStudentId: null,
    currentProfile: null,
    currentReport: null, // {type, rows, generatedAt} for CSV/print
    inviteToken: null,
    autoSignInAttempted: false, // one One Tap prompt per page load, no loops
    theme: 'light',
    studentFilterChip: 'all',
    studentsById: {},
    lastReadRetry: null, // function to re-run after a failed read
    loadingCount: 0,
    readSeq: { dashboard: 0, students: 0 },
    bundle: null,        // last appBootstrap payload (expanded)
    bundleVersion: null, // server data version the bundle matches
    bundleAt: 0,         // when the bundle was fully fetched
    bundleCheckedAt: 0,  // last successful version check
    bundleDirty: false,  // a local mutation happened since the bundle
    bundleGeneration: 0, // bumped per local mutation (sync race guard)
    syncTimer: null,
    syncListenersBound: false
  };

  var t = I18n.createTranslator(state.lang);

  var ACTION_LABEL_KEYS = {
    student_created: 'activityStudentCreated',
    student_updated: 'activityStudentUpdated',
    student_archived: 'activityStudentArchived',
    student_unarchived: 'activityStudentUnarchived',
    memorization_added: 'activityMemorizationAdded',
    memorization_session_added: 'activityMemorizationSessionAdded',
    memorization_session_updated: 'activityMemorizationSessionUpdated',
    memorization_session_deleted: 'activityMemorizationSessionDeleted',
    recitation_session_added: 'activityRecitationSessionAdded',
    recitation_session_updated: 'activityRecitationSessionUpdated',
    recitation_session_deleted: 'activityRecitationSessionDeleted',
    settings_updated: 'activitySettingsUpdated',
    khatma_created: 'activityKhatmaCreated',
    khatma_updated: 'activityKhatmaUpdated',
    khatma_completed: 'activityKhatmaCompleted',
    teacher_created: 'activityTeacherUpdated',
    teacher_updated: 'activityTeacherUpdated',
    teacher_activated: 'activityTeacherActivated',
    invitation_created: 'activityInvitationCreated',
    invitation_revoked: 'activityInvitationRevoked',
    invitation_resent: 'activityInvitationResent',
    invitation_accepted: 'activityInvitationAccepted',
    admin_bootstrapped: 'activityAdminBootstrapped',
    migration_invitation_created: 'activityMigrationInvitationCreated',
    teacher_migration_bound: 'activityTeacherMigrationBound'
  };

  // Stable field keys stored in Activity_Log.changed_fields -> i18n keys.
  // Legacy rows may hold Arabic labels; those are shown as-is.
  var FIELD_LABEL_KEYS = {
    full_name: 'fieldFullName', age: 'fieldAge', school_grade: 'fieldSchoolGrade',
    registration_date: 'fieldRegistrationDate', status: 'fieldStatus',
    follow_up_days: 'fieldFollowUpDays',
    invitation_expiry_days: 'fieldInvitationExpiryDays',
    general_notes: 'fieldGeneralNotes', email: 'fieldEmail', role: 'fieldRole',
    current_surah_number: 'fieldCurrentSurahNumber', current_ayah: 'fieldCurrentAyah',
    amount_text: 'fieldAmountText', surah_number: 'fieldSurahNumber',
    from_ayah: 'fieldFromAyah', to_ayah: 'fieldToAyah',
    last_surah_number: 'fieldLastSurahNumber',
    last_ayah: 'fieldLastAyah', preferred_language: 'fieldPreferredLanguage',
    khatma_number: 'fieldKhatmaNumber', progress_percent: 'fieldProgressPercent',
    rating: 'fieldRating', deleted_at: 'fieldDeletedAt', notes: 'teacherNotes',
    expires_at: 'fieldExpiresAt', last_sent_at: 'fieldLastSentAt',
    accepted_at: 'fieldAcceptedAt', revoked_at: 'fieldRevokedAt',
    no_change: 'fieldNoChange'
  };

  var ERROR_MESSAGE_KEYS = {
    OFFLINE: 'errorOffline', BAD_RESPONSE: 'errorBadResponse',
    NETWORK_ERROR: 'errorNetwork', VERSION_CONFLICT: 'errorVersionConflict',
    SERVER_ERROR: 'errorServer', VALIDATION: 'errorValidation',
    NOT_FOUND: 'errorNotFound', CONFIG_MISSING: 'errorConfigMissing',
    UNKNOWN_ACTION: 'errorUnknownAction', BAD_REQUEST: 'errorBadRequest',
    UNAUTHENTICATED: 'errorUnauthenticated', TOKEN_EXPIRED: 'sessionExpired',
    FORBIDDEN: 'forbidden', INVITATION_REQUIRED: 'notInvited',
    NOT_INVITED: 'notInvited', ACCOUNT_DISABLED: 'accountDisabled',
    INVITATION_INVALID: 'inviteInvalid', INVITATION_REVOKED: 'inviteRevoked',
    INVITATION_EXPIRED: 'inviteExpired',
    INVITATION_ALREADY_ACCEPTED: 'inviteAlreadyAccepted',
    INVITATION_EMAIL_MISMATCH: 'inviteEmailMismatch',
    IDENTITY_MISMATCH: 'identityMismatch', AUTH_UNAVAILABLE: 'authUnavailable',
    INVITATION_ALREADY_TEACHER: 'errorInvitationAlreadyTeacher',
    INVITATION_ALREADY_PENDING: 'errorInvitationAlreadyPending',
    INVITATION_NOT_PENDING: 'errorInvitationNotPending',
    EMAIL_SEND_FAILED: 'errorEmailSendFailed',
    BOOTSTRAP_DENIED: 'errorBootstrapDenied',
    BOOTSTRAP_ALREADY_DONE: 'errorBootstrapAlreadyDone',
    MIGRATION_DUPLICATE_EMAIL: 'errorMigrationDuplicateEmail',
    MIGRATION_ALREADY_BOUND: 'errorMigrationAlreadyBound'
  };

  function errorMessageForCode(code) {
    return t(ERROR_MESSAGE_KEYS[code] || 'errorGeneric');
  }

  // ---------- DOM helpers ----------
  function $(id) { return document.getElementById(id); }
  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function fmtNum(value) {
    var n = Number(value);
    if (isNaN(n)) return escapeHtml(value);
    return new Intl.NumberFormat(I18n.localeFor(state.lang)).format(n);
  }
  function fmtDate(value) {
    if (!value) return '—';
    var d = new Date(value);
    if (isNaN(d)) return escapeHtml(value);
    return new Intl.DateTimeFormat(I18n.localeFor(state.lang), { dateStyle: 'medium' }).format(d);
  }
  function fmtDateTime(value) {
    if (!value) return '—';
    var d = new Date(value);
    if (isNaN(d)) return escapeHtml(value);
    return new Intl.DateTimeFormat(I18n.localeFor(state.lang),
      { dateStyle: 'medium', timeStyle: 'short' }).format(d);
  }
  function todayIso() {
    var d = new Date();
    var pad = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function daysSince(value) {
    if (!value) return null;
    var ms = Date.now() - new Date(value).getTime();
    if (isNaN(ms)) return null;
    return Math.floor(ms / 86400000);
  }
  function toast(message) {
    var el = $('toast');
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toast._timer);
    toast._timer = setTimeout(function () { el.hidden = true; }, 4200);
  }
  function setLoading(on) {
    state.loadingCount = Math.max(0, state.loadingCount + (on ? 1 : -1));
    $('loading').hidden = state.loadingCount === 0;
  }
  function showGlobalError(message, retryFn) {
    $('global-error-text').textContent = message;
    $('global-error').hidden = false;
    state.lastReadRetry = retryFn || null;
    $('global-error-retry').hidden = !retryFn;
  }
  function hideGlobalError() { $('global-error').hidden = true; state.lastReadRetry = null; }

  // ---------- Language ----------
  function applyStaticTranslations() {
    document.querySelectorAll('[data-i18n]').forEach(function (el) {
      el.textContent = t(el.getAttribute('data-i18n'));
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach(function (el) {
      el.setAttribute('placeholder', t(el.getAttribute('data-i18n-placeholder')));
    });
    document.querySelectorAll('[data-i18n-aria]').forEach(function (el) {
      el.setAttribute('aria-label', t(el.getAttribute('data-i18n-aria')));
    });
    document.querySelectorAll('.lang-switcher').forEach(function (sel) {
      sel.value = state.lang;
    });
    document.title = t('appName') + ' — ' + t('appTagline');
    var allTeachers = $('filter-teacher').querySelector('option[value=""]');
    if (allTeachers) allTeachers.textContent = t('allTeachers');
  }

  function applyLanguage(lang, options) {
    options = options || {};
    if (!I18n.isSupported(lang)) lang = I18n.DEFAULT_LANGUAGE;
    state.lang = lang;
    t = I18n.createTranslator(lang);
    document.documentElement.lang = lang;
    document.documentElement.dir = I18n.directionFor(lang);
    try { window.localStorage.setItem(LANG_STORAGE_KEY, lang); } catch (e) { /* ignore */ }
    applyStaticTranslations();
    updateCurrentUserLabel();
    applyTheme(state.theme || storedTheme());
    if (options.rerender && state.me) rerenderCurrentView();
    if (options.rerender && !state.me && !$('signin-screen').hidden) {
      showSignIn(state.lastSignInMessage || null, true);
    }
  }

  function rerenderCurrentView() {
    if (state.currentView === 'dashboard') loadDashboard();
    else if (state.currentView === 'students') loadStudents();
    else if (state.currentView === 'student-profile' && state.currentProfile) {
      renderProfile(state.currentProfile);
    } else if (state.currentView === 'teachers') loadTeachers();
    else if (state.currentView === 'invitations') loadInvitations();
    else if (state.currentView === 'reports') renderReportsView();
    else if (state.currentView === 'settings') loadSettings();
    else if (state.currentView === 'activity') loadActivity();
  }

  async function onLanguageSwitcherChange(lang) {
    applyLanguage(lang, { rerender: true });
    // Persist to the account so it follows the teacher across devices.
    if (state.me && state.idToken) {
      try {
        var data = await api('updateMyLanguage', { language: lang });
        if (data && data.teacher) state.me = data.teacher;
      } catch (err) {
        toast(err.message); // local choice still applies on this device
      }
    }
  }

  function updateCurrentUserLabel() {
    if (!state.me) return;
    var label = state.me.fullName + ' — ' +
      t(state.me.role === 'admin' ? 'roleAdmin' : 'roleTeacher');
    $('current-user').textContent = label;
    var drawerUser = $('drawer-user');
    if (drawerUser) drawerUser.textContent = label;
  }

  // ---------- Theme (dark mode, saved per user on this device) ----------
  var THEME_STORAGE_KEY = 'rafiq-theme';
  function storedTheme() {
    try {
      var saved = window.localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === 'dark' || saved === 'light') return saved;
    } catch (e) { /* ignore */ }
    return window.matchMedia &&
      window.matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark' : 'light';
  }
  function applyTheme(theme) {
    state.theme = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', state.theme);
    try { window.localStorage.setItem(THEME_STORAGE_KEY, state.theme); }
    catch (e) { /* ignore */ }
    var btn = $('dark-mode-btn');
    if (btn) {
      btn.textContent = state.theme === 'dark'
        ? '☀ ' + t('lightMode') : '🌙 ' + t('darkMode');
      btn.setAttribute('aria-pressed', state.theme === 'dark' ? 'true' : 'false');
    }
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content',
      state.theme === 'dark' ? '#111827' : '#14532d');
  }

  // ---------- Drawer navigation ----------
  function setDrawer(open) {
    var drawer = $('drawer');
    drawer.classList.toggle('is-open', open);
    drawer.setAttribute('aria-hidden', open ? 'false' : 'true');
    $('drawer-scrim').hidden = !open;
    $('menu-btn').setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  // ---------- Bundled bootstrap cache + background version sync ----------
  // One appBootstrap call returns teacher + dashboard + students +
  // teachers + every profile + activity. It is cached teacher-scoped on
  // the device; navigation renders from it synchronously (no network,
  // no loading state), while a background check every BUNDLE_SYNC_MS
  // (and on tab-visible/focus) sends the bundle version: the server
  // answers {unchanged:true} cheaply, or a fresh bundle when any teacher
  // wrote since. A full refresh is forced every BUNDLE_FORCE_MS so even
  // direct sheet edits are eventually picked up.
  function cacheScope() {
    return state.me && state.me.teacherId ? String(state.me.teacherId) : null;
  }
  function bundleKey() { return dataCache.keyFor('appBootstrap', {}); }
  function lastTeacherId() {
    try { return window.localStorage.getItem(LAST_TEACHER_STORAGE_KEY); }
    catch (e) { return null; }
  }
  function rememberTeacherId(id) {
    try {
      if (id) window.localStorage.setItem(LAST_TEACHER_STORAGE_KEY, String(id));
      else window.localStorage.removeItem(LAST_TEACHER_STORAGE_KEY);
    } catch (e) { /* ignore */ }
  }
  // Server sends needs-follow-up / profile students as IDs to keep the
  // payload lean; expand them from the students array for the renderers.
  function expandBundle(data) {
    var byId = {};
    (data.students || []).forEach(function (st) {
      byId[st.studentId] = st;
      state.studentsById[st.studentId] = st;
    });
    if (data.dashboard) {
      data.dashboard.needsFollowUpStudents =
        (data.dashboard.needsFollowUpStudentIds || [])
          .map(function (id) { return byId[id]; }).filter(Boolean);
    }
    Object.keys(data.profiles || {}).forEach(function (id) {
      data.profiles[id].student = byId[id];
    });
    return data;
  }
  function applyBundle(data, opts) {
    opts = opts || {};
    if (!data || !state.me) return false;
    if (data.teacher) {
      state.me = data.teacher;
      rememberTeacherId(data.teacher.teacherId);
      updateCurrentUserLabel();
    }
    if (data.unchanged) {
      state.bundleVersion = data.version;
      state.bundleCheckedAt = Date.now();
      return false;
    }
    state.bundle = data;
    state.bundleVersion = data.version;
    state.bundleDirty = false;
    state.bundleAt = Date.now();
    state.bundleCheckedAt = state.bundleAt;
    state.teachers = data.teachers || [];
    // Persist BEFORE expanding (storage gets the lean ID form; the
    // in-memory entry is expanded below and re-expands idempotently).
    dataCache.set(cacheScope(), bundleKey(), data);
    expandBundle(data);
    updateTeacherOptions();
    if (opts.rerender) rerenderBundleView();
    return true;
  }
  function loadCachedBundle() {
    if (state.bundle) return true;
    if (!cacheScope()) return false;
    var entry = dataCache.get(cacheScope(), bundleKey());
    if (!entry || !entry.data || entry.data.unchanged) return false;
    if (entry.data.teacher &&
        entry.data.teacher.teacherId !== state.me.teacherId) return false;
    var freshMe = state.me; // cached teacher may lag a role/language change
    applyBundle(entry.data, {});
    state.me = freshMe;
    state.bundleAt = entry.at; // real age, so the force-refresh clock is honest
    state.bundleCheckedAt = 0; // not yet verified against the server
    return true;
  }
  function clearBundleState() {
    state.bundle = null;
    state.bundleVersion = null;
    state.bundleAt = 0;
    state.bundleCheckedAt = 0;
    state.bundleDirty = false;
  }
  var bundleSyncPromise = null;
  function syncBundle(opts) {
    opts = opts || {};
    if (!state.me) return Promise.resolve(false);
    if (bundleSyncPromise) return bundleSyncPromise;
    var now = Date.now();
    if (!opts.force && state.bundle && !state.bundleDirty &&
        now - state.bundleCheckedAt < BUNDLE_CHECK_THROTTLE_MS) {
      return Promise.resolve(false);
    }
    var scope = cacheScope();
    var generation = state.bundleGeneration;
    var known = (!opts.force && state.bundle && !state.bundleDirty &&
      state.bundleVersion && now - state.bundleAt < BUNDLE_FORCE_MS)
      ? state.bundleVersion : null;
    var promise = api('appBootstrap', { knownVersion: known },
      { background: !!state.bundle }).then(function (data) {
        if (bundleSyncPromise === promise) bundleSyncPromise = null;
        // Signed out / account switched while in flight: never resurrect.
        if (!state.me || cacheScope() !== scope) return false;
        // A local mutation landed while this sync was in flight: its
        // response may predate the write, so discard and refetch fresh
        // instead of clearing the dirty flag with stale data.
        if (generation !== state.bundleGeneration) {
          return syncBundle({ force: true, rerender: opts.rerender });
        }
        return applyBundle(data, { rerender: !!opts.rerender });
      }, function (err) {
        if (bundleSyncPromise === promise) bundleSyncPromise = null;
        throw err;
      });
    bundleSyncPromise = promise;
    return promise;
  }
  function maybeSyncBundle() {
    if (state.me && document.visibilityState !== 'hidden') {
      syncBundle({ rerender: true }).catch(function () {
        /* stale bundle stays on screen; next check retries */
      });
    }
  }
  function startBackgroundSync() {
    if (!state.syncListenersBound) {
      state.syncListenersBound = true;
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') maybeSyncBundle();
      });
      window.addEventListener('focus', maybeSyncBundle);
    }
    if (!state.syncTimer) {
      state.syncTimer = setInterval(maybeSyncBundle, BUNDLE_SYNC_MS);
    }
  }
  function stopBackgroundSync() {
    if (state.syncTimer) clearInterval(state.syncTimer);
    state.syncTimer = null;
  }
  // Re-render the visible main view from a freshly synced bundle. Skips
  // while a modal form is open so typed data is never disturbed; the
  // updated bundle applies on the next navigation.
  function rerenderBundleView() {
    if (!state.bundle || $('app').hidden) return;
    var dialog = $('modal');
    if (dialog && dialog.open) return;
    // Never wipe a half-typed quick search / settings form either.
    var active = document.activeElement;
    if (active && (active.id === 'quick-search-input' ||
        (state.currentView === 'settings' &&
         $('settings-content').contains(active)))) return;
    if (state.currentView === 'dashboard') {
      renderDashboard(state.bundle.dashboard);
    } else if (state.currentView === 'students') {
      loadStudents();
    } else if (state.currentView === 'student-profile' &&
        state.currentStudentId &&
        state.bundle.profiles[state.currentStudentId]) {
      state.currentProfile = state.bundle.profiles[state.currentStudentId];
      renderProfile(state.currentProfile);
    } else if (state.currentView === 'teachers') {
      renderTeachers(state.bundle.teachers);
    } else if (state.currentView === 'activity') {
      renderActivity(state.bundle.activity);
    } else if (state.currentView === 'settings' && state.bundle.settings) {
      renderSettings(state.bundle.settings);
    }
  }
  // Navigation gate: clean bundle = instant render + background check;
  // missing/dirty bundle = one bootstrap call, then everything is local.
  async function ensureBundle() {
    loadCachedBundle();
    if (state.bundle && !state.bundleDirty) {
      maybeSyncBundle();
      return true;
    }
    await syncBundle({ force: state.bundleDirty });
    return !!state.bundle;
  }
  // Client-side equivalent of listStudents filtering over the bundle
  // (which holds ALL students, archived included).
  function filterStudentsClient(payload) {
    var search = (payload.search || '').toLowerCase();
    var list = (state.bundle.students || []).filter(function (st) {
      if (search &&
          st.fullName.toLowerCase().indexOf(search) === -1 &&
          st.studentId.toLowerCase().indexOf(search) === -1) return false;
      if (payload.teacherId &&
          (st.followingTeacherIds || []).indexOf(payload.teacherId) === -1) {
        return false;
      }
      if (payload.status ? st.status !== payload.status
          : st.status === 'archived') return false;
      if (payload.staleOnly && !st.needsFollowUp) return false;
      return true;
    });
    if (payload.sort === 'name_desc') {
      list.sort(function (a, b) {
        return String(b.fullName).localeCompare(String(a.fullName), 'ar');
      });
    } else if (payload.sort === 'recent') {
      list.sort(function (a, b) {
        return String(b.lastActivityAt).localeCompare(String(a.lastActivityAt));
      });
    } else if (payload.sort === 'oldest_update') {
      list.sort(function (a, b) {
        return String(a.lastActivityAt).localeCompare(String(b.lastActivityAt));
      });
    } else {
      list.sort(function (a, b) {
        return String(a.fullName).localeCompare(String(b.fullName), 'ar');
      });
    }
    return list;
  }

  // ---------- API ----------
  function ApiError(code) {
    var err = new Error(errorMessageForCode(code));
    err.code = code;
    return err;
  }

  /*
   * Apps Script web apps don't answer CORS preflights, so the JSON body is
   * sent as text/plain (a "simple request"); the server parses it as JSON.
   * The ID token travels in the body and is verified server-side every time.
   */
  var ID_TOKEN_ONLY_ACTIONS = {
    createRememberSession: 1, authDiagnostic: 1,
    bootstrapAdmin: 1, acceptInvitation: 1
  };
  async function api(action, payload, opts) {
    opts = opts || {};
    if (!navigator.onLine) throw ApiError('OFFLINE');
    if (!opts.background) setLoading(true);
    // With a remember-session, don't send the ID token: the server would
    // otherwise prefer it and pay pure-JS RSA verification on EVERY call.
    var sendIdToken = !!state.idToken &&
      (!state.sessionToken || ID_TOKEN_ONLY_ACTIONS[action] || opts.forceIdToken);
    try {
      var response = await fetch(config.API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: action,
          idToken: sendIdToken ? state.idToken : null,
          sessionToken: state.sessionToken, payload: payload || {} }),
        redirect: 'follow'
      });
      var data = null;
      try { data = await response.json(); } catch (e) { /* handled below */ }
      if (!data || typeof data.ok !== 'boolean') throw ApiError('BAD_RESPONSE');
      if (!data.ok) {
        var code = (data.error && data.error.code) || 'SERVER_ERROR';
        if (code === 'ACCOUNT_DISABLED' || code === 'NOT_INVITED' ||
            code === 'IDENTITY_MISMATCH') {
          dataCache.clear(); clearBundleState(); stopBackgroundSync();
        }
        if ((code === 'UNAUTHENTICATED' || code === 'TOKEN_EXPIRED') &&
            !opts.retried && action !== 'createRememberSession') {
          // Session rejected but a fresh ID token is in memory: retry with it.
          if (!sendIdToken && state.idToken) {
            return api(action, payload,
              { background: opts.background, forceIdToken: true, retried: true });
          }
          // ID token expired in an open page: fall back to session token.
          if (sendIdToken && state.sessionToken) {
            state.idToken = null;
            return api(action, payload,
              { background: opts.background, retried: true });
          }
        }
        if (code === 'UNAUTHENTICATED' || code === 'TOKEN_EXPIRED') handleSessionExpired();
        throw ApiError(code);
      }
      // Any successful write changes the bundle: drop the persisted copy
      // and mark the in-memory bundle dirty, so the next navigation (or
      // the background sync) refetches it in ONE bootstrap call instead
      // of rendering stale totals.
      if (dataCache.invalidates(action)) {
        dataCache.clear(); // all teacher scopes
        state.bundleDirty = true;
        state.bundleGeneration++;
      }
      return data.data;
    } catch (err) {
      if (err && err.code) throw err;
      throw ApiError('NETWORK_ERROR');
    } finally {
      if (!opts.background) setLoading(false);
    }
  }

  // ---------- Invitation token capture ----------
  function captureInviteToken() {
    var fromUrl = Inv.parseInviteToken(window.location.search);
    if (fromUrl) {
      state.inviteToken = fromUrl;
      try { window.sessionStorage.setItem(INVITE_STORAGE_KEY, fromUrl); } catch (e) { /* ignore */ }
      // Strip the token from the address bar/history immediately.
      var url = new URL(window.location.href);
      url.searchParams.delete('invite');
      window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    } else {
      try { state.inviteToken = window.sessionStorage.getItem(INVITE_STORAGE_KEY); }
      catch (e) { state.inviteToken = null; }
    }
  }
  function clearInviteToken() {
    state.inviteToken = null;
    try { window.sessionStorage.removeItem(INVITE_STORAGE_KEY); } catch (e) { /* ignore */ }
  }

  // ---------- Auth (Google Identity Services) ----------
  function configMissing() {
    var missing = [];
    if (!config.GOOGLE_CLIENT_ID) missing.push({ key: 'GOOGLE_CLIENT_ID', labelKey: 'configClientId' });
    if (!config.API_URL) missing.push({ key: 'API_URL', labelKey: 'configApiUrl' });
    return missing;
  }

  function loadGoogleIdentity() {
    return new Promise(function (resolve, reject) {
      if (window.google && window.google.accounts) return resolve();
      var script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.onload = resolve;
      script.onerror = function () { reject(new Error(t('googleLoadError'))); };
      document.head.appendChild(script);
    });
  }

  // ---------- Remembered sign-in (email hint only, never a token) ----------
  function rememberedEmail() {
    try {
      var saved = window.localStorage.getItem(REMEMBER_STORAGE_KEY);
      if (saved && saved.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(saved)) {
        return saved;
      }
    } catch (e) { /* private mode etc. — no remembered sign-in */ }
    return null;
  }
  function rememberLogin(email) {
    if (!email) return;
    try { window.localStorage.setItem(REMEMBER_STORAGE_KEY, String(email)); }
    catch (e) { /* ignore: sign-in still works, just not remembered */ }
  }
  function forgetRememberedLogin() {
    try { window.localStorage.removeItem(REMEMBER_STORAGE_KEY); }
    catch (e) { /* ignore */ }
  }
  function storedSessionToken() {
    try {
      var v = window.localStorage.getItem(SESSION_STORAGE_KEY);
      return v && /^[A-Za-z0-9-]{8,64}\.[a-f0-9]{64}$/.test(v) ? v : null;
    } catch (e) { return null; }
  }
  function storeSessionToken(token) {
    state.sessionToken = token || null;
    try {
      if (token) window.localStorage.setItem(SESSION_STORAGE_KEY, token);
      else window.localStorage.removeItem(SESSION_STORAGE_KEY);
    } catch (e) { /* ignore */ }
  }
  async function tryResumeSession() {
    var token = storedSessionToken();
    if (!token || state.inviteToken) return false;
    state.sessionToken = token;
    try {
      // Resume + full app data in ONE execution. knownVersion comes from
      // the last teacher's cached bundle; if the server says unchanged
      // and that cache is really this teacher's, no data is re-sent.
      var known = null;
      var lastId = lastTeacherId();
      if (lastId) {
        var entry = dataCache.get(lastId, bundleKey());
        if (entry && entry.data && entry.data.version) {
          known = entry.data.version;
        }
      }
      var res = await api('exchangeRememberSession',
        { includeBootstrap: true, knownVersion: known });
      storeSessionToken(res.sessionToken); // rotated; old token revoked
      state.me = res.teacher;
      await enterApp(res.bootstrap);
      return true;
    } catch (err) {
      if (err.code === 'UNAUTHENTICATED' || err.code === 'ACCOUNT_DISABLED') {
        storeSessionToken(null); forgetRememberedLogin();
      }
      state.sessionToken = storedSessionToken();
      return false;
    }
  }

  async function showSignIn(message, keepMessage) {
    state.lastSignInMessage = keepMessage ? message : message;
    $('app').hidden = true;
    $('setup-screen').hidden = true;
    $('signin-screen').hidden = false;
    $('invite-notice').hidden = !state.inviteToken;
    var errorEl = $('signin-error');
    if (message) { errorEl.textContent = message; errorEl.hidden = false; }
    else errorEl.hidden = true;
    var statusEl = $('auto-signin-status');
    if (statusEl) statusEl.hidden = true;
    // Auto sign-in only on a clean arrival (refresh/reopen): never with an
    // invitation (the invited account must be chosen explicitly, it may
    // differ from the remembered one), never after an error/sign-out
    // message, and at most once per page load so a rejected credential
    // cannot loop. The Google button below is always the fallback.
    if (!message && !state.inviteToken && !state.autoSignInAttempted) {
      state.autoSignInAttempted = true;
      if (await tryResumeSession()) return;
    }
    var hint = rememberedEmail();
    var diagToggle = $('diagnostic-mode');
    var bootstrapCodeEl = $('bootstrap-code');
    var canAutoSignIn = !!hint && !state.inviteToken && !message &&
      !(diagToggle && diagToggle.checked) &&
      !(bootstrapCodeEl && bootstrapCodeEl.value.trim());
    try {
      await loadGoogleIdentity();
      var initConfig = {
        client_id: config.GOOGLE_CLIENT_ID,
        callback: onCredential,
        auto_select: canAutoSignIn,
        itp_support: true
      };
      if (hint) initConfig.login_hint = hint;
      window.google.accounts.id.initialize(initConfig);
      var button = $('google-signin-button');
      button.innerHTML = '';
      window.google.accounts.id.renderButton(button, {
        theme: 'outline', size: 'large', text: 'signin_with',
        locale: state.lang, width: 280
      });
      if (canAutoSignIn) {
        if (statusEl) {
          statusEl.textContent = t('autoSignInTrying');
          statusEl.hidden = false;
        }
        // One Tap with auto_select: Google mints a fresh ID token without
        // an account picker when its session/conditions allow; otherwise
        // it may show its own prompt or nothing — the button stays usable.
        window.google.accounts.id.prompt(function (notification) {
          if (!statusEl || state.me) return;
          var notShown = notification &&
            ((notification.isNotDisplayed && notification.isNotDisplayed()) ||
             (notification.isSkippedMoment && notification.isSkippedMoment()) ||
             (notification.isDismissedMoment && notification.isDismissedMoment()));
          if (notShown) statusEl.textContent = t('autoSignInFallback');
        });
      }
    } catch (err) {
      if (statusEl) statusEl.hidden = true;
      errorEl.textContent = err.message;
      errorEl.hidden = false;
    }
  }

  async function onCredential(response) {
    state.idToken = response.credential; // memory only, by design
    try {
      var diagToggle = $('diagnostic-mode');
      if (diagToggle && diagToggle.checked) {
        // Staging proof: server verifies the real Google token via JWKS
        // and returns only this caller's own claim summary. The token
        // itself is never displayed, stored, or sent anywhere else.
        var diag = await api('authDiagnostic', {});
        state.idToken = null;
        // Diagnostic is one-off: remembered sign-in is left untouched and
        // auto-select is NOT disabled (that would block the next refresh).
        renderDiagnostic(diag.diagnostic);
        return;
      }
      // A fresh Google credential wins over any stored remember-session
      // (account switch): drop the in-memory session so 'me' verifies
      // this identity; enterApp then issues a session for it.
      state.sessionToken = null;
      var bootstrapCodeEl = $('bootstrap-code');
      var bootstrapCode = bootstrapCodeEl ? bootstrapCodeEl.value.trim() : '';
      if (bootstrapCode) {
        // Code travels only in the POST body, is cleared immediately,
        // and is never stored on the device.
        bootstrapCodeEl.value = '';
        var boot = await api('bootstrapAdmin', {
          code: bootstrapCode,
          fullName: ($('bootstrap-name') || {}).value || ''
        });
        bootstrapCode = '';
        state.me = boot.teacher;
        toast(t('bootstrapDone'));
      } else if (state.inviteToken) {
        var accepted = await api('acceptInvitation', {
          token: state.inviteToken,
          preferredLanguage: state.lang
        });
        clearInviteToken();
        state.me = accepted.teacher;
        toast(t('inviteAccepted'));
      } else {
        // One call for identity + all app data (replaces 'me' + dashboard
        // + list + teachers + profile prefetch round-trips).
        var bundleData = await api('appBootstrap', {});
        state.me = bundleData.teacher;
        await enterApp(bundleData);
        return;
      }
      await enterApp();
    } catch (err) {
      // Already-accepted link but the account may already be a teacher:
      // fall back to a normal sign-in check before showing an error.
      if (err.code === 'INVITATION_ALREADY_ACCEPTED' && state.idToken) {
        try {
          var bundleAgain = await api('appBootstrap', {});
          clearInviteToken();
          state.me = bundleAgain.teacher;
          await enterApp(bundleAgain);
          return;
        } catch (e2) { /* show the invitation error below */ }
      }
      if (err.code === 'INVITATION_INVALID' || err.code === 'INVITATION_REVOKED' ||
          err.code === 'INVITATION_EXPIRED' || err.code === 'INVITATION_ALREADY_ACCEPTED') {
        clearInviteToken(); // dead link; email-mismatch keeps it for the right account
      }
      // Definitive rejection of this account: forget it so refresh does
      // not auto-retry a sign-in that will always fail. Transient errors
      // (network/server/auth-unavailable) keep the remembered hint, and
      // disableAutoSelect is deliberately not called here — it would
      // block remembered sign-in until the next manual sign-in.
      if (err.code === 'NOT_INVITED' || err.code === 'INVITATION_REQUIRED' ||
          err.code === 'ACCOUNT_DISABLED' || err.code === 'IDENTITY_MISMATCH') {
        forgetRememberedLogin(); storeSessionToken(null); dataCache.clear();
      }
      state.idToken = null;
      state.me = null;
      showSignIn(err.message);
    }
  }

  function renderDiagnostic(d) {
    var el = $('diagnostic-result');
    if (!el || !d) return;
    var rows = [
      ['diagnosticSignature', d.signatureVerified ? t('diagnosticYes') : '—'],
      ['diagnosticKid', d.kid || '—'],
      ['diagnosticIssuer', d.iss || '—'],
      ['diagnosticAudience', d.audMatches ? t('diagnosticYes') : '—'],
      ['diagnosticExpiry', d.exp ? new Date(d.exp * 1000).toLocaleString(state.lang) : '—'],
      ['diagnosticEmailVerified', d.emailVerified ? t('diagnosticYes') : '—'],
      ['diagnosticSub', d.subMasked || '—'],
      ['diagnosticEmail', d.email || '—']
    ];
    el.innerHTML = '<h3>' + escapeHtml(t('diagnosticTitle')) + '</h3><dl>' +
      rows.map(function (r) {
        return '<dt>' + escapeHtml(t(r[0])) + '</dt><dd dir="ltr">' +
          escapeHtml(r[1]) + '</dd>';
      }).join('') + '</dl>';
    el.hidden = false;
  }

  function handleSessionExpired() {
    state.idToken = null;
    state.me = null;
    clearBundleState();
    stopBackgroundSync();
  }

  function signOut() {
    // Explicit sign-out revokes the server session + ends remembered sign-in.
    var token = state.sessionToken || storedSessionToken();
    storeSessionToken(null);
    if (token) {
      state.sessionToken = token;
      api('revokeRememberSession', {}).catch(function () {});
      state.sessionToken = null;
    }
    forgetRememberedLogin();
    rememberTeacherId(null);
    dataCache.clear(); // student data must not outlive the session
    clearBundleState();
    stopBackgroundSync();
    if (window.google && window.google.accounts) {
      window.google.accounts.id.disableAutoSelect();
    }
    state.idToken = null;
    state.me = null;
    state.currentProfile = null;
    showSignIn(t('signedOut'));
  }

  async function enterApp(preloadedBundle) {
    // Successful sign-in (normal, invitation, or bootstrap): remember
    // only the email hint so refresh/reopen auto-signs-in via One Tap.
    if (state.me) rememberLogin(state.me.email);
    if (state.bundle && state.me &&
        state.bundle.teacher.teacherId !== state.me.teacherId) {
      clearBundleState(); // account switch: never show the old bundle
    }
    // Account language wins over the device choice.
    if (state.me && I18n.isSupported(state.me.preferredLanguage) &&
        state.me.preferredLanguage !== state.lang) {
      applyLanguage(state.me.preferredLanguage, { rerender: false });
    }
    $('signin-screen').hidden = true;
    $('setup-screen').hidden = true;
    $('app').hidden = false;
    var isAdmin = state.me.role === 'admin';
    $('nav-invitations').hidden = !isAdmin;
    $('nav-settings').hidden = !isAdmin;
    $('invite-teacher-btn').hidden = !isAdmin;
    updateCurrentUserLabel();
    showView('dashboard');
    // Paint instantly from the preloaded/cached bundle when we have one;
    // otherwise ONE bootstrap call fills every screen at once.
    var haveBundle = false;
    if (preloadedBundle && !preloadedBundle.unchanged) {
      applyBundle(preloadedBundle, {});
      haveBundle = !!state.bundle;
    } else {
      haveBundle = loadCachedBundle();
      if (preloadedBundle && preloadedBundle.unchanged) {
        if (haveBundle &&
            state.bundle.teacher.teacherId === state.me.teacherId) {
          applyBundle(preloadedBundle, {}); // version confirmed current
        } else {
          haveBundle = false; // unchanged, but not our cache: fetch full
        }
      }
    }
    if (haveBundle && state.bundle && !state.bundleDirty) {
      renderDashboard(state.bundle.dashboard);
      syncBundle({ rerender: true }).catch(function () {});
    } else {
      if (!state.bundle) {
        $('dashboard-content').innerHTML = '<p class="empty-state">' +
          escapeHtml(t('loadingDashboard')) + '</p>';
      }
      try {
        await syncBundle({ force: true });
        if (state.bundle) renderDashboard(state.bundle.dashboard);
      } catch (err) {
        showGlobalError(err.message, function () { enterApp(); });
      }
    }
    startBackgroundSync();
    // Issue the remember-session in the background: the dashboard is
    // already painted, and sign-in must not wait on a second execution.
    if (state.idToken && !state.sessionToken) {
      var teacherId = state.me.teacherId;
      api('createRememberSession', {}).then(function (issued) {
        if (state.me && state.me.teacherId === teacherId) {
          storeSessionToken(issued.sessionToken);
        }
      }).catch(function () { /* refresh will ask again */ });
    }
  }

  // ---------- Navigation ----------
  function showView(name) {
    state.currentView = name;
    ['dashboard', 'students', 'student-profile', 'teachers', 'invitations',
     'reports', 'settings', 'activity']
      .forEach(function (v) { $('view-' + v).hidden = v !== name; });
    document.querySelectorAll('.nav-tab').forEach(function (tab) {
      var active = tab.dataset.view === name ||
        (name === 'student-profile' && tab.dataset.view === 'students');
      tab.classList.toggle('is-active', active);
      if (active) tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
    });
    hideGlobalError();
    setDrawer(false);
  }

  // ---------- Shared rendering ----------
  function statusBadge(status) {
    if (status === 'archived') {
      return '<span class="badge archived">' + escapeHtml(t('statusArchived')) + '</span>';
    }
    return status === 'active'
      ? '<span class="badge">' + escapeHtml(t('statusActive')) + '</span>'
      : '<span class="badge inactive">' + escapeHtml(t('statusInactive')) + '</span>';
  }
  function roleLabel(role) { return t(role === 'admin' ? 'roleAdmin' : 'roleTeacher'); }
  function positionLabel(surahNumber, ayah) {
    var name = Q.surahName(surahNumber, state.lang);
    if (!name) return '—';
    return t('positionLabel', { surah: name, ayah: fmtNum(ayah) });
  }
  // "Surah Al-Baqarah: ayahs 1–5" for range sessions; legacy whole-surah
  // sessions fall back to their free-text amount.
  function memorizationRangeLabel(m) {
    if (m && m.surahNumber && m.fromAyah && m.toAyah) {
      return t('memorizationRangeLabel', {
        surah: Q.surahName(m.surahNumber, state.lang),
        from: fmtNum(m.fromAyah), to: fmtNum(m.toAyah)
      });
    }
    return (m && m.amountText) || t('memorizationUpdateFallback');
  }
  // "Surah An-Naba: ayahs 1-40" for range sessions; legacy recitation
  // rows only carry an end position.
  function recitationRangeLabel(r) {
    if (r && r.surahNumber && r.fromAyah && r.toAyah) {
      return t('memorizationRangeLabel', {
        surah: Q.surahName(r.surahNumber, state.lang),
        from: fmtNum(r.fromAyah), to: fmtNum(r.toAyah)
      });
    }
    return r && r.surahNumber ? positionLabel(r.surahNumber, r.ayah) : '—';
  }
  /**
   * Next-page suggestion (Madani mushaf) from newest-first sessions.
   * Falls back to continuing after a legacy end position when no range
   * session exists yet; null when finished in the inferred direction.
   */
  function suggestionFor(sessions, fallbackSurah, fallbackAyah) {
    var suggestion = Q.nextPageSuggestion(sessions || []);
    if (suggestion) return suggestion;
    var hasRange = (sessions || []).some(function (m) {
      return m && m.surahNumber && m.fromAyah && m.toAyah;
    });
    if (!hasRange && fallbackSurah && fallbackAyah) {
      return Q.nextPageSuggestion([{
        surahNumber: fallbackSurah, fromAyah: fallbackAyah, toAyah: fallbackAyah
      }]);
    }
    return null;
  }
  function suggestionHintHtml(suggestion) {
    if (!suggestion) return '';
    return '<p class="muted">' + escapeHtml(t(
      suggestion.direction === 'backward'
        ? 'nextPageSuggestionBackward' : 'nextPageSuggestion',
      { page: fmtNum(suggestion.page) })) + '</p>';
  }
  function fieldLabel(key) {
    var labelKey = FIELD_LABEL_KEYS[key];
    return labelKey ? t(labelKey) : key; // legacy Arabic labels pass through
  }
  function activityItemHtml(item) {
    var labelKey = ACTION_LABEL_KEYS[item.action];
    var label = labelKey ? t(labelKey) : item.action;
    var student = item.studentName
      ? ' — ' + escapeHtml(t('studentLabel', { name: item.studentName })) : '';
    var fields = (item.changedFields && item.changedFields.length)
      ? '<div class="muted">' + escapeHtml(t('changedFields')) + ': ' +
        escapeHtml(item.changedFields.map(fieldLabel).join(state.lang === 'ar' ? '\u060c ' : ', ')) + '</div>' : '';
    return '<li class="activity-item"><strong>' + escapeHtml(label) + '</strong>' + student +
      '<div class="muted">' + escapeHtml(t('byTeacher', { name: item.teacherName || '—' })) +
      ' • ' + fmtDateTime(item.timestamp) + '</div>' + fields + '</li>';
  }
  function activityListHtml(items) {
    if (!items || !items.length) {
      return '<p class="empty-state">' + escapeHtml(t('activityEmpty')) + '</p>';
    }
    return '<ul class="activity-list">' + items.map(activityItemHtml).join('') + '</ul>';
  }
  function ratingBadgeHtml(rating) {
    if (!rating) return '';
    var key = rating === 'excellent' ? 'ratingExcellent'
      : rating === 'good' ? 'ratingGood' : 'ratingNeedsReview';
    return ' <span class="rating-badge">' +
      (rating === 'excellent' ? '⭐ ' : '') + escapeHtml(t(key)) + '</span>';
  }
  function progressBarHtml(percent, gold) {
    var pct = Math.min(100, Math.max(0, Number(percent) || 0));
    return '<div class="progress" role="progressbar" aria-valuenow="' + pct +
      '" aria-valuemin="0" aria-valuemax="100"><div class="progress-bar' +
      (gold ? ' gold' : '') + '" style="width:' + pct + '%"></div></div>';
  }
  function studentCardHtml(student) {
    state.studentsById[student.studentId] = student;
    var staleDays = daysSince(student.lastActivityAt);
    var attention = student.needsFollowUp
      ? '<span class="badge attention">⚠️ ' + escapeHtml(t('needsFollowUpBadge')) +
        '</span>' : '';
    var totals = student.memorizationTotals || {};
    var memoAyahs = totals.memorizedAyahs != null ? totals.memorizedAyahs : 0;
    var memoPct = totals.memorizedPercent != null ? totals.memorizedPercent : 0;
    var khatma = student.activeKhatma;
    var metaLine = [student.age != null
        ? t('age') + ' ' + fmtNum(student.age) : '',
      student.schoolGrade || '',
      t('lastFollowUp') + ': ' + (staleDays === null
        ? t('needsFollowUpNoUpdates')
        : staleDays === 0 ? fmtDate(student.lastActivityAt)
        : t('daysAgo', { days: fmtNum(staleDays) }))]
      .filter(Boolean).join(' · ');
    return '<li><div class="card student-card">' +
      '<div class="card-top"><button type="button" class="student-name-btn" ' +
      'data-student-id="' + escapeHtml(student.studentId) + '">' +
      '<span class="student-name">' + escapeHtml(student.fullName) + '</span></button>' +
      '<span>' + statusBadge(student.status) + ' ' + attention + '</span></div>' +
      '<div class="meta-line">' + escapeHtml(metaLine) + '</div>' +
      '<div class="card-progress">' + escapeHtml(t('memorizationLabel')) +
      ' <strong>' + escapeHtml(t('ayahsCount', { count: fmtNum(memoAyahs) })) +
      '</strong> <span class="muted">(' + fmtNum(memoPct) + '%)</span>' +
      progressBarHtml(memoPct, false) + '</div>' +
      '<div class="card-progress">' + escapeHtml(t('khatmaCurrent')) +
      (khatma
        ? ' <strong>' + escapeHtml(t('ayahsCount',
            { count: fmtNum(khatma.readAyahs || 0) })) + '</strong>' +
          ' <span class="muted">(' + fmtNum(khatma.progressPercent) + '%)</span>' +
          progressBarHtml(khatma.progressPercent, true)
        : ' <span class="muted">' + escapeHtml(t('khatmaNone')) + '</span>') +
      '</div>' +
      '<div class="quick-actions">' +
      '<button type="button" class="btn btn-primary" data-quick-memorize="' +
      escapeHtml(student.studentId) + '">' + escapeHtml(t('quickMemorize')) +
      '</button>' +
      '<button type="button" class="btn btn-gold" data-quick-recite="' +
      escapeHtml(student.studentId) + '">' + escapeHtml(t('quickRecite')) +
      '</button></div>' +
      '</div></li>';
  }
  function bindStudentCards(container) {
    container.querySelectorAll('[data-student-id]').forEach(function (el) {
      el.addEventListener('click', function () { openStudentProfile(el.dataset.studentId); });
    });
    container.querySelectorAll('[data-quick-memorize]').forEach(function (el) {
      el.addEventListener('click', function () {
        var student = state.studentsById[el.dataset.quickMemorize];
        if (student) openMemorizationForm(student, student.recentMemorizationSessions);
      });
    });
    container.querySelectorAll('[data-quick-recite]').forEach(function (el) {
      el.addEventListener('click', function () {
        var student = state.studentsById[el.dataset.quickRecite];
        if (student) {
          openKhatmaForm(student, student.activeKhatma || null,
            student.recentRecitationSessions);
        }
      });
    });
  }

  // ---------- Dashboard ----------
  function renderDashboard(data) {
    var container = $('dashboard-content');
    // Background refresh must not wipe a half-typed quick search.
    var prevSearch = $('quick-search-input');
    var prevSearchValue = prevSearch ? prevSearch.value : '';
    var s = data.stats;
    container.innerHTML =
      '<div class="stats-grid">' +
      statCard(s.totalStudents, t('statTotalStudents')) +
      statCard(s.totalTeachers, t('statTotalTeachers')) +
      statCard(s.activeStudents, t('statActiveStudents')) +
      statCard(s.needsFollowUp, t('statNeedsFollowUp'), true) +
      statCard(s.archivedStudents || 0, t('statArchivedStudents')) +
      '</div>' +
      '<div class="card"><h3 class="section-title">' + escapeHtml(t('quickSearchTitle')) + '</h3>' +
      '<form id="quick-search" class="form-grid"><label>' + escapeHtml(t('quickSearchLabel')) +
      '<input type="search" id="quick-search-input" placeholder="' +
      escapeHtml(t('quickSearchPlaceholder')) + '"></label>' +
      '<div><button type="submit" class="btn btn-primary">' + escapeHtml(t('search')) +
      '</button></div></form></div>' +
      '<div class="card"><h3 class="section-title">' + escapeHtml(t('needsFollowUpTitle')) +
      '<span class="muted">' + escapeHtml(t('needsFollowUpHint', { days: fmtNum(data.followUpDays) })) +
      '</span></h3>' +
      (data.needsFollowUpStudents.length
        ? '<ul class="student-list">' + data.needsFollowUpStudents.map(studentCardHtml).join('') + '</ul>'
        : '<p class="empty-state">' + escapeHtml(t('needsFollowUpEmpty')) + '</p>') +
      '</div>' +
      '<div class="card"><h3 class="section-title">' + escapeHtml(t('recentUpdates')) + '</h3>' +
      activityListHtml(data.recentActivity) + '</div>';
    bindStudentCards(container);
    if (prevSearchValue) $('quick-search-input').value = prevSearchValue;
    $('quick-search').addEventListener('submit', function (e) {
      e.preventDefault();
      $('filter-search').value = $('quick-search-input').value.trim();
      showView('students');
      loadStudents();
    });
  }
  async function loadDashboard() {
    var seq = ++state.readSeq.dashboard;
    loadCachedBundle();
    if (state.bundle && !state.bundleDirty) {
      renderDashboard(state.bundle.dashboard); // instant, no network
      maybeSyncBundle();
      return;
    }
    if (!state.bundle) {
      $('dashboard-content').innerHTML = '<p class="empty-state">' +
        escapeHtml(t('loadingDashboard')) + '</p>';
    }
    try {
      await ensureBundle();
      if (seq === state.readSeq.dashboard) {
        renderDashboard(state.bundle.dashboard);
      }
    } catch (err) {
      if (!state.bundle) $('dashboard-content').innerHTML = '';
      showGlobalError(err.message, loadDashboard);
    }
  }
  function statCard(value, label, attention) {
    return '<div class="stat-card' + (attention ? ' attention' : '') + '">' +
      '<div class="stat-value">' + fmtNum(value) + '</div>' +
      '<div class="stat-label">' + escapeHtml(label) + '</div></div>';
  }

  // ---------- Students list ----------
  function updateTeacherOptions() {
    var select = $('filter-teacher');
    if (!select) return;
    var current = select.value;
    select.innerHTML = '<option value="">' + escapeHtml(t('allTeachers')) +
      '</option>' + state.teachers.map(function (teacher) {
        return '<option value="' + escapeHtml(teacher.teacherId) + '">' +
          escapeHtml(teacher.fullName) + '</option>';
      }).join('');
    select.value = current;
  }

  function renderStudents(data) {
    var container = $('students-content');
    if (!data.students.length) {
      container.innerHTML = '<div class="card empty-state">' +
        escapeHtml(t('studentsEmpty')) + '</div>';
      return;
    }
    container.innerHTML = '<p class="muted">' +
      escapeHtml(t('resultsCount', { count: fmtNum(data.students.length) })) + '</p>' +
      '<ul class="student-list">' + data.students.map(studentCardHtml).join('') + '</ul>';
    bindStudentCards(container);
  }

  function defaultStudentPayload() {
    return { search: '', teacherId: '', status: '', sort: 'name_asc',
      staleOnly: false };
  }
  async function loadStudents() {
    var seq = ++state.readSeq.students;
    var payload = {
      search: $('filter-search').value.trim(),
      teacherId: $('filter-teacher').value,
      status: state.studentFilterChip === 'archived'
        ? 'archived' : $('filter-status').value,
      sort: $('filter-sort').value,
      staleOnly: state.studentFilterChip === 'stale' ||
        $('filter-stale').checked
    };
    loadCachedBundle();
    if (state.bundle && !state.bundleDirty) {
      // Instant client-side filter/sort over the bundle; typing in the
      // search box never waits on Apps Script again.
      renderStudents({ students: filterStudentsClient(payload) });
      maybeSyncBundle();
      return;
    }
    if (!state.bundle) {
      $('students-content').innerHTML = '<p class="empty-state">' +
        escapeHtml(t('loadingStudents')) + '</p>';
    }
    try {
      await ensureBundle();
      if (seq === state.readSeq.students) {
        renderStudents({ students: filterStudentsClient(payload) });
      }
    } catch (err) {
      if (!state.bundle) $('students-content').innerHTML = '';
      showGlobalError(err.message, loadStudents);
    }
  }

  // ---------- Student profile ----------
  async function openStudentProfile(studentId) {
    state.currentStudentId = studentId;
    showView('student-profile');
    loadCachedBundle();
    if (state.bundle && !state.bundleDirty &&
        state.bundle.profiles[studentId]) {
      state.currentProfile = state.bundle.profiles[studentId];
      renderProfile(state.currentProfile); // instant, no network
      maybeSyncBundle();
      return;
    }
    if (!state.bundle) {
      $('profile-content').innerHTML = '<p class="empty-state">' +
        escapeHtml(t('loadingProfile')) + '</p>';
    }
    try {
      await ensureBundle();
      if (state.currentStudentId !== studentId) return;
      var profile = state.bundle.profiles[studentId];
      if (!profile) throw ApiError('NOT_FOUND');
      state.currentProfile = profile;
      renderProfile(profile);
    } catch (err) {
      if (state.currentStudentId !== studentId) return;
      if (!state.bundle) $('profile-content').innerHTML = '';
      showGlobalError(err.message, function () {
        openStudentProfile(studentId);
      });
    }
  }

  function renderProfile(data) {
    var st = data.student;
    var a = data.achievement || {};
    var joiner = state.lang === 'ar' ? '\u060c ' : ', ';
    var archiveBtn = st.status === 'archived'
      ? (state.me.role === 'admin'
        ? '<button type="button" class="btn" id="archive-student-btn">' +
          escapeHtml(t('unarchiveStudent')) + '</button>' : '')
      : '<button type="button" class="btn" id="archive-student-btn">' +
        escapeHtml(t('archiveStudent')) + '</button>';
    $('profile-content').innerHTML =
      '<div class="card">' +
      '<div class="card-top"><h2 class="view-title" id="profile-title">' +
      escapeHtml(st.fullName) + '</h2><span>' + statusBadge(st.status) + '</span></div>' +
      '<dl class="meta-grid">' +
      meta(t('profileId'), st.studentId) +
      meta(t('age'), st.age == null ? '—' : fmtNum(st.age)) +
      meta(t('schoolGrade'), st.schoolGrade || '—') +
      meta(t('registrationDate'), fmtDate(st.registrationDate)) +
      meta(t('followingTeachers'),
        (a.followingTeacherNames || []).join(joiner) || t('noFollowingTeachers')) +
      meta(t('lastUpdate'), fmtDateTime(st.lastActivityAt)) +
      '</dl>' +
      (st.generalNotes
        ? '<p><strong>' + escapeHtml(t('generalNotes')) + ':</strong> ' +
          escapeHtml(st.generalNotes) + '</p>' : '') +
      '<div class="card-actions"><button type="button" class="btn" id="edit-student-btn">' +
      escapeHtml(t('editStudent')) + '</button>' + archiveBtn + '</div></div>' +

      totalCardsHtml(data) +

      '<div class="card"><h3 class="section-title">' +
      escapeHtml(t('achievementTitle')) + '</h3>' +
      '<dl class="meta-grid">' +
      meta(t('memorizedSurahCount'), fmtNum(a.memorizedSurahCount || 0)) +
      meta(t('memorizedAyahs'), fmtNum(a.memorizedAyahs || 0)) +
      meta(t('memorizedAjzaApprox'), fmtNum(a.memorizedAjzaApprox || 0)) +
      meta(t('memorizedPercent'), fmtNum(a.memorizedPercent || 0) + '%') +
      meta(t('fullyMemorizedAjza'), fmtNum(a.fullyMemorizedAjza || 0)) +
      meta(t('completedKhatmasCount'), fmtNum(a.completedKhatmas || 0)) +
      meta(t('lastMemorizationPosition'), a.lastMemorizationPosition
        ? positionLabel(a.lastMemorizationPosition.surahNumber,
            a.lastMemorizationPosition.ayah) : '—') +
      meta(t('lastRecitationPosition'), a.lastRecitationPosition &&
          a.lastRecitationPosition.surahNumber
        ? recitationRangeLabel(a.lastRecitationPosition) + ' — ' +
          t('khatmaReadAyahs', {
            count: fmtNum(a.lastRecitationPosition.readAyahs || 0)
          }) + ' (' + fmtNum(a.lastRecitationPosition.progressPercent) + '%)'
        : '—') +
      meta(t('totalSessions'), fmtNum(a.totalSessions || 0)) +
      meta(t('memorizationSessionsCount'), fmtNum(a.memorizationSessions || 0)) +
      meta(t('recitationSessionsCount'), fmtNum(a.recitationSessions || 0)) +
      meta(t('followingTeachers'),
        (a.followingTeacherNames || []).join(joiner) || t('noFollowingTeachers')) +
      '</dl></div>' +

      '<div class="card"><h3 class="section-title">' +
      escapeHtml(t('perTeacherTitle')) + '</h3>' +
      perTeacherHtml(data.perTeacher) + '</div>' +

      '<div class="card"><h3 class="section-title">' + escapeHtml(t('memorizationTitle')) +
      '<button type="button" class="btn btn-primary btn-small" id="add-memorization-btn">' +
      escapeHtml(t('addMemorization')) + '</button></h3>' +
      memorizationHistoryHtml(data.memorizationSessions) + '</div>' +

      '<div class="card"><h3 class="section-title">' + escapeHtml(t('khatmasTitle')) +
      '<button type="button" class="btn btn-primary btn-small" id="add-khatma-btn">' +
      escapeHtml(t('addKhatma')) + '</button></h3>' +
      khatmasHtml(data.recitation, data.recitationSessions) + '</div>' +

      '<div class="card"><h3 class="section-title">' +
      escapeHtml(t('recitationSessionsTitle')) + '</h3>' +
      recitationSessionsHtml(data.recitationSessions, data.recitation) + '</div>' +

      '<div class="card"><h3 class="section-title">' +
      escapeHtml(t('timelineTitle')) + '</h3>' +
      timelineHtml(data) + '</div>' +

      '<div class="card"><h3 class="section-title">' + escapeHtml(t('activityTitle')) + '</h3>' +
      activityListHtml(data.activity) + '</div>';

    $('edit-student-btn').addEventListener('click', function () { openStudentForm(st); });
    var archiveEl = $('archive-student-btn');
    if (archiveEl) archiveEl.addEventListener('click', function () {
      confirmArchiveToggle(st);
    });
    $('add-memorization-btn').addEventListener('click', function () { openMemorizationForm(st); });
    $('add-khatma-btn').addEventListener('click', function () { openKhatmaForm(st, null); });
    document.querySelectorAll('[data-update-khatma]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var khatma = data.recitation.find(function (k) { return k.khatmaId === btn.dataset.updateKhatma; });
        if (khatma) openKhatmaForm(st, khatma);
      });
    });
    document.querySelectorAll('[data-complete-khatma]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var khatma = data.recitation.find(function (k) { return k.khatmaId === btn.dataset.completeKhatma; });
        if (khatma) confirmCompleteKhatma(st, khatma);
      });
    });
    var totalMemoBtn = $('total-add-memorization-btn');
    if (totalMemoBtn) totalMemoBtn.addEventListener('click', function () {
      openMemorizationForm(st);
    });
    var totalRecBtn = $('total-add-recitation-btn');
    if (totalRecBtn) totalRecBtn.addEventListener('click', function () {
      var active = (data.recitation || []).find(function (k) {
        return k.status === 'active';
      });
      openKhatmaForm(st, active || null);
    });
    document.querySelectorAll('[data-edit-memorization]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var session = data.memorizationSessions.find(function (m) {
          return m.sessionId === btn.dataset.editMemorization;
        });
        if (session) openEditMemorizationForm(st, session);
      });
    });
    document.querySelectorAll('[data-delete-memorization]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var session = data.memorizationSessions.find(function (m) {
          return m.sessionId === btn.dataset.deleteMemorization;
        });
        if (session) confirmDeleteSession(st, session, 'memorization');
      });
    });
    document.querySelectorAll('[data-edit-recitation]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var session = data.recitationSessions.find(function (r) {
          return r.sessionId === btn.dataset.editRecitation;
        });
        if (session) openEditRecitationForm(st, session);
      });
    });
    document.querySelectorAll('[data-delete-recitation]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var session = data.recitationSessions.find(function (r) {
          return r.sessionId === btn.dataset.deleteRecitation;
        });
        if (session) confirmDeleteSession(st, session, 'recitation');
      });
    });
  }

  /** Prominent memorization + khatma totals with next-page add buttons. */
  function totalCardsHtml(data) {
    var a = data.achievement || {};
    var memSessions = data.memorizationSessions || [];
    var latestMemo = memSessions[0];
    var memSuggestion = suggestionFor(memSessions,
      latestMemo && (latestMemo.surahNumber || latestMemo.lastSurahNumber),
      latestMemo && (latestMemo.toAyah || latestMemo.lastAyah));
    var memNext = memSuggestion
      ? t('addMemorizationNext', { range: rangeShortLabel(memSuggestion) })
      : t('addMemorization');
    var active = (data.recitation || []).find(function (k) {
      return k.status === 'active';
    });
    var recSessions = (data.recitationSessions || []).filter(function (r) {
      return active && r.khatmaId === active.khatmaId;
    });
    var recSuggestion = active
      ? suggestionFor(recSessions, active.currentSurahNumber, active.currentAyah)
      : null;
    var recNext = recSuggestion
      ? t('addRecitationNext', { range: rangeShortLabel(recSuggestion) })
      : t('addKhatma');
    var lastMemoPos = a.lastMemorizationPosition
      ? positionLabel(a.lastMemorizationPosition.surahNumber,
          a.lastMemorizationPosition.ayah) : '—';
    var lastRead = recSessions[0]
      ? recitationRangeLabel(recSessions[0]) : '—';
    return '<div class="total-card memorization">' +
      '<div class="total-label">' + escapeHtml(t('memorizationTotalTitle')) + '</div>' +
      '<div class="total-value">' +
      escapeHtml(t('ayahsCount', { count: fmtNum(a.memorizedAyahs || 0) })) + '</div>' +
      '<div class="total-sub">' + fmtNum(a.memorizedPercent || 0) + '% · ' +
      escapeHtml(t('completedSurahsCount',
        { count: fmtNum(a.memorizedSurahCount || 0) })) + ' · ' +
      escapeHtml(t('lastPositionShort', { position: lastMemoPos })) + '</div>' +
      progressBarHtml(a.memorizedPercent || 0, false) +
      '<button type="button" class="btn btn-light" id="total-add-memorization-btn">' +
      escapeHtml(memNext) + '</button></div>' +
      '<div class="total-card khatma">' +
      '<div class="total-label">' + escapeHtml(t('khatmaTotalTitle')) +
      (active ? ' · ' + escapeHtml(t('khatmaNumber',
        { number: fmtNum(active.khatmaNumber) })) : '') + '</div>' +
      '<div class="total-value">' +
      escapeHtml(t('ayahsCount',
        { count: fmtNum(active ? active.readAyahs || 0 : 0) })) + '</div>' +
      '<div class="total-sub">' +
      (active ? fmtNum(active.progressPercent) + '% · ' +
        escapeHtml(t('lastReadShort', { position: lastRead }))
        : escapeHtml(t('khatmaNone'))) + '</div>' +
      progressBarHtml(active ? active.progressPercent : 0, true) +
      '<button type="button" class="btn btn-light" id="total-add-recitation-btn">' +
      escapeHtml(recNext) + '</button></div>';
  }
  function rangeShortLabel(range) {
    return Q.surahName(range.surahNumber, state.lang) + ' ' +
      fmtNum(range.fromAyah) + '–' + fmtNum(range.toAyah);
  }
  function sessionActionsHtml(kind, sessionId) {
    return '<div class="session-actions">' +
      '<button type="button" class="btn btn-small" data-edit-' + kind + '="' +
      escapeHtml(sessionId) + '">' + escapeHtml(t('editSession')) + '</button>' +
      '<button type="button" class="btn btn-small btn-danger" data-delete-' +
      kind + '="' + escapeHtml(sessionId) + '">' +
      escapeHtml(t('deleteSession')) + '</button></div>';
  }
  function meta(label, value) {
    return '<span><dt>' + escapeHtml(label) + ':</dt> <dd>' + escapeHtml(value) + '</dd></span>';
  }

  function confirmArchiveToggle(student) {
    var archiving = student.status !== 'archived';
    openModal(t(archiving ? 'archiveConfirmTitle' : 'unarchiveConfirmTitle'),
      t(archiving ? 'archiveStudent' : 'unarchiveStudent'),
      '<p>' + escapeHtml(t(archiving ? 'archiveConfirmBody' : 'unarchiveConfirmBody',
        { name: student.fullName })) + '</p>',
      async function () {
        await api('updateStudent', {
          studentId: student.studentId, expectedVersion: student.version,
          fullName: student.fullName, age: student.age,
          schoolGrade: student.schoolGrade,
          registrationDate: student.registrationDate,
          status: archiving ? 'archived' : 'active',
          generalNotes: student.generalNotes
        });
        toast(t(archiving ? 'studentArchivedToast' : 'studentUnarchivedToast'));
        closeModal();
        openStudentProfile(student.studentId);
      });
  }

  function perTeacherHtml(items) {
    if (!items || !items.length) {
      return '<p class="empty-state">' + escapeHtml(t('perTeacherEmpty')) + '</p>';
    }
    return '<ul class="history-list">' + items.map(function (b) {
      return '<li class="history-item"><strong>' + escapeHtml(b.teacherName || '—') +
        '</strong><dl class="meta-grid">' +
        meta(t('totalSessions'), fmtNum(b.totalSessions)) +
        meta(t('memorizationSessionsCount'), fmtNum(b.memorizationSessions)) +
        meta(t('recitationSessionsCount'), fmtNum(b.recitationSessions)) +
        meta(t('lastSessionDate'), fmtDate(b.lastSessionDate)) +
        (b.memorizedAyahs != null
          ? meta(t('memorizedAyahs'), fmtNum(b.memorizedAyahs)) : '') +
        (b.recitationAyahs != null
          ? meta(t('recitationAyahs'), fmtNum(b.recitationAyahs)) : '') +
        meta(t('lastMemorizationPosition'), b.latestMemorization
          ? positionLabel(b.latestMemorization.lastSurahNumber,
              b.latestMemorization.lastAyah) : '—') +
        meta(t('lastRecitationPosition'), b.latestRecitation
          ? recitationRangeLabel(b.latestRecitation) +
            ' (' + fmtNum(b.latestRecitation.progressPercent) + '%)' : '—') +
        '</dl></li>';
    }).join('') + '</ul>';
  }

  function timelineHtml(data) {
    var events = [];
    (data.memorizationSessions || []).forEach(function (m) {
      events.push({
        date: m.sessionDate, createdAt: m.createdAt,
        label: t('activityMemorizationSessionAdded') + ' — ' +
          memorizationRangeLabel(m),
        teacherName: m.teacherName
      });
    });
    (data.recitationSessions || []).forEach(function (r) {
      events.push({
        date: r.sessionDate, createdAt: r.createdAt,
        label: t('activityRecitationSessionAdded') + ' — ' +
          recitationRangeLabel(r) +
          ' (' + fmtNum(r.progressPercent) + '%)',
        teacherName: r.teacherName
      });
    });
    if (!events.length) {
      return '<p class="empty-state">' + escapeHtml(t('timelineEmpty')) + '</p>';
    }
    events.sort(function (x, y) {
      return String(y.date).localeCompare(String(x.date)) ||
        String(y.createdAt).localeCompare(String(x.createdAt));
    });
    return '<ul class="activity-list">' + events.map(function (e) {
      return '<li class="activity-item"><strong>' + escapeHtml(e.label) + '</strong>' +
        '<div class="muted">' + fmtDate(e.date) + ' • ' +
        escapeHtml(t('byTeacher', { name: e.teacherName || '—' })) + '</div></li>';
    }).join('') + '</ul>';
  }

  function memorizationHistoryHtml(items) {
    if (!items || !items.length) {
      return '<p class="empty-state">' + escapeHtml(t('memorizationEmpty')) + '</p>';
    }
    return '<ul class="history-list">' + items.map(function (m) {
      var isRange = !!(m.surahNumber && m.fromAyah && m.toAyah);
      var surahs = isRange ? []
        : Q.surahNames(m.memorizedSurahNumbers || [], state.lang);
      var joiner = state.lang === 'ar' ? '\u060c ' : ', ';
      return '<li class="history-item">' +
        '<strong>' + escapeHtml(memorizationRangeLabel(m)) + '</strong>' +
        ratingBadgeHtml(m.rating) +
        (isRange ? '' :
          '<div>' + escapeHtml(t('lastPosition')) + ': ' +
          escapeHtml(positionLabel(m.lastSurahNumber, m.lastAyah)) + '</div>') +
        (surahs.length
          ? '<div class="muted">' + escapeHtml(t('memorizedSurahs')) + ': ' +
            escapeHtml(surahs.join(joiner)) + '</div>' : '') +
        '<div class="muted">' + fmtDate(m.sessionDate) + ' • ' +
        escapeHtml(t('byTeacher', { name: m.teacherName || '—' })) + '</div>' +
        (m.notes
          ? '<div>' + escapeHtml(t('notes')) + ': ' + escapeHtml(m.notes) + '</div>' : '') +
        sessionActionsHtml('memorization', m.sessionId) +
        '</li>';
    }).join('') + '</ul>';
  }

  function recitationSessionsHtml(items, khatmas) {
    if (!items || !items.length) {
      return '<p class="empty-state">' + escapeHtml(t('recitationSessionsEmpty')) + '</p>';
    }
    var numberById = {};
    (khatmas || []).forEach(function (k) { numberById[k.khatmaId] = k.khatmaNumber; });
    return '<ul class="history-list">' + items.map(function (r) {
      return '<li class="history-item"><strong>' +
        escapeHtml(recitationRangeLabel(r)) +
        '</strong>' + ratingBadgeHtml(r.rating) + '<div class="muted">' +
        escapeHtml(t('khatmaNumber', { number: fmtNum(numberById[r.khatmaId] || '—') })) +
        ' — ' + escapeHtml(t('juzLabel', { juz: fmtNum(r.juz) })) +
        ' (' + fmtNum(r.progressPercent) + '%)</div>' +
        '<div class="muted">' + fmtDate(r.sessionDate) + ' • ' +
        escapeHtml(t('byTeacher', { name: r.teacherName || '—' })) + '</div>' +
        (r.notes
          ? '<div>' + escapeHtml(t('notes')) + ': ' + escapeHtml(r.notes) + '</div>' : '') +
        sessionActionsHtml('recitation', r.sessionId) +
        '</li>';
    }).join('') + '</ul>';
  }

  function khatmasHtml(items, sessions) {
    if (!items || !items.length) {
      return '<p class="empty-state">' + escapeHtml(t('khatmasEmpty')) + '</p>';
    }
    return '<ul class="history-list">' + items.map(function (k) {
      var pct = Math.min(100, Math.max(0, Number(k.progressPercent) || 0));
      var ownSessions = (sessions || []).filter(function (r) {
        return r.khatmaId === k.khatmaId;
      });
      var sessionCount = ownSessions.length;
      var lastRead = ownSessions[0] || null; // newest first
      var actions = k.status === 'active'
        ? '<div class="card-actions"><button type="button" class="btn btn-small" data-update-khatma="' +
          escapeHtml(k.khatmaId) + '">' + escapeHtml(t('recordProgress')) + '</button>' +
          '<button type="button" class="btn btn-small" data-complete-khatma="' +
          escapeHtml(k.khatmaId) + '">' + escapeHtml(t('completeKhatma')) + '</button></div>'
        : '<span class="badge">' + escapeHtml(t('khatmaCompletedBadge')) + ' ✓</span>';
      return '<li class="history-item">' +
        '<strong>' + escapeHtml(t('khatmaNumber', { number: fmtNum(k.khatmaNumber) })) +
        '</strong> ' + actions +
        '<div>' + escapeHtml(t('khatmaReadAyahs', {
          count: fmtNum(k.readAyahs || 0)
        })) + '</div>' +
        (lastRead
          ? '<div>' + escapeHtml(t('lastRead')) + ': ' +
            escapeHtml(recitationRangeLabel(lastRead)) +
            ' — ' + escapeHtml(t('juzLabel', { juz: fmtNum(k.currentJuz) })) +
            '</div>' : '') +
        '<div class="progress" role="progressbar" aria-valuenow="' + pct +
        '" aria-valuemin="0" aria-valuemax="100" aria-label="' +
        escapeHtml(t('progressOfAyahs', { percent: fmtNum(pct) })) +
        '"><div class="progress-bar" style="width:' + pct + '%"></div></div>' +
        '<div class="muted">' + escapeHtml(t('progressOfAyahs', { percent: fmtNum(pct) })) +
        ' • ' + escapeHtml(t('startedOn')) + ': ' + fmtDate(k.startDate) +
        (k.completedDate
          ? ' • ' + escapeHtml(t('completedOn')) + ': ' + fmtDate(k.completedDate) : '') +
        ' • ' + escapeHtml(t('recitationSessionsCount')) + ': ' + fmtNum(sessionCount) +
        ' • ' + escapeHtml(t('lastUpdate')) + ': ' + fmtDate(k.lastUpdateDate) + ' ' +
        escapeHtml(t('byTeacher', { name: k.lastUpdatedByTeacherName || '—' })) + '</div>' +
        '</li>';
    }).join('') + '</ul>';
  }

  // ---------- Teachers ----------
  function renderTeachers(teachers) {
    var container = $('teachers-content');
    state.teachers = teachers;
    var data = { teachers: teachers };
    {
      var isAdmin = state.me.role === 'admin';
      var joiner = state.lang === 'ar' ? '\u060c ' : ', ';
      container.innerHTML =
        (isAdmin ? '' : '<p class="muted">' + escapeHtml(t('teachersAdminOnlyNote')) + '</p>') +
        '<ul class="teacher-list">' + data.teachers.map(function (teacher) {
          var students = (teacher.studentsFollowed || []).map(function (s) { return s.fullName; }).join(joiner);
          return '<li class="card"><div class="card-top"><span class="student-name">' +
            escapeHtml(teacher.fullName) + '</span><span>' +
            (teacher.role === 'admin'
              ? '<span class="badge admin">' + escapeHtml(t('roleAdmin')) + '</span> ' : '') +
            statusBadge(teacher.status) + '</span></div>' +
            '<dl class="meta-grid">' + meta(t('email'), teacher.email) +
            meta(t('studentsFollowedCount'), fmtNum(teacher.studentsFollowedCount || 0)) +
            meta(t('totalSessions'), fmtNum(teacher.sessionCount || 0)) +
            meta(t('memorizationSessionsCount'), fmtNum(teacher.memorizationSessions || 0)) +
            meta(t('recitationSessionsCount'), fmtNum(teacher.recitationSessions || 0)) +
            '</dl>' +
            (students
              ? '<p class="muted">' + escapeHtml(t('studentsFollowed')) + ': ' +
                escapeHtml(students) + '</p>'
              : '<p class="muted">' + escapeHtml(t('noStudentsFollowed')) + '</p>') +
            (isAdmin
              ? '<button type="button" class="btn btn-small" data-edit-teacher="' +
                escapeHtml(teacher.teacherId) + '">' + escapeHtml(t('editAccount')) + '</button>'
              : '') +
            '</li>';
        }).join('') + '</ul>';
      container.querySelectorAll('[data-edit-teacher]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var teacher = state.teachers.find(function (x) { return x.teacherId === btn.dataset.editTeacher; });
          if (teacher) openTeacherForm(teacher);
        });
      });
    }
  }
  async function loadTeachers() {
    loadCachedBundle();
    if (state.bundle && !state.bundleDirty) {
      renderTeachers(state.bundle.teachers); // instant
      maybeSyncBundle();
      return;
    }
    if (!state.bundle) {
      $('teachers-content').innerHTML = '<p class="empty-state">' +
        escapeHtml(t('loadingTeachers')) + '</p>';
    }
    try {
      await ensureBundle();
      renderTeachers(state.bundle.teachers);
    } catch (err) {
      if (!state.bundle) $('teachers-content').innerHTML = '';
      showGlobalError(err.message, loadTeachers);
    }
  }

  // ---------- Invitations (admin) ----------
  function invitationStatusBadge(status) {
    var key = {
      pending: 'invitationStatusPending', accepted: 'invitationStatusAccepted',
      revoked: 'invitationStatusRevoked', expired: 'invitationStatusExpired'
    }[status] || 'invitationStatusPending';
    return '<span class="badge ' + escapeHtml(status) + '">' + escapeHtml(t(key)) + '</span>';
  }

  async function loadInvitations() {
    var container = $('invitations-content');
    if (state.me.role !== 'admin') {
      container.innerHTML = '<p class="muted">' +
        escapeHtml(t('invitationsAdminOnlyNote')) + '</p>';
      return;
    }
    container.innerHTML = '<p class="empty-state">' + escapeHtml(t('loadingInvitations')) + '</p>';
    try {
      var data = await api('listInvitations', {});
      state.invitations = data.invitations;
      var migration = { unboundTeachers: [], duplicateEmails: [] };
      try { migration = await api('migrationReport', {}); } catch (e) { /* section stays empty */ }
      state.migration = migration;
      container.innerHTML =
        '<div class="card"><h3 class="section-title">' + escapeHtml(t('inviteFormTitle')) + '</h3>' +
        '<form id="invite-form" class="form-grid">' +
        '<div class="form-grid two">' +
        '<label>' + escapeHtml(t('inviteNameLabel')) +
        '<input name="fullName" required maxlength="120" placeholder="' +
        escapeHtml(t('invitationFormNamePlaceholder')) + '"></label>' +
        '<label>' + escapeHtml(t('inviteEmailLabel')) +
        '<input name="email" type="email" dir="ltr" required maxlength="160"></label>' +
        '</div>' +
        '<label>' + escapeHtml(t('inviteRoleLabel')) + '<select name="role">' +
        '<option value="teacher">' + escapeHtml(t('roleTeacher')) + '</option>' +
        '<option value="admin">' + escapeHtml(t('roleAdmin')) + '</option></select></label>' +
        '<div><button type="submit" class="btn btn-primary">' +
        escapeHtml(t('sendInvitation')) + '</button></div>' +
        '<p id="invite-form-error" class="error-text" role="alert" hidden></p>' +
        '</form></div>' +
        (state.invitations.length
          ? '<ul class="invitation-list">' + state.invitations.map(invitationCardHtml).join('') + '</ul>'
          : '<div class="card empty-state">' + escapeHtml(t('invitationsEmpty')) + '</div>') +
        migrationSectionHtml(migration);
      $('invite-form').addEventListener('submit', onInviteSubmit);
      container.querySelectorAll('[data-migrate-teacher]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          sendMigrationInvitation(btn.dataset.migrateTeacher);
        });
      });
      container.querySelectorAll('[data-revoke-invitation]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var inv = state.invitations.find(function (x) {
            return x.invitationId === btn.dataset.revokeInvitation;
          });
          if (inv) confirmRevokeInvitation(inv);
        });
      });
      container.querySelectorAll('[data-resend-invitation]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var inv = state.invitations.find(function (x) {
            return x.invitationId === btn.dataset.resendInvitation;
          });
          if (inv) resendInvitation(inv);
        });
      });
    } catch (err) {
      container.innerHTML = '';
      showGlobalError(err.message, loadInvitations);
    }
  }

  function invitationCardHtml(inv) {
    var canManage = inv.status === 'pending' || inv.status === 'expired';
    return '<li class="card"><div class="card-top"><span class="student-name">' +
      escapeHtml(inv.fullName || inv.email) + '</span><span>' +
      invitationStatusBadge(inv.status) + '</span></div>' +
      '<dl class="meta-grid">' +
      meta(t('email'), inv.email) +
      meta(t('inviteRoleLabel'), roleLabel(inv.role)) +
      (inv.invitationKind === 'migration'
        ? meta(t('migrationKind'), inv.email) : '') +
      meta(t('invitedBy'), inv.invitedByTeacherName || '—') +
      meta(t('expiresOn'), fmtDateTime(inv.expiresAt)) +
      meta(t('lastSent'), inv.lastSentAt ? fmtDateTime(inv.lastSentAt) : '—') +
      '</dl>' +
      '<p class="muted">' + escapeHtml(t('sentCount', { count: fmtNum(inv.sendCount || 0) })) + '</p>' +
      (canManage
        ? '<div class="card-actions">' +
          '<button type="button" class="btn btn-small" data-resend-invitation="' +
          escapeHtml(inv.invitationId) + '">' + escapeHtml(t('resendInvitation')) + '</button>' +
          '<button type="button" class="btn btn-small btn-danger" data-revoke-invitation="' +
          escapeHtml(inv.invitationId) + '">' + escapeHtml(t('revokeInvitation')) + '</button></div>'
        : '') +
      '</li>';
  }

  function migrationSectionHtml(migration) {
    var unbound = (migration && migration.unboundTeachers) || [];
    var duplicates = (migration && migration.duplicateEmails) || [];
    var html = '<div class="card"><h3 class="section-title">' +
      escapeHtml(t('migrationTitle')) + '</h3><p class="muted">' +
      escapeHtml(t('migrationHint')) + '</p>';
    duplicates.forEach(function (d) {
      html += '<p class="error-text">' + escapeHtml(t('migrationDuplicates')) +
        ' <span dir="ltr">' + escapeHtml(d.email) + '</span> (' +
        escapeHtml(fmtNum(d.count)) + ')</p>';
    });
    if (!unbound.length) {
      html += '<p class="empty-state">' + escapeHtml(t('migrationEmpty')) + '</p>';
    } else {
      html += '<ul class="invitation-list">' + unbound.map(function (teacher) {
        return '<li class="card"><div class="card-top"><span class="student-name">' +
          escapeHtml(teacher.fullName || teacher.email) + '</span></div>' +
          '<dl class="meta-grid">' + meta(t('email'), teacher.email) +
          meta(t('inviteRoleLabel'), roleLabel(teacher.role)) + '</dl>' +
          '<div class="card-actions"><button type="button" class="btn btn-small btn-primary" data-migrate-teacher="' +
          escapeHtml(teacher.teacherId) + '">' +
          escapeHtml(t('sendMigrationInvitation')) + '</button></div></li>';
      }).join('') + '</ul>';
    }
    return html + '</div>';
  }

  async function sendMigrationInvitation(teacherId) {
    try {
      var data = await api('createMigrationInvitation', { teacherId: teacherId });
      toast(data.emailSent === false
        ? t('invitationEmailFailed') : t('migrationInvitationSent'));
      loadInvitations();
    } catch (err) {
      showGlobalError(err.message, loadInvitations);
    }
  }

  async function onInviteSubmit(e) {
    e.preventDefault();
    var form = e.target;
    var errorEl = $('invite-form-error');
    errorEl.hidden = true;
    var email = form.elements.email.value.trim().toLowerCase();
    var fullName = form.elements.fullName.value.trim();
    if (!fullName) { errorEl.textContent = t('teacherNameRequired'); errorEl.hidden = false; return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      errorEl.textContent = t('invalidEmail'); errorEl.hidden = false; return;
    }
    var submitBtn = form.querySelector('[type="submit"]');
    submitBtn.disabled = true;
    try {
      var data = await api('createInvitation', {
        email: email, fullName: fullName, role: form.elements.role.value
      });
      toast(data.emailSent === false ? t('invitationEmailFailed') : t('invitationSent'));
      loadInvitations();
    } catch (err) {
      errorEl.textContent = err.message;
      errorEl.hidden = false;
    } finally {
      submitBtn.disabled = false;
    }
  }

  function confirmRevokeInvitation(inv) {
    openModal(t('confirmRevokeTitle'), t('revokeInvitation'),
      '<p>' + escapeHtml(t('confirmRevokeBody', { email: inv.email })) + '</p>',
      async function () {
        await api('revokeInvitation', {
          invitationId: inv.invitationId, expectedVersion: inv.version
        });
        toast(t('invitationRevokedDone'));
        closeModal();
        loadInvitations();
      });
  }

  async function resendInvitation(inv) {
    try {
      var data = await api('resendInvitation', {
        invitationId: inv.invitationId, expectedVersion: inv.version
      });
      toast(data.emailSent === false ? t('invitationEmailFailed') : t('invitationResent'));
      loadInvitations();
    } catch (err) {
      showGlobalError(err.message, loadInvitations);
    }
  }

  // ---------- Reports ----------
  var REPORT_COLUMNS = {
    student: [
      ['studentName', 'colStudentName'], ['status', 'colStatus'],
      ['age', 'colAge'], ['schoolGrade', 'colSchoolGrade'],
      ['registrationDate', 'colRegistrationDate'],
      ['memorizedSurahCount', 'colMemorizedSurahs'],
      ['memorizedAyahs', 'colMemorizedAyahs'],
      ['memorizedAjzaApprox', 'colMemorizedAjza'],
      ['memorizedPercent', 'colMemorizedPercent'],
      ['lastMemorization', 'colLastMemorization'],
      ['completedKhatmas', 'colCompletedKhatmas'],
      ['lastRecitation', 'colLastRecitation'], ['lastRecitationJuz', 'colJuz'],
      ['lastRecitationReadAyahs', 'colLastRecitationReadAyahs'],
      ['lastRecitationProgress', 'colProgress'],
      ['memorizationSessions', 'colMemorizationSessions'],
      ['recitationSessions', 'colRecitationSessions'],
      ['totalSessions', 'colTotalSessions'],
      ['followingTeachers', 'colFollowingTeachers'],
      ['lastActivityAt', 'colLastActivity']
    ],
    progress: [
      ['studentName', 'colStudentName'], ['status', 'colStatus'],
      ['memorizedSurahCount', 'colMemorizedSurahs'],
      ['memorizedAyahs', 'colMemorizedAyahs'],
      ['memorizedAjzaApprox', 'colMemorizedAjza'],
      ['memorizedPercent', 'colMemorizedPercent'],
      ['lastMemorization', 'colLastMemorization'],
      ['completedKhatmas', 'colCompletedKhatmas'],
      ['lastRecitation', 'colLastRecitation'], ['lastRecitationJuz', 'colJuz'],
      ['lastRecitationReadAyahs', 'colLastRecitationReadAyahs'],
      ['lastRecitationProgress', 'colProgress'],
      ['totalSessions', 'colTotalSessions'],
      ['followingTeachers', 'colFollowingTeachers']
    ],
    teacherSessions: [
      ['sessionDate', 'colSessionDate'], ['sessionType', 'colSessionType'],
      ['teacherName', 'colTeacherName'], ['studentName', 'colStudentName'],
      ['position', 'colPosition'], ['juz', 'colJuz'],
      ['progressPercent', 'colProgress'], ['amountText', 'colTotalAmount'],
      ['notes', 'colNotes']
    ],
    needsFollowUp: [
      ['studentName', 'colStudentName'], ['status', 'colStatus'],
      ['schoolGrade', 'colSchoolGrade'],
      ['lastActivityAt', 'colLastActivity'],
      ['daysSinceUpdate', 'colDaysSinceUpdate'],
      ['followingTeachers', 'colFollowingTeachers']
    ],
    completedKhatmas: [
      ['studentName', 'colStudentName'], ['khatmaNumber', 'colKhatmaNumber'],
      ['startDate', 'colStartDate'], ['completedDate', 'colCompletedDate'],
      ['lastTeacherName', 'colLastTeacher']
    ]
  };

  function reportRowForDisplay(type, row) {
    var out = Object.assign({}, row);
    if (row.lastMemorizationSurah) {
      out.lastMemorization = positionLabel(row.lastMemorizationSurah, row.lastMemorizationAyah);
    }
    if (row.lastRecitationSurah) {
      out.lastRecitation = positionLabel(row.lastRecitationSurah, row.lastRecitationAyah);
    }
    if (row.surahNumber) {
      out.position = row.fromAyah && row.toAyah
        ? memorizationRangeLabel(row)
        : positionLabel(row.surahNumber, row.ayah);
    }
    if (row.sessionType) {
      out.sessionType = t(row.sessionType === 'memorization'
        ? 'sessionTypeMemorization' : 'sessionTypeRecitation');
    }
    if (row.status) {
      out.status = t(row.status === 'archived' ? 'statusArchived'
        : row.status === 'active' ? 'statusActive' : 'statusInactive');
    }
    return out;
  }

  function renderReportsView() {
    var container = $('reports-content');
    var teacherOptions = '<option value="">' + escapeHtml(t('allTeachers')) + '</option>' +
      state.teachers.map(function (teacher) {
        return '<option value="' + escapeHtml(teacher.teacherId) + '">' +
          escapeHtml(teacher.fullName) + '</option>';
      }).join('');
    container.innerHTML =
      '<form id="report-filters" class="filters card">' +
      '<label>' + escapeHtml(t('reportType')) + '<select id="report-type">' +
      '<option value="student">' + escapeHtml(t('reportStudent')) + '</option>' +
      '<option value="progress">' + escapeHtml(t('reportProgress')) + '</option>' +
      '<option value="teacherSessions">' + escapeHtml(t('reportTeacherSessions')) + '</option>' +
      '<option value="needsFollowUp">' + escapeHtml(t('reportNeedsFollowUp')) + '</option>' +
      '<option value="completedKhatmas">' + escapeHtml(t('reportCompletedKhatmas')) + '</option>' +
      '</select></label>' +
      '<label>' + escapeHtml(t('reportSearch')) +
      '<input type="search" id="report-search" autocomplete="off"></label>' +
      '<label>' + escapeHtml(t('filterTeacher')) +
      '<select id="report-teacher">' + teacherOptions + '</select></label>' +
      '<label>' + escapeHtml(t('filterStatus')) + '<select id="report-status">' +
      '<option value="">' + escapeHtml(t('all')) + '</option>' +
      '<option value="active">' + escapeHtml(t('statusActive')) + '</option>' +
      '<option value="inactive">' + escapeHtml(t('statusInactive')) + '</option>' +
      '<option value="archived">' + escapeHtml(t('statusArchived')) + '</option>' +
      '</select></label>' +
      '<label>' + escapeHtml(t('dateFrom')) +
      '<input type="date" id="report-date-from"></label>' +
      '<label>' + escapeHtml(t('dateTo')) +
      '<input type="date" id="report-date-to"></label>' +
      '<div class="card-actions"><button type="submit" class="btn btn-primary">' +
      escapeHtml(t('runReport')) + '</button>' +
      '<button type="button" class="btn" id="report-export" disabled>' +
      escapeHtml(t('exportCsv')) + '</button>' +
      '<button type="button" class="btn" id="report-print" disabled>' +
      escapeHtml(t('printReport')) + '</button></div></form>' +
      '<div id="report-result"></div>';
    $('report-filters').addEventListener('submit', function (e) {
      e.preventDefault(); loadReport();
    });
    $('report-export').addEventListener('click', exportReportCsv);
    $('report-print').addEventListener('click', function () { window.print(); });
    if (state.currentReport) renderReportResult(state.currentReport);
  }

  async function loadReport() {
    var result = $('report-result');
    result.innerHTML = '<p class="empty-state">' + escapeHtml(t('loadingReport')) + '</p>';
    try {
      var data = await api('getReport', {
        type: $('report-type').value,
        search: $('report-search').value.trim(),
        teacherId: $('report-teacher').value,
        status: $('report-status').value,
        dateFrom: $('report-date-from').value || '',
        dateTo: $('report-date-to').value || ''
      });
      state.currentReport = data;
      renderReportResult(data);
    } catch (err) {
      result.innerHTML = '';
      showGlobalError(err.message, loadReport);
    }
  }

  function renderReportResult(data) {
    var columns = REPORT_COLUMNS[data.type] || [];
    var exportBtn = $('report-export');
    var printBtn = $('report-print');
    if (exportBtn) exportBtn.disabled = !data.rows.length;
    if (printBtn) printBtn.disabled = !data.rows.length;
    if (!data.rows.length) {
      $('report-result').innerHTML = '<div class="card empty-state">' +
        escapeHtml(t('reportEmpty')) + '</div>';
      return;
    }
    var head = columns.map(function (c) {
      return '<th>' + escapeHtml(t(c[1])) + '</th>';
    }).join('');
    var body = data.rows.map(function (row) {
      var display = reportRowForDisplay(data.type, row);
      return '<tr>' + columns.map(function (c) {
        var v = display[c[0]];
        return '<td>' + escapeHtml(v === undefined || v === null ? '' : v) + '</td>';
      }).join('') + '</tr>';
    }).join('');
    $('report-result').innerHTML =
      '<div class="card report-print-area"><p class="muted">' +
      escapeHtml(t('reportGeneratedAt', { date: fmtDateTime(data.generatedAt) })) +
      ' • ' + escapeHtml(t('resultsCount', { count: fmtNum(data.rowCount) })) + '</p>' +
      '<div class="table-wrap"><table class="report-table"><thead><tr>' + head +
      '</tr></thead><tbody>' + body + '</tbody></table></div></div>';
  }

  function exportReportCsv() {
    var data = state.currentReport;
    if (!data || !data.rows.length) return;
    var columns = (REPORT_COLUMNS[data.type] || []).map(function (c) {
      return { key: c[0], label: t(c[1]) };
    });
    var rows = data.rows.map(function (row) {
      return reportRowForDisplay(data.type, row);
    });
    // UTF-8 BOM inside buildCsv so Excel shows Arabic correctly.
    var blob = new Blob([Progress.buildCsv(columns, rows)],
      { type: 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = 'rafiq-report-' + data.type + '-' + todayIso() + '.csv';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  // ---------- Admin settings ----------
  function renderSettings(settings) {
    var container = $('settings-content');
    {
      var s = settings;
      container.innerHTML =
        '<form id="settings-form" class="card form-grid">' +
        '<label>' + escapeHtml(t('followUpDaysLabel')) +
        '<input name="followUpDays" type="number" min="1" max="365" required value="' +
        escapeHtml(s.followUpDays) + '">' +
        '<span class="field-hint">' + escapeHtml(t('followUpDaysHint')) + '</span></label>' +
        '<label>' + escapeHtml(t('invitationExpiryDaysLabel')) +
        '<input name="invitationExpiryDays" type="number" min="1" max="30" required value="' +
        escapeHtml(s.invitationExpiryDays) + '">' +
        '<span class="field-hint">' + escapeHtml(t('invitationExpiryDaysHint')) +
        '</span></label>' +
        '<p id="settings-error" class="error-text" role="alert" hidden></p>' +
        '<div><button type="submit" class="btn btn-primary">' +
        escapeHtml(t('saveChanges')) + '</button></div></form>';
      $('settings-form').addEventListener('submit', async function (e) {
        e.preventDefault();
        var form = e.target;
        var errorEl = $('settings-error');
        errorEl.hidden = true;
        try {
          await api('updateSettings', {
            followUpDays: Number(form.elements.followUpDays.value),
            invitationExpiryDays: Number(form.elements.invitationExpiryDays.value)
          });
          toast(t('settingsSaved'));
        } catch (err) {
          errorEl.textContent = err.message;
          errorEl.hidden = false;
        }
      });
    }
  }
  async function loadSettings() {
    var container = $('settings-content');
    if (state.me.role !== 'admin') {
      container.innerHTML = '<p class="muted">' +
        escapeHtml(t('settingsAdminOnlyNote')) + '</p>';
      return;
    }
    loadCachedBundle();
    if (state.bundle && !state.bundleDirty && state.bundle.settings) {
      renderSettings(state.bundle.settings); // instant (admin bundle)
      maybeSyncBundle();
      return;
    }
    if (!state.bundle) {
      container.innerHTML = '<p class="empty-state">' +
        escapeHtml(t('loadingSettings')) + '</p>';
    }
    try {
      await ensureBundle();
      if (state.bundle.settings) renderSettings(state.bundle.settings);
      else {
        var data = await api('getSettings', {});
        renderSettings(data.settings);
      }
    } catch (err) {
      if (!state.bundle) container.innerHTML = '';
      showGlobalError(err.message, loadSettings);
    }
  }

  // ---------- Activity ----------
  function renderActivity(activity) {
    $('activity-content').innerHTML =
      '<div class="card">' + activityListHtml(activity) + '</div>';
  }
  async function loadActivity() {
    loadCachedBundle();
    if (state.bundle && !state.bundleDirty) {
      renderActivity(state.bundle.activity); // instant
      maybeSyncBundle();
      return;
    }
    if (!state.bundle) {
      $('activity-content').innerHTML = '<p class="empty-state">' +
        escapeHtml(t('loadingActivity')) + '</p>';
    }
    try {
      await ensureBundle();
      renderActivity(state.bundle.activity);
    } catch (err) {
      if (!state.bundle) $('activity-content').innerHTML = '';
      showGlobalError(err.message, loadActivity);
    }
  }

  // ---------- Modal forms ----------
  // On any error the modal stays open with the entered data intact.
  var modalSubmitHandler = null;
  function openModal(title, submitLabel, bodyHtml, onSubmit) {
    $('modal-title').textContent = title;
    $('modal-submit').textContent = submitLabel;
    $('modal-body').innerHTML = bodyHtml;
    $('modal-error').hidden = true;
    modalSubmitHandler = onSubmit;
    var dialog = $('modal');
    if (!dialog.open) dialog.showModal();
    var first = $('modal-body').querySelector('input, select, textarea');
    if (first) first.focus();
  }
  function closeModal() {
    var dialog = $('modal');
    if (dialog.open) dialog.close();
    modalSubmitHandler = null;
  }

  function surahOptions(selected) {
    return Q.SURAHS.map(function (s) {
      return '<option value="' + s.number + '"' +
        (s.number === selected ? ' selected' : '') + '>' +
        escapeHtml(t('surahOption', {
          number: fmtNum(s.number),
          name: Q.surahName(s.number, state.lang),
          count: fmtNum(s.ayahCount)
        })) + '</option>';
    }).join('');
  }
  /** Surah + from-ayah + to-ayah fields, prefilled from a suggestion. */
  function rangeFieldsHtml(surah, fromAyah, toAyah) {
    return '<label>' + escapeHtml(t('surahField')) +
      '<select name="surahNumber" required>' + surahOptions(surah || 1) +
      '</select></label>' +
      '<div class="form-grid two">' +
      '<label>' + escapeHtml(t('fromAyahField')) + ' *' +
      '<input name="fromAyah" type="number" min="1" required value="' +
      (fromAyah || 1) + '"></label>' +
      '<label>' + escapeHtml(t('toAyahField')) + ' *' +
      '<input name="toAyah" type="number" min="1" required value="' +
      (toAyah || fromAyah || 1) + '">' +
      '<span class="field-hint" data-ayah-hint="range"></span></label></div>';
  }
  function bindRangeHint(form) {
    var select = form.elements.surahNumber;
    var hint = form.querySelector('[data-ayah-hint="range"]');
    function updateMax() {
      var surah = Q.getSurah(Number(select.value));
      if (!surah) return;
      form.elements.fromAyah.max = surah.ayahCount;
      form.elements.toAyah.max = surah.ayahCount;
      if (hint) {
        hint.textContent = t('ayahHint', {
          name: Q.surahName(surah.number, state.lang),
          count: fmtNum(surah.ayahCount)
        });
      }
    }
    select.addEventListener('change', updateMax);
    updateMax();
  }
  function readRange(form) {
    var surah = Number(form.elements.surahNumber.value);
    var fromAyah = Number(Q.normalizeDigits(form.elements.fromAyah.value));
    var toAyah = Number(Q.normalizeDigits(form.elements.toAyah.value));
    var s = Q.getSurah(surah);
    if (!s || !Q.isValidPosition(surah, fromAyah) ||
        !Q.isValidPosition(surah, toAyah)) {
      throw new Error(t('invalidAyah', {
        name: s ? Q.surahName(s.number, state.lang) : surah,
        count: s ? fmtNum(s.ayahCount) : '?'
      }));
    }
    if (fromAyah > toAyah) throw new Error(t('invalidAyahRange'));
    return { surahNumber: surah, fromAyah: fromAyah, toAyah: toAyah };
  }

  /** Optional one-tap rating chips; value kept in a hidden input. */
  function ratingFieldHtml(selected) {
    var options = [['excellent', 'ratingExcellent'],
      ['good', 'ratingGood'], ['needs_review', 'ratingNeedsReview']];
    return '<div><span class="field-label">' +
      escapeHtml(t('ratingLabel')) + '</span>' +
      '<input type="hidden" name="rating" value="' +
      escapeHtml(selected || '') + '">' +
      '<div class="rating-row">' + options.map(function (o) {
        return '<button type="button" class="chip" data-rating="' + o[0] +
          '" aria-pressed="' + (selected === o[0] ? 'true' : 'false') + '">' +
          (o[0] === 'excellent' ? '⭐ ' : '') + escapeHtml(t(o[1])) +
          '</button>';
      }).join('') + '</div></div>';
  }
  function bindRating(form) {
    var input = form.elements.rating;
    if (!input) return;
    form.querySelectorAll('[data-rating]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var value = input.value === btn.dataset.rating
          ? '' : btn.dataset.rating; // tap again to clear
        input.value = value;
        form.querySelectorAll('[data-rating]').forEach(function (b) {
          b.setAttribute('aria-pressed',
            b.dataset.rating === value ? 'true' : 'false');
        });
      });
    });
  }

  function openStudentForm(student) {
    var isEdit = !!student;
    student = student || {};
    openModal(isEdit ? t('editStudentTitle') : t('addStudentTitle'),
      isEdit ? t('saveChanges') : t('addStudentSubmit'),
      '<div class="form-grid two">' +
      '<label>' + escapeHtml(t('fieldFullName')) + ' *<input name="fullName" required maxlength="120" value="' +
      escapeHtml(student.fullName || '') + '"></label>' +
      '<label>' + escapeHtml(t('age')) + '<input name="age" type="number" min="3" max="100" value="' +
      escapeHtml(student.age == null ? '' : student.age) + '"></label>' +
      '<label>' + escapeHtml(t('schoolGrade')) + '<input name="schoolGrade" maxlength="60" value="' +
      escapeHtml(student.schoolGrade || '') + '"></label>' +
      '<label>' + escapeHtml(t('registrationDate')) +
      '<input name="registrationDate" type="date" value="' +
      escapeHtml(student.registrationDate || todayIso()) + '"></label>' +
      '<label>' + escapeHtml(t('filterStatus')) + '<select name="status">' +
      '<option value="active"' + (student.status === 'active' || !student.status ? ' selected' : '') + '>' +
      escapeHtml(t('statusActive')) + '</option>' +
      '<option value="inactive"' + (student.status === 'inactive' ? ' selected' : '') + '>' +
      escapeHtml(t('statusInactive')) + '</option>' +
      '<option value="archived"' + (student.status === 'archived' ? ' selected' : '') + '>' +
      escapeHtml(t('statusArchived')) + '</option></select></label>' +
      '</div>' +
      '<label>' + escapeHtml(t('generalNotes')) +
      '<textarea name="generalNotes" maxlength="2000">' +
      escapeHtml(student.generalNotes || '') + '</textarea></label>',
      async function (form) {
        var payload = {
          fullName: form.elements.fullName.value.trim(),
          age: form.elements.age.value === '' ? null : Number(form.elements.age.value),
          schoolGrade: form.elements.schoolGrade.value.trim(),
          registrationDate: form.elements.registrationDate.value || null,
          status: form.elements.status.value,
          generalNotes: form.elements.generalNotes.value.trim()
        };
        if (!payload.fullName) throw new Error(t('studentNameRequired'));
        if (isEdit) {
          payload.studentId = student.studentId;
          payload.expectedVersion = student.version; // optimistic concurrency
          await api('updateStudent', payload);
          toast(t('studentSaved'));
          closeModal();
          openStudentProfile(student.studentId);
        } else {
          var created = await api('createStudent', payload);
          toast(t('studentAdded'));
          closeModal();
          openStudentProfile(created.student.studentId);
        }
      });
  }

  function openMemorizationForm(student, sessionsOverride) {
    var sessions = sessionsOverride || (state.currentProfile &&
      state.currentProfile.memorizationSessions) || [];
    var latest = sessions[0];
    // Prefill the next Madani-mushaf page after the last recorded range
    // (direction inferred; the teacher can edit). No range yet: page 1.
    var suggestion = suggestionFor(sessions,
      latest && (latest.surahNumber || latest.lastSurahNumber),
      latest && (latest.toAyah || latest.lastAyah));
    var start = suggestion || { surahNumber: 1, fromAyah: 1, toAyah: 7 };
    openModal(t('memorizationFormTitle', { name: student.fullName }), t('saveUpdate'),
      '<div class="form-grid">' +
      rangeFieldsHtml(start.surahNumber, start.fromAyah, start.toAyah) +
      suggestionHintHtml(suggestion) +
      '<p class="muted">' + escapeHtml(t('memorizationRangeHint')) + '</p>' +
      ratingFieldHtml('') +
      '<label>' + escapeHtml(t('teacherNotes')) +
      '<textarea name="notes" maxlength="2000"></textarea></label>' +
      '<p class="muted">' + escapeHtml(t('appendOnlyNote')) + '</p></div>',
      async function (form) {
        var range = readRange(form);
        // No date is sent: the server stamps today's date (Asia/Amman)
        // and returns the updated total, shown in the success toast.
        var data = await api('addMemorizationSession', {
          studentId: student.studentId,
          surahNumber: range.surahNumber,
          fromAyah: range.fromAyah,
          toAyah: range.toAyah,
          rating: form.elements.rating.value || null,
          notes: form.elements.notes.value.trim()
        });
        toast(data.totals
          ? t('memorizationSavedTotal',
              { count: fmtNum(data.totals.memorizedAyahs) })
          : t('memorizationSaved'));
        closeModal();
        openStudentProfile(student.studentId);
      });
    bindRangeHint($('modal-form'));
    bindRating($('modal-form'));
  }

  function openEditMemorizationForm(student, session) {
    openModal(t('editMemorizationTitle', { name: student.fullName }),
      t('saveChanges'),
      '<div class="form-grid">' +
      rangeFieldsHtml(session.surahNumber || session.lastSurahNumber || 1,
        session.fromAyah || 1, session.toAyah || session.lastAyah || 1) +
      ratingFieldHtml(session.rating || '') +
      '<label>' + escapeHtml(t('teacherNotes')) +
      '<textarea name="notes" maxlength="2000">' +
      escapeHtml(session.notes || '') + '</textarea></label></div>',
      async function (form) {
        var range = readRange(form);
        var data = await api('updateMemorizationSession', {
          sessionId: session.sessionId,
          surahNumber: range.surahNumber,
          fromAyah: range.fromAyah,
          toAyah: range.toAyah,
          rating: form.elements.rating.value || null,
          notes: form.elements.notes.value.trim()
        });
        toast(t('sessionEditedToast',
          { count: fmtNum(data.totals.memorizedAyahs) }));
        closeModal();
        openStudentProfile(student.studentId);
      });
    bindRangeHint($('modal-form'));
    bindRating($('modal-form'));
  }

  function openEditRecitationForm(student, session) {
    openModal(t('editRecitationTitle', { name: student.fullName }),
      t('saveChanges'),
      '<div class="form-grid">' +
      rangeFieldsHtml(session.surahNumber || 1,
        session.fromAyah || 1, session.toAyah || session.ayah || 1) +
      ratingFieldHtml(session.rating || '') +
      '<label>' + escapeHtml(t('teacherNotes')) +
      '<textarea name="notes" maxlength="2000">' +
      escapeHtml(session.notes || '') + '</textarea></label></div>',
      async function (form) {
        var range = readRange(form);
        var data = await api('updateRecitationSession', {
          sessionId: session.sessionId,
          surahNumber: range.surahNumber,
          fromAyah: range.fromAyah,
          toAyah: range.toAyah,
          rating: form.elements.rating.value || null,
          notes: form.elements.notes.value.trim()
        });
        toast(t('sessionEditedToast',
          { count: fmtNum(data.totals.readAyahs) }));
        closeModal();
        openStudentProfile(student.studentId);
      });
    bindRangeHint($('modal-form'));
    bindRating($('modal-form'));
  }

  function confirmDeleteSession(student, session, kind) {
    var label = kind === 'memorization'
      ? memorizationRangeLabel(session) : recitationRangeLabel(session);
    openModal(t('deleteSessionTitle'), t('deleteSessionConfirm'),
      '<p>' + escapeHtml(t('deleteSessionBody', { range: label })) + '</p>',
      async function () {
        var data = await api(kind === 'memorization'
          ? 'deleteMemorizationSession' : 'deleteRecitationSession',
          { sessionId: session.sessionId });
        var count = kind === 'memorization'
          ? data.totals.memorizedAyahs : data.totals.readAyahs;
        toast(t('sessionDeletedToast', { count: fmtNum(count) }));
        closeModal();
        openStudentProfile(student.studentId);
      });
  }

  function openKhatmaForm(student, khatma, sessionsOverride) {
    var isUpdate = !!khatma;
    var sessions = sessionsOverride || ((state.currentProfile &&
      state.currentProfile.recitationSessions) || []).filter(function (r) {
        return isUpdate && r.khatmaId === khatma.khatmaId;
      });
    // Prefill the next Madani-mushaf page after what was last read in
    // this khatma (forward or backwards, inferred from the sessions;
    // the teacher can edit). A new khatma starts from page 1 by
    // default, but any surah/order may be entered instead.
    var suggestion = isUpdate
      ? suggestionFor(sessions, khatma.currentSurahNumber, khatma.currentAyah)
      : null;
    var start = suggestion || { surahNumber: 1, fromAyah: 1, toAyah: 7 };
    openModal(
      isUpdate
        ? t('khatmaFormTitleUpdate', { number: fmtNum(khatma.khatmaNumber) })
        : t('khatmaFormTitleNew', { name: student.fullName }),
      isUpdate ? t('saveProgress') : t('startKhatma'),
      '<div class="form-grid">' +
      rangeFieldsHtml(start.surahNumber, start.fromAyah, start.toAyah) +
      suggestionHintHtml(suggestion) +
      '<p class="muted">' + escapeHtml(t('recitationRangeHint')) + '</p>' +
      ratingFieldHtml('') +
      '<label>' + escapeHtml(t('teacherNotes')) +
      '<textarea name="notes" maxlength="2000"></textarea></label>' +
      (isUpdate ? '' : '<label class="checkbox-label">' +
        '<input type="checkbox" name="recordFirstSession" checked> ' +
        '<span>' + escapeHtml(t('recordFirstSession')) + '</span></label>') +
      '<p class="muted">' + escapeHtml(t('appendOnlyNote')) + '</p></div>',
      async function (form) {
        var range = readRange(form);
        var notes = form.elements.notes.value.trim();
        if (isUpdate) {
          // No date is sent: the server stamps today (Asia/Amman) and
          // updates the khatma total from the range union.
          var updated = await api('updateKhatma', {
            khatmaId: khatma.khatmaId,
            expectedVersion: khatma.version,
            surahNumber: range.surahNumber,
            fromAyah: range.fromAyah,
            toAyah: range.toAyah,
            rating: form.elements.rating.value || null,
            notes: notes
          });
          toast(updated.totals
            ? t('khatmaSavedTotal',
                { count: fmtNum(updated.totals.readAyahs) })
            : t('khatmaSaved'));
        } else {
          var created = await api('createKhatma', {
            studentId: student.studentId,
            surahNumber: range.surahNumber,
            fromAyah: range.fromAyah,
            toAyah: range.toAyah,
            rating: form.elements.rating.value || null,
            notes: notes,
            recordFirstSession: form.elements.recordFirstSession.checked
          });
          toast(created.totals && created.session
            ? t('khatmaSavedTotal',
                { count: fmtNum(created.totals.readAyahs) })
            : t('khatmaStarted'));
        }
        closeModal();
        openStudentProfile(student.studentId);
      });
    bindRangeHint($('modal-form'));
    bindRating($('modal-form'));
  }

  function confirmCompleteKhatma(student, khatma) {
    openModal(t('completeKhatmaTitle', { number: fmtNum(khatma.khatmaNumber) }),
      t('completeKhatmaConfirm'),
      '<p>' + escapeHtml(t('completeKhatmaBody')) + '</p>',
      async function () {
        await api('completeKhatma', {
          khatmaId: khatma.khatmaId, expectedVersion: khatma.version
        });
        toast(t('khatmaCompletedToast'));
        closeModal();
        openStudentProfile(student.studentId);
      });
  }

  // Edit-only: new teachers join exclusively through invitations, and the
  // email is immutable (invite a new address instead of re-pointing one).
  function openTeacherForm(teacher) {
    openModal(t('teacherFormTitle'), t('saveChanges'),
      '<div class="form-grid">' +
      '<label>' + escapeHtml(t('inviteNameLabel')) + ' *<input name="fullName" required maxlength="120" value="' +
      escapeHtml(teacher.fullName || '') + '"></label>' +
      '<label>' + escapeHtml(t('inviteEmailLabel')) +
      '<input name="email" type="email" dir="ltr" readonly value="' +
      escapeHtml(teacher.email || '') + '">' +
      '<span class="field-hint">' + escapeHtml(t('teacherEmailImmutableHint')) + '</span></label>' +
      '<div class="form-grid two">' +
      '<label>' + escapeHtml(t('inviteRoleLabel')) + '<select name="role">' +
      '<option value="teacher"' + (teacher.role !== 'admin' ? ' selected' : '') + '>' +
      escapeHtml(t('roleTeacher')) + '</option>' +
      '<option value="admin"' + (teacher.role === 'admin' ? ' selected' : '') + '>' +
      escapeHtml(t('roleAdmin')) + '</option></select></label>' +
      '<label>' + escapeHtml(t('accountStatus')) + '<select name="status">' +
      '<option value="active"' + (teacher.status !== 'inactive' ? ' selected' : '') + '>' +
      escapeHtml(t('statusActive')) + '</option>' +
      '<option value="inactive"' + (teacher.status === 'inactive' ? ' selected' : '') + '>' +
      escapeHtml(t('statusDisabled')) + '</option></select></label>' +
      '</div></div>',
      async function (form) {
        var payload = {
          teacherId: teacher.teacherId,
          expectedVersion: teacher.version,
          fullName: form.elements.fullName.value.trim(),
          email: teacher.email,
          role: form.elements.role.value,
          status: form.elements.status.value
        };
        if (!payload.fullName) throw new Error(t('teacherNameRequired'));
        await api('updateTeacher', payload);
        toast(t('teacherSaved'));
        closeModal();
        loadTeachers(); // bundle marked dirty by the mutation: refetched once
      });
  }

  // ---------- Wiring ----------
  function init() {
    captureInviteToken();
    state.theme = storedTheme();
    applyLanguage(state.lang, { rerender: false });
    applyTheme(state.theme);

    window.addEventListener('online', function () { $('offline-banner').hidden = true; });
    window.addEventListener('offline', function () { $('offline-banner').hidden = false; });
    $('offline-banner').hidden = navigator.onLine;

    document.querySelectorAll('.lang-switcher').forEach(function (sel) {
      sel.addEventListener('change', function () { onLanguageSwitcherChange(sel.value); });
    });

    if ('serviceWorker' in navigator) {
      // Relative path: scope follows the GitHub Pages project subpath.
      navigator.serviceWorker.register('sw.js').catch(function () { /* shell only */ });
    }

    // Install button always visible in the drawer: Android/Chrome uses
    // the deferred prompt; iOS (no prompt API) gets Share instructions.
    var deferredInstall = null;
    var isIos = /iphone|ipad|ipod/i.test(window.navigator.userAgent);
    var isStandalone = window.matchMedia &&
      window.matchMedia('(display-mode: standalone)').matches;
    if (isStandalone) $('install-btn').hidden = true;
    window.addEventListener('beforeinstallprompt', function (event) {
      event.preventDefault();
      deferredInstall = event;
      $('install-btn').hidden = false;
    });
    window.addEventListener('appinstalled', function () {
      deferredInstall = null;
      $('install-btn').hidden = true;
      $('install-hint').hidden = true;
    });
    $('install-btn').addEventListener('click', async function () {
      if (deferredInstall) {
        deferredInstall.prompt();
        await deferredInstall.userChoice;
        deferredInstall = null;
        return;
      }
      var hint = $('install-hint');
      hint.textContent = t(isIos ? 'installIosHint' : 'installHint');
      hint.hidden = false;
    });

    // Drawer + dark mode wiring.
    $('menu-btn').addEventListener('click', function () {
      setDrawer(!$('drawer').classList.contains('is-open'));
    });
    $('drawer-close').addEventListener('click', function () { setDrawer(false); });
    $('drawer-scrim').addEventListener('click', function () { setDrawer(false); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') setDrawer(false);
    });
    $('dark-mode-btn').addEventListener('click', function () {
      applyTheme(state.theme === 'dark' ? 'light' : 'dark');
    });

    // Filter chips: all / needs follow-up / archive.
    document.querySelectorAll('[data-filter-chip]').forEach(function (chip) {
      chip.addEventListener('click', function () {
        state.studentFilterChip = chip.dataset.filterChip;
        document.querySelectorAll('[data-filter-chip]').forEach(function (c) {
          c.classList.toggle('is-active', c === chip);
        });
        loadStudents();
      });
    });

    var missing = configMissing();
    if (missing.length) {
      $('setup-missing').innerHTML = missing.map(function (m) {
        return '<li><code dir="ltr">' + escapeHtml(m.key) + '</code> — ' +
          escapeHtml(t(m.labelKey)) + '</li>';
      }).join('');
      $('setup-screen').hidden = false;
      return;
    }

    document.querySelectorAll('.nav-tab').forEach(function (tab) {
      tab.addEventListener('click', function () {
        showView(tab.dataset.view);
        if (tab.dataset.view === 'dashboard') loadDashboard();
        if (tab.dataset.view === 'students') loadStudents();
        if (tab.dataset.view === 'teachers') loadTeachers();
        if (tab.dataset.view === 'invitations') loadInvitations();
        if (tab.dataset.view === 'reports') renderReportsView();
        if (tab.dataset.view === 'settings') loadSettings();
        if (tab.dataset.view === 'activity') loadActivity();
      });
    });
    $('signout-btn').addEventListener('click', signOut);
    $('add-student-btn').addEventListener('click', function () { openStudentForm(null); });
    $('invite-teacher-btn').addEventListener('click', function () {
      showView('invitations');
      loadInvitations();
    });
    $('back-to-students').addEventListener('click', function () {
      showView('students'); loadStudents();
    });
    $('global-error-dismiss').addEventListener('click', hideGlobalError);
    $('global-error-retry').addEventListener('click', function () {
      var retry = state.lastReadRetry;
      hideGlobalError();
      if (retry) retry();
    });

    var debounce = null;
    $('filter-search').addEventListener('input', function () {
      clearTimeout(debounce);
      debounce = setTimeout(loadStudents, 350);
    });
    ['filter-teacher', 'filter-status', 'filter-sort', 'filter-stale'].forEach(function (id) {
      $(id).addEventListener('change', loadStudents);
    });
    $('student-filters').addEventListener('submit', function (e) {
      e.preventDefault(); loadStudents();
    });

    $('modal-close').addEventListener('click', closeModal);
    $('modal-cancel').addEventListener('click', closeModal);
    $('modal-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      if (!modalSubmitHandler) return;
      var submitBtn = $('modal-submit');
      submitBtn.disabled = true;
      try {
        await modalSubmitHandler($('modal-form'));
      } catch (err) {
        // Keep the modal open: entered data must never be silently lost.
        var errorEl = $('modal-error');
        errorEl.textContent = err.message;
        errorEl.hidden = false;
      } finally {
        submitBtn.disabled = false;
      }
    });

    showSignIn();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
