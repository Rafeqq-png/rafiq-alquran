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
    SURAHS: SURAHS,
    JUZ_STARTS: JUZ_STARTS,
    getSurah: getSurah,
    isValidPosition: isValidPosition,
    ayahIndex: ayahIndex,
    progressPercent: progressPercent,
    juzForPosition: juzForPosition,
    normalizeDigits: normalizeDigits,
    parseSurahList: parseSurahList,
    surahName: surahName,
    surahNames: surahNames
  };
});
