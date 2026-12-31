/*
 * Pure progress/report helpers for رفيق القرآن — mirrored by the Apps
 * Script backend (achievement numbers are computed server-side; these
 * helpers drive CSV export and are unit-tested in Node).
 *
 * Memorized ajza method (documented in docs/schema.md): memorized surahs
 * are WHOLE surahs, so memorized ayahs = sum of ayah counts of the union
 * of surahs across all memorization sessions. memorizedAjzaApprox =
 * memorizedAyahs / (6236/30) rounded to 1 decimal and labelled approximate.
 * fullyMemorizedAjza counts ajza whose every ayah lies inside that union.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./quran-data.js'));
  } else {
    root.ProgressLogic = factory(root.QuranData);
  }
})(typeof self !== 'undefined' ? self : this, function (Q) {
  'use strict';

  function memorizedUnion(sessions) {
    var seen = {};
    (sessions || []).forEach(function (m) {
      (m.memorizedSurahNumbers || []).forEach(function (n) {
        n = Number(n);
        if (n >= 1 && n <= 114) seen[n] = true;
      });
    });
    return Object.keys(seen).map(Number).sort(function (a, b) { return a - b; });
  }

  function memorizedAyahs(surahNumbers) {
    return (surahNumbers || []).reduce(function (sum, n) {
      var s = Q.getSurah(n);
      return sum + (s ? s.ayahCount : 0);
    }, 0);
  }

  function memorizedAjzaApprox(ayahs) {
    return Math.round((ayahs / (Q.TOTAL_AYAHS / 30)) * 10) / 10;
  }

  function fullyMemorizedAjza(surahNumbers) {
    var count = 0;
    for (var j = 0; j < Q.JUZ_STARTS.length; j++) {
      var start = Q.JUZ_STARTS[j];
      var startIdx = Q.ayahIndex(start.surah, start.ayah);
      var endIdx = j + 1 < Q.JUZ_STARTS.length
        ? Q.ayahIndex(Q.JUZ_STARTS[j + 1].surah, Q.JUZ_STARTS[j + 1].ayah) - 1
        : Q.TOTAL_AYAHS;
      var covered = 0;
      (surahNumbers || []).forEach(function (n) {
        var s = Q.getSurah(n);
        if (!s) return;
        var sStart = Q.ayahIndex(n, 1);
        var sEnd = Q.ayahIndex(n, s.ayahCount);
        covered += Math.max(0, Math.min(sEnd, endIdx) - Math.max(sStart, startIdx) + 1);
      });
      if (covered >= endIdx - startIdx + 1) count++;
    }
    return count;
  }

  /**
   * Per-teacher breakdown from session lists (any teacher may follow any
   * student; this is how overall vs per-teacher progress is separated).
   * Sessions are expected newest-first, as the API returns them.
   */
  function aggregatePerTeacher(memorizationSessions, recitationSessions) {
    var map = {};
    function bucket(teacherId, teacherName) {
      if (!map[teacherId]) {
        map[teacherId] = {
          teacherId: teacherId, teacherName: teacherName || '',
          memorizationSessions: 0, recitationSessions: 0, totalSessions: 0,
          lastSessionDate: '', latestMemorization: null, latestRecitation: null
        };
      }
      return map[teacherId];
    }
    (memorizationSessions || []).forEach(function (m) {
      var b = bucket(m.teacherId, m.teacherName);
      b.memorizationSessions++; b.totalSessions++;
      if (String(m.sessionDate) > b.lastSessionDate) b.lastSessionDate = m.sessionDate;
      if (!b.latestMemorization) {
        b.latestMemorization = {
          amountText: m.amountText, lastSurahNumber: m.lastSurahNumber,
          lastAyah: m.lastAyah, sessionDate: m.sessionDate
        };
      }
    });
    (recitationSessions || []).forEach(function (r) {
      var b = bucket(r.teacherId, r.teacherName);
      b.recitationSessions++; b.totalSessions++;
      if (String(r.sessionDate) > b.lastSessionDate) b.lastSessionDate = r.sessionDate;
      if (!b.latestRecitation) {
        b.latestRecitation = {
          surahNumber: r.surahNumber, ayah: r.ayah, juz: r.juz,
          progressPercent: r.progressPercent, sessionDate: r.sessionDate
        };
      }
    });
    return Object.keys(map).map(function (id) { return map[id]; })
      .sort(function (a, b) { return b.totalSessions - a.totalSessions; });
  }

  /** RFC-4180-style CSV cell escaping; also neutralizes spreadsheet formulas. */
  function csvCell(value) {
    var text = value === null || value === undefined ? '' : String(value);
    if (/^[=+\-@\t\r]/.test(text)) text = "'" + text; // formula-injection guard
    if (/[",\n\r]/.test(text)) text = '"' + text.replace(/"/g, '""') + '"';
    return text;
  }

  /**
   * Build CSV text with a UTF-8 BOM so Excel renders Arabic correctly.
   * columns: [{key, label}], rows: objects keyed by column key.
   */
  function buildCsv(columns, rows) {
    var lines = [columns.map(function (c) { return csvCell(c.label); }).join(',')];
    (rows || []).forEach(function (row) {
      lines.push(columns.map(function (c) { return csvCell(row[c.key]); }).join(','));
    });
    return '\uFEFF' + lines.join('\r\n') + '\r\n';
  }

  return {
    memorizedUnion: memorizedUnion,
    memorizedAyahs: memorizedAyahs,
    memorizedAjzaApprox: memorizedAjzaApprox,
    fullyMemorizedAjza: fullyMemorizedAjza,
    aggregatePerTeacher: aggregatePerTeacher,
    csvCell: csvCell,
    buildCsv: buildCsv
  };
});
