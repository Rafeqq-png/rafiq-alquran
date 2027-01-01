/*
 * Rafiq Al-Quran — frontend (bilingual Arabic/English, RTL/LTR).
 *
 * Security model: this code holds NO secrets. The Google ID token lives in
 * memory only (never localStorage), is sent with every API request, and the
 * Apps Script backend verifies it and authorizes the teacher server-side on
 * every call. Remembered sign-in: after Google sign-in the server issues an
 * opaque 30-day session token stored in localStorage (sheet holds only its
 * SHA-256 hash; expiry slides on refresh, rotated at most daily with a
 * short single-use grace for the old token, revoked on sign-out). Google
 * ID token itself is NEVER stored. One Tap auto-select is only a fallback.
 * An invitation token from the URL is kept in sessionStorage
 * only until accepted, stripped from the address bar immediately, and never
 * stored long-term. The role shown here is display-only; the server
 * re-checks it. One bundled appBootstrap response (teacher, dashboard,
 * students, teachers, all profiles, activity) is cached on the device
 * (js/data-cache.js, teacher-scoped) so navigation renders instantly;
 * a background version check picks up other teachers' writes, and the
 * cache is wiped on sign-out. On reopen with a stored session the
 * cached bundle paints immediately (before the session exchange) and
 * verification/update runs in the background; a definitive auth
 * rejection wipes session + cache and returns to sign-in. The server
 * still authorizes every request. The service worker itself still never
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
    pendingSessionSaves: 0, // optimistic saves in flight (sync suppressed)
    sessionVerified: false, // server confirmed identity this page load
    verseIndex: -1,      // home verse/hadith card rotation
    verseShown: false,   // verse already advanced this page load
    resumeVerifyPromise: null, // background exchange after instant reopen
    historyDepth: 0,     // logical in-app history depth (Android back)
    historyReady: false, // an app route is in the current history entry
    initialRoute: null,  // route restored from history.state on refresh
    overlayGuard: false, // duplicate root entry guarding drawer/modal back
    ignorePopstateDepth: null, // forward traversal after overlay back-close
    routeResetNeeded: false, // sign-out/auth rejection: next entry = home
    enteredTeacherId: null,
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
    updatePageTitle();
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
    var role = t(state.me.role === 'admin' ? 'roleAdmin' : 'roleTeacher');
    var label = state.me.fullName + ' ، ' + role;
    if (state.lang !== 'ar') label = state.me.fullName + ', ' + role;
    $('current-user').textContent = label;
    var drawerUser = $('drawer-user');
    if (drawerUser) drawerUser.textContent = state.me.fullName;
    var drawerRole = $('drawer-role');
    if (drawerRole) drawerRole.textContent = role;
    var drawerAvatar = $('drawer-avatar');
    if (drawerAvatar) {
      drawerAvatar.textContent =
        Array.from(String(state.me.fullName || '?').trim())[0] || '?';
    }
  }
  function pageTitleFor(view) {
    return t({
      dashboard: 'appName', students: 'studentsTitle',
      'student-profile': 'profileTitle', teachers: 'teachersTitle',
      invitations: 'invitationsTitle', reports: 'reportsTitle',
      settings: 'settingsTitle', activity: 'activityTitle'
    }[view] || 'appName');
  }
  function updatePageTitle() {
    var title = $('page-title');
    if (title) title.textContent = pageTitleFor(state.currentView);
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
      btn.setAttribute('aria-pressed', state.theme === 'dark' ? 'true' : 'false');
      var label = $('dark-mode-label');
      var hint = $('dark-mode-hint');
      if (label) label.textContent = t('darkMode');
      if (hint) hint.textContent = t(state.theme === 'dark'
        ? 'moreThemeDarkHint' : 'moreThemeHint');
      var settingsToggle = $('settings-theme-btn');
      if (settingsToggle) {
        settingsToggle.textContent = state.theme === 'dark'
          ? t('lightMode') : t('darkMode');
        settingsToggle.setAttribute('aria-pressed',
          state.theme === 'dark' ? 'true' : 'false');
      }
    }
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content',
      state.theme === 'dark' ? '#111827' : '#f6f1e7');
  }

  // ---------- Drawer navigation + Android back history ----------
  // Every in-app page is a real history entry (history.state only; no
  // student id in the URL), so Android/TWA back returns to the previous
  // page inside the app instead of exiting: teachers -> students -> back
  // lands on teachers again. Refresh restores the current page from the
  // entry. Drawer/modal are overlays: back closes them first (at the
  // root page a duplicate guard entry makes that first back close the
  // overlay instead of leaving the app).
  var APP_VIEWS = ['dashboard', 'students', 'student-profile', 'teachers',
    'invitations', 'reports', 'settings', 'activity'];
  function validHistoryRoute(raw) {
    if (!raw || raw.rafiqRoute !== 1) return null;
    if (raw.view === 'signin') {
      return { view: 'signin', studentId: null,
        depth: Math.max(0, Number(raw.depth) || 0), guard: !!raw.guard,
        scrollY: Number(raw.scrollY) || 0 };
    }
    if (APP_VIEWS.indexOf(raw.view) === -1) return null;
    if (raw.view === 'student-profile' && !raw.studentId) return null;
    return { view: raw.view,
      studentId: raw.studentId ? String(raw.studentId) : null,
      depth: Math.max(0, Number(raw.depth) || 0), guard: !!raw.guard,
      scrollY: Number(raw.scrollY) || 0 };
  }
  function historyRouteState(route) {
    return { rafiqRoute: 1, view: route.view,
      studentId: route.studentId || null, depth: route.depth || 0,
      guard: !!route.guard, scrollY: route.scrollY || 0 };
  }
  function currentHistoryRoute() {
    return { view: state.currentView,
      studentId: state.currentView === 'student-profile'
        ? state.currentStudentId : null,
      depth: state.historyDepth, guard: false,
      scrollY: window.scrollY || 0 };
  }
  function replaceHistoryRoute(route) {
    try {
      window.history.replaceState(historyRouteState(route), '',
        window.location.pathname + window.location.search +
        window.location.hash);
    } catch (e) { /* history unavailable: navigation still works */ }
    state.historyDepth = route.depth || 0;
    state.overlayGuard = !!route.guard;
    state.historyReady = route.view !== 'signin';
  }
  function pushHistoryRoute(route) {
    // Save scroll on the entry we are leaving, for back restoration.
    if (state.historyReady) {
      var leaving = currentHistoryRoute();
      leaving.guard = state.overlayGuard;
      try {
        window.history.replaceState(historyRouteState(leaving), '',
          window.location.pathname + window.location.search +
          window.location.hash);
      } catch (e) { /* ignore */ }
    }
    if (state.overlayGuard) {
      // The duplicate root guard becomes the destination entry, so back
      // from it lands on the page the overlay was opened from.
      route.depth = state.historyDepth + 1;
      route.guard = false;
      replaceHistoryRoute(route);
      return;
    }
    route.depth = state.historyReady ? state.historyDepth + 1 : 0;
    route.guard = false;
    try {
      window.history.pushState(historyRouteState(route), '',
        window.location.pathname + window.location.search +
        window.location.hash);
    } catch (e) { /* ignore */ }
    state.historyDepth = route.depth;
    state.overlayGuard = false;
    state.historyReady = route.view !== 'signin';
  }
  function ensureOverlayGuard() {
    if (!state.me || !state.historyReady || state.historyDepth > 0 ||
        state.overlayGuard) return;
    var route = currentHistoryRoute();
    route.guard = true;
    route.depth = state.historyDepth;
    try {
      window.history.pushState(historyRouteState(route), '',
        window.location.pathname + window.location.search +
        window.location.hash);
      state.overlayGuard = true;
    } catch (e) { /* ignore */ }
  }
  function resetHistoryToSignIn() {
    state.routeResetNeeded = true;
    state.initialRoute = null;
    replaceHistoryRoute({ view: 'signin', studentId: null,
      depth: state.historyDepth, guard: false, scrollY: 0 });
  }
  function loadView(view) {
    if (view === 'dashboard') return loadDashboard();
    if (view === 'students') return loadStudents();
    if (view === 'teachers') return loadTeachers();
    if (view === 'invitations') return loadInvitations();
    if (view === 'reports') return renderReportsView();
    if (view === 'settings') return loadSettings();
    if (view === 'activity') return loadActivity();
    return null;
  }
  function navigateTo(view, options) {
    options = options || {};
    if (!state.me || APP_VIEWS.indexOf(view) === -1 ||
        view === 'student-profile') return;
    setDrawer(false);
    if (view === state.currentView && state.historyReady &&
        !options.force) {
      window.scrollTo(0, 0); // tapping the active tab: top, no new entry
      if (options.force) loadView(view);
      return;
    }
    if (options.history === 'replace') {
      replaceHistoryRoute({ view: view, studentId: null,
        depth: state.historyDepth, guard: false, scrollY: 0 });
    } else if (options.history !== 'none') {
      pushHistoryRoute({ view: view, studentId: null, scrollY: 0 });
    }
    showView(view);
    window.scrollTo(0, 0);
    loadView(view);
  }
  function restoreHistoryRoute(route) {
    state.historyDepth = route.depth;
    state.overlayGuard = !!route.guard;
    state.historyReady = true;
    setDrawer(false);
    if (state.me && state.me.role !== 'admin' &&
        (route.view === 'invitations' || route.view === 'settings')) {
      route = { view: 'dashboard', studentId: null, depth: route.depth,
        guard: false, scrollY: 0 };
      replaceHistoryRoute(route);
    }
    var done;
    if (route.view === 'student-profile' && state.bundle &&
        !state.bundleDirty && !state.bundle.profiles[route.studentId]) {
      route = { view: 'students', studentId: null, depth: route.depth,
        guard: false, scrollY: 0 };
      replaceHistoryRoute(route);
    }
    if (route.view === 'student-profile') {
      done = openStudentProfile(route.studentId, { history: 'none' });
    } else {
      showView(route.view);
      done = loadView(route.view);
    }
    var restoreScroll = function () {
      window.scrollTo(0, route.scrollY || 0);
    };
    if (done && done.then) done.then(restoreScroll, restoreScroll);
    else if (window.requestAnimationFrame) {
      window.requestAnimationFrame(restoreScroll);
    } else restoreScroll();
  }
  function onPopState(event) {
    var route = validHistoryRoute(event.state);
    if (state.ignorePopstateDepth != null && route &&
        route.depth === state.ignorePopstateDepth) {
      state.ignorePopstateDepth = null; // forward after overlay close
      return;
    }
    if (!state.me) {
      // Signed out / rejected: back must never resurrect an app page.
      // Convert each app entry it crosses to sign-in and keep going, so
      // one back press from sign-in still leaves the app normally
      // instead of trapping the user in a forward/back loop.
      if (route && route.view !== 'signin') {
        replaceHistoryRoute({ view: 'signin', studentId: null,
          depth: route.depth, guard: false, scrollY: 0 });
        window.history.back();
      }
      return;
    }
    var dialog = $('modal');
    if (dialog && dialog.open) {
      closeModal();
      state.ignorePopstateDepth = state.historyDepth;
      window.history.forward();
      return;
    }
    if ($('drawer').classList.contains('is-open')) {
      setDrawer(false);
      state.ignorePopstateDepth = state.historyDepth;
      window.history.forward();
      return;
    }
    if (!route || route.view === 'signin') return;
    if (route.view === state.currentView &&
        route.depth === state.historyDepth &&
        (route.view !== 'student-profile' ||
         route.studentId === state.currentStudentId) &&
        (state.overlayGuard || route.guard)) {
      // Duplicate root guard entry: skip it so back reaches the page
      // before the overlay (or exits only from the real root).
      state.overlayGuard = false;
      window.history.back();
      return;
    }
    restoreHistoryRoute(route);
  }
  function setDrawer(open) {
    var drawer = $('drawer');
    if (open) ensureOverlayGuard();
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
    // Cached-preview loads pass persist:false so merely reopening the
    // app never refreshes the entry timestamp / 12h expiry unverified.
    if (opts.persist !== false) dataCache.set(cacheScope(), bundleKey(), data);
    expandBundle(data);
    updateTeacherOptions();
    if (opts.rerender) rerenderBundleView();
    return true;
  }

  // ---------- Optimistic session save + in-place bundle patch ----------
  // Adding memorization/recitation used to cost TWO Apps Script
  // executions: the mutation, then a full appBootstrap refetch because
  // the bundle was marked dirty. Now the form closes instantly with an
  // optimistic session patched into the bundle (totals recomputed by the
  // same range-union rule the server uses), the mutation runs in the
  // background, and its response (session + totals + activity + new data
  // version) replaces the optimistic entry — no bundle refetch at all.
  // On failure the pre-save bundle snapshot is restored and the form
  // reopens with the entered values, so nothing is silently lost.
  var PATCHABLE_ACTIONS = {
    addMemorizationSession: 1, createKhatma: 1, updateKhatma: 1
  };
  function sessionIntervals(session, kind) {
    var surah = Number(session.surahNumber);
    var from = Number(session.fromAyah), to = Number(session.toAyah);
    var info = Q.getSurah(surah);
    if (info && from >= 1 && to <= info.ayahCount && from <= to) {
      return [[surah, from, to]];
    }
    if (kind === 'memorization') {
      return (session.memorizedSurahNumbers || []).map(function (n) {
        return [n, 1, Q.getSurah(n).ayahCount];
      });
    }
    var ayah = Number(session.ayah), ranges = [];
    if (info && ayah >= 1 && ayah <= info.ayahCount) {
      for (var n = 1; n < surah; n++) ranges.push([n, 1, Q.getSurah(n).ayahCount]);
      ranges.push([surah, 1, ayah]);
    }
    return ranges;
  }
  function unionTotals(sessions, kind) {
    var bySurah = {};
    (sessions || []).forEach(function (session) {
      sessionIntervals(session, kind).forEach(function (r) {
        (bySurah[r[0]] = bySurah[r[0]] || []).push([r[1], r[2]]);
      });
    });
    var ayahs = 0, fullSurahs = [];
    Object.keys(bySurah).forEach(function (key) {
      var merged = [];
      bySurah[key].sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; })
        .forEach(function (iv) {
          var last = merged[merged.length - 1];
          if (last && iv[0] <= last[1] + 1) {
            if (iv[1] > last[1]) last[1] = iv[1];
          } else merged.push([iv[0], iv[1]]);
        });
      merged.forEach(function (iv) { ayahs += iv[1] - iv[0] + 1; });
      if (merged.length === 1 && merged[0][0] === 1 &&
          merged[0][1] === Q.getSurah(Number(key)).ayahCount) {
        fullSurahs.push(Number(key));
      }
    });
    fullSurahs.sort(function (a, b) { return a - b; });
    return { ayahs: ayahs, fullSurahs: fullSurahs };
  }
  function persistBundle() {
    if (!state.bundle || !cacheScope()) return;
    // Store the lean form (IDs, no expanded student objects) like
    // applyBundle does; expansion is idempotent on load.
    var lean = JSON.parse(JSON.stringify(state.bundle, function (k, v) {
      return k === 'student' || k === 'needsFollowUpStudents' ? undefined : v;
    }));
    lean.version = state.bundleVersion;
    dataCache.set(cacheScope(), bundleKey(), lean);
  }
  // Patch one student's slice of the bundle after a session add (optimistic
  // or server-confirmed). Returns false when there is no bundle/profile to
  // patch, so callers can fall back to the dirty-refetch path.
  function patchBundleSession(kind, studentId, session, opts) {
    opts = opts || {};
    var bundle = state.bundle;
    var profile = bundle && bundle.profiles && bundle.profiles[studentId];
    var student = bundle && (bundle.students || []).filter(function (st) {
      return st.studentId === studentId;
    })[0];
    if (!profile || !student) return false;
    var list = kind === 'memorization'
      ? profile.memorizationSessions : profile.recitationSessions;
    var existing = -1;
    list.forEach(function (x, i) {
      if (x.sessionId === session.sessionId ||
          (opts.replaceId && x.sessionId === opts.replaceId)) existing = i;
    });
    if (existing >= 0) list[existing] = session; else list.unshift(session);
    var a = profile.achievement = profile.achievement || {};
    if (kind === 'memorization') {
      var totals = opts.totals || {};
      var union = unionTotals(list, kind);
      var ayahs = totals.memorizedAyahs != null ? totals.memorizedAyahs : union.ayahs;
      a.memorizedAyahs = ayahs;
      a.memorizedSurahNumbers = totals.memorizedSurahNumbers || union.fullSurahs;
      a.memorizedSurahCount = a.memorizedSurahNumbers.length;
      a.memorizedPercent = Math.round((ayahs / Q.TOTAL_AYAHS) * 10000) / 100;
      a.memorizedAjzaApprox = Math.round((ayahs / (Q.TOTAL_AYAHS / 30)) * 10) / 10;
      a.memorizationSessions = list.length;
      a.lastMemorizationPosition = {
        surahNumber: session.lastSurahNumber, ayah: session.lastAyah,
        sessionDate: session.sessionDate, teacherName: session.teacherName
      };
      student.latestMemorization = session;
      student.memorizationTotals = {
        memorizedAyahs: ayahs, memorizedPercent: a.memorizedPercent,
        memorizedSurahCount: a.memorizedSurahCount
      };
      student.recentMemorizationSessions =
        list.slice(0, 2);
    } else {
      a.recitationSessions = list.length;
      if (opts.khatma) {
        var ki = -1;
        (profile.recitation || []).forEach(function (k, i) {
          if (k.khatmaId === opts.khatma.khatmaId ||
              (opts.replaceKhatmaId && k.khatmaId === opts.replaceKhatmaId)) ki = i;
        });
        if (ki >= 0) profile.recitation[ki] = opts.khatma;
        else profile.recitation.unshift(opts.khatma);
        a.totalKhatmas = profile.recitation.length;
        a.completedKhatmas = profile.recitation.filter(function (k) {
          return k.status === 'completed';
        }).length;
        student.activeKhatma = opts.khatma.status === 'active'
          ? opts.khatma : null;
        a.lastRecitationPosition = {
          khatmaNumber: opts.khatma.khatmaNumber,
          surahNumber: opts.khatma.currentSurahNumber || 0,
          ayah: opts.khatma.currentAyah || 0,
          fromAyah: session.fromAyah, toAyah: session.toAyah,
          juz: opts.khatma.currentJuz || 0,
          readAyahs: opts.totals ? opts.totals.readAyahs : 0,
          progressPercent: opts.totals ? opts.totals.progressPercent : 0,
          lastUpdateDate: session.sessionDate,
          teacherName: session.teacherName
        };
      }
      student.latestRecitation = session;
      student.recentRecitationSessions = list.filter(function (r) {
        return !opts.khatma || r.khatmaId === opts.khatma.khatmaId;
      }).slice(0, 2);
    }
    a.totalSessions = (a.memorizationSessions || 0) +
      (a.recitationSessions || 0);
    // Per-teacher bucket for the acting teacher.
    var bucket = (profile.perTeacher || []).filter(function (b) {
      return b.teacherId === session.teacherId;
    })[0];
    if (!bucket) {
      bucket = { teacherId: session.teacherId,
        teacherName: session.teacherName, memorizationSessions: 0,
        recitationSessions: 0, totalSessions: 0, lastSessionDate: '',
        latestMemorization: null, latestRecitation: null,
        memorizedAyahs: 0, memorizedSurahCount: 0, recitationAyahs: 0 };
      profile.perTeacher = profile.perTeacher || [];
      profile.perTeacher.push(bucket);
    }
    if (!opts.replaceId && existing < 0) {
      if (kind === 'memorization') bucket.memorizationSessions++;
      else bucket.recitationSessions++;
      bucket.totalSessions++;
      student.sessionCount = (student.sessionCount || 0) + 1;
      var teacherRow = (bundle.teachers || []).filter(function (x) {
        return x.teacherId === state.me.teacherId;
      })[0];
      if (teacherRow && session.teacherId === state.me.teacherId) {
        if (kind === 'memorization') teacherRow.memorizationSessions++;
        else teacherRow.recitationSessions++;
        teacherRow.sessionCount = (teacherRow.sessionCount || 0) + 1;
        if (!(teacherRow.studentsFollowed || []).some(function (x) {
          return x.studentId === studentId;
        })) {
          teacherRow.studentsFollowed = teacherRow.studentsFollowed || [];
          teacherRow.studentsFollowed.push(
            { studentId: studentId, fullName: student.fullName });
          teacherRow.studentsFollowedCount =
            teacherRow.studentsFollowed.length;
        }
      }
    }
    bucket.lastSessionDate = session.sessionDate;
    var own = list.filter(function (x) {
      return x.teacherId === session.teacherId;
    });
    if (kind === 'memorization') {
      var ownUnion = unionTotals(own, kind);
      bucket.memorizedAyahs = ownUnion.ayahs;
      bucket.memorizedSurahCount = ownUnion.fullSurahs.length;
      bucket.latestMemorization = {
        amountText: session.amountText,
        lastSurahNumber: session.lastSurahNumber, lastAyah: session.lastAyah,
        sessionDate: session.sessionDate, surahNumber: session.surahNumber,
        fromAyah: session.fromAyah, toAyah: session.toAyah
      };
    } else {
      bucket.recitationAyahs = unionTotals(own, kind).ayahs;
      bucket.latestRecitation = {
        surahNumber: session.surahNumber, ayah: session.ayah,
        fromAyah: session.fromAyah, toAyah: session.toAyah,
        juz: session.juz, progressPercent: session.progressPercent,
        sessionDate: session.sessionDate
      };
    }
    if ((student.followingTeacherIds || []).indexOf(session.teacherId) === -1) {
      student.followingTeacherIds = student.followingTeacherIds || [];
      student.followingTeacherIds.push(session.teacherId);
      student.followingTeacherNames = student.followingTeacherNames || [];
      if (session.teacherName) {
        student.followingTeacherNames.push(session.teacherName);
      }
    }
    // Just followed up: clear needs-follow-up everywhere it is shown.
    var wasStale = student.needsFollowUp;
    student.needsFollowUp = false;
    student.lastActivityAt = new Date().toISOString();
    if (bundle.dashboard) {
      var ids = bundle.dashboard.needsFollowUpStudentIds || [];
      var at = ids.indexOf(studentId);
      if (at >= 0) ids.splice(at, 1);
      if (wasStale && bundle.dashboard.stats) {
        bundle.dashboard.stats.needsFollowUp = Math.max(0,
          (bundle.dashboard.stats.needsFollowUp || 1) - 1);
      }
      if (opts.activity) {
        bundle.dashboard.recentActivity =
          [opts.activity].concat(bundle.dashboard.recentActivity || [])
            .slice(0, 10);
      }
    }
    if (opts.activity) {
      bundle.activity = [opts.activity].concat(bundle.activity || [])
        .slice(0, 100);
      profile.activity = [opts.activity].concat(profile.activity || [])
        .slice(0, 100);
    }
    expandBundle(bundle);
    return true;
  }
  // A cached bundle usable for instant paint: scoped to this teacher,
  // carries its teacher + dashboard, and is within the cache max age
  // (dataCache.get drops expired entries).
  function cachedBundleEntry(teacherId) {
    if (!teacherId) return null;
    var entry = dataCache.get(String(teacherId), bundleKey());
    if (!entry || !entry.data || entry.data.unchanged) return null;
    if (!entry.data.teacher || !entry.data.dashboard) return null;
    if (String(entry.data.teacher.teacherId) !== String(teacherId)) return null;
    return entry;
  }
  function loadCachedBundle() {
    if (state.bundle) return true;
    if (!cacheScope()) return false;
    var entry = cachedBundleEntry(cacheScope());
    if (!entry) return false;
    var freshMe = state.me; // cached teacher may lag a role/language change
    applyBundle(entry.data, { persist: false });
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
        // The server authorized this session for the bundle read, so a
        // cached-preview reopen is verified even if the exchange itself
        // failed transiently earlier.
        state.sessionVerified = true;
        return applyBundle(data, { rerender: !!opts.rerender });
      }, function (err) {
        if (bundleSyncPromise === promise) bundleSyncPromise = null;
        throw err;
      });
    bundleSyncPromise = promise;
    return promise;
  }
  function maybeSyncBundle() {
    // While the reopen exchange is in flight it already carries the
    // bundle; a parallel sync would race its token rotation.
    // Never race an optimistic session save: a parallel appBootstrap
    // execution contends with the mutation on Apps Script and, landing
    // after it, forces yet another full refetch (generation guard).
    if (state.me && !state.resumeVerifyPromise &&
        !state.pendingSessionSaves &&
        document.visibilityState !== 'hidden') {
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
  // Rejections that will never succeed on retry with this identity.
  function isDefinitiveAuthCode(code) {
    return code === 'UNAUTHENTICATED' || code === 'TOKEN_EXPIRED' ||
      code === 'ACCOUNT_DISABLED' || code === 'NOT_INVITED' ||
      code === 'IDENTITY_MISMATCH';
  }
  // Definitive rejection while the app is on screen (incl. an instant
  // cached-preview reopen): forget session + remembered login and wipe
  // every cached bundle, then back to sign-in. Transient errors never
  // come through here, so a network blip keeps the cached screen.
  function clearAuthAndShowSignIn(message) {
    // Another tab/context may have stored a NEWER session token while
    // this one was being rejected (rotation race): wiping storage here
    // would log that tab out too. Only clear storage when it still
    // holds the token this page was using.
    var stored = storedSessionToken();
    if (!stored || stored === state.sessionToken) storeSessionToken(null);
    else state.sessionToken = null;
    forgetRememberedLogin();
    rememberTeacherId(null);
    dataCache.clear();
    clearBundleState();
    stopBackgroundSync();
    state.sessionVerified = false;
    state.idToken = null;
    state.me = null;
    state.currentProfile = null;
    var dialog = $('modal');
    if (dialog && dialog.open) dialog.close();
    setDrawer(false);
    resetHistoryToSignIn();
    showSignIn(message);
  }
  async function api(action, payload, opts) {
    opts = opts || {};
    // Instant reopen paints from cache while the session exchange runs
    // in the background. Any other call waits for that verification
    // first: it must not race the token rotation (the old token is
    // revoked by the exchange), and a write must never go out under an
    // identity the server is about to reject. Navigation/read renders
    // are local and never wait.
    if (state.resumeVerifyPromise &&
        action !== 'exchangeRememberSession' &&
        action !== 'revokeRememberSession') {
      var wasMe = state.me;
      try { await state.resumeVerifyPromise; } catch (e) { /* handled there */ }
      if (wasMe && !state.me) throw ApiError('UNAUTHENTICATED');
    }
    if (!navigator.onLine) throw ApiError('OFFLINE');
    if (!opts.background) setLoading(true);
    // With a remember-session, don't send the ID token: the server would
    // otherwise prefer it and pay pure-JS RSA verification on EVERY call.
    var sendIdToken = !!state.idToken &&
      (!state.sessionToken || ID_TOKEN_ONLY_ACTIONS[action] || opts.forceIdToken);
    var sentSessionToken = state.sessionToken;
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
        if ((code === 'UNAUTHENTICATED' || code === 'TOKEN_EXPIRED') &&
            !opts.retried && action !== 'createRememberSession') {
          // Rotation race: another tab/context stored a newer session
          // token while this call used the superseded one. Adopt the
          // stored token and retry once instead of tearing down (the
          // teardown would wipe the newer token and log everyone out).
          // Exchange itself is excluded: the server grace-exchanges a
          // superseded token, and retrying it could ping-pong rotation.
          var storedNow = storedSessionToken();
          if (action !== 'exchangeRememberSession' && storedNow &&
              storedNow !== sentSessionToken) {
            state.sessionToken = storedNow;
            return api(action, payload,
              { background: opts.background, retried: true });
          }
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
        if (isDefinitiveAuthCode(code)) {
          if (state.me) {
            // App (or cached preview) is on screen under an identity
            // the server just rejected: wipe session + cache, sign-in.
            clearAuthAndShowSignIn(errorMessageForCode(code));
          } else {
            dataCache.clear(); clearBundleState(); stopBackgroundSync();
            if (code === 'UNAUTHENTICATED' || code === 'TOKEN_EXPIRED') {
              handleSessionExpired();
            }
          }
        }
        throw ApiError(code);
      }
      // Any successful write changes the bundle: drop the persisted copy
      // and mark the in-memory bundle dirty, so the next navigation (or
      // the background sync) refetches it in ONE bootstrap call instead
      // of rendering stale totals.
      if (dataCache.invalidates(action)) {
        state.bundleGeneration++;
        if (PATCHABLE_ACTIONS[action] && state.bundle && data.data &&
            data.data.version) {
          // Session save: caller patches the bundle from the response
          // (session/totals/activity) and adopts the new data version,
          // so no full bundle refetch follows the save.
          state.bundleVersion = data.data.version;
          state.bundleCheckedAt = Date.now();
        } else {
          dataCache.clear(); // all teacher scopes
          state.bundleDirty = true;
        }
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
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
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
  // Instant reopen: with a stored session + that teacher's cached
  // bundle, paint the dashboard from cache BEFORE any network call, so
  // reopening/refreshing never waits on Apps Script. The session
  // exchange (verify + rotate + fresh bundle if changed) then runs in
  // the background; api() gates other calls behind it, and a definitive
  // rejection wipes session + cache back to sign-in. Clean arrival
  // only: invitation links always choose the account explicitly.
  function tryInstantReopen() {
    var token = storedSessionToken();
    if (!token || state.inviteToken) return false;
    var entry = cachedBundleEntry(lastTeacherId());
    if (!entry) return false;
    state.sessionToken = token;
    state.me = entry.data.teacher; // cached identity until verified
    enterApp(entry.data, { cachedPreview: true, bundleAt: entry.at });
    state.resumeVerifyPromise =
      verifyResumedSession(token, entry.data.version || null);
    return true;
  }
  async function verifyResumedSession(token, known) {
    try {
      var res = await api('exchangeRememberSession',
        { includeBootstrap: true, knownVersion: known },
        { background: true });
      // Signed out while verifying: the rotated token is discarded
      // (never stored), so nothing valid survives the sign-out.
      if (state.sessionToken !== token) return false;
      storeSessionToken(res.sessionToken); // same token, or daily rotation
      state.sessionVerified = true;
      if (!state.me || res.teacher.teacherId !== state.me.teacherId) {
        // Session belongs to someone else than the cached bundle:
        // never keep showing it. Verification already succeeded, so
        // release the api() gate before enterApp may sync.
        state.resumeVerifyPromise = null;
        clearBundleState();
        state.me = res.teacher;
        await enterApp(res.bootstrap);
        return true;
      }
      state.me = res.teacher;
      rememberLogin(res.teacher.email);
      rememberTeacherId(res.teacher.teacherId);
      // Role/language may have changed since the bundle was cached.
      var isAdmin = res.teacher.role === 'admin';
      $('nav-invitations').hidden = !isAdmin;
      $('nav-settings').hidden = !isAdmin;
      updateCurrentUserLabel();
      if (I18n.isSupported(res.teacher.preferredLanguage) &&
          res.teacher.preferredLanguage !== state.lang) {
        applyLanguage(res.teacher.preferredLanguage, { rerender: true });
      }
      if (res.bootstrap) {
        // unchanged: confirms version; fresh: rerender visible view.
        applyBundle(res.bootstrap, { rerender: !res.bootstrap.unchanged });
      }
      startBackgroundSync();
      return true;
    } catch (err) {
      if (state.sessionToken !== token) return false;
      if (isDefinitiveAuthCode(err.code)) {
        // api() already tore down to sign-in; this is belt-and-braces.
        clearAuthAndShowSignIn(err.message);
      } else {
        // Transient (offline/network/server): keep the cached screen.
        // Background sync retries verification with the same session;
        // a later definitive rejection there still clears everything.
        startBackgroundSync();
      }
      return false;
    } finally {
      if (state.resumeVerifyPromise) state.resumeVerifyPromise = null;
    }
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
      var entry = cachedBundleEntry(lastTeacherId());
      if (entry && entry.data.version) known = entry.data.version;
      var res = await api('exchangeRememberSession',
        { includeBootstrap: true, knownVersion: known });
      storeSessionToken(res.sessionToken); // same token, or daily rotation
      state.me = res.teacher;
      await enterApp(res.bootstrap);
      return true;
    } catch (err) {
      if (err.code === 'UNAUTHENTICATED' || err.code === 'ACCOUNT_DISABLED') {
        // Keep a newer token another tab stored (rotation race).
        if (storedSessionToken() === token) storeSessionToken(null);
        else state.sessionToken = null;
        forgetRememberedLogin();
        rememberTeacherId(null); dataCache.clear();
      }
      state.sessionToken = storedSessionToken();
      return false;
    }
  }

  async function showSignIn(message, keepMessage) {
    state.lastSignInMessage = keepMessage ? message : message;
    // Instant reopen first, BEFORE painting sign-in: stored session +
    // cached bundle render the dashboard immediately and verification
    // runs in the background (see tryInstantReopen). Clean arrival
    // only — never with an invitation, never after an error/sign-out
    // message, at most once per page load.
    if (!message && !state.inviteToken && !state.autoSignInAttempted) {
      state.autoSignInAttempted = true;
      if (tryInstantReopen()) return;
      // No usable cache: paint sign-in, then the awaited resume below.
      paintSignIn(message);
      if (await tryResumeSession()) return;
      return finishShowSignIn(message);
    }
    paintSignIn(message);
    return finishShowSignIn(message);
  }
  function paintSignIn(message) {
    $('app').hidden = true;
    $('setup-screen').hidden = true;
    $('signin-screen').hidden = false;
    $('invite-notice').hidden = !state.inviteToken;
    var errorEl = $('signin-error');
    if (message) { errorEl.textContent = message; errorEl.hidden = false; }
    else errorEl.hidden = true;
    var statusEl = $('auto-signin-status');
    if (statusEl) statusEl.hidden = true;
  }
  // Google button + One Tap fallback. Auto sign-in only on a clean
  // arrival: never with an invitation (the invited account must be
  // chosen explicitly), never after an error/sign-out message. The
  // Google button is always usable.
  async function finishShowSignIn(message) {
    var errorEl = $('signin-error');
    var statusEl = $('auto-signin-status');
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
    state.sessionVerified = false;
    clearBundleState();
    stopBackgroundSync();
    resetHistoryToSignIn();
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
    state.sessionVerified = false;
    if (window.google && window.google.accounts) {
      window.google.accounts.id.disableAutoSelect();
    }
    state.idToken = null;
    state.me = null;
    state.currentProfile = null;
    setDrawer(false);
    resetHistoryToSignIn();
    showSignIn(t('signedOut'));
  }

  async function enterApp(preloadedBundle, opts) {
    opts = opts || {};
    // cachedPreview = instant reopen paint before server verification;
    // every other entry follows a verified sign-in/exchange.
    state.sessionVerified = !opts.cachedPreview;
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
    updateCurrentUserLabel();
    // Restore the page from history.state on refresh/reopen (Android
    // back then walks the same entries); a fresh sign-in, sign-out or
    // account switch starts at home. Admin-only/profile routes that no
    // longer apply fall back safely.
    var accountSwitched = !!(state.enteredTeacherId && state.me &&
      state.enteredTeacherId !== state.me.teacherId);
    var route = null;
    if (!accountSwitched && !state.routeResetNeeded && state.initialRoute) {
      route = { view: state.initialRoute.view,
        studentId: state.initialRoute.studentId,
        depth: state.initialRoute.depth, guard: state.initialRoute.guard,
        scrollY: state.initialRoute.scrollY };
    } else if (!accountSwitched && !state.routeResetNeeded &&
        state.historyReady) {
      route = currentHistoryRoute();
    } else {
      route = { view: 'dashboard', studentId: null,
        depth: state.historyDepth, guard: false, scrollY: 0 };
    }
    if (!isAdmin && (route.view === 'invitations' ||
        route.view === 'settings')) {
      route = { view: 'dashboard', studentId: null,
        depth: route.depth, guard: false, scrollY: 0 };
    }
    state.initialRoute = null;
    state.routeResetNeeded = false;
    state.enteredTeacherId = state.me.teacherId;
    replaceHistoryRoute(route);
    showView(route.view);
    // Paint instantly from the preloaded/cached bundle when we have one;
    // otherwise ONE bootstrap call fills every screen at once.
    var haveBundle = false;
    if (preloadedBundle && !preloadedBundle.unchanged) {
      applyBundle(preloadedBundle, { persist: !opts.cachedPreview });
      if (opts.cachedPreview) {
        state.bundleAt = opts.bundleAt || state.bundleAt;
        state.bundleCheckedAt = 0; // exchange verifies in background
      }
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
    if (route.view === 'student-profile' && haveBundle && state.bundle &&
        !state.bundle.profiles[route.studentId]) {
      route = { view: 'students', studentId: null, depth: route.depth,
        guard: false, scrollY: 0 };
      replaceHistoryRoute(route);
      showView('students');
    }
    if (haveBundle && state.bundle && !state.bundleDirty) {
      if (route.view === 'dashboard') {
        renderDashboard(state.bundle.dashboard);
      } else if (route.view === 'student-profile') {
        openStudentProfile(route.studentId, { history: 'none' });
      } else {
        loadView(route.view);
      }
      if (route.scrollY) window.scrollTo(0, route.scrollY);
      // Cached preview: the background exchange carries the fresh
      // bundle, so no parallel sync (it would race token rotation).
      if (!opts.cachedPreview) {
        syncBundle({ rerender: true }).catch(function () {});
      }
    } else if (route.view === 'dashboard') {
      if (!state.bundle) {
        $('dashboard-content').innerHTML = '<p class="empty-state">' +
          escapeHtml(t('loadingDashboard')) + '</p>';
      }
      try {
        await syncBundle({ force: true });
        if (state.bundle && state.currentView === 'dashboard') {
          renderDashboard(state.bundle.dashboard);
        }
      } catch (err) {
        showGlobalError(err.message, function () { enterApp(); });
      }
    } else if (route.view === 'student-profile') {
      openStudentProfile(route.studentId, { history: 'none' });
    } else if (route.view === 'reports') {
      renderReportsView();
      syncBundle({ force: true }).then(function () {
        if (state.currentView === 'reports' && !state.currentReport) {
          renderReportsView();
        }
      }).catch(function () {});
    } else {
      loadView(route.view);
    }
    // Cached preview starts background sync only after verification
    // (verifyResumedSession), never before it.
    if (!opts.cachedPreview) startBackgroundSync();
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


  // ---------- Home verse/hadith card (approved list, 2027-01-01) ----------
  // Rotates on each home open (not daily); the source line always says
  // whether it is a Qur'an verse (surah + ayah) or a hadith (narrator).
  var VERSE_STORAGE_KEY = 'rafiq-verse-index';
  var HOME_VERSES = [
    { kind: 'verse', ar: '﴿وَقُل رَّبِّ زِدْنِي عِلْمًا﴾',
      en: '“My Lord, increase me in knowledge.”',
      sourceAr: 'سورة طه · الآية 114', sourceEn: 'Surah Ta-Ha · Verse 114' },
    { kind: 'verse', ar: '﴿إِنَّ هَٰذَا الْقُرْآنَ يَهْدِي لِلَّتِي هِيَ أَقْوَمُ﴾',
      en: '“This Qur’an guides to that which is most upright.”',
      sourceAr: 'سورة الإسراء · الآية 9', sourceEn: 'Surah Al-Isra · Verse 9' },
    { kind: 'verse', ar: '﴿وَرَتِّلِ الْقُرْآنَ تَرْتِيلًا﴾',
      en: '“Recite the Qur’an with measured recitation.”',
      sourceAr: 'سورة المزمل · الآية 4', sourceEn: 'Surah Al-Muzzammil · Verse 4' },
    { kind: 'verse', ar: '﴿كِتَابٌ أَنزَلْنَاهُ إِلَيْكَ مُبَارَكٌ﴾',
      en: '“A blessed Book We have revealed to you.”',
      sourceAr: 'سورة ص · الآية 29', sourceEn: 'Surah Sad · Verse 29' },
    { kind: 'verse', ar: '﴿إِنَّمَا يَخْشَى اللَّهَ مِنْ عِبَادِهِ الْعُلَمَاءُ﴾',
      en: '“Only those of His servants who have knowledge fear Allah.”',
      sourceAr: 'سورة فاطر · الآية 28', sourceEn: 'Surah Fatir · Verse 28' },
    { kind: 'hadith', ar: '«خيركم من تعلّم القرآن وعلّمه»',
      en: '“The best of you are those who learn the Qur’an and teach it.”',
      sourceAr: 'حديث شريف · رواه البخاري', sourceEn: 'Prophetic hadith · Narrated by Al-Bukhari' },
    { kind: 'hadith', ar: '«اقرؤوا القرآن فإنه يأتي يوم القيامة شفيعاً لأصحابه»',
      en: '“Read the Qur’an, for it will come on the Day of Resurrection as an intercessor for its companions.”',
      sourceAr: 'حديث شريف · رواه مسلم', sourceEn: 'Prophetic hadith · Narrated by Muslim' },
    { kind: 'verse', ar: '﴿فَاذْكُرُونِي أَذْكُرْكُمْ وَاشْكُرُوا لِي وَلَا تَكْفُرُونِ﴾',
      en: '“Remember Me; I will remember you. Be grateful to Me and do not deny Me.”',
      sourceAr: 'سورة البقرة · الآية 152', sourceEn: 'Surah Al-Baqarah · Verse 152' },
    { kind: 'verse', ar: '﴿إِنَّ اللَّهَ مَعَ الصَّابِرِينَ﴾',
      en: '“Indeed, Allah is with the patient.”',
      sourceAr: 'سورة البقرة · الآية 153', sourceEn: 'Surah Al-Baqarah · Verse 153' },
    { kind: 'verse', ar: '﴿وَقُلِ اعْمَلُوا فَسَيَرَى اللَّهُ عَمَلَكُمْ﴾',
      en: '“Say: Work, for Allah will see your work.”',
      sourceAr: 'سورة التوبة · الآية 105', sourceEn: 'Surah At-Tawbah · Verse 105' }
  ];
  function advanceVerse() {
    if (state.verseIndex < 0) {
      var saved = -1;
      try {
        saved = parseInt(window.localStorage.getItem(VERSE_STORAGE_KEY), 10);
      } catch (e) { /* private mode: rotate in memory only */ }
      state.verseIndex = isFinite(saved) ? saved : -1;
    }
    state.verseIndex = (state.verseIndex + 1) % HOME_VERSES.length;
    state.verseShown = true;
    try {
      window.localStorage.setItem(VERSE_STORAGE_KEY, String(state.verseIndex));
    } catch (e) { /* ignore */ }
    renderVerseCard();
  }
  function renderVerseCard() {
    var card = $('verse-card');
    if (!card) return;
    if (state.verseIndex < 0) { card.hidden = true; return; }
    var v = HOME_VERSES[state.verseIndex];
    var ar = state.lang === 'ar';
    card.innerHTML =
      '<div class="verse-label">' +
      escapeHtml(t(v.kind === 'hadith' ? 'hadithLabel' : 'verseLabel')) +
      '</div><div class="verse-text">' + escapeHtml(ar ? v.ar : v.en) +
      '</div><div class="verse-source">' +
      escapeHtml(ar ? v.sourceAr : v.sourceEn) + '</div>';
    card.hidden = false;
  }

  // ---------- Navigation ----------
  function showView(name) {
    var previousView = state.currentView;
    state.currentView = name;
    // Each home open shows the next verse/hadith; background re-renders
    // and language switches keep the current one.
    if (name === 'dashboard' &&
        (previousView !== 'dashboard' || !state.verseShown)) {
      advanceVerse();
    }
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
    // Bottom nav mirrors the drawer: profile counts as Students, and
    // drawer-only screens (invitations/activity/settings) light up More.
    var bottomActive = name === 'student-profile' ? 'students'
      : (name === 'invitations' || name === 'activity' ||
         name === 'settings') ? 'more' : name;
    document.querySelectorAll('.bottom-nav-item').forEach(function (item) {
      var active = item.dataset.bottomView === bottomActive;
      item.classList.toggle('is-active', active);
      if (active) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    });
    hideGlobalError();
    setDrawer(false);
    updatePageTitle();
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
    var initial = Array.from(String(item.studentName ||
      item.teacherName || '?').trim())[0] || '?';
    return '<li class="activity-item"><span class="activity-avatar" ' +
      'aria-hidden="true">' + escapeHtml(initial) + '</span>' +
      '<div class="activity-main"><strong>' + escapeHtml(label) +
      '</strong>' + student +
      '<div class="muted">' + escapeHtml(t('byTeacher', { name: item.teacherName || '—' })) +
      ' • ' + fmtDateTime(item.timestamp) + '</div>' + fields +
      '</div></li>';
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
    var initial = Array.from(String(student.fullName || '?').trim())[0] || '?';
    return '<li><div class="card student-card">' +
      '<div class="card-top"><span class="student-avatar" ' +
      'aria-hidden="true">' + escapeHtml(initial) + '</span>' +
      '<div class="student-card-heading">' +
      '<button type="button" class="student-name-btn" ' +
      'data-student-id="' + escapeHtml(student.studentId) + '">' +
      '<span class="student-name">' + escapeHtml(student.fullName) +
      '</span></button>' +
      '<div class="meta-line">' + escapeHtml(metaLine) + '</div></div>' +
      '<span class="student-card-badges">' + statusBadge(student.status) +
      ' ' + attention + '</span></div>' +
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
  // Latest memorization + recitation sessions across all students,
  // straight from the bundle profiles (no extra request). Newest first
  // by session date, then creation time; capped for the home screen.
  function recentSessions(limit) {
    var bundle = state.bundle || {};
    var names = {};
    (bundle.students || []).forEach(function (st) {
      names[st.studentId] = st.fullName;
    });
    var sessions = [];
    Object.keys(bundle.profiles || {}).forEach(function (studentId) {
      var profile = bundle.profiles[studentId] || {};
      (profile.memorizationSessions || []).forEach(function (m) {
        sessions.push({ kind: 'memorization', studentId: studentId,
          studentName: names[studentId] || '', session: m });
      });
      (profile.recitationSessions || []).forEach(function (r) {
        sessions.push({ kind: 'recitation', studentId: studentId,
          studentName: names[studentId] || '', session: r });
      });
    });
    sessions.sort(function (x, y) {
      return String(y.session.sessionDate || '')
          .localeCompare(String(x.session.sessionDate || '')) ||
        String(y.session.createdAt || '')
          .localeCompare(String(x.session.createdAt || ''));
    });
    return sessions.slice(0, limit || 5);
  }
  function recentSessionsHtml() {
    var sessions = recentSessions(5);
    if (!sessions.length) {
      return '<p class="dashboard-empty">' +
        escapeHtml(t('recentSessionsEmpty')) + '</p>';
    }
    return '<ul class="dashboard-session-list">' + sessions.map(function (item) {
      var m = item.session;
      var isMemo = item.kind === 'memorization';
      var range = isMemo ? memorizationRangeLabel(m)
        : recitationRangeLabel(m);
      var initial = (item.studentName || '؟').trim().charAt(0) || '؟';
      return '<li class="dashboard-session">' +
        '<span class="dashboard-avatar" aria-hidden="true">' +
        escapeHtml(initial) + '</span>' +
        '<div class="dashboard-session-main">' +
        '<div class="dashboard-session-head">' +
        '<button type="button" class="recent-session-student" ' +
        'data-student-id="' + escapeHtml(item.studentId) + '">' +
        escapeHtml(item.studentName || '—') + '</button>' +
        '<span class="badge' + (isMemo ? '' : ' session-recitation') + '">' +
        escapeHtml(t(isMemo ? 'sessionKindMemorization'
          : 'sessionKindRecitation')) + '</span>' +
        ratingBadgeHtml(m.rating) + '</div>' +
        '<div class="dashboard-session-range">' + escapeHtml(range) + '</div>' +
        '<div class="dashboard-session-meta">' + fmtDate(m.sessionDate) +
        ' · ' + escapeHtml(t('byTeacher', { name: m.teacherName || '—' })) +
        '</div></div></li>';
    }).join('') + '</ul>';
  }
  function renderDashboard(data) {
    renderVerseCard();
    var container = $('dashboard-content');
    // Background refresh must not wipe a half-typed quick search.
    var prevSearch = $('quick-search-input');
    var prevSearchValue = prevSearch ? prevSearch.value : '';
    var s = data.stats;
    var needs = data.needsFollowUpStudents || [];
    // Approved soft-box dashboard: welcome + search box, follow-up box,
    // latest-sessions box. Every section is its own soft box.
    var firstName = String((state.me && state.me.fullName) || '')
      .trim().split(/\s+/)[0] || '';
    container.innerHTML =
      '<section class="card dashboard-summary dashboard-welcome" ' +
      'aria-label="' + escapeHtml(t('dashboardTitle')) + '">' +
      '<h3>' + escapeHtml(t('dashboardWelcome', { name: firstName })) +
      '</h3><p class="dashboard-welcome-summary">' +
      escapeHtml(t('dashboardWelcomeSummary', {
        students: fmtNum(s.totalStudents || 0),
        teachers: fmtNum(s.totalTeachers || 0),
        needs: fmtNum(s.needsFollowUp || 0)
      })) + '</p>' +
      '<div class="dashboard-metrics visually-hidden">' +
      summaryMetric(s.totalStudents, t('statTotalStudents')) +
      summaryMetric(s.activeStudents, t('statActiveStudents')) +
      summaryMetric(s.totalTeachers, t('statTotalTeachers')) +
      summaryMetric(s.needsFollowUp, t('statNeedsFollowUp'),
        s.needsFollowUp > 0) + '</div>' +
      '<div class="dashboard-actions">' +
      '<button type="button" id="dashboard-add-student-btn" ' +
      'class="btn btn-primary dashboard-add-student">' +
      escapeHtml(t('addStudent')) + '</button>' +
      '<form id="quick-search" class="quick-search-row" role="search">' +
      '<input type="search" id="quick-search-input" aria-label="' +
      escapeHtml(t('quickSearchLabel')) + '" placeholder="' +
      escapeHtml(t('quickSearchPlaceholder')) + '">' +
      '<button type="submit" class="btn btn-primary search-submit" ' +
      'aria-label="' + escapeHtml(t('search')) + '">⌕</button></form></div>' +
      '<div class="dashboard-summary-foot">' +
      escapeHtml(t('statArchivedStudents')) + ': ' +
      fmtNum(s.archivedStudents || 0) + '</div></section>' +
      (needs.length
        ? '<section class="card dashboard-attention needs-followup-card">' +
          '<div class="dashboard-section-head"><h3>' +
          escapeHtml(t('needsFollowUpTitle')) +
          ' <span class="badge attention">' + fmtNum(needs.length) +
          '</span></h3><span>' +
          escapeHtml(t('needsFollowUpHint',
            { days: fmtNum(data.followUpDays) })) + '</span></div>' +
          '<ul class="student-list">' +
          needs.map(studentCardHtml).join('') + '</ul></section>'
        : '<p class="dashboard-clear"><span aria-hidden="true">✓</span> ' +
          escapeHtml(t('needsFollowUpEmpty')) + '</p>') +
      '<section class="card dashboard-recent">' +
      '<div class="dashboard-section-head"><h3>' +
      escapeHtml(t('recentSessionsTitle')) + '</h3>' +
      '<button type="button" class="text-link" id="recent-view-all">' +
      escapeHtml(t('viewAll')) + '</button></div>' +
      recentSessionsHtml() + '</section>';
    bindStudentCards(container);
    if (prevSearchValue) $('quick-search-input').value = prevSearchValue;
    $('quick-search').addEventListener('submit', function (e) {
      e.preventDefault();
      $('filter-search').value = $('quick-search-input').value.trim();
      navigateTo('students');
    });
    $('dashboard-add-student-btn').addEventListener('click', function () {
      openStudentForm(null);
    });
    $('recent-view-all').addEventListener('click', function () {
      navigateTo('students');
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
  function summaryMetric(value, label, attention) {
    return '<div class="dashboard-metric' +
      (attention ? ' is-attention' : '') + '">' +
      '<strong>' + fmtNum(value) + '</strong>' +
      '<span>' + escapeHtml(label) + '</span></div>';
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
    container.innerHTML = '<p class="results-count muted">' +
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
  async function openStudentProfile(studentId, options) {
    options = options || {};
    var sameProfile = state.currentView === 'student-profile' &&
      state.currentStudentId === studentId;
    state.currentStudentId = studentId;
    setDrawer(false);
    if (options.history !== 'none' && !sameProfile && state.me) {
      pushHistoryRoute({ view: 'student-profile', studentId: studentId,
        scrollY: 0 });
      window.scrollTo(0, 0);
    }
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
    var archiveBtn = st.status === 'archived'
      ? (state.me.role === 'admin'
        ? '<button type="button" class="btn btn-small" id="archive-student-btn">' +
          escapeHtml(t('unarchiveStudent')) + '</button>' : '')
      : '<button type="button" class="btn btn-small" id="archive-student-btn">' +
        escapeHtml(t('archiveStudent')) + '</button>';
    var initial = Array.from(String(st.fullName || '?').trim())[0] || '?';
    var facts = [
      st.age == null ? '' : t('age') + ' ' + fmtNum(st.age),
      st.schoolGrade || '',
      t('registrationDate') + ' ' + fmtDate(st.registrationDate),
      t('lastUpdate') + ' ' + fmtDateTime(st.lastActivityAt)
    ].filter(Boolean);
    $('profile-content').innerHTML =
      '<section class="profile-hero">' +
      '<div class="profile-identity"><div class="profile-avatar" aria-hidden="true">' +
      escapeHtml(initial) + '</div><div class="profile-heading">' +
      '<h2 class="view-title" id="profile-title">' + escapeHtml(st.fullName) +
      '</h2><div class="profile-facts">' + facts.map(function (fact) {
        return '<span>' + escapeHtml(fact) + '</span>';
      }).join('') + '</div></div>' + statusBadge(st.status) + '</div>' +
      (st.generalNotes
        ? '<p class="profile-notes">' + escapeHtml(st.generalNotes) + '</p>' : '') +
      '<div class="profile-actions"><button type="button" class="btn btn-small" id="edit-student-btn">' +
      escapeHtml(t('editStudent')) + '</button>' + archiveBtn + '</div></section>' +

      totalCardsHtml(data) +
      '<section class="card profile-section achievement-box"><div class="profile-section-head"><h3>' +
      escapeHtml(t('achievementTitle')) + '</h3><span class="profile-section-note">' +
      escapeHtml(t('totalSessions')) + ': ' + fmtNum(a.totalSessions || 0) +
      '</span></div>' +
      '<div class="achievement-grid">' +
      achievementStat(fmtNum(a.memorizedSurahCount || 0), t('memorizedSurahCount')) +
      achievementStat(fmtNum(a.memorizedAjzaApprox || 0), t('memorizedAjzaApprox')) +
      achievementStat(fmtNum(a.fullyMemorizedAjza || 0), t('fullyMemorizedAjza')) +
      achievementStat(fmtNum(a.completedKhatmas || 0), t('completedKhatmasCount')) +
      '</div><div class="profile-positions">' +
      profilePosition(t('lastMemorizationPosition'), a.lastMemorizationPosition
        ? positionLabel(a.lastMemorizationPosition.surahNumber,
            a.lastMemorizationPosition.ayah) : '—') +
      profilePosition(t('lastRecitationPosition'), a.lastRecitationPosition &&
          a.lastRecitationPosition.surahNumber
        ? recitationRangeLabel(a.lastRecitationPosition) + ' · ' +
          fmtNum(a.lastRecitationPosition.progressPercent) + '%'
        : '—') +
      '</div></section>' +

      '<section class="card profile-section followup-box"><div class="profile-section-head"><h3>' +
      escapeHtml(t('followUpBoxTitle')) + '</h3><span class="profile-section-note">' +
      escapeHtml(t('perTeacherTitle')) + '</span></div>' +
      perTeacherHtml(data.perTeacher) + '</section>' +

      '<section class="card profile-section profile-history last-session-box">' +
      '<div class="profile-section-head"><h3>' +
      escapeHtml(t('lastSessionBoxTitle')) + '</h3><span class="profile-section-note">' +
      escapeHtml(t('allSessions')) + '</span></div>' +
      '<div class="profile-tabs" role="tablist" aria-label="' +
      escapeHtml(t('profileHistory')) + '">' +
      profileTab('memorization', t('sessionKindMemorization'), true) +
      profileTab('recitation', t('sessionKindRecitation'), false) +
      profileTab('activity', t('activityTitle'), false) + '</div>' +
      '<div class="profile-tab-panel" data-profile-panel="memorization" role="tabpanel">' +
      '<div class="profile-panel-head"><h3>' + escapeHtml(t('memorizationTitle')) +
      '</h3><button type="button" class="btn btn-primary btn-small" id="add-memorization-btn">+ ' +
      escapeHtml(t('addMemorization')) + '</button></div>' +
      memorizationHistoryHtml(data.memorizationSessions) + '</div>' +
      '<div class="profile-tab-panel" data-profile-panel="recitation" role="tabpanel" hidden>' +
      '<div class="profile-panel-head"><h3>' + escapeHtml(t('khatmasTitle')) +
      '</h3><button type="button" class="btn btn-primary btn-small" id="add-khatma-btn">+ ' +
      escapeHtml(t('addKhatma')) + '</button></div>' +
      khatmasHtml(data.recitation, data.recitationSessions) +
      '<h4 class="profile-subhead">' + escapeHtml(t('recitationSessionsTitle')) +
      '</h4>' + recitationSessionsHtml(data.recitationSessions, data.recitation) +
      '</div>' +
      '<div class="profile-tab-panel" data-profile-panel="activity" role="tabpanel" hidden>' +
      '<div class="profile-panel-head"><h3>' + escapeHtml(t('timelineTitle')) +
      '</h3></div>' + timelineHtml(data) +
      '<h4 class="profile-subhead">' + escapeHtml(t('activityTitle')) + '</h4>' +
      activityListHtml(data.activity) + '</div></section>';

    document.querySelectorAll('[data-profile-tab]').forEach(function (tab) {
      tab.addEventListener('click', function () {
        document.querySelectorAll('[data-profile-tab]').forEach(function (item) {
          var active = item === tab;
          item.classList.toggle('is-active', active);
          item.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        document.querySelectorAll('[data-profile-panel]').forEach(function (panel) {
          panel.hidden = panel.dataset.profilePanel !== tab.dataset.profileTab;
        });
      });
    });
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

  function achievementStat(value, label) {
    return '<div class="achievement-stat"><strong>' + escapeHtml(value) +
      '</strong><span>' + escapeHtml(label) + '</span></div>';
  }
  function profilePosition(label, value) {
    return '<div class="profile-position"><span>' + escapeHtml(label) +
      '</span><strong>' + escapeHtml(value) + '</strong></div>';
  }
  function profileTab(id, label, active) {
    return '<button type="button" role="tab" class="profile-tab' +
      (active ? ' is-active' : '') + '" data-profile-tab="' + id +
      '" aria-selected="' + (active ? 'true' : 'false') + '">' +
      escapeHtml(label) + '</button>';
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
    return '<div class="profile-progress-grid"><div class="total-card memorization">' +
      '<div class="total-head"><span class="total-label">' + escapeHtml(t('sessionKindMemorization')) + '</span><span class="total-details">' + escapeHtml(t('details')) + '</span></div>' +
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
      '<div class="total-head"><span class="total-label">' +
      escapeHtml(t('sessionKindRecitation')) +
      (active ? ' · ' + escapeHtml(t('khatmaNumber',
        { number: fmtNum(active.khatmaNumber) })) : '') +
      '</span><span class="total-details">' + escapeHtml(t('details')) +
      '</span></div>' +
      '<div class="total-value">' +
      escapeHtml(t('ayahsCount',
        { count: fmtNum(active ? active.readAyahs || 0 : 0) })) + '</div>' +
      '<div class="total-sub">' +
      (active ? fmtNum(active.progressPercent) + '% · ' +
        escapeHtml(t('lastReadShort', { position: lastRead }))
        : escapeHtml(t('khatmaNone'))) + '</div>' +
      progressBarHtml(active ? active.progressPercent : 0, true) +
      '<button type="button" class="btn btn-light" id="total-add-recitation-btn">' +
      escapeHtml(recNext) + '</button></div></div>';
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
      return '<p class="empty-state profile-empty">' + escapeHtml(t('perTeacherEmpty')) + '</p>';
    }
    return '<div class="teacher-progress-list">' + items.map(function (b) {
      var initial = Array.from(String(b.teacherName || '?').trim())[0] || '?';
      var metrics = [
        t('sessionKindMemorization') + ' ' + fmtNum(b.memorizationSessions || 0),
        t('sessionKindRecitation') + ' ' + fmtNum(b.recitationSessions || 0)
      ];
      if (b.memorizedAyahs != null) {
        metrics.push(t('memorizedAyahs') + ' ' + fmtNum(b.memorizedAyahs));
      }
      if (b.recitationAyahs != null) {
        metrics.push(t('recitationAyahs') + ' ' + fmtNum(b.recitationAyahs));
      }
      return '<article class="teacher-progress">' +
        '<div class="teacher-progress-head"><span class="teacher-avatar" aria-hidden="true">' +
        escapeHtml(initial) + '</span><div><strong>' +
        escapeHtml(b.teacherName || '—') + '</strong><span>' +
        escapeHtml(t('lastSessionDate')) + ' · ' + fmtDate(b.lastSessionDate) +
        '</span></div><span class="teacher-session-count">' +
        fmtNum(b.totalSessions || 0) + ' ' + escapeHtml(t('sessionCountLabel')) +
        '</span></div><div class="teacher-metrics">' + metrics.map(function (metric) {
          return '<span>' + escapeHtml(metric) + '</span>';
        }).join('') + '</div><div class="teacher-positions">' +
        profilePosition(t('lastMemorizationPosition'), b.latestMemorization
          ? positionLabel(b.latestMemorization.lastSurahNumber,
              b.latestMemorization.lastAyah) : '—') +
        profilePosition(t('lastRecitationPosition'), b.latestRecitation
          ? recitationRangeLabel(b.latestRecitation) +
            ' (' + fmtNum(b.latestRecitation.progressPercent) + '%)' : '—') +
        '</div></article>';
    }).join('') + '</div>';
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
      return '<li class="history-item session-row">' +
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
      return '<li class="history-item session-row"><strong>' +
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
      return '<li class="history-item khatma-row">' +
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
      var activeCount = data.teachers.filter(function (teacher) {
        return teacher.status === 'active';
      }).length;
      container.innerHTML =
        '<section class="card teachers-summary-box"><h3>' +
        escapeHtml(t('activeTeachersSummary',
          { count: fmtNum(activeCount) })) + '</h3><p>' +
        escapeHtml(t('allTeachersFollowAll')) + '</p></section>' +
        (isAdmin ? '' : '<p class="card muted">' +
          escapeHtml(t('teachersAdminOnlyNote')) + '</p>') +
        '<ul class="teacher-list">' + data.teachers.map(function (teacher) {
          var students = (teacher.studentsFollowed || [])
            .map(function (st) { return st.fullName; }).join(joiner);
          var initial = Array.from(String(teacher.fullName || '?')
            .trim())[0] || '?';
          return '<li class="card teacher-card"><div class="card-top">' +
            '<span class="teacher-card-avatar" aria-hidden="true">' +
            escapeHtml(initial) + '</span>' +
            '<div class="teacher-card-heading"><span class="student-name">' +
            escapeHtml(teacher.fullName) + '</span>' +
            '<span class="muted">' + escapeHtml(roleLabel(teacher.role)) +
            ' ، ' + escapeHtml(t(teacher.status === 'active'
              ? 'statusActive' : 'statusInactive')) + '</span></div>' +
            '<span>' + (teacher.role === 'admin'
              ? '<span class="badge admin">' + escapeHtml(t('roleAdmin')) +
                '</span> ' : '') + statusBadge(teacher.status) +
            '</span></div>' +
            '<dl class="meta-grid">' + meta(t('email'), teacher.email) +
            meta(t('studentsFollowedCount'),
              fmtNum(teacher.studentsFollowedCount || 0)) +
            meta(t('totalSessions'), fmtNum(teacher.sessionCount || 0)) +
            meta(t('memorizationSessionsCount'),
              fmtNum(teacher.memorizationSessions || 0)) +
            meta(t('recitationSessionsCount'),
              fmtNum(teacher.recitationSessions || 0)) + '</dl>' +
            (students
              ? '<p class="muted">' + escapeHtml(t('studentsFollowed')) +
                ': ' + escapeHtml(students) + '</p>'
              : '<p class="muted">' + escapeHtml(t('noStudentsFollowed')) +
                '</p>') +
            (isAdmin
              ? '<button type="button" class="btn btn-small" ' +
                'data-edit-teacher="' + escapeHtml(teacher.teacherId) +
                '">' + escapeHtml(t('editAccount')) + '</button>' : '') +
            '</li>';
        }).join('') + '</ul>' +
        (isAdmin
          ? '<section class="card invite-teacher-box"><h3>' +
            escapeHtml(t('inviteFormTitle')) + '</h3><p>' +
            escapeHtml(t('inviteNewTeacherHint')) + '</p>' +
            '<button type="button" id="teachers-invite-btn" ' +
            'class="btn btn-primary full-btn">' +
            escapeHtml(t('sendInviteShort')) + '</button></section>' : '') +
        '<section class="card permissions-box"><h3>' +
        escapeHtml(t('teacherPermissionsTitle')) + '</h3><p>' +
        escapeHtml(t('teacherPermissionsBody')) + '</p></section>';
      var inviteBtn = $('teachers-invite-btn');
      if (inviteBtn) inviteBtn.addEventListener('click', function () {
        navigateTo('invitations');
      });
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
      container.innerHTML = '<p class="results-count muted">' +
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
        '<div class="card invite-form-box"><h3 class="section-title">' + escapeHtml(t('inviteFormTitle')) + '</h3>' +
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
        '<div><button type="submit" class="btn btn-primary full-btn">' +
        escapeHtml(t('sendInvitation')) + '</button></div>' +
        '<p id="invite-form-error" class="error-text" role="alert" hidden></p>' +
        '</form></div>' +
        '<section class="card pending-invitations-box"><h3>' +
        escapeHtml(t('pendingInvitationsTitle')) + '</h3>' +
        (state.invitations.length
          ? '<ul class="invitation-list">' +
            state.invitations.map(invitationCardHtml).join('') + '</ul>'
          : '<div class="pending-empty"><span class="drawer-icon ' +
            'tone-cream" aria-hidden="true">✉</span><strong>' +
            escapeHtml(t('noPendingInvitations')) + '</strong><span>' +
            escapeHtml(t('pendingInvitationsHint')) + '</span><small>' +
            escapeHtml(t('invitationValidityNote', { days: fmtNum(
              (state.bundle && state.bundle.settings &&
               state.bundle.settings.invitationExpiryDays) || 7) })) +
            '</small></div>') + '</section>' +
        '<section class="card invitation-join-note"><strong>' +
        escapeHtml(t('invitationJoinNoteTitle')) + '</strong></section>' +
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
    var html = '<div class="card migration-box"><h3 class="section-title">' +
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
    var stats = (state.bundle && state.bundle.dashboard &&
      state.bundle.dashboard.stats) || {};
    var reportTypes = [
      ['student', 'reportStudent', 'reportStudentHint'],
      ['progress', 'reportProgress', 'reportProgressHint'],
      ['teacherSessions', 'reportTeacherSessions',
        'reportTeacherSessionsHint'],
      ['needsFollowUp', 'reportNeedsFollowUp', 'reportNeedsHint'],
      ['completedKhatmas', 'reportCompletedKhatmas', 'reportKhatmasHint']
    ];
    container.innerHTML =
      '<div class="report-stats">' +
      '<section class="card report-stat report-stat-green"><strong>' +
      fmtNum(stats.activeStudents || 0) + '</strong><span>' +
      escapeHtml(t('statActiveStudents')) + '</span></section>' +
      '<section class="card report-stat report-stat-cream"><strong>' +
      fmtNum(stats.needsFollowUp || 0) + '</strong><span>' +
      escapeHtml(t('statNeedsFollowUp')) + '</span></section></div>' +
      '<form id="report-filters" class="filters card report-types-box">' +
      '<h3>' + escapeHtml(t('reportTypesTitle')) + '</h3>' +
      '<div class="report-type-list" role="radiogroup" aria-label="' +
      escapeHtml(t('reportType')) + '">' +
      reportTypes.map(function (type, index) {
        return '<button type="button" class="report-type-row' +
          (index === 0 ? ' is-active' : '') + '" data-report-type="' +
          type[0] + '" role="radio" aria-checked="' +
          (index === 0 ? 'true' : 'false') + '">' +
          '<span class="drawer-icon ' +
          (index % 2 ? 'tone-cream' : 'tone-green') +
          '" aria-hidden="true">▥</span>' +
          '<span class="report-type-text"><strong>' +
          escapeHtml(t(type[1])) + '</strong><small>' +
          escapeHtml(t(type[2])) + '</small></span></button>';
      }).join('') + '</div>' +
      '<label class="visually-hidden">' + escapeHtml(t('reportType')) +
      '<select id="report-type">' +
      reportTypes.map(function (type) {
        return '<option value="' + type[0] + '">' +
          escapeHtml(t(type[1])) + '</option>';
      }).join('') + '</select></label>' +
      '<details class="advanced-filters report-advanced">' +
      '<summary>' + escapeHtml(t('advancedFilters')) + '</summary>' +
      '<div class="advanced-filter-grid">' +
      '<label>' + escapeHtml(t('reportSearch')) +
      '<input type="search" id="report-search" autocomplete="off"></label>' +
      '<label>' + escapeHtml(t('filterTeacher')) +
      '<select id="report-teacher">' + teacherOptions + '</select></label>' +
      '<label>' + escapeHtml(t('filterStatus')) +
      '<select id="report-status">' +
      '<option value="">' + escapeHtml(t('all')) + '</option>' +
      '<option value="active">' + escapeHtml(t('statusActive')) +
      '</option><option value="inactive">' +
      escapeHtml(t('statusInactive')) + '</option>' +
      '<option value="archived">' + escapeHtml(t('statusArchived')) +
      '</option></select></label>' +
      '<label>' + escapeHtml(t('dateFrom')) +
      '<input type="date" id="report-date-from"></label>' +
      '<label>' + escapeHtml(t('dateTo')) +
      '<input type="date" id="report-date-to"></label></div></details>' +
      '<div class="card-actions report-run-actions">' +
      '<button type="submit" class="btn btn-primary full-btn">' +
      escapeHtml(t('runReport')) + '</button></div></form>' +
      '<section class="card export-box"><h3>' +
      escapeHtml(t('exportShareTitle')) + '</h3><p>' +
      escapeHtml(t('exportShareHint')) + '</p>' +
      '<div class="export-actions">' +
      '<button type="button" class="btn btn-gold full-btn" ' +
      'id="report-export" disabled>' + escapeHtml(t('exportReport')) +
      '</button><button type="button" class="btn" id="report-print" ' +
      'disabled>' + escapeHtml(t('printReport')) + '</button></div>' +
      '<p class="muted export-csv-note">' + escapeHtml(t('exportCsv')) +
      '</p></section>' +
      '<div id="report-result"></div>';
    container.querySelectorAll('[data-report-type]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        $('report-type').value = btn.dataset.reportType;
        container.querySelectorAll('[data-report-type]')
          .forEach(function (item) {
            var active = item === btn;
            item.classList.toggle('is-active', active);
            item.setAttribute('aria-checked', active ? 'true' : 'false');
          });
      });
    });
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
        '<form id="settings-form" class="settings-form">' +
        '<section class="card settings-box"><h3>' +
        escapeHtml(t('settingsFollowUpTitle')) + '</h3>' +
        '<div class="form-grid">' +
        '<label>' + escapeHtml(t('followUpDaysLabel')) +
        '<input name="followUpDays" type="number" min="1" max="365" ' +
        'required value="' + escapeHtml(s.followUpDays) + '">' +
        '<span class="field-hint">' + escapeHtml(t('followUpDaysHint')) +
        '</span></label>' +
        '<label>' + escapeHtml(t('invitationExpiryDaysLabel')) +
        '<input name="invitationExpiryDays" type="number" min="1" ' +
        'max="30" required value="' +
        escapeHtml(s.invitationExpiryDays) + '">' +
        '<span class="field-hint">' +
        escapeHtml(t('invitationExpiryDaysHint')) + '</span></label>' +
        '</div></section>' +
        '<section class="card settings-appearance-box"><h3>' +
        escapeHtml(t('settingsAppearanceTitle')) + '</h3>' +
        '<div class="settings-row"><span>' + escapeHtml(t('language')) +
        '</span><select class="lang-switcher" aria-label="Language / اللغة">' +
        '<option value="ar">العربية</option>' +
        '<option value="en">English</option></select></div>' +
        '<div class="settings-row"><span>' + escapeHtml(t('darkMode')) +
        '</span><button type="button" id="settings-theme-btn" ' +
        'class="btn btn-small" aria-pressed="false"></button></div>' +
        '</section>' +
        '<p id="settings-error" class="error-text" role="alert" hidden></p>' +
        '<button type="submit" class="btn btn-primary full-btn">' +
        escapeHtml(t('saveSettings')) + '</button>' +
        '<section class="card settings-privacy-box"><p>' +
        escapeHtml(t('settingsPrivacyNote')) + '</p></section></form>';
      container.querySelectorAll('.lang-switcher').forEach(function (sel) {
        sel.value = state.lang;
        sel.addEventListener('change', function () {
          onLanguageSwitcherChange(sel.value);
        });
      });
      $('settings-theme-btn').addEventListener('click', function () {
        applyTheme(state.theme === 'dark' ? 'light' : 'dark');
      });
      applyTheme(state.theme);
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
      container.innerHTML = '<p class="results-count muted">' +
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
      '<section class="card activity-summary-box"><h3>' +
      escapeHtml(t('activitySummaryTitle')) + '</h3><p>' +
      escapeHtml(t('activitySummaryHint')) + '</p></section>' +
      '<div class="card activity-list-box">' +
      activityListHtml(activity) + '</div>';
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
    ensureOverlayGuard();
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

  function openMemorizationForm(student, sessionsOverride, prefill) {
    var sessions = sessionsOverride || (state.currentProfile &&
      state.currentProfile.memorizationSessions) || [];
    var latest = sessions[0];
    // Prefill the next Madani-mushaf page after the last recorded range
    // (direction inferred; the teacher can edit). No range yet: page 1.
    var suggestion = suggestionFor(sessions,
      latest && (latest.surahNumber || latest.lastSurahNumber),
      latest && (latest.toAyah || latest.lastAyah));
    var start = (prefill && prefill.range) || suggestion ||
      { surahNumber: 1, fromAyah: 1, toAyah: 7 };
    openModal(t('memorizationFormTitle', { name: student.fullName }), t('saveUpdate'),
      '<div class="form-grid">' +
      rangeFieldsHtml(start.surahNumber, start.fromAyah, start.toAyah) +
      suggestionHintHtml(suggestion) +
      '<p class="muted">' + escapeHtml(t('memorizationRangeHint')) + '</p>' +
      ratingFieldHtml(prefill ? prefill.rating : '') +
      '<label>' + escapeHtml(t('teacherNotes')) +
      '<textarea name="notes" maxlength="2000">' +
      escapeHtml(prefill ? prefill.notes : '') + '</textarea></label>' +
      '<p class="muted">' + escapeHtml(t('appendOnlyNote')) + '</p></div>',
      async function (form) {
        var range = readRange(form);
        var rating = form.elements.rating.value || null;
        var notes = form.elements.notes.value.trim();
        // Optimistic: close + patch bundle + render instantly; the save
        // runs in the background and its response replaces the temp entry.
        var snapshot = state.bundle
          ? JSON.stringify(state.bundle) : null;
        var tempId = 'temp-' + Date.now();
        var optimistic = {
          sessionId: tempId, studentId: student.studentId,
          teacherId: state.me.teacherId, teacherName: state.me.fullName,
          sessionDate: todayIso(), memorizedSurahNumbers: [],
          surahNumber: range.surahNumber, fromAyah: range.fromAyah,
          toAyah: range.toAyah,
          amountText: range.surahNumber + ':' + range.fromAyah + '-' +
            range.toAyah,
          lastSurahNumber: range.surahNumber, lastAyah: range.toAyah,
          notes: notes, rating: rating || '',
          createdAt: new Date().toISOString(), updatedAt: ''
        };
        var patched = patchBundleSession('memorization',
          student.studentId, optimistic, {});
        state.pendingSessionSaves++;
        closeModal();
        openStudentProfile(student.studentId);
        toast(t('sessionSaving'));
        try {
          // No date is sent: the server stamps today (Asia/Amman).
          var data = await api('addMemorizationSession', {
            studentId: student.studentId,
            surahNumber: range.surahNumber,
            fromAyah: range.fromAyah,
            toAyah: range.toAyah,
            rating: rating, notes: notes
          }, { background: true });
          if (patched && data.session) {
            patchBundleSession('memorization', student.studentId,
              data.session, { replaceId: tempId, totals: data.totals,
                activity: data.activity });
            persistBundle();
            if (state.currentView === 'student-profile' &&
                state.currentStudentId === student.studentId) {
              state.currentProfile =
                state.bundle.profiles[student.studentId];
              renderProfile(state.currentProfile);
            }
          }
          toast(data.totals
            ? t('memorizationSavedTotal',
                { count: fmtNum(data.totals.memorizedAyahs) })
            : t('memorizationSaved'));
        } catch (err) {
          // Definitive auth rejection already wiped session + cache
          // back to sign-in: never resurrect the snapshot or form.
          if (isDefinitiveAuthCode(err.code)) return;
          if (snapshot) {
            state.bundle = JSON.parse(snapshot);
            expandBundle(state.bundle);
            persistBundle();
          }
          toast(err.message);
          openStudentProfile(student.studentId);
          openMemorizationForm(student, null,
            { range: range, rating: rating, notes: notes });
        } finally {
          state.pendingSessionSaves--;
        }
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

  function openKhatmaForm(student, khatma, sessionsOverride, prefill) {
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
    var start = (prefill && prefill.range) || suggestion ||
      { surahNumber: 1, fromAyah: 1, toAyah: 7 };
    openModal(
      isUpdate
        ? t('khatmaFormTitleUpdate', { number: fmtNum(khatma.khatmaNumber) })
        : t('khatmaFormTitleNew', { name: student.fullName }),
      isUpdate ? t('saveProgress') : t('startKhatma'),
      '<div class="form-grid">' +
      rangeFieldsHtml(start.surahNumber, start.fromAyah, start.toAyah) +
      suggestionHintHtml(suggestion) +
      '<p class="muted">' + escapeHtml(t('recitationRangeHint')) + '</p>' +
      ratingFieldHtml(prefill ? prefill.rating : '') +
      '<label>' + escapeHtml(t('teacherNotes')) +
      '<textarea name="notes" maxlength="2000">' +
      escapeHtml(prefill ? prefill.notes : '') + '</textarea></label>' +
      (isUpdate ? '' : '<label class="checkbox-label">' +
        '<input type="checkbox" name="recordFirstSession" checked> ' +
        '<span>' + escapeHtml(t('recordFirstSession')) + '</span></label>') +
      '<p class="muted">' + escapeHtml(t('appendOnlyNote')) + '</p></div>',
      async function (form) {
        var range = readRange(form);
        var notes = form.elements.notes.value.trim();
        var rating = form.elements.rating.value || null;
        var recordFirst = isUpdate ||
          form.elements.recordFirstSession.checked;
        // Optimistic (see memorization form): instant close + bundle
        // patch; background save; response replaces the temp entry;
        // failure rolls back and reopens the form with the same values.
        var snapshot = state.bundle ? JSON.stringify(state.bundle) : null;
        var tempId = 'temp-' + Date.now();
        var tempKhatmaId = isUpdate ? khatma.khatmaId : 'temp-k-' + Date.now();
        var profile = state.bundle && state.bundle.profiles &&
          state.bundle.profiles[student.studentId];
        var khatmaSessions = profile
          ? profile.recitationSessions.filter(function (r) {
              return isUpdate && r.khatmaId === khatma.khatmaId;
            }) : [];
        var optimistic = {
          sessionId: tempId, khatmaId: tempKhatmaId,
          studentId: student.studentId, teacherId: state.me.teacherId,
          teacherName: state.me.fullName, sessionDate: todayIso(),
          surahNumber: range.surahNumber, ayah: range.toAyah,
          fromAyah: range.fromAyah, toAyah: range.toAyah,
          juz: Q.juzForPosition(range.surahNumber, range.toAyah),
          progressPercent: 0, notes: notes, rating: rating || '',
          createdAt: new Date().toISOString(), updatedAt: ''
        };
        var readAyahs = unionTotals(
          khatmaSessions.concat([optimistic]), 'recitation').ayahs;
        optimistic.progressPercent =
          Math.round((readAyahs / Q.TOTAL_AYAHS) * 10000) / 100;
        var optimisticKhatma = {
          khatmaId: tempKhatmaId, studentId: student.studentId,
          khatmaNumber: isUpdate ? khatma.khatmaNumber
            : ((profile ? profile.recitation.length : 0) + 1),
          status: readAyahs >= Q.TOTAL_AYAHS ? 'completed' : 'active',
          currentSurahNumber: range.surahNumber,
          currentAyah: range.toAyah, currentJuz: optimistic.juz,
          readAyahs: readAyahs,
          progressPercent: optimistic.progressPercent,
          startDate: isUpdate ? khatma.startDate : todayIso(),
          completedDate: '', lastUpdateDate: todayIso(),
          lastUpdatedByTeacherId: state.me.teacherId,
          lastUpdatedByTeacherName: state.me.fullName,
          version: isUpdate ? khatma.version + 1 : 1,
          createdAt: isUpdate ? khatma.createdAt
            : new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };
        var patched = recordFirst && patchBundleSession('recitation',
          student.studentId, optimistic,
          { khatma: optimisticKhatma,
            totals: { readAyahs: readAyahs,
              progressPercent: optimistic.progressPercent } });
        state.pendingSessionSaves++;
        closeModal();
        openStudentProfile(student.studentId);
        toast(t('sessionSaving'));
        try {
          var data = isUpdate
            ? await api('updateKhatma', {
                khatmaId: khatma.khatmaId,
                expectedVersion: khatma.version,
                surahNumber: range.surahNumber,
                fromAyah: range.fromAyah, toAyah: range.toAyah,
                rating: rating, notes: notes
              }, { background: true })
            : await api('createKhatma', {
                studentId: student.studentId,
                surahNumber: range.surahNumber,
                fromAyah: range.fromAyah, toAyah: range.toAyah,
                rating: rating, notes: notes,
                recordFirstSession: recordFirst
              }, { background: true });
          if (patched && data.session) {
            patchBundleSession('recitation', student.studentId,
              data.session, { replaceId: tempId,
                replaceKhatmaId: tempKhatmaId, khatma: data.khatma,
                totals: data.totals, activity: data.activity });
            persistBundle();
            if (state.currentView === 'student-profile' &&
                state.currentStudentId === student.studentId) {
              state.currentProfile =
                state.bundle.profiles[student.studentId];
              renderProfile(state.currentProfile);
            }
          } else if (!recordFirst) {
            state.bundleDirty = true; // new empty khatma: refetch once
          }
          toast(data.totals && data.session
            ? t('khatmaSavedTotal',
                { count: fmtNum(data.totals.readAyahs) })
            : (isUpdate ? t('khatmaSaved') : t('khatmaStarted')));
          if (!recordFirst) openStudentProfile(student.studentId);
        } catch (err) {
          // Definitive auth rejection already wiped session + cache
          // back to sign-in: never resurrect the snapshot or form.
          if (isDefinitiveAuthCode(err.code)) return;
          if (snapshot) {
            state.bundle = JSON.parse(snapshot);
            expandBundle(state.bundle);
            persistBundle();
          }
          toast(err.message);
          openStudentProfile(student.studentId);
          openKhatmaForm(student, khatma, null,
            { range: range, rating: rating, notes: notes });
        } finally {
          state.pendingSessionSaves--;
        }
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
    state.initialRoute = validHistoryRoute(window.history.state);
    if (state.initialRoute && state.initialRoute.view === 'signin') {
      state.initialRoute = null;
    }
    if ('scrollRestoration' in window.history) {
      window.history.scrollRestoration = 'manual';
    }
    window.addEventListener('popstate', onPopState);
    captureInviteToken();
    if (state.inviteToken) {
      state.initialRoute = null;
      replaceHistoryRoute({ view: 'signin', studentId: null, depth: 0,
        guard: false, scrollY: 0 });
    }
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
      // Stale-while-revalidate serves the OLD shell on the first load
      // after a deploy (?v= cannot bust the SW cache: ignoreSearch),
      // so a fix looked "still slow" until a second open. When a new
      // worker takes control, reload once to run the new shell now.
      var hadController = !!navigator.serviceWorker.controller;
      var swReloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange',
        function () {
          if (!hadController || swReloaded) return;
          swReloaded = true;
          window.location.reload();
        });
      navigator.serviceWorker.register('sw.js')
        .then(function (reg) { if (reg) reg.update(); })
        .catch(function () { /* shell only */ });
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
        navigateTo(tab.dataset.view);
      });
    });
    document.querySelectorAll('.bottom-nav-item').forEach(function (item) {
      item.addEventListener('click', function () {
        if (item.dataset.bottomView === 'more') { setDrawer(true); return; }
        navigateTo(item.dataset.bottomView);
      });
    });
    $('signout-btn').addEventListener('click', signOut);
    $('add-student-btn').addEventListener('click', function () { openStudentForm(null); });
    $('back-to-students').addEventListener('click', function () {
      if (state.historyDepth > 0) window.history.back();
      else navigateTo('students', { history: 'replace' });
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

    $('modal').addEventListener('cancel', function () {
      modalSubmitHandler = null;
    });
    showSignIn();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
