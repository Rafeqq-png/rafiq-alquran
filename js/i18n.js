/*
 * Internationalization for رفيق القرآن (Rafiq Al-Qur'an).
 *
 * Arabic is the default language (RTL); English is fully supported (LTR).
 * Strings are declared once as [key, arabic, english] rows so the two
 * dictionaries can never drift apart in keys — tests/i18n.test.js still
 * verifies parity and non-empty values. Placeholders use {name} syntax and
 * are filled by createTranslator(lang)(key, params).
 *
 * UMD wrapper so Node tests can require() this file with no build step.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.I18n = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var LANGUAGES = ['ar', 'en'];
  var DEFAULT_LANGUAGE = 'ar';

  // [key, Arabic, English] — every user-facing string in the app.
  var ENTRIES = [
    ['appName', 'رفيق القرآن', 'Rafiq Al-Qur\'an'],
    ['appTagline', 'متابعة حفظ الطلاب وتلاوتهم ببساطة', 'Tracking students\' memorization and recitation'],
    ['skipToContent', 'تخطَّ إلى المحتوى', 'Skip to content'],
    ['offlineBanner', 'أنت غير متصل بالإنترنت. قد لا تُحفظ التغييرات حتى يعود الاتصال.', 'You are offline. Changes may not be saved until the connection returns.'],

    // Setup / configuration
    ['setupTitle', 'إعداد التطبيق', 'App setup'],
    ['setupLead', 'يحتاج التطبيق إلى إعدادات الاتصال قبل أن يعمل.', 'The app needs its connection settings before it can work.'],
    ['setupFillConfig', 'املأ قيمتي CLIENT_ID وAPI_URL في ملف js/config.js ثم أعد تحميل الصفحة.', 'Fill in CLIENT_ID and API_URL in js/config.js, then reload the page.'],
    ['setupSteps', 'خطوات الإعداد', 'Setup steps'],
    ['setupNoFakeData', 'لن يعرض التطبيق أي بيانات وهمية قبل اكتمال الإعداد والاتصال بالخادم.', 'The app will not show any sample data before setup is complete and the server is connected.'],
    ['configClientId', 'معرّف عميل Google (Client ID)', 'Google Client ID'],
    ['configApiUrl', 'رابط واجهة Apps Script (API URL)', 'Apps Script API URL'],

    // Sign-in and access
    ['signInLead', 'سجّل الدخول بحساب Google للمتابعة', 'Sign in with your Google account to continue'],
    ['signInWithGoogle', 'تسجيل الدخول باستخدام Google', 'Sign in with Google'],
    ['signInNote', 'الدخول بالدعوة فقط من مشرف النظام.', 'Access is by invitation from the system admin only.'],
    ['signInErrorGeneric', 'تعذّر تسجيل الدخول. حاول مرة أخرى.', 'Sign-in failed. Please try again.'],
    ['googleLoadError', 'تعذّر تحميل خدمة تسجيل الدخول من Google. تحقق من اتصالك ثم أعد المحاولة.', 'Could not load Google sign-in. Check your connection and try again.'],
    ['sessionExpired', 'انتهت جلستك. سجّل الدخول مرة أخرى.', 'Your session has expired. Please sign in again.'],
    ['signedOut', 'تم تسجيل خروجك.', 'You have been signed out.'],
    ['autoSignInTrying', 'جارٍ تسجيل دخولك تلقائياً…', 'Signing you in automatically…'],
    ['autoSignInFallback', 'إذا لم يكتمل تسجيل الدخول التلقائي، استخدم زر Google أدناه.', 'If automatic sign-in does not complete, use the Google button below.'],
    ['rememberSignInNote', 'سيتذكر هذا الجهاز حسابك لتسجيل الدخول تلقائياً عند التحديث أو إعادة الفتح، حتى تسجّل خروجك. يُحفظ رمز جلسة آمن لمدة 30 يوماً، ولا تُحفظ كلمة سر أو رمز Google.', 'This device will remember your account to sign you in automatically on refresh or reopen, until you sign out. A secure 30-day session token is stored; no password or Google token is stored.'],
    ['notInvited', 'هذا الحساب غير مدعو إلى التطبيق. تواصل مع المشرف لطلب دعوة.', 'This account has not been invited to the app. Contact the admin to request an invitation.'],
    ['accountDisabled', 'تم تعطيل حسابك. تواصل مع المشرف.', 'Your account has been disabled. Contact the admin.'],
    ['forbidden', 'ليس لديك صلاحية لتنفيذ هذا الإجراء.', 'You do not have permission to perform this action.'],
    ['welcomeName', 'مرحبًا، {name}', 'Welcome, {name}'],

    // Invitation acceptance
    ['inviteWelcomeTitle', 'مرحبًا بك في رفيق القرآن', 'Welcome to Rafiq Al-Qur\'an'],
    ['inviteWelcomeBody', 'لقد دُعيت للانضمام كمعلم. سجّل الدخول بالبريد الإلكتروني الذي وصلتك عليه الدعوة لقبولها.', 'You have been invited to join as a teacher. Sign in with the email address the invitation was sent to in order to accept it.'],
    ['inviteAccepting', 'جارٍ قبول الدعوة…', 'Accepting your invitation…'],
    ['inviteAccepted', 'تم قبول الدعوة. مرحبًا بك!', 'Invitation accepted. Welcome!'],
    ['inviteInvalid', 'رابط الدعوة غير صالح.', 'This invitation link is not valid.'],
    ['inviteRevoked', 'تم إلغاء هذه الدعوة.', 'This invitation has been revoked.'],
    ['inviteExpired', 'انتهت صلاحية هذه الدعوة. اطلب من المشرف إرسال دعوة جديدة.', 'This invitation has expired. Ask the admin to send a new one.'],
    ['inviteAlreadyAccepted', 'تم قبول هذه الدعوة من قبل.', 'This invitation has already been accepted.'],
    ['inviteEmailMismatch', 'البريد الإلكتروني الذي سجّلت الدخول به لا يطابق بريد الدعوة.', 'The email you signed in with does not match the invitation email.'],
    ['identityMismatch', 'هذا الحساب لا يطابق الحساب المسجل لهذا البريد. تواصل مع المشرف.', 'This account does not match the account registered for this email. Contact the admin.'],
    ['authUnavailable', 'تعذّر التحقق من تسجيل الدخول حالياً. حاول مرة أخرى بعد قليل.', 'Sign-in verification is temporarily unavailable. Please try again shortly.'],
    ['diagnosticToggle', 'تشخيص تسجيل الدخول (بيئة الاختبار)', 'Sign-in diagnostic (staging)'],
    ['diagnosticHint', 'عند التفعيل، تسجيل الدخول التالي يتحقق من رمز Google فقط ويعرض ملخصه دون دخول التطبيق.', 'When on, the next sign-in only verifies your Google token and shows its summary without entering the app.'],
    ['diagnosticTitle', 'نتيجة تشخيص تسجيل الدخول', 'Sign-in diagnostic result'],
    ['diagnosticSignature', 'تم التحقق من التوقيع بمفاتيح Google (JWKS)', 'Signature verified with Google keys (JWKS)'],
    ['diagnosticKid', 'معرّف المفتاح (kid)', 'Key ID (kid)'],
    ['diagnosticIssuer', 'المصدر (iss)', 'Issuer (iss)'],
    ['diagnosticAudience', 'الجمهور مطابق للتطبيق (aud)', 'Audience matches this app (aud)'],
    ['diagnosticExpiry', 'انتهاء الرمز (exp)', 'Token expiry (exp)'],
    ['diagnosticEmailVerified', 'البريد موثّق', 'Email verified'],
    ['diagnosticSub', 'معرّف الحساب (sub) مخفي جزئياً', 'Account ID (sub), masked'],
    ['diagnosticEmail', 'البريد', 'Email'],
    ['diagnosticYes', 'نعم', 'Yes'],
    ['inviteSignInPrompt', 'سجّل الدخول لقبول الدعوة', 'Sign in to accept the invitation'],

    // Language and chrome
    ['language', 'اللغة', 'Language'],
    ['arabic', 'العربية', 'Arabic'],
    ['english', 'الإنجليزية', 'English'],
    ['languageSaved', 'تم حفظ اللغة.', 'Language saved.'],
    ['signOut', 'تسجيل الخروج', 'Sign out'],
    ['installApp', 'تثبيت التطبيق', 'Install app'],
    ['navDashboard', 'لوحة المتابعة', 'Dashboard'],
    ['navHome', 'الرئيسية', 'Home'],
    ['navMore', 'المزيد', 'More'],
    ['verseLabel', 'آية من القرآن', 'Verse from the Qur’an'],
    ['hadithLabel', 'حديث شريف', 'Prophetic hadith'],
    ['navStudents', 'الطلاب', 'Students'],
    ['navTeachers', 'المعلمون', 'Teachers'],
    ['navInvitations', 'الدعوات', 'Invitations'],
    ['navActivity', 'سجل النشاط', 'Activity'],
    ['navSettings', 'الإعدادات', 'Settings'],
    ['mainNavLabel', 'التنقل الرئيسي', 'Main navigation'],
    ['menuLabel', 'القائمة', 'Menu'],
    ['darkMode', 'الوضع الليلي', 'Dark mode'],
    ['lightMode', 'الوضع النهاري', 'Light mode'],
    ['installHint', 'ثبّت التطبيق على شاشتك الرئيسية ليفتح بضغطة واحدة.', 'Install the app on your home screen to open it with one tap.'],
    ['installIosHint', 'للتثبيت على آيفون: اضغط زر المشاركة ثم «إضافة إلى الشاشة الرئيسية».', 'To install on iPhone: tap Share, then “Add to Home Screen”.'],
    ['filterAll', 'الكل', 'All'],
    ['filterNeedsFollowUp', 'يحتاج متابعة', 'Needs follow-up'],
    ['filterArchive', 'المؤرشفون', 'Archived'],
    ['quickMemorize', 'إضافة حفظ', 'Add memorization'],
    ['quickRecite', 'إضافة تلاوة', 'Add recitation'],
    ['lastFollowUp', 'آخر متابعة', 'Last follow-up'],
    ['memorizationTotalTitle', 'الحفظ · المجموع الكلي', 'Memorization · Total'],
    ['khatmaTotalTitle', 'التلاوة · الختمة الحالية', 'Recitation · Current khatma'],
    ['ayahsCount', '{count} آية', '{count} ayahs'],
    ['completedSurahsCount', '{count} سور مكتملة', '{count} surahs complete'],
    ['lastPositionShort', 'آخر موضع: {position}', 'Last position: {position}'],
    ['lastReadShort', 'آخر ما قرأ: {position}', 'Last read: {position}'],
    ['addMemorizationNext', '+ إضافة حفظ · التالي: {range}', '+ Add memorization · Next: {range}'],
    ['addRecitationNext', '+ إضافة تلاوة · التالي: {range}', '+ Add recitation · Next: {range}'],
    ['editSession', 'تعديل', 'Edit'],
    ['deleteSession', 'حذف', 'Delete'],
    ['editMemorizationTitle', 'تعديل جلسة حفظ — {name}', 'Edit memorization session — {name}'],
    ['editRecitationTitle', 'تعديل جلسة تلاوة — {name}', 'Edit recitation session — {name}'],
    ['deleteSessionTitle', 'حذف هذه الجلسة؟', 'Delete this session?'],
    ['deleteSessionBody', 'ستُحذف جلسة «{range}» ويُعاد حساب المجموع. يبقى الحذف مسجلاً في سجل النشاط.', 'The session “{range}” will be deleted and the total recalculated. The deletion stays in the activity log.'],
    ['deleteSessionConfirm', 'نعم، احذف', 'Yes, delete'],
    ['sessionDeletedToast', 'تم حذف الجلسة · المجموع صار {count} آية', 'Session deleted · total is now {count} ayahs'],
    ['sessionEditedToast', 'تم تعديل الجلسة · المجموع صار {count} آية', 'Session updated · total is now {count} ayahs'],
    ['sessionSaving', 'جارٍ حفظ الجلسة…', 'Saving session…'],
    ['memorizationSavedTotal', 'تم حفظ الجلسة · مجموع الحفظ صار {count} آية', 'Session saved · memorization total is now {count} ayahs'],
    ['khatmaSavedTotal', 'تم حفظ الجلسة · قرأ في الختمة {count} آية', 'Session saved · {count} ayahs read in this khatma'],
    ['ratingLabel', 'تقييم الجلسة (اختياري)', 'Session rating (optional)'],
    ['ratingExcellent', 'ممتاز', 'Excellent'],
    ['ratingGood', 'جيد', 'Good'],
    ['ratingNeedsReview', 'يحتاج مراجعة', 'Needs review'],
    ['activityMemorizationSessionUpdated', 'عُدّلت جلسة حفظ', 'Memorization session edited'],
    ['activityMemorizationSessionDeleted', 'حُذفت جلسة حفظ', 'Memorization session deleted'],
    ['activityRecitationSessionUpdated', 'عُدّلت جلسة تلاوة', 'Recitation session edited'],
    ['activityRecitationSessionDeleted', 'حُذفت جلسة تلاوة', 'Recitation session deleted'],
    ['fieldRating', 'تقييم الجلسة', 'Session rating'],
    ['fieldDeletedAt', 'حذف الجلسة', 'Session deletion'],
    ['retry', 'إعادة المحاولة', 'Retry'],
    ['close', 'إغلاق', 'Close'],
    ['cancel', 'إلغاء', 'Cancel'],
    ['save', 'حفظ', 'Save'],
    ['confirm', 'تأكيد', 'Confirm'],
    ['loading', 'جارٍ التحميل…', 'Loading…'],

    // Dashboard
    ['dashboardTitle', 'لوحة المتابعة', 'Dashboard'],
    ['dashboardSubtitle', 'نظرة سريعة على الطلاب والمتابعة', 'A quick view of students and follow-up'],
    ['statTotalStudents', 'إجمالي الطلاب', 'Total students'],
    ['statTotalTeachers', 'إجمالي المعلمين', 'Total teachers'],
    ['statActiveStudents', 'الطلاب النشطون', 'Active students'],
    ['statNeedsFollowUp', 'يحتاجون إلى متابعة', 'Need follow-up'],
    ['quickSearchTitle', 'بحث سريع', 'Quick search'],
    ['quickSearchLabel', 'ابحث عن طالب بالاسم', 'Search for a student by name'],
    ['quickSearchPlaceholder', 'ابحث عن طالب', 'Search for a student'],
    ['search', 'بحث', 'Search'],
    ['needsFollowUpTitle', 'طلاب يحتاجون إلى متابعة', 'Students needing follow-up'],
    ['needsFollowUpHint', 'طلاب نشطون لم تُحدَّث بياناتهم منذ {days} يومًا أو أكثر.', 'Active students not updated for {days} days or more.'],
    ['needsFollowUpEmpty', 'كل الطلاب تمت متابعتهم', 'All students are followed up'],
    ['recentUpdates', 'آخر التحديثات', 'Recent updates'],
    ['recentSessionsTitle', 'آخر الجلسات', 'Recent sessions'],
    ['recentSessionsEmpty', 'لا توجد جلسات مسجلة بعد.', 'No sessions recorded yet.'],
    ['sessionKindMemorization', 'حفظ', 'Memorization'],
    ['sessionKindRecitation', 'تلاوة', 'Recitation'],

    // Students list and filters
    ['studentsTitle', 'الطلاب', 'Students'],
    ['addStudent', 'إضافة طالب', 'Add student'],
    ['filterSearchLabel', 'البحث بالاسم', 'Search by name'],
    ['filterSearchPlaceholder', 'ابحث باسم الطالب', 'Search by student name'],
    ['filterTeacher', 'الأستاذ (له جلسات مع الطالب)', 'Teacher (has sessions with the student)'],
    ['allTeachers', 'كل المعلمين', 'All teachers'],
    ['filterStatus', 'الحالة', 'Status'],
    ['all', 'الكل', 'All'],
    ['statusActive', 'نشط', 'Active'],
    ['statusInactive', 'غير نشط', 'Inactive'],
    ['filterSort', 'الترتيب', 'Sort by'],
    ['sortNameAsc', 'الاسم (أ–ي)', 'Name (A–Z)'],
    ['sortNameDesc', 'الاسم (ي–أ)', 'Name (Z–A)'],
    ['sortRecent', 'الأحدث تحديثًا', 'Most recently updated'],
    ['sortOldestUpdate', 'الأقدم تحديثًا', 'Least recently updated'],
    ['filterStale', 'يحتاجون إلى متابعة فقط', 'Needing follow-up only'],
    ['studentsEmpty', 'لا يوجد طلاب مطابقون.', 'No matching students.'],
    ['resultsCount', 'عدد النتائج: {count}', 'Results: {count}'],
    ['loadingStudents', 'جارٍ تحميل الطلاب…', 'Loading students…'],
    ['loadingDashboard', 'جارٍ تحميل لوحة المتابعة…', 'Loading dashboard…'],
    ['loadingProfile', 'جارٍ تحميل ملف الطالب…', 'Loading student profile…'],
    ['loadingTeachers', 'جارٍ تحميل المعلمين…', 'Loading teachers…'],
    ['loadingActivity', 'جارٍ تحميل سجل النشاط…', 'Loading activity…'],
    ['loadingInvitations', 'جارٍ تحميل الدعوات…', 'Loading invitations…'],

    // Student profile
    ['backToStudents', 'رجوع للطلاب', 'Back to students'],
    ['followingTeachers', 'الأساتذة المتابعون', 'Following teachers'],
    ['noFollowingTeachers', 'لا جلسات بعد', 'No sessions yet'],
    ['lastUpdate', 'آخر تحديث', 'Last update'],
    ['lastUpdatedBy', 'آخر تحديث بواسطة {name}', 'Last updated by {name}'],
    ['byTeacher', 'بواسطة {name}', 'By {name}'],
    ['studentLabel', 'الطالب: {name}', 'Student: {name}'],
    ['changedFields', 'الحقول المعدّلة', 'Changed fields'],
    ['memorizationLabel', 'الحفظ', 'Memorization'],
    ['memorizationNone', 'لا توجد تحديثات حفظ بعد', 'No memorization updates yet'],
    ['khatmaCurrent', 'الختمة الحالية', 'Current khatma'],
    ['khatmaNone', 'لا توجد ختمة جارية', 'No khatma in progress'],
    ['needsFollowUpBadge', 'يحتاج إلى متابعة', 'Needs follow-up'],
    ['needsFollowUpNoUpdates', 'لا توجد تحديثات بعد', 'No updates yet'],
    ['daysAgo', 'قبل {days} يومًا', '{days} days ago'],
    ['today', 'اليوم', 'Today'],
    ['yesterday', 'أمس', 'Yesterday'],
    ['profileId', 'الرقم التعريفي', 'ID'],
    ['age', 'العمر', 'Age'],
    ['schoolGrade', 'الصف الدراسي', 'School grade'],
    ['registrationDate', 'تاريخ التسجيل', 'Registration date'],
    ['generalNotes', 'ملاحظات عامة', 'General notes'],
    ['editStudent', 'تعديل بيانات الطالب', 'Edit student'],

    // Memorization
    ['memorizationTitle', 'الحفظ', 'Memorization'],
    ['addMemorization', 'إضافة حفظ', 'Add memorization'],
    ['memorizationEmpty', 'لا توجد تحديثات حفظ مسجلة بعد.', 'No memorization updates recorded yet.'],
    ['memorizationUpdateFallback', 'تحديث حفظ', 'Memorization update'],
    ['lastPosition', 'آخر موضع وصل إليه', 'Last position reached'],
    ['memorizedSurahs', 'السور المحفوظة', 'Memorized surahs'],
    ['memorizationRangeLabel', 'سورة {surah}: الآيات {from}–{to}', 'Surah {surah}: ayahs {from}–{to}'],
    ['notes', 'ملاحظات', 'Notes'],

    // Khatmas
    ['khatmasTitle', 'الختمات', 'Khatmas'],
    ['addKhatma', 'بدء ختمة جديدة', 'Start a new khatma'],
    ['khatmasEmpty', 'لا توجد ختمات مسجلة بعد.', 'No khatmas recorded yet.'],
    ['khatmaNumber', 'الختمة رقم {number}', 'Khatma #{number}'],
    ['khatmaCompletedBadge', 'مكتملة', 'Completed'],
    ['recordProgress', 'تسجيل تلاوة', 'Record recitation'],
    ['khatmaReadAyahs', 'قرأ في هذه الختمة: {count} آية', 'Read in this khatma: {count} ayahs'],
    ['lastRead', 'آخر ما قرأ', 'Last read'],
    ['recitationRangeHint', 'اكتب ما قرأه الطالب: السورة ومن آية إلى آية، بأي ترتيب. يُسجَّل تاريخ اليوم تلقائياً ويُحدَّث مجموع الختمة دون حساب المكرر مرتين.', 'Write what the student read: surah, from ayah to ayah, in any order. Today\'s date is recorded automatically and the khatma total updates without double-counting repeats.'],
    ['nextPageSuggestion', 'المقترح التالي: صفحة {page} من مصحف المدينة', 'Suggested next: page {page} of the Madani mushaf'],
    ['nextPageSuggestionBackward', 'المقترح التالي (بالعكس): صفحة {page} من مصحف المدينة', 'Suggested next (backwards): page {page} of the Madani mushaf'],
    ['completeKhatma', 'إتمام الختمة', 'Complete khatma'],
    ['currentPosition', 'الموضع الحالي', 'Current position'],
    ['juzLabel', 'الجزء {juz}', 'Juz {juz}'],
    ['progressOfAyahs', '{percent}٪ من آيات القرآن', '{percent}% of the Qur\'an\'s ayahs'],
    ['startedOn', 'تاريخ البدء', 'Started on'],
    ['completedOn', 'تاريخ الإتمام', 'Completed on'],

    // Teachers
    ['teachersTitle', 'المعلمون', 'Teachers'],
    ['inviteTeacher', 'دعوة معلم', 'Invite a teacher'],
    ['teachersAdminOnlyNote', 'يمكن للمشرف فقط دعوة المعلمين وتعديل حساباتهم.', 'Only the admin can invite teachers and edit their accounts.'],
    ['roleAdmin', 'مشرف', 'Admin'],
    ['roleTeacher', 'معلم', 'Teacher'],
    ['email', 'البريد الإلكتروني', 'Email'],
    ['studentsFollowedCount', 'عدد الطلاب الذين تابعهم', 'Students followed'],
    ['studentsFollowed', 'الطلاب الذين تابعهم', 'Students followed'],
    ['noStudentsFollowed', 'لا يوجد طلاب تابعهم بعد', 'No students followed yet'],
    ['editAccount', 'تعديل الحساب', 'Edit account'],

    // Invitations (admin)
    ['invitationsTitle', 'الدعوات', 'Invitations'],
    ['invitationsAdminOnlyNote', 'يمكن للمشرف فقط إرسال الدعوات وإلغاؤها.', 'Only the admin can send and revoke invitations.'],
    ['inviteFormTitle', 'دعوة معلم جديد', 'Invite a new teacher'],
    ['inviteEmailLabel', 'البريد الإلكتروني للمعلم', 'Teacher email'],
    ['inviteNameLabel', 'اسم المعلم (اختياري)', 'Teacher name (optional)'],
    ['inviteRoleLabel', 'الدور', 'Role'],
    ['sendInvitation', 'إرسال الدعوة', 'Send invitation'],
    ['invitationsEmpty', 'لا توجد دعوات بعد.', 'No invitations yet.'],
    ['invitationStatusPending', 'قيد الانتظار', 'Pending'],
    ['invitationStatusAccepted', 'مقبولة', 'Accepted'],
    ['invitationStatusRevoked', 'ملغاة', 'Revoked'],
    ['invitationStatusExpired', 'منتهية الصلاحية', 'Expired'],
    ['invitedBy', 'أرسلها', 'Invited by'],
    ['expiresOn', 'تنتهي في', 'Expires on'],
    ['sentCount', 'أُرسلت {count} مرة', 'Sent {count} time(s)'],
    ['lastSent', 'آخر إرسال', 'Last sent'],
    ['revokeInvitation', 'إلغاء الدعوة', 'Revoke invitation'],
    ['resendInvitation', 'إعادة إرسال الدعوة', 'Resend invitation'],
    ['invitationSent', 'تم إرسال الدعوة.', 'Invitation sent.'],
    ['invitationResent', 'تمت إعادة إرسال الدعوة.', 'Invitation resent.'],
    ['invitationRevokedDone', 'تم إلغاء الدعوة.', 'Invitation revoked.'],
    ['invitationEmailFailed', 'تعذّر إرسال بريد الدعوة. تحقق من العنوان وحاول مرة أخرى.', 'Could not send the invitation email. Check the address and try again.'],
    ['confirmRevokeTitle', 'إلغاء الدعوة؟', 'Revoke this invitation?'],
    ['bootstrapToggle', 'تهيئة المدير الأول', 'First-admin setup'],
    ['bootstrapHint', 'للمدير الأول فقط: أدخل رمز التهيئة لمرة واحدة الذي ولّده مالك النظام، ثم سجّل الدخول بحساب Google الخاص بالمدير. لا يُحفظ الرمز في الجهاز.', 'First admin only: enter the one-time setup code generated by the system owner, then sign in with the admin Google account. The code is never stored on this device.'],
    ['bootstrapCodeLabel', 'رمز التهيئة', 'Setup code'],
    ['bootstrapNameLabel', 'اسم المدير (اختياري)', 'Admin name (optional)'],
    ['bootstrapDone', 'تمت تهيئة حساب المدير.', 'Admin account set up.'],
    ['errorBootstrapDenied', 'تعذّرت تهيئة المدير. تحقق من الحساب ورمز التهيئة.', 'Admin setup failed. Check the account and setup code.'],
    ['errorBootstrapAlreadyDone', 'يوجد مدير نظام نشط أصلاً.', 'An active admin already exists.'],
    ['migrationTitle', 'ترحيل السجلات القديمة', 'Legacy record migration'],
    ['migrationHint', 'سجلات الأساتذة غير المرتبطة بحساب Google. أرسل دعوة ترحيل لكل سجل ليربط صاحبه حسابه بنفسه مع الحفاظ على سجله وتاريخه.', 'Teacher records not yet linked to a Google account. Send each a migration invitation so its owner links their own account, preserving the record and its history.'],
    ['migrationEmpty', 'لا توجد سجلات غير مرتبطة.', 'No unlinked records.'],
    ['migrationDuplicates', 'بريد مكرر يمنع الترحيل حتى يُعالج:', 'Duplicate email blocking migration until resolved:'],
    ['sendMigrationInvitation', 'إرسال دعوة ترحيل', 'Send migration invitation'],
    ['migrationInvitationSent', 'تم إرسال دعوة الترحيل.', 'Migration invitation sent.'],
    ['migrationKind', 'دعوة ترحيل سجل قديم', 'Legacy migration invitation'],
    ['errorMigrationDuplicateEmail', 'يوجد أكثر من سجل بهذا البريد. عالج التكرار أولاً.', 'More than one record uses this email. Resolve the duplicate first.'],
    ['errorMigrationAlreadyBound', 'هذا السجل مرتبط بحساب Google أصلاً.', 'This record is already linked to a Google account.'],
    ['activityAdminBootstrapped', 'هُيّئ حساب المدير الأول', 'First admin set up'],
    ['activityMigrationInvitationCreated', 'أُنشئت دعوة ترحيل', 'Migration invitation created'],
    ['activityTeacherMigrationBound', 'رُبط سجل قديم بحساب Google', 'Legacy record linked to Google account'],
    ['confirmRevokeBody', 'سيتم إلغاء الدعوة المرسلة إلى {email} ولن يتمكن صاحبها من استخدام رابطها.', 'The invitation sent to {email} will be revoked and its link will no longer work.'],

    // Activity log
    ['activityTitle', 'سجل النشاط', 'Activity log'],
    ['activityEmpty', 'لا يوجد نشاط مسجل بعد.', 'No activity recorded yet.'],
    ['activityStudentCreated', 'أُضيف طالب', 'Student added'],
    ['activityStudentUpdated', 'حُدّثت بيانات طالب', 'Student updated'],
    ['activityMemorizationAdded', 'أُضيف تحديث حفظ', 'Memorization update added'],
    ['activityKhatmaCreated', 'بُدئت ختمة', 'Khatma started'],
    ['activityKhatmaUpdated', 'حُدّث تقدم ختمة', 'Khatma progress updated'],
    ['activityKhatmaCompleted', 'أُتمّت ختمة', 'Khatma completed'],
    ['activityTeacherUpdated', 'حُدّث حساب معلم', 'Teacher account updated'],
    ['activityTeacherActivated', 'فُعّل حساب معلم', 'Teacher account activated'],
    ['activityTeacherDeactivated', 'عُطّل حساب معلم', 'Teacher account deactivated'],
    ['activityInvitationCreated', 'أُنشئت دعوة', 'Invitation created'],
    ['activityInvitationRevoked', 'أُلغيت دعوة', 'Invitation revoked'],
    ['activityInvitationResent', 'أُعيد إرسال دعوة', 'Invitation resent'],
    ['activityInvitationAccepted', 'قُبلت دعوة', 'Invitation accepted'],

    // Field labels (changed-field lists, forms)
    ['fieldFullName', 'الاسم الكامل', 'Full name'],
    ['fieldAge', 'العمر', 'Age'],
    ['fieldSchoolGrade', 'الصف الدراسي', 'School grade'],
    ['fieldRegistrationDate', 'تاريخ التسجيل', 'Registration date'],
    ['fieldStatus', 'الحالة', 'Status'],
    ['fieldGeneralNotes', 'ملاحظات عامة', 'General notes'],
    ['fieldEmail', 'البريد الإلكتروني', 'Email'],
    ['fieldRole', 'الدور', 'Role'],
    ['fieldCurrentSurahNumber', 'سورة الموضع الحالي', 'Current surah'],
    ['fieldCurrentAyah', 'آية الموضع الحالي', 'Current ayah'],
    ['fieldAmountText', 'مقدار الحفظ', 'Amount memorized'],
    ['fieldSurahNumber', 'السورة', 'Surah'],
    ['fieldFromAyah', 'من آية', 'From ayah'],
    ['fieldToAyah', 'إلى آية', 'To ayah'],
    ['fieldLastSurahNumber', 'آخر سورة', 'Last surah'],
    ['fieldLastAyah', 'آخر آية', 'Last ayah'],
    ['fieldPreferredLanguage', 'اللغة المفضلة', 'Preferred language'],
    ['fieldKhatmaNumber', 'رقم الختمة', 'Khatma number'],
    ['fieldProgressPercent', 'نسبة التقدم (٪)', 'Progress (%)'],
    ['fieldExpiresAt', 'تاريخ انتهاء الصلاحية', 'Expiry date'],
    ['fieldLastSentAt', 'آخر إرسال', 'Last sent'],
    ['fieldAcceptedAt', 'تاريخ القبول', 'Accepted on'],
    ['fieldRevokedAt', 'تاريخ الإلغاء', 'Revoked on'],
    ['fieldNoChange', 'دون تغيير', 'No change'],

    // Qur'an positions
    ['surahLabel', 'سورة {name}', 'Surah {name}'],
    ['ayahLabel', 'الآية {ayah}', 'Ayah {ayah}'],
    ['positionLabel', 'سورة {surah}، الآية {ayah}', 'Surah {surah}, ayah {ayah}'],
    ['surahOption', '{number}. {name} ({count} آية)', '{number}. {name} ({count} ayahs)'],
    ['ayahHint', 'سورة {name} فيها {count} آية.', 'Surah {name} has {count} ayahs.'],

    // Validation
    ['fullNameRequired', 'الاسم الكامل مطلوب.', 'Full name is required.'],
    ['studentNameRequired', 'اسم الطالب مطلوب.', 'Student name is required.'],
    ['teacherNameRequired', 'اسم المعلم مطلوب.', 'Teacher name is required.'],
    ['emailRequired', 'البريد الإلكتروني مطلوب.', 'Email is required.'],
    ['invalidEmail', 'أدخل بريدًا إلكترونيًا صالحًا.', 'Enter a valid email address.'],
    ['invalidSurahList', 'قائمة السور غير صالحة. أدخل أرقامًا بين 1 و114 أو نطاقات مثل 78-114.', 'Invalid surah list. Enter numbers from 1 to 114 or ranges such as 78-114.'],
    ['invalidAyah', 'الآية غير صالحة: سورة {name} فيها {count} آية.', 'Invalid ayah: Surah {name} has {count} ayahs.'],
    ['amountRequired', 'مقدار الحفظ مطلوب.', 'The amount memorized is required.'],

    // Student form
    ['addStudentTitle', 'إضافة طالب جديد', 'Add a new student'],
    ['editStudentTitle', 'تعديل بيانات الطالب', 'Edit student'],
    ['saveChanges', 'حفظ التغييرات', 'Save changes'],
    ['addStudentSubmit', 'إضافة الطالب', 'Add student'],
    ['studentAdded', 'تمت إضافة الطالب.', 'Student added.'],
    ['studentSaved', 'تم حفظ بيانات الطالب.', 'Student saved.'],
    ['nameLabel', 'الاسم', 'Name'],
    ['optionalLabel', 'اختياري', 'Optional'],

    // Memorization form
    ['memorizationFormTitle', 'تحديث حفظ — {name}', 'Memorization update — {name}'],
    ['amountLabel', 'مقدار الحفظ الجديد', 'Amount newly memorized'],
    ['amountPlaceholder', 'مثال: صفحة واحدة', 'e.g. one page'],
    ['memorizedSurahsLabel', 'السور المحفوظة', 'Memorized surahs'],
    ['memorizedSurahsHint', 'أدخل أرقام السور مفصولة بفواصل أو نطاقًا مثل 78-114.', 'Enter surah numbers separated by commas, or a range such as 78-114.'],
    ['surahField', 'السورة', 'Surah'],
    ['ayahField', 'الآية', 'Ayah'],
    ['fromAyahField', 'من آية', 'From ayah'],
    ['toAyahField', 'إلى آية', 'To ayah'],
    ['memorizationRangeHint', 'اختر السورة ثم من آية إلى آية، ويُسجَّل تاريخ اليوم تلقائياً ويُحدَّث مجموع الحفظ.', 'Choose the surah, then from ayah to ayah. Today\'s date is recorded automatically and the memorization total is updated.'],
    ['invalidAyahRange', 'آية البداية يجب أن تكون قبل آية النهاية أو مساوية لها.', 'The from-ayah must be before or equal to the to-ayah.'],
    ['updateDate', 'تاريخ التحديث', 'Update date'],
    ['teacherNotes', 'ملاحظات المعلم', 'Teacher notes'],
    ['appendOnlyNote', 'تُسجَّل الجلسة بتاريخ اليوم. يمكنك تعديلها أو حذفها لاحقاً عند الخطأ، ويُسجَّل ذلك في سجل النشاط.', 'The session is recorded with today\'s date. You can edit or delete it later if needed; changes are logged in the activity history.'],
    ['saveUpdate', 'حفظ التحديث', 'Save update'],
    ['memorizationSaved', 'تم حفظ تحديث الحفظ.', 'Memorization update saved.'],

    // Khatma form
    ['khatmaFormTitleNew', 'ختمة جديدة — {name}', 'New khatma — {name}'],
    ['khatmaFormTitleUpdate', 'تسجيل تلاوة — الختمة رقم {number}', 'Record recitation — khatma #{number}'],
    ['startKhatma', 'بدء الختمة', 'Start khatma'],
    ['saveProgress', 'حفظ التقدم', 'Save progress'],
    ['khatmaStartDate', 'تاريخ بدء الختمة', 'Khatma start date'],
    ['khatmaPreview', 'الجزء {juz} — {percent}٪ من القرآن', 'Juz {juz} — {percent}% of the Qur\'an'],
    ['khatmaPreviewInvalid', 'اختر سورة وآية صالحتين لعرض التقدم.', 'Choose a valid surah and ayah to preview progress.'],
    ['khatmaStarted', 'تم بدء الختمة.', 'Khatma started.'],
    ['khatmaSaved', 'تم حفظ تقدم الختمة.', 'Khatma progress saved.'],
    ['completeKhatmaTitle', 'إتمام الختمة رقم {number}؟', 'Complete khatma #{number}?'],
    ['completeKhatmaBody', 'سيتم تسجيل هذه الختمة كمكتملة. لا يمكن التراجع عن هذا الإجراء.', 'This khatma will be recorded as completed. This cannot be undone.'],
    ['completeKhatmaConfirm', 'نعم، إتمام الختمة', 'Yes, complete it'],
    ['khatmaCompletedToast', 'مبارك! تم إتمام الختمة.', 'Congratulations! The khatma is complete.'],

    // Teacher form
    ['teacherFormTitle', 'تعديل حساب المعلم', 'Edit teacher account'],
    ['teacherEmailImmutableHint', 'لا يمكن تغيير البريد الإلكتروني بعد إنشاء الحساب.', 'The email address cannot be changed after the account is created.'],
    ['accountStatus', 'حالة الحساب', 'Account status'],
    ['statusDisabled', 'معطّل', 'Disabled'],
    ['teacherSaved', 'تم حفظ حساب المعلم.', 'Teacher account saved.'],
    ['invitationFormNamePlaceholder', 'مثال: أحمد محمد', 'e.g. Ahmed Mohamed'],

    // Settings
    ['settingsTitle', 'الإعدادات', 'Settings'],
    ['followUpDaysLabel', 'أيام اعتبار الطالب بحاجة إلى متابعة', 'Days before a student needs follow-up'],
    ['followUpDaysHint', 'يُعدّ الطالب النشط بحاجة إلى متابعة إذا لم يُحدَّث منذ هذا العدد من الأيام.', 'An active student needs follow-up if they have not been updated for this many days.'],
    ['settingsSaved', 'تم حفظ الإعدادات.', 'Settings saved.'],
    ['invitationExpiryDaysLabel', 'أيام صلاحية دعوة الأستاذ', 'Invitation expiry (days)'],
    ['invitationExpiryDaysHint', 'تنتهي صلاحية رابط الدعوة بعد هذا العدد من الأيام (1–30).', 'Invitation links expire after this many days (1–30).'],
    ['settingsAdminOnlyNote', 'يمكن لمدير النظام فقط تعديل إعدادات النظام.', 'Only the admin can change system settings.'],
    ['loadingSettings', 'جارٍ تحميل الإعدادات…', 'Loading settings…'],
    ['navReports', 'التقارير', 'Reports'],
    ['statusArchived', 'مؤرشف', 'Archived'],
    ['statArchivedStudents', 'الطلاب المؤرشفون', 'Archived students'],
    ['archiveStudent', 'أرشفة الطالب', 'Archive student'],
    ['unarchiveStudent', 'إلغاء الأرشفة', 'Unarchive student'],
    ['archiveConfirmTitle', 'أرشفة الطالب؟', 'Archive this student?'],
    ['archiveConfirmBody', 'سيُخفى {name} من القوائم الافتراضية وقائمة يحتاج متابعة، وتبقى كل جلساته وسجلاته محفوظة. لا يُحذف أي شيء.', '{name} will be hidden from default lists and the needs-follow-up list, while all sessions and history are kept. Nothing is deleted.'],
    ['unarchiveConfirmTitle', 'إلغاء أرشفة الطالب؟', 'Unarchive this student?'],
    ['unarchiveConfirmBody', 'سيعود {name} إلى القوائم الافتراضية بحالة نشط.', '{name} will return to the default lists as active.'],
    ['studentArchivedToast', 'تمت أرشفة الطالب.', 'Student archived.'],
    ['studentUnarchivedToast', 'تم إلغاء أرشفة الطالب.', 'Student unarchived.'],
    ['activityStudentArchived', 'أُرشف طالب', 'Student archived'],
    ['activityStudentUnarchived', 'أُلغيت أرشفة طالب', 'Student unarchived'],
    ['activityMemorizationSessionAdded', 'سُجّلت جلسة حفظ', 'Memorization session recorded'],
    ['activityRecitationSessionAdded', 'سُجّلت جلسة تلاوة', 'Recitation session recorded'],
    ['activitySettingsUpdated', 'حُدّثت إعدادات النظام', 'System settings updated'],
    ['fieldFollowUpDays', 'مدة المتابعة (أيام)', 'Follow-up period (days)'],
    ['fieldInvitationExpiryDays', 'مدة صلاحية الدعوة (أيام)', 'Invitation expiry (days)'],

    // Achievement profile + per-teacher progress
    ['achievementTitle', 'ملف إنجاز الطالب', 'Student achievement'],
    ['memorizedSurahCount', 'عدد السور المحفوظة', 'Memorized surahs'],
    ['memorizedAyahs', 'مجموع الآيات المحفوظة', 'Total memorized ayahs'],
    ['memorizedPercent', 'نسبة الحفظ من القرآن', 'Memorization % of the Qur\'an'],
    ['memorizedAjzaApprox', 'الأجزاء المحفوظة (تقريبي)', 'Memorized ajza (approx.)'],
    ['fullyMemorizedAjza', 'أجزاء كاملة محفوظة', 'Fully memorized ajza'],
    ['totalAmount', 'مقدار الحفظ الإجمالي', 'Total memorization amount'],
    ['completedKhatmasCount', 'ختمات التلاوة المكتملة', 'Completed recitation khatmas'],
    ['lastMemorizationPosition', 'آخر موضع في الحفظ', 'Last memorization position'],
    ['lastRecitationPosition', 'آخر موضع في التلاوة', 'Last recitation position'],
    ['totalSessions', 'عدد جلسات المتابعة', 'Follow-up sessions'],
    ['memorizationSessionsCount', 'جلسات الحفظ', 'Memorization sessions'],
    ['recitationSessionsCount', 'جلسات التلاوة', 'Recitation sessions'],
    ['sessionCountLabel', 'الجلسات', 'Sessions'],
    ['perTeacherTitle', 'التقدم مع كل أستاذ', 'Progress with each teacher'],
    ['profileHistory', 'سجل الطالب', 'Student history'],
    ['perTeacherEmpty', 'لا توجد جلسات مسجلة بعد.', 'No sessions recorded yet.'],
    ['lastSessionDate', 'آخر جلسة', 'Last session'],
    ['timelineTitle', 'سجل التطور عبر الزمن', 'Progress timeline'],
    ['timelineEmpty', 'لا توجد جلسات بعد لبناء سجل التطور.', 'No sessions yet for a timeline.'],
    ['sessionDate', 'تاريخ الجلسة', 'Session date'],
    ['recitationSessionsTitle', 'جلسات التلاوة', 'Recitation sessions'],
    ['recitationSessionsEmpty', 'لا توجد جلسات تلاوة مسجلة بعد.', 'No recitation sessions recorded yet.'],
    ['recordFirstSession', 'تسجيل هذه القراءة كأول جلسة تلاوة', 'Record this reading as the first recitation session'],
    ['recitationAyahs', 'آيات مقروءة', 'Ayahs read'],

    // Reports
    ['reportsTitle', 'التقارير', 'Reports'],
    ['reportType', 'نوع التقرير', 'Report type'],
    ['reportStudent', 'تقرير شامل لكل طالب', 'Comprehensive student report'],
    ['reportProgress', 'تقدم الحفظ والتلاوة', 'Memorization & recitation progress'],
    ['reportTeacherSessions', 'جلسات كل أستاذ', 'Teacher sessions'],
    ['reportNeedsFollowUp', 'الطلاب الذين يحتاجون متابعة', 'Students needing follow-up'],
    ['reportCompletedKhatmas', 'الختمات المكتملة', 'Completed khatmas'],
    ['reportSearch', 'بحث في التقرير', 'Search the report'],
    ['dateFrom', 'من تاريخ', 'From date'],
    ['dateTo', 'إلى تاريخ', 'To date'],
    ['runReport', 'عرض التقرير', 'Run report'],
    ['exportCsv', 'تصدير CSV', 'Export CSV'],
    ['printReport', 'طباعة', 'Print'],
    ['reportEmpty', 'لا توجد نتائج لهذا التقرير.', 'No results for this report.'],
    ['loadingReport', 'جارٍ إعداد التقرير…', 'Preparing the report…'],
    ['reportGeneratedAt', 'أُنشئ التقرير في {date}', 'Report generated {date}'],
    ['colStudentName', 'اسم الطالب', 'Student name'],
    ['colTeacherName', 'اسم الأستاذ', 'Teacher name'],
    ['colStatus', 'الحالة', 'Status'],
    ['colAge', 'العمر', 'Age'],
    ['colSchoolGrade', 'الصف الدراسي', 'School grade'],
    ['colRegistrationDate', 'تاريخ التسجيل', 'Registration date'],
    ['colLastActivity', 'آخر نشاط', 'Last activity'],
    ['colFollowingTeachers', 'الأساتذة المتابعون', 'Following teachers'],
    ['colDaysSinceUpdate', 'أيام منذ آخر تحديث', 'Days since last update'],
    ['colMemorizedSurahs', 'سور محفوظة', 'Memorized surahs'],
    ['colMemorizedAyahs', 'آيات محفوظة', 'Memorized ayahs'],
    ['colMemorizedAjza', 'أجزاء محفوظة (تقريبي)', 'Memorized ajza (approx.)'],
    ['colMemorizedPercent', 'نسبة الحفظ ٪', 'Memorization %'],
    ['colTotalAmount', 'مقدار الحفظ', 'Memorization amount'],
    ['colLastMemorization', 'آخر موضع حفظ', 'Last memorization position'],
    ['colCompletedKhatmas', 'ختمات مكتملة', 'Completed khatmas'],
    ['colLastRecitation', 'آخر موضع تلاوة', 'Last recitation position'],
    ['colLastRecitationReadAyahs', 'آيات الختمة المقروءة', 'Khatma ayahs read'],
    ['colJuz', 'الجزء', 'Juz'],
    ['colProgress', 'نسبة الإنجاز ٪', 'Progress %'],
    ['colMemorizationSessions', 'جلسات حفظ', 'Memorization sessions'],
    ['colRecitationSessions', 'جلسات تلاوة', 'Recitation sessions'],
    ['colTotalSessions', 'إجمالي الجلسات', 'Total sessions'],
    ['colSessionType', 'نوع الجلسة', 'Session type'],
    ['colSessionDate', 'تاريخ الجلسة', 'Session date'],
    ['colPosition', 'الموضع', 'Position'],
    ['colNotes', 'ملاحظات', 'Notes'],
    ['colKhatmaNumber', 'رقم الختمة', 'Khatma #'],
    ['colStartDate', 'تاريخ البدء', 'Start date'],
    ['colCompletedDate', 'تاريخ الإتمام', 'Completed date'],
    ['colLastTeacher', 'آخر أستاذ', 'Last teacher'],
    ['sessionTypeMemorization', 'حفظ', 'Memorization'],
    ['sessionTypeRecitation', 'تلاوة', 'Recitation'],

    // Approved soft-box design (2027-01-01)
    ['signInTagline', 'متابعة حفظ وتلاوة الطلاب', 'Track student memorization and recitation'],
    ['signInVerseText', '﴿وَقُل رَّبِّ زِدْنِي عِلْمًا﴾', '“My Lord, increase me in knowledge.”'],
    ['signInVerseSource', 'سورة طه · الآية 114', 'Surah Ta-Ha · Verse 114'],
    ['signInBoxTitle', 'دخول المعلمين', 'Teacher sign-in'],
    ['sessionRememberedBox', 'جلستك تبقى مسجلة على جهازك', 'Your session stays signed in on this device'],
    ['sessionRememberedHint', 'وتقدر تسجل خروج بأي وقت من المزيد', 'You can sign out any time from More'],
    ['dashboardWelcome', 'أهلًا {name}', 'Hello {name}'],
    ['dashboardWelcomeSummary', '{students} طالب · {teachers} معلم · {needs} يحتاج متابعة', '{students} students · {teachers} teachers · {needs} need follow-up'],
    ['allFollowedUp', 'كل الطلاب تمت متابعتهم', 'All students are followed up'],
    ['viewAll', 'عرض الكل', 'View all'],
    ['advancedFilters', 'تصفية متقدمة', 'Advanced filters'],
    ['addNewStudent', 'إضافة طالب جديد', 'Add a new student'],
    ['activeTeachersSummary', '{count} معلم نشط', '{count} active teachers'],
    ['allTeachersFollowAll', 'كل المعلمين يتابعون كل الطلاب', 'All teachers follow all students'],
    ['inviteNewTeacherHint', 'تصله دعوة بالإيميل وينضم بعد تسجيل الدخول', 'They receive an email invitation and join after signing in'],
    ['sendInviteShort', 'إرسال دعوة', 'Send invitation'],
    ['teacherPermissionsTitle', 'صلاحيات المعلم', 'Teacher permissions'],
    ['teacherPermissionsBody', 'يشاهد الطلاب ويسجل الحفظ والتلاوة، ولا يدير المعلمين أو الإعدادات', 'Can view students and record memorization and recitation, but cannot manage teachers or settings'],
    ['reportTypesTitle', 'أنواع التقارير', 'Report types'],
    ['reportStudentHint', 'الحفظ والتلاوة والجلسات', 'Memorization, recitation and sessions'],
    ['reportProgressHint', 'حسب الطالب والأستاذ', 'By student and teacher'],
    ['reportTeacherSessionsHint', 'عدد الجلسات وآخر نشاط', 'Session counts and latest activity'],
    ['reportNeedsHint', 'من تأخرت متابعتهم', 'Students whose follow-up is overdue'],
    ['reportKhatmasHint', 'الختمات المنتهية وتواريخها', 'Finished khatmas and their dates'],
    ['exportShareTitle', 'تصدير ومشاركة', 'Export and share'],
    ['exportShareHint', 'ملف إكسل أو طباعة التقرير', 'Excel file or print the report'],
    ['exportReport', 'تصدير التقرير', 'Export report'],
    ['moreInvitationsHint', 'دعوة معلمين جدد', 'Invite new teachers'],
    ['moreActivityHint', 'آخر العمليات بالتطبيق', 'Latest app activity'],
    ['moreSettingsHint', 'المتابعة والدعوات', 'Follow-up and invitations'],
    ['moreLanguageHint', 'العربية / English', 'Arabic / English'],
    ['moreThemeHint', 'فاتح الآن', 'Currently light'],
    ['moreThemeDarkHint', 'ليلي الآن', 'Currently dark'],
    ['moreInstallHint', 'على الشاشة الرئيسية', 'On the home screen'],
    ['profileTitle', 'ملف الطالب', 'Student profile'],
    ['followUpBoxTitle', 'المتابعة', 'Follow-up'],
    ['lastSessionBoxTitle', 'آخر جلسة', 'Latest session'],
    ['allSessions', 'كل الجلسات', 'All sessions'],
    ['details', 'التفاصيل', 'Details'],
    ['settingsFollowUpTitle', 'المتابعة والدعوات', 'Follow-up and invitations'],
    ['settingsAppearanceTitle', 'المظهر واللغة', 'Appearance and language'],
    ['settingsPrivacyNote', 'بيانات الطلاب محفوظة بقاعدة بياناتك الخاصة ولا تظهر إلا للمعلمين المدعوين', 'Student data stays in your private database and is shown only to invited teachers'],
    ['saveSettings', 'حفظ الإعدادات', 'Save settings'],
    ['pendingInvitationsTitle', 'دعوات بانتظار القبول', 'Invitations awaiting acceptance'],
    ['noPendingInvitations', 'لا توجد دعوات معلقة', 'No pending invitations'],
    ['pendingInvitationsHint', 'ستظهر هنا بعد إرسال أول دعوة', 'They will appear here after the first invitation'],
    ['invitationValidityNote', 'الرابط صالح {days} أيام ويُستخدم مرة واحدة', 'The link is valid for {days} days and can be used once'],
    ['invitationJoinNoteTitle', 'المعلم ينضم فقط إذا سجل دخول بنفس البريد الذي وصلته الدعوة', 'A teacher joins only by signing in with the invited email'],
    ['activitySummaryTitle', 'آخر العمليات', 'Latest activity'],
    ['activitySummaryHint', 'كل إضافة أو تعديل مسجل باسم المعلم ووقته', 'Every addition or edit is recorded with the teacher and time'],
    ['reportSearchPlaceholder', 'اسم الطالب أو المعلم', 'Student or teacher name'],
    ['exportReportFile', 'تصدير ملف', 'Export file'],
    ['appearanceTitle', 'المظهر', 'Appearance'],

    // Errors (mirroring server error codes)
    ['errorOffline', 'أنت غير متصل بالإنترنت. تحقق من اتصالك وحاول مرة أخرى.', 'You are offline. Check your connection and try again.'],
    ['errorBadResponse', 'استجابة غير متوقعة من الخادم.', 'Unexpected response from the server.'],
    ['errorNetwork', 'تعذّر الاتصال بالخادم. حاول مرة أخرى.', 'Could not reach the server. Please try again.'],
    ['errorVersionConflict', 'عدّل شخص آخر هذه البيانات أثناء عملك. حدّث الصفحة وحاول مرة أخرى.', 'Someone else changed this data while you were working. Refresh and try again.'],
    ['errorServer', 'حدث خطأ في الخادم. حاول مرة أخرى لاحقًا.', 'A server error occurred. Please try again later.'],
    ['errorValidation', 'بعض البيانات غير صالحة. راجع الحقول وحاول مرة أخرى.', 'Some data is invalid. Review the fields and try again.'],
    ['errorNotFound', 'العنصر المطلوب غير موجود.', 'The requested item was not found.'],
    ['errorConfigMissing', 'إعدادات التطبيق غير مكتملة. راجع ملف الإعدادات.', 'App configuration is incomplete. Check the config file.'],
    ['errorUnknownAction', 'إجراء غير معروف.', 'Unknown action.'],
    ['errorBadRequest', 'طلب غير صالح.', 'Invalid request.'],
    ['errorUnauthenticated', 'يلزم تسجيل الدخول للمتابعة.', 'You need to sign in to continue.'],
    ['errorTokenExpired', 'انتهت صلاحية جلستك. سجّل الدخول مرة أخرى.', 'Your session has expired. Please sign in again.'],
    ['errorInvitationAlreadyTeacher', 'هذا البريد مسجل بالفعل كمعلم.', 'This email is already registered as a teacher.'],
    ['errorInvitationAlreadyPending', 'توجد دعوة قيد الانتظار لهذا البريد بالفعل.', 'A pending invitation already exists for this email.'],
    ['errorInvitationNotPending', 'هذه الدعوة ليست قيد الانتظار.', 'This invitation is not pending.'],
    ['errorEmailSendFailed', 'تعذّر إرسال بريد الدعوة.', 'Could not send the invitation email.'],
    ['errorGeneric', 'حدث خطأ غير متوقع. حاول مرة أخرى.', 'An unexpected error occurred. Please try again.']
  ];

  var DICTIONARIES = { ar: {}, en: {} };
  ENTRIES.forEach(function (row) {
    DICTIONARIES.ar[row[0]] = row[1];
    DICTIONARIES.en[row[0]] = row[2];
  });

  // Maps data field names (as stored / sent by the API) to label keys,
  // for rendering changed-field lists in the activity log.
  var FIELD_LABEL_KEYS = {
    fullName: 'fieldFullName',
    age: 'fieldAge',
    schoolGrade: 'fieldSchoolGrade',
    registrationDate: 'fieldRegistrationDate',
    status: 'fieldStatus',
    generalNotes: 'fieldGeneralNotes',
    email: 'fieldEmail',
    role: 'fieldRole',
    currentSurahNumber: 'fieldCurrentSurahNumber',
    currentAyah: 'fieldCurrentAyah',
    amountText: 'fieldAmountText',
    lastSurahNumber: 'fieldLastSurahNumber',
    lastAyah: 'fieldLastAyah',
    preferredLanguage: 'fieldPreferredLanguage',
    khatmaNumber: 'fieldKhatmaNumber',
    progressPercent: 'fieldProgressPercent',
    expiresAt: 'fieldExpiresAt',
    lastSentAt: 'fieldLastSentAt',
    acceptedAt: 'fieldAcceptedAt',
    revokedAt: 'fieldRevokedAt'
  };

  function isSupported(lang) {
    return LANGUAGES.indexOf(lang) !== -1;
  }

  /** Normalize any input to a supported language, defaulting to Arabic. */
  function normalizeLanguage(lang) {
    return isSupported(lang) ? lang : DEFAULT_LANGUAGE;
  }

  function directionFor(lang) {
    return normalizeLanguage(lang) === 'ar' ? 'rtl' : 'ltr';
  }

  /** BCP 47 locale for Intl formatting; Arabic keeps Latin digits. */
  function localeFor(lang) {
    return normalizeLanguage(lang) === 'ar' ? 'ar-u-nu-latn' : 'en';
  }

  function interpolate(template, params) {
    if (!params) return template;
    return template.replace(/\{(\w+)\}/g, function (match, name) {
      return Object.prototype.hasOwnProperty.call(params, name) && params[name] != null
        ? String(params[name])
        : match;
    });
  }

  /**
   * Build a translator t(key, params) for one language.
   * Lookup order: requested language -> Arabic (default) -> the key itself,
   * so a missing string is visible in the UI instead of blank.
   * Unsupported languages fall back to Arabic entirely.
   */
  function createTranslator(lang) {
    var language = normalizeLanguage(lang);
    function t(key, params) {
      var template = DICTIONARIES[language][key];
      if (template == null) template = DICTIONARIES[DEFAULT_LANGUAGE][key];
      if (template == null) return key;
      return interpolate(template, params);
    }
    t.language = language;
    t.direction = directionFor(language);
    t.locale = localeFor(language);
    return t;
  }

  /** One-off translation without keeping a translator around. */
  function translate(lang, key, params) {
    return createTranslator(lang)(key, params);
  }

  return {
    LANGUAGES: LANGUAGES,
    DEFAULT_LANGUAGE: DEFAULT_LANGUAGE,
    DICTIONARIES: DICTIONARIES,
    FIELD_LABEL_KEYS: FIELD_LABEL_KEYS,
    isSupported: isSupported,
    normalizeLanguage: normalizeLanguage,
    directionFor: directionFor,
    localeFor: localeFor,
    createTranslator: createTranslator,
    translate: translate
  };
});
