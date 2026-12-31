/*
 * Public runtime configuration for رفيق القرآن.
 *
 * Fill these two values during setup (see README.md). Both are PUBLIC by
 * design: the OAuth client ID identifies the app to Google, and the API URL
 * is the deployed Apps Script web-app endpoint. Neither is a secret.
 * NEVER put a password, API key, service-account key, or the Spreadsheet's
 * sharing settings here — authorization happens server-side in Apps Script.
 *
 * While either value is empty the app shows a setup screen and makes no
 * network calls, so it can never display fake or demo student data.
 */
window.RAFIQ_CONFIG = {
  GOOGLE_CLIENT_ID: '', // e.g. '1234567890-abcdef.apps.googleusercontent.com'
  API_URL: ''           // e.g. 'https://script.google.com/macros/s/AKfyc.../exec'
};
