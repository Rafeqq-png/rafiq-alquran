/*
 * Qur'an reference data — single source of truth for the frontend and tests.
 * Surahs are in mushaf order with ayah counts summing to exactly 6236.
 * The Apps Script backend carries the same ayah counts (see docs/schema.md)
 * and re-validates every position server-side; never trust the client.
 * UMD wrapper so Node tests can require() this file with no build step.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.QuranData = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var TOTAL_AYAHS = 6236;

  // Standard English transliteration names, in mushaf order (index 0 = surah 1).
  var NAMES_EN = [
    'Al-Fatihah', 'Al-Baqarah', 'Aal-e-Imran', 'An-Nisa', "Al-Ma'idah", "Al-An'am",
    "Al-A'raf", 'Al-Anfal', 'At-Tawbah', 'Yunus', 'Hud', 'Yusuf', "Ar-Ra'd",
    'Ibrahim', 'Al-Hijr', 'An-Nahl', 'Al-Isra', 'Al-Kahf', 'Maryam', 'Ta-Ha',
    'Al-Anbiya', 'Al-Hajj', "Al-Mu'minun", 'An-Nur', 'Al-Furqan', "Ash-Shu'ara",
    'An-Naml', 'Al-Qasas', 'Al-Ankabut', 'Ar-Rum', 'Luqman', 'As-Sajdah',
    'Al-Ahzab', 'Saba', 'Fatir', 'Ya-Sin', 'As-Saffat', 'Sad', 'Az-Zumar',
    'Ghafir', 'Fussilat', 'Ash-Shura', 'Az-Zukhruf', 'Ad-Dukhan', 'Al-Jathiyah',
    'Al-Ahqaf', 'Muhammad', 'Al-Fath', 'Al-Hujurat', 'Qaf', 'Adh-Dhariyat',
    'At-Tur', 'An-Najm', 'Al-Qamar', 'Ar-Rahman', "Al-Waqi'ah", 'Al-Hadid',
    'Al-Mujadila', 'Al-Hashr', 'Al-Mumtahanah', 'As-Saff', "Al-Jumu'ah",
    'Al-Munafiqun', 'At-Taghabun', 'At-Talaq', 'At-Tahrim', 'Al-Mulk', 'Al-Qalam',
    'Al-Haqqah', "Al-Ma'arij", 'Nuh', 'Al-Jinn', 'Al-Muzzammil', 'Al-Muddaththir',
    'Al-Qiyamah', 'Al-Insan', 'Al-Mursalat', 'An-Naba', "An-Nazi'at", 'Abasa',
    'At-Takwir', 'Al-Infitar', 'Al-Mutaffifin', 'Al-Inshiqaq', 'Al-Buruj',
    'At-Tariq', "Al-A'la", 'Al-Ghashiyah', 'Al-Fajr', 'Al-Balad', 'Ash-Shams',
    'Al-Layl', 'Ad-Duha', 'Ash-Sharh', 'At-Tin', 'Al-Alaq', 'Al-Qadr',
    'Al-Bayyinah', 'Az-Zalzalah', "Al-A'diyat", "Al-Qari'ah", 'At-Takathur',
    'Al-Asr', 'Al-Humazah', 'Al-Fil', 'Quraysh', "Al-Ma'un", 'Al-Kawthar',
    'Al-Kafirun', 'An-Nasr', 'Al-Masad', 'Al-Ikhlas', 'Al-Falaq', 'An-Nas'
  ];

  // [number, Arabic name, ayah count] in mushaf order.
  var SURAHS = [
    [1,'الفاتحة',7],[2,'البقرة',286],[3,'آل عمران',200],[4,'النساء',176],
    [5,'المائدة',120],[6,'الأنعام',165],[7,'الأعراف',206],[8,'الأنفال',75],
    [9,'التوبة',129],[10,'يونس',109],[11,'هود',123],[12,'يوسف',111],
    [13,'الرعد',43],[14,'إبراهيم',52],[15,'الحجر',99],[16,'النحل',128],
    [17,'الإسراء',111],[18,'الكهف',110],[19,'مريم',98],[20,'طه',135],
    [21,'الأنبياء',112],[22,'الحج',78],[23,'المؤمنون',118],[24,'النور',64],
    [25,'الفرقان',77],[26,'الشعراء',227],[27,'النمل',93],[28,'القصص',88],
    [29,'العنكبوت',69],[30,'الروم',60],[31,'لقمان',34],[32,'السجدة',30],
    [33,'الأحزاب',73],[34,'سبأ',54],[35,'فاطر',45],[36,'يس',83],
    [37,'الصافات',182],[38,'ص',88],[39,'الزمر',75],[40,'غافر',85],
    [41,'فصلت',54],[42,'الشورى',53],[43,'الزخرف',89],[44,'الدخان',59],
    [45,'الجاثية',37],[46,'الأحقاف',35],[47,'محمد',38],[48,'الفتح',29],
    [49,'الحجرات',18],[50,'ق',45],[51,'الذاريات',60],[52,'الطور',49],
    [53,'النجم',62],[54,'القمر',55],[55,'الرحمن',78],[56,'الواقعة',96],
    [57,'الحديد',29],[58,'المجادلة',22],[59,'الحشر',24],[60,'الممتحنة',13],
    [61,'الصف',14],[62,'الجمعة',11],[63,'المنافقون',11],[64,'التغابن',18],
    [65,'الطلاق',12],[66,'التحريم',12],[67,'الملك',30],[68,'القلم',52],
    [69,'الحاقة',52],[70,'المعارج',44],[71,'نوح',28],[72,'الجن',28],
    [73,'المزمل',20],[74,'المدثر',56],[75,'القيامة',40],[76,'الإنسان',31],
    [77,'المرسلات',50],[78,'النبأ',40],[79,'النازعات',46],[80,'عبس',42],
    [81,'التكوير',29],[82,'الانفطار',19],[83,'المطففين',36],[84,'الانشقاق',25],
    [85,'البروج',22],[86,'الطارق',17],[87,'الأعلى',19],[88,'الغاشية',26],
    [89,'الفجر',30],[90,'البلد',20],[91,'الشمس',15],[92,'الليل',21],
    [93,'الضحى',11],[94,'الشرح',8],[95,'التين',8],[96,'العلق',19],
    [97,'القدر',5],[98,'البينة',8],[99,'الزلزلة',8],[100,'العاديات',11],
    [101,'القارعة',11],[102,'التكاثر',8],[103,'العصر',3],[104,'الهمزة',9],
    [105,'الفيل',5],[106,'قريش',4],[107,'الماعون',7],[108,'الكوثر',3],
    [109,'الكافرون',6],[110,'النصر',3],[111,'المسد',5],[112,'الإخلاص',4],
    [113,'الفلق',5],[114,'الناس',6]
  ].map(function (row, index) {
    return { number: row[0], name: row[1], nameEn: NAMES_EN[index], ayahCount: row[2] };
  });

  // Standard Madani mushaf juz' start positions: [juz, surah, ayah].
  var JUZ_STARTS = [
    [1,1,1],[2,2,142],[3,2,253],[4,3,93],[5,4,24],[6,4,148],[7,5,82],
    [8,6,111],[9,7,88],[10,8,41],[11,9,93],[12,11,6],[13,12,53],
    [14,15,1],[15,17,1],[16,18,75],[17,21,1],[18,23,1],[19,25,21],
    [20,27,56],[21,29,46],[22,33,31],[23,36,28],[24,39,32],[25,41,47],
    [26,46,1],[27,51,31],[28,58,1],[29,67,1],[30,78,1]
  ].map(function (row) { return { juz: row[0], surah: row[1], ayah: row[2] }; });


  // Madani mushaf (King Fahd Complex, 604 pages) page starts:
  // PAGE_STARTS[i] is the first ayah of page i+1, as [surah, ayah].
  // Source: Tanzil Quran Metadata v1.0 (CC BY), <pages> section,
  // https://tanzil.net/res/text/metadata/quran-data.xml
  // (SHA-256 8867c1d88191472adec9db694b3cd9f135b1a2ef580574d32cf888dcb22c5c7a,
  // fetched 2026-12-31). Spot checks: p1=1:1, p2=2:1, p3=2:6, p22=2:142
  // (juz 2), p50=3:1, p293=18:1, p440=36:1, p562=67:1, p582=78:1
  // (juz 30), p604=112:1. This is the sole page-boundary reference for
  // the "next page" suggestion; the server does not need it (it only
  // validates ranges), so it lives in the frontend data only.
  var PAGE_STARTS = [
    '1:1,2:1,2:6,2:17,2:25,2:30,2:38,2:49,2:58,2:62,2:70,2:77',
    '2:84,2:89,2:94,2:102,2:106,2:113,2:120,2:127,2:135,2:142,2:146,2:154',
    '2:164,2:170,2:177,2:182,2:187,2:191,2:197,2:203,2:211,2:216,2:220,2:225',
    '2:231,2:234,2:238,2:246,2:249,2:253,2:257,2:260,2:265,2:270,2:275,2:282',
    '2:283,3:1,3:10,3:16,3:23,3:30,3:38,3:46,3:53,3:62,3:71,3:78',
    '3:84,3:92,3:101,3:109,3:116,3:122,3:133,3:141,3:149,3:154,3:158,3:166',
    '3:174,3:181,3:187,3:195,4:1,4:7,4:12,4:15,4:20,4:24,4:27,4:34',
    '4:38,4:45,4:52,4:60,4:66,4:75,4:80,4:87,4:92,4:95,4:102,4:106',
    '4:114,4:122,4:128,4:135,4:141,4:148,4:155,4:163,4:171,4:176,5:3,5:6',
    '5:10,5:14,5:18,5:24,5:32,5:37,5:42,5:46,5:51,5:58,5:65,5:71',
    '5:77,5:83,5:90,5:96,5:104,5:109,5:114,6:1,6:9,6:19,6:28,6:36',
    '6:45,6:53,6:60,6:69,6:74,6:82,6:91,6:95,6:102,6:111,6:119,6:125',
    '6:132,6:138,6:143,6:147,6:152,6:158,7:1,7:12,7:23,7:31,7:38,7:44',
    '7:52,7:58,7:68,7:74,7:82,7:88,7:96,7:105,7:121,7:131,7:138,7:144',
    '7:150,7:156,7:160,7:164,7:171,7:179,7:188,7:196,8:1,8:9,8:17,8:26',
    '8:34,8:41,8:46,8:53,8:62,8:70,9:1,9:7,9:14,9:21,9:27,9:32',
    '9:37,9:41,9:48,9:55,9:62,9:69,9:73,9:80,9:87,9:94,9:100,9:107',
    '9:112,9:118,9:123,10:1,10:7,10:15,10:21,10:26,10:34,10:43,10:54,10:62',
    '10:71,10:79,10:89,10:98,10:107,11:6,11:13,11:20,11:29,11:38,11:46,11:54',
    '11:63,11:72,11:82,11:89,11:98,11:109,11:118,12:5,12:15,12:23,12:31,12:38',
    '12:44,12:53,12:64,12:70,12:79,12:87,12:96,12:104,13:1,13:6,13:14,13:19',
    '13:29,13:35,13:43,14:6,14:11,14:19,14:25,14:34,14:43,15:1,15:16,15:32',
    '15:52,15:71,15:91,16:7,16:15,16:27,16:35,16:43,16:55,16:65,16:73,16:80',
    '16:88,16:94,16:103,16:111,16:119,17:1,17:8,17:18,17:28,17:39,17:50,17:59',
    '17:67,17:76,17:87,17:97,17:105,18:5,18:16,18:21,18:28,18:35,18:46,18:54',
    '18:62,18:75,18:84,18:98,19:1,19:12,19:26,19:39,19:52,19:65,19:77,19:96',
    '20:13,20:38,20:52,20:65,20:77,20:88,20:99,20:114,20:126,21:1,21:11,21:25',
    '21:36,21:45,21:58,21:73,21:82,21:91,21:102,22:1,22:6,22:16,22:24,22:31',
    '22:39,22:47,22:56,22:65,22:73,23:1,23:18,23:28,23:43,23:60,23:75,23:90',
    '23:105,24:1,24:11,24:21,24:28,24:32,24:37,24:44,24:54,24:59,24:62,25:3',
    '25:12,25:21,25:33,25:44,25:56,25:68,26:1,26:20,26:40,26:61,26:84,26:112',
    '26:137,26:160,26:184,26:207,27:1,27:14,27:23,27:36,27:45,27:56,27:64,27:77',
    '27:89,28:6,28:14,28:22,28:29,28:36,28:44,28:51,28:60,28:71,28:78,28:85',
    '29:7,29:15,29:24,29:31,29:39,29:46,29:53,29:64,30:6,30:16,30:25,30:33',
    '30:42,30:51,31:1,31:12,31:20,31:29,32:1,32:12,32:21,33:1,33:7,33:16',
    '33:23,33:31,33:36,33:44,33:51,33:55,33:63,34:1,34:8,34:15,34:23,34:32',
    '34:40,34:49,35:4,35:12,35:19,35:31,35:39,35:45,36:13,36:28,36:41,36:55',
    '36:71,37:1,37:25,37:52,37:77,37:103,37:127,37:154,38:1,38:17,38:27,38:43',
    '38:62,38:84,39:6,39:11,39:22,39:32,39:41,39:48,39:57,39:68,39:75,40:8',
    '40:17,40:26,40:34,40:41,40:50,40:59,40:67,40:78,41:1,41:12,41:21,41:30',
    '41:39,41:47,42:1,42:11,42:16,42:23,42:32,42:45,42:52,43:11,43:23,43:34',
    '43:48,43:61,43:74,44:1,44:19,44:40,45:1,45:14,45:23,45:33,46:6,46:15',
    '46:21,46:29,47:1,47:12,47:20,47:30,48:1,48:10,48:16,48:24,48:29,49:5',
    '49:12,50:1,50:16,50:36,51:7,51:31,51:52,52:15,52:32,53:1,53:27,53:45',
    '54:7,54:28,54:50,55:17,55:41,55:68,56:17,56:51,56:77,57:4,57:12,57:19',
    '57:25,58:1,58:7,58:12,58:22,59:4,59:10,59:17,60:1,60:6,60:12,61:6',
    '62:1,62:9,63:5,64:1,64:10,65:1,65:6,66:1,66:8,67:1,67:13,67:27',
    '68:16,68:43,69:9,69:35,70:11,70:40,71:11,72:1,72:14,73:1,73:20,74:18',
    '74:48,75:20,76:6,76:26,77:20,78:1,78:31,79:16,80:1,81:1,82:1,83:7',
    '83:35,85:1,86:1,87:16,89:1,89:24,91:1,92:15,95:1,97:1,98:8,100:10',
    '103:1,106:1,109:1,112:1'
  ].join(',').split(',').map(function (pair) {
    var parts = pair.split(':');
    return [Number(parts[0]), Number(parts[1])];
  });
  var TOTAL_PAGES = 604;

  // Cumulative ayahs before each surah (index 0 = before Al-Fatiha).
  var CUMULATIVE = [0];
  SURAHS.forEach(function (s) { CUMULATIVE.push(CUMULATIVE[CUMULATIVE.length - 1] + s.ayahCount); });

  function getSurah(number) {
    var n = Number(number);
    if (!Number.isInteger(n) || n < 1 || n > 114) return null;
    return SURAHS[n - 1];
  }

  function isValidPosition(surah, ayah) {
    var s = getSurah(surah);
    var a = Number(ayah);
    return !!s && Number.isInteger(a) && a >= 1 && a <= s.ayahCount;
  }

  /** 1-based global ayah index, or null for an invalid position. */
  function ayahIndex(surah, ayah) {
    if (!isValidPosition(surah, ayah)) return null;
    return CUMULATIVE[Number(surah) - 1] + Number(ayah);
  }

  /** Exact khatma progress: position reached out of 6236 ayahs, 2 decimals. */
  function progressPercent(surah, ayah) {
    var idx = ayahIndex(surah, ayah);
    if (idx === null) return null;
    return Math.round((idx / TOTAL_AYAHS) * 10000) / 100;
  }

  function juzForPosition(surah, ayah) {
    var idx = ayahIndex(surah, ayah);
    if (idx === null) return null;
    var current = 1;
    for (var i = 0; i < JUZ_STARTS.length; i++) {
      var start = JUZ_STARTS[i];
      if (ayahIndex(start.surah, start.ayah) <= idx) current = start.juz;
      else break;
    }
    return current;
  }


  /** Position {surah, ayah} for a 1-based global ayah index, or null. */
  function positionForIndex(index) {
    var idx = Number(index);
    if (!Number.isInteger(idx) || idx < 1 || idx > TOTAL_AYAHS) return null;
    var surah = 1;
    while (surah < 114 && CUMULATIVE[surah] < idx) surah++;
    return { surah: surah, ayah: idx - CUMULATIVE[surah - 1] };
  }

  /** Madani mushaf page (1-604) containing a position, or null. */
  function pageForPosition(surah, ayah) {
    var idx = ayahIndex(surah, ayah);
    if (idx === null) return null;
    var lo = 0, hi = PAGE_STARTS.length - 1;
    while (lo < hi) {
      var mid = Math.ceil((lo + hi) / 2);
      if (ayahIndex(PAGE_STARTS[mid][0], PAGE_STARTS[mid][1]) <= idx) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }

  /**
   * First/last ayah of a Madani page: {page, start:{surah,ayah},
   * end:{surah,ayah}}, or null. A page may span surah boundaries
   * (e.g. page 604 is 112:1-114:6).
   */
  function pageRange(page) {
    var p = Number(page);
    if (!Number.isInteger(p) || p < 1 || p > TOTAL_PAGES) return null;
    var start = PAGE_STARTS[p - 1];
    var endIndex = p < TOTAL_PAGES
      ? ayahIndex(PAGE_STARTS[p][0], PAGE_STARTS[p][1]) - 1
      : TOTAL_AYAHS;
    return {
      page: p,
      start: { surah: start[0], ayah: start[1] },
      end: positionForIndex(endIndex)
    };
  }

  /**
   * Suggest the next one-page range after the most recent session.
   * sessions: newest-first [{surahNumber, fromAyah, toAyah}] (legacy
   * rows without a range are ignored). No sequence is imposed: the
   * direction is inferred from the last two distinct ranges (a student
   * working backwards from Juz 'Amma keeps going backwards); with a
   * single session it is forward, unless that range ends at 114:6.
   * The suggestion runs from the continuation point (the ayah after /
   * before the last range) to the end / start of its Madani page,
   * clipped to one surah because entry is one surah range at a time —
   * so in the normal page-a-time flow it is exactly the next page.
   * Returns {surahNumber, fromAyah, toAyah, page, direction} or null
   * when there is nothing to continue from / the Qur'an is finished
   * in that direction. The teacher can always edit the suggestion.
   */
  function nextPageSuggestion(sessions) {
    var ranges = (sessions || []).filter(function (m) {
      return m && isValidPosition(m.surahNumber, m.fromAyah) &&
        isValidPosition(m.surahNumber, m.toAyah) &&
        Number(m.fromAyah) <= Number(m.toAyah);
    }).map(function (m) {
      return {
        surah: Number(m.surahNumber),
        from: Number(m.fromAyah), to: Number(m.toAyah),
        startIdx: ayahIndex(m.surahNumber, m.fromAyah),
        endIdx: ayahIndex(m.surahNumber, m.toAyah)
      };
    });
    if (!ranges.length) return null;
    var latest = ranges[0];
    var direction = 'forward';
    for (var i = 1; i < ranges.length; i++) {
      if (ranges[i].startIdx !== latest.startIdx ||
          ranges[i].endIdx !== latest.endIdx) {
        direction = latest.startIdx < ranges[i].startIdx ||
          (latest.startIdx === ranges[i].startIdx &&
            latest.endIdx < ranges[i].endIdx)
          ? 'backward' : 'forward';
        break;
      }
    }
    if (ranges.length === 1 && latest.endIdx === TOTAL_AYAHS) {
      direction = 'backward';
    }
    var contIdx = direction === 'forward'
      ? latest.endIdx + 1 : latest.startIdx - 1;
    var cont = positionForIndex(contIdx);
    if (!cont) return null;
    var page = pageForPosition(cont.surah, cont.ayah);
    var range = pageRange(page);
    var surahCount = getSurah(cont.surah).ayahCount;
    if (direction === 'forward') {
      return {
        surahNumber: cont.surah, fromAyah: cont.ayah,
        toAyah: range.end.surah === cont.surah ? range.end.ayah : surahCount,
        page: page, direction: direction
      };
    }
    return {
      surahNumber: cont.surah,
      fromAyah: range.start.surah === cont.surah ? range.start.ayah : 1,
      toAyah: cont.ayah,
      page: page, direction: direction
    };
  }

  /** Convert Arabic-Indic digits (٠١٢…) to ASCII so teachers can type either. */
  function normalizeDigits(text) {
    return String(text == null ? '' : text)
      .replace(/[٠-٩]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); })
      .replace(/[۰-۹]/g, function (d) { return String(d.charCodeAt(0) - 0x06F0); });
  }

  /**
   * Parse a memorized-surahs field such as "112, 113, 114" or "78-114"
   * into a sorted, de-duplicated array of surah numbers (mushaf order).
   * Returns null on any invalid token so the caller can show an error.
   */
  function parseSurahList(text) {
    var cleaned = normalizeDigits(text).trim();
    if (!cleaned) return [];
    var result = {};
    var parts = cleaned.split(/[,،\s]+/).filter(Boolean);
    for (var i = 0; i < parts.length; i++) {
      var range = parts[i].match(/^(\d{1,3})[-–](\d{1,3})$/);
      if (range) {
        var from = Number(range[1]), to = Number(range[2]);
        if (!getSurah(from) || !getSurah(to) || from > to) return null;
        for (var n = from; n <= to; n++) result[n] = true;
      } else if (/^\d{1,3}$/.test(parts[i])) {
        var num = Number(parts[i]);
        if (!getSurah(num)) return null;
        result[num] = true;
      } else {
        return null;
      }
    }
    return Object.keys(result).map(Number).sort(function (a, b) { return a - b; });
  }

  /**
   * Surah name in the requested language: lang 'en' gives the English
   * transliteration (nameEn); anything else gives the Arabic name.
   * Unknown numbers fall back to String(number), as surahNames always has.
   */
  function surahName(number, lang) {
    var s = getSurah(number);
    if (!s) return String(number);
    return lang === 'en' ? s.nameEn : s.name;
  }

  function surahNames(numbers, lang) {
    return (numbers || []).map(function (n) { return surahName(n, lang); });
  }

  return {
    TOTAL_AYAHS: TOTAL_AYAHS,
    TOTAL_PAGES: TOTAL_PAGES,
    SURAHS: SURAHS,
    JUZ_STARTS: JUZ_STARTS,
    PAGE_STARTS: PAGE_STARTS,
    getSurah: getSurah,
    isValidPosition: isValidPosition,
    ayahIndex: ayahIndex,
    progressPercent: progressPercent,
    juzForPosition: juzForPosition,
    positionForIndex: positionForIndex,
    pageForPosition: pageForPosition,
    pageRange: pageRange,
    nextPageSuggestion: nextPageSuggestion,
    normalizeDigits: normalizeDigits,
    parseSurahList: parseSurahList,
    surahName: surahName,
    surahNames: surahNames
  };
});
