/*
 * Pure progress/report helpers for رفيق القرآن — mirrored by the Apps
 * Script backend (achievement numbers are computed server-side; these
 * helpers drive CSV export and are unit-tested in Node).
 *
 * Memorized ajza method (documented in docs/schema.md, schema v6): each
 * memorization session covers an ayah range in one surah
 * (surahNumber/fromAyah/toAyah); legacy sessions list WHOLE surahs in
 * memorizedSurahNumbers and count as full-surah ranges. The total is the
 * size of the UNION of all ranges (intervals merged per surah), so
 * overlapping ranges never double-count, and a surah counts as memorized
 * only when the union covers it completely. memorizedAjzaApprox =
 * memorizedAyahs / (6236/30) rounded to 1 decimal and labelled approximate.
 * fullyMemorizedAjza counts ajza whose every ayah lies inside that union.
 *
 * Recitation/khatma (schema v6) mirrors this: each session records what
 * the student read (surahNumber/fromAyah/toAyah) with NO imposed order
 * or direction; a khatma's progress is the size of the UNION of its
 * session ranges over 6236 ayahs, repeats never double-counted. Legacy
 * sessions carry only an end position (surahNumber/ayah) and count as
 * the prefix 1:1..position, which is exactly how their progress was
 * computed before v6.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./quran-data.js'));
  } else {
    root.ProgressLogic = factory(root.QuranData);
  }
})(typeof self !== 'undefined' ? self : this, function (Q) {
  'use strict';

  /** Validated [surah, fromAyah, toAyah] ranges covered by one session. */
  function sessionRanges(m) {
    m = m || {};
    var surah = Number(m.surahNumber);
    var from = Number(m.fromAyah);
    var to = Number(m.toAyah);
    var s = Q.getSurah(surah);
    if (s && Number.isInteger(from) && Number.isInteger(to) &&
        from >= 1 && to <= s.ayahCount && from <= to) {
      return [[surah, from, to]];
    }
    return (m.memorizedSurahNumbers || []).map(Number)
      .filter(function (n) { return Q.getSurah(n); })
      .map(function (n) { return [n, 1, Q.getSurah(n).ayahCount]; });
  }

  /**
   * Merge every session range into per-surah intervals.
   * Returns { bySurah, ayahs (union size), fullSurahs }.
   */
  function memorizedRanges(sessions) {
    var bySurah = {};
    (sessions || []).forEach(function (m) {
      sessionRanges(m).forEach(function (range) {
        if (!bySurah[range[0]]) bySurah[range[0]] = [];
        bySurah[range[0]].push([range[1], range[2]]);
      });
    });
    var ayahs = 0;
    var fullSurahs = [];
    Object.keys(bySurah).forEach(function (key) {
      var intervals = bySurah[key].sort(function (a, b) {
        return a[0] - b[0] || a[1] - b[1];
      });
      var merged = [];
      intervals.forEach(function (iv) {
        var last = merged[merged.length - 1];
        if (last && iv[0] <= last[1] + 1) {
          if (iv[1] > last[1]) last[1] = iv[1];
        } else {
          merged.push([iv[0], iv[1]]);
        }
      });
      bySurah[key] = merged;
      merged.forEach(function (iv) { ayahs += iv[1] - iv[0] + 1; });
      if (merged.length === 1 && merged[0][0] === 1 &&
          merged[0][1] === Q.getSurah(Number(key)).ayahCount) {
        fullSurahs.push(Number(key));
      }
    });
    fullSurahs.sort(function (a, b) { return a - b; });
    return { bySurah: bySurah, ayahs: ayahs, fullSurahs: fullSurahs };
  }


  /** Validated [surah, fromAyah, toAyah] ranges read in one recitation session. */
  function recitationSessionRanges(r) {
    r = r || {};
    var surah = Number(r.surahNumber);
    var from = Number(r.fromAyah);
    var to = Number(r.toAyah);
    var s = Q.getSurah(surah);
    if (s && Number.isInteger(from) && Number.isInteger(to) &&
        from >= 1 && to <= s.ayahCount && from <= to) {
      return [[surah, from, to]];
    }
    // Legacy row: only the end position was recorded, and progress meant
    // "read from 1:1 up to here" — keep that meaning as a prefix range.
    var ayah = Number(r.ayah);
    if (s && Number.isInteger(ayah) && ayah >= 1 && ayah <= s.ayahCount) {
      var ranges = [];
      for (var n = 1; n < surah; n++) {
        ranges.push([n, 1, Q.getSurah(n).ayahCount]);
      }
      ranges.push([surah, 1, ayah]);
      return ranges;
    }
    return [];
  }

  /** Merge recitation session ranges; same shape as memorizedRanges. */
  function recitationRanges(sessions) {
    var bySurah = {};
    (sessions || []).forEach(function (r) {
      recitationSessionRanges(r).forEach(function (range) {
        if (!bySurah[range[0]]) bySurah[range[0]] = [];
        bySurah[range[0]].push([range[1], range[2]]);
      });
    });
    var ayahs = 0;
    var fullSurahs = [];
    Object.keys(bySurah).forEach(function (key) {
      var intervals = bySurah[key].sort(function (a, b) {
        return a[0] - b[0] || a[1] - b[1];
      });
      var merged = [];
      intervals.forEach(function (iv) {
        var last = merged[merged.length - 1];
        if (last && iv[0] <= last[1] + 1) {
          if (iv[1] > last[1]) last[1] = iv[1];
        } else {
          merged.push([iv[0], iv[1]]);
        }
      });
      bySurah[key] = merged;
      merged.forEach(function (iv) { ayahs += iv[1] - iv[0] + 1; });
      if (merged.length === 1 && merged[0][0] === 1 &&
          merged[0][1] === Q.getSurah(Number(key)).ayahCount) {
        fullSurahs.push(Number(key));
      }
    });
    fullSurahs.sort(function (a, b) { return a - b; });
    return { bySurah: bySurah, ayahs: ayahs, fullSurahs: fullSurahs };
  }

  /** Ayahs read in a khatma (range union, no double-count). */
  function readAyahsFromSessions(sessions) {
    return recitationRanges(sessions).ayahs;
  }

  /** Khatma progress percent: read ayahs out of 6236, 2 decimals. */
  function khatmaPercent(readAyahs) {
    return Math.round((readAyahs / Q.TOTAL_AYAHS) * 10000) / 100;
  }

  /** Surahs covered completely by the union of all session ranges. */
  function memorizedUnion(sessions) {
    return memorizedRanges(sessions).fullSurahs;
  }

  function memorizedAyahs(surahNumbers) {
    return (surahNumbers || []).reduce(function (sum, n) {
      var s = Q.getSurah(n);
      return sum + (s ? s.ayahCount : 0);
    }, 0);
  }

  /** Total memorized ayahs across sessions (range union, no double-count). */
  function memorizedAyahsFromSessions(sessions) {
    return memorizedRanges(sessions).ayahs;
  }

  function memorizedAjzaApprox(ayahs) {
    return Math.round((ayahs / (Q.TOTAL_AYAHS / 30)) * 10) / 10;
  }

  function memorizedPercent(ayahs) {
    return Math.round((ayahs / Q.TOTAL_AYAHS) * 10000) / 100;
  }

  function fullyMemorizedAjzaFromRanges(ranges) {
    var globalIntervals = [];
    Object.keys(ranges.bySurah).forEach(function (key) {
      var surah = Number(key);
      ranges.bySurah[key].forEach(function (iv) {
        globalIntervals.push([Q.ayahIndex(surah, iv[0]), Q.ayahIndex(surah, iv[1])]);
      });
    });
    var count = 0;
    for (var j = 0; j < Q.JUZ_STARTS.length; j++) {
      var startIdx = Q.ayahIndex(Q.JUZ_STARTS[j].surah, Q.JUZ_STARTS[j].ayah);
      var endIdx = j + 1 < Q.JUZ_STARTS.length
        ? Q.ayahIndex(Q.JUZ_STARTS[j + 1].surah, Q.JUZ_STARTS[j + 1].ayah) - 1
        : Q.TOTAL_AYAHS;
      var covered = 0;
      globalIntervals.forEach(function (iv) {
        covered += Math.max(0, Math.min(iv[1], endIdx) -
          Math.max(iv[0], startIdx) + 1);
      });
      if (covered >= endIdx - startIdx + 1) count++;
    }
    return count;
  }

  function fullyMemorizedAjza(surahNumbers) {
    var bySurah = {};
    (surahNumbers || []).forEach(function (n) {
      var s = Q.getSurah(n);
      if (s) bySurah[n] = [[1, s.ayahCount]];
    });
    return fullyMemorizedAjzaFromRanges({ bySurah: bySurah });
  }

  function fullyMemorizedAjzaFromSessions(sessions) {
    return fullyMemorizedAjzaFromRanges(memorizedRanges(sessions));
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
          lastSessionDate: '', latestMemorization: null, latestRecitation: null,
          _memSessions: [], _recSessions: []
        };
      }
      return map[teacherId];
    }
    (memorizationSessions || []).forEach(function (m) {
      var b = bucket(m.teacherId, m.teacherName);
      b.memorizationSessions++; b.totalSessions++;
      if (String(m.sessionDate) > b.lastSessionDate) b.lastSessionDate = m.sessionDate;
      b._memSessions.push(m);
      if (!b.latestMemorization) {
        b.latestMemorization = {
          amountText: m.amountText, lastSurahNumber: m.lastSurahNumber,
          lastAyah: m.lastAyah, sessionDate: m.sessionDate,
          surahNumber: m.surahNumber || null,
          fromAyah: m.fromAyah || null, toAyah: m.toAyah || null
        };
      }
    });
    (recitationSessions || []).forEach(function (r) {
      var b = bucket(r.teacherId, r.teacherName);
      b.recitationSessions++; b.totalSessions++;
      if (String(r.sessionDate) > b.lastSessionDate) b.lastSessionDate = r.sessionDate;
      b._recSessions.push(r);
      if (!b.latestRecitation) {
        b.latestRecitation = {
          surahNumber: r.surahNumber, ayah: r.ayah, juz: r.juz,
          fromAyah: r.fromAyah || null, toAyah: r.toAyah || null,
          progressPercent: r.progressPercent, sessionDate: r.sessionDate
        };
      }
    });
    Object.keys(map).forEach(function (id) {
      var own = memorizedRanges(map[id]._memSessions);
      map[id].memorizedAyahs = own.ayahs;
      map[id].memorizedSurahCount = own.fullSurahs.length;
      map[id].recitationAyahs = recitationRanges(map[id]._recSessions).ayahs;
      delete map[id]._memSessions;
      delete map[id]._recSessions;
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
    sessionRanges: sessionRanges,
    memorizedRanges: memorizedRanges,
    memorizedUnion: memorizedUnion,
    memorizedAyahs: memorizedAyahs,
    memorizedAyahsFromSessions: memorizedAyahsFromSessions,
    recitationSessionRanges: recitationSessionRanges,
    recitationRanges: recitationRanges,
    readAyahsFromSessions: readAyahsFromSessions,
    khatmaPercent: khatmaPercent,
    memorizedAjzaApprox: memorizedAjzaApprox,
    memorizedPercent: memorizedPercent,
    fullyMemorizedAjza: fullyMemorizedAjza,
    fullyMemorizedAjzaFromSessions: fullyMemorizedAjzaFromSessions,
    aggregatePerTeacher: aggregatePerTeacher,
    csvCell: csvCell,
    buildCsv: buildCsv
  };
});
