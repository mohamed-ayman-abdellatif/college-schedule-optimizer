/**
 * exporter.js
 * Handles exporting timetable solutions to PNG image, iCalendar (.ics),
 * browser printing, and JSON save/load.
 */

const ScheduleExporter = (() => {
  const DAY_ICS_MAP = {
    Saturday: 'SA',
    Sunday: 'SU',
    Monday: 'MO',
    Tuesday: 'TU',
    Wednesday: 'WE',
    Thursday: 'TH',
    Friday: 'FR'
  };

  const DAY_JS_WEEKDAY = {
    Sunday: 0,
    Monday: 1,
    Tuesday: 2,
    Wednesday: 3,
    Thursday: 4,
    Friday: 5,
    Saturday: 6
  };

  const DAY_LABELS_AR = {
    Saturday: 'السبت',
    Sunday: 'الأحد',
    Monday: 'الاثنين',
    Tuesday: 'الثلاثاء',
    Wednesday: 'الأربعاء',
    Thursday: 'الخميس',
    Friday: 'الجمعة'
  };

  const FALLBACK_STANDARD_TIMES = {
    1: '08:30 - 09:30', 2: '09:30 - 10:30', 3: '10:30 - 11:30', 4: '11:30 - 12:30',
    5: '12:30 - 13:30', 6: '13:30 - 14:30', 7: '14:30 - 15:30', 8: '15:30 - 16:30',
    9: '16:30 - 17:30', 10: '17:30 - 18:30', 11: '18:30 - 19:30', 12: '19:30 - 20:30',
    13: '20:30 - 21:30', 14: '21:30 - 22:30', 15: '22:30 - 23:30', 16: '23:30 - 00:30'
  };

  const FALLBACK_STANDARD_BLOCKS = [
    { num: 1, time: '08:30 - 10:30' },
    { num: 2, time: '10:30 - 12:30' },
    { num: 3, time: '12:30 - 02:30' },
    { num: 4, time: '02:30 - 04:30' },
    { num: 5, time: '04:30 - 06:30' },
    { num: 6, time: '06:30 - 08:30' },
    { num: 7, time: '08:30 - 10:30 PM' },
    { num: 8, time: '10:30 - 12:30 AM' }
  ];

  function getPeriodTimesMap() {
    if (typeof ScheduleRenderer !== 'undefined') {
      if (typeof ScheduleRenderer.getExtendedPeriodTimes === 'function') {
        return ScheduleRenderer.getExtendedPeriodTimes();
      }
      if (ScheduleRenderer.PERIOD_TIMES) {
        return { ...FALLBACK_STANDARD_TIMES, ...ScheduleRenderer.PERIOD_TIMES };
      }
    }
    return FALLBACK_STANDARD_TIMES;
  }

  function getPeriodBlocksList(totalPeriods) {
    if (typeof ScheduleRenderer !== 'undefined') {
      if (typeof ScheduleRenderer.getExtendedPeriodBlocks === 'function') {
        return ScheduleRenderer.getExtendedPeriodBlocks().slice(0, totalPeriods);
      }
      if (Array.isArray(ScheduleRenderer.PERIOD_BLOCKS) && ScheduleRenderer.PERIOD_BLOCKS.length >= totalPeriods) {
        return ScheduleRenderer.PERIOD_BLOCKS.slice(0, totalPeriods);
      }
    }
    return FALLBACK_STANDARD_BLOCKS.slice(0, totalPeriods);
  }

  function safeFormatTimeRange(startSlot, endSlot) {
    if (typeof ScheduleRenderer !== 'undefined' && typeof ScheduleRenderer.formatSlotTimeRange === 'function') {
      return ScheduleRenderer.formatSlotTimeRange(startSlot, endSlot);
    }
    const times = getPeriodTimesMap();
    const s1 = parseInt(startSlot, 10);
    const s2 = parseInt(endSlot, 10);
    const t1 = (times[s1] || '').split(' - ')[0] || `Slot ${s1}`;
    const t2 = (times[s2] || '').split(' - ')[1] || (times[s1] || '').split(' - ')[1] || `Slot ${s2}`;
    return `${t1} - ${t2}`;
  }

  function escapeIcsText(value) {
    return String(value == null ? '' : value)
      .replace(/\\/g, '\\\\')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,')
      .replace(/\r?\n/g, '\\n');
  }

  function foldIcsLine(line) {
    // RFC 5545 §3.1: fold lines longer than 75 UTF-8 octets safely without splitting multi-byte chars
    if (typeof TextEncoder === 'undefined') return line;
    const encoder = new TextEncoder();
    if (encoder.encode(line).length <= 75) return line;
    const chars = Array.from(line);
    const parts = [];
    let current = '';
    let currentBytes = 0;
    let limit = 75;
    for (const ch of chars) {
      const chBytes = encoder.encode(ch).length;
      if (currentBytes + chBytes > limit && current.length > 0) {
        parts.push(current);
        current = ' ' + ch;
        currentBytes = 1 + chBytes;
        limit = 75;
      } else {
        current += ch;
        currentBytes += chBytes;
      }
    }
    if (current.length > 0) parts.push(current);
    return parts.join('\r\n');
  }

  function getUpcomingWeekdayDateString(dayName, refNow = new Date()) {
    const targetDow = DAY_JS_WEEKDAY[dayName];
    const base = new Date(refNow.getFullYear(), refNow.getMonth(), refNow.getDate());
    if (targetDow !== undefined) {
      const diff = (targetDow - base.getDay() + 7) % 7;
      base.setDate(base.getDate() + diff);
    }
    const y = base.getFullYear();
    const m = String(base.getMonth() + 1).padStart(2, '0');
    const d = String(base.getDate()).padStart(2, '0');
    return `${y}${m}${d}`;
  }

  function formatUtcDtstamp(date = new Date()) {
    return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  }

  function triggerBlobDownload(content, mimeType, fileName) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    const isDomNode = typeof Node !== 'undefined' && a instanceof Node;
    if (isDomNode && document.body && typeof document.body.appendChild === 'function') {
      document.body.appendChild(a);
    }
    a.click();
    if (isDomNode && a.parentNode && typeof a.parentNode.removeChild === 'function') {
      a.parentNode.removeChild(a);
    }
    URL.revokeObjectURL(url);
  }

  function detectHasClashes(sessions) {
    if (!Array.isArray(sessions) || sessions.length <= 1) return false;
    for (let i = 0; i < sessions.length; i++) {
      for (let j = i + 1; j < sessions.length; j++) {
        const a = sessions[i];
        const b = sessions[j];
        if (a && b && a.day === b.day && Math.max(a.startSlot, b.startSlot) <= Math.min(a.endSlot, b.endSlot)) {
          if (a.courseId !== b.courseId || a.group !== b.group) {
            return true;
          }
        }
      }
    }
    return false;
  }

  function parseColorLuminance(colorStr) {
    if (!colorStr || typeof colorStr !== 'string') return 0.2;
    let r = 59, g = 130, b = 246;
    const hexMatch = colorStr.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (hexMatch) {
      let h = hexMatch[1];
      if (h.length === 3) h = h.split('').map(x => x + x).join('');
      const num = parseInt(h, 16);
      r = (num >> 16) & 255;
      g = (num >> 8) & 255;
      b = num & 255;
    } else {
      const rgbMatch = colorStr.match(/rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
      if (rgbMatch) {
        r = parseInt(rgbMatch[1], 10);
        g = parseInt(rgbMatch[2], 10);
        b = parseInt(rgbMatch[3], 10);
      }
    }
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  }

  function formatCsvCell(value) {
    let str = String(value == null ? '' : value);
    if (/^[\s]*[=+\-@\t\r]/.test(str)) {
      str = "'" + str;
    }
    return `"${str.replace(/"/g, '""')}"`;
  }

  /**
   * Generates standard RFC 5545 iCalendar (.ics) string for Google/Apple/Outlook Calendar.
   * Uses exact upcoming weekday DTSTART, Africa/Cairo VTIMEZONE (Egypt DST), and 15-week recurrence.
   */
  function generateIcs(solution) {
    if (!solution || !solution.sessions) return null;

    const timesMap = getPeriodTimesMap();
    const now = new Date();
    const dtstamp = formatUtcDtstamp(now);

    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//College Schedule Optimizer//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      foldIcsLine('X-WR-CALNAME:' + escapeIcsText('College Timetable - Option ' + (solution.rank || 1))),
      'X-WR-TIMEZONE:Africa/Cairo',
      'BEGIN:VTIMEZONE',
      'TZID:Africa/Cairo',
      'BEGIN:STANDARD',
      'DTSTART:19701029T240000',
      'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1TH',
      'TZOFFSETFROM:+0300',
      'TZOFFSETTO:+0200',
      'TZNAME:EET',
      'END:STANDARD',
      'BEGIN:DAYLIGHT',
      'DTSTART:19700424T000000',
      'RRULE:FREQ=YEARLY;BYMONTH=4;BYDAY=-1FR',
      'TZOFFSETFROM:+0200',
      'TZOFFSETTO:+0300',
      'TZNAME:EEST',
      'END:DAYLIGHT',
      'END:VTIMEZONE'
    ];

    solution.sessions.forEach((session, idx) => {
      const dayCode = DAY_ICS_MAP[session.day] || 'MO';
      const timeRange = safeFormatTimeRange(session.startSlot, session.endSlot);
      const startRangeStr = timesMap[session.startSlot] || '08:30 - 09:30';
      const endRangeStr = timesMap[session.endSlot] || timesMap[session.startSlot] || '09:30 - 10:30';
      const startParts = startRangeStr.split(' - ')[0].split(':');
      const endParts = endRangeStr.split(' - ')[1].split(':');

      const startH = (startParts[0] || '08').padStart(2, '0');
      const startM = (startParts[1] || '30').padStart(2, '0');
      const endH = (endParts[0] || '10').padStart(2, '0');
      const endM = (endParts[1] || '30').padStart(2, '0');

      const refDate = getUpcomingWeekdayDateString(session.day, now);
      let endDate = refDate;
      // Handle midnight rollover (e.g., 23:30 - 00:30 for extended slot 16)
      if (parseInt(endH, 10) * 60 + parseInt(endM, 10) <= parseInt(startH, 10) * 60 + parseInt(startM, 10)) {
        const nextDay = new Date(
          parseInt(refDate.slice(0, 4), 10),
          parseInt(refDate.slice(4, 6), 10) - 1,
          parseInt(refDate.slice(6, 8), 10) + 1
        );
        endDate = `${nextDay.getFullYear()}${String(nextDay.getMonth() + 1).padStart(2, '0')}${String(nextDay.getDate()).padStart(2, '0')}`;
      }

      const summary = `${session.courseCode || session.courseName} (${session.type} - Group ${session.group})`;
      const desc = [
        `Course: ${session.courseName || session.courseCode || ''}`,
        `Type: ${session.type || ''}`,
        `Group: ${session.group || ''}`,
        `Doctor: ${session.instructor || 'N/A'}`,
        session.room ? `Room: ${session.room}` : '',
        `Time: ${timeRange}`
      ].filter(Boolean).join('\n');

      lines.push('BEGIN:VEVENT');
      lines.push(`UID:session_${idx}_${now.getTime()}@scheduleoptimizer.local`);
      lines.push(`DTSTAMP:${dtstamp}`);
      lines.push(`DTSTART;TZID=Africa/Cairo:${refDate}T${startH}${startM}00`);
      lines.push(`DTEND;TZID=Africa/Cairo:${endDate}T${endH}${endM}00`);
      lines.push(`RRULE:FREQ=WEEKLY;BYDAY=${dayCode};COUNT=15`);
      lines.push(foldIcsLine(`SUMMARY:${escapeIcsText(summary)}`));
      lines.push(foldIcsLine(`DESCRIPTION:${escapeIcsText(desc)}`));
      lines.push(foldIcsLine(`LOCATION:${escapeIcsText(session.room || 'Campus')}`));
      lines.push('STATUS:CONFIRMED');
      lines.push('END:VEVENT');
    });

    lines.push('END:VCALENDAR');
    return lines.join('\r\n');
  }

  /**
   * Triggers download of an ICS calendar file (honors optional custom fileName).
   */
  function downloadIcsFile(solution, fileName = null) {
    const icsContent = generateIcs(solution);
    if (!icsContent) return;
    const name = fileName || `Schedule_Option_${solution.rank || 1}.ics`;
    triggerBlobDownload(icsContent, 'text/calendar;charset=utf-8', name);
  }

  /**
   * Export timetable to high-DPI PNG image matching active theme (Light/Dark),
   * language/direction (EN LTR / AR RTL), dynamic Friday & Periods 7-8, and clipped text.
   */
  function exportToPng(solution, fileName = 'timetable.png') {
    if (!solution || !solution.sessions) return;

    const canvas = document.createElement('canvas');
    const width = 1600;
    const height = 920;
    const dpr = 2;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    const ctx = canvas.getContext('2d');
    if (typeof ctx.scale === 'function') {
      ctx.scale(dpr, dpr);
    }

    const htmlEl = (typeof document !== 'undefined' && document.documentElement) ? document.documentElement : null;
    const theme = htmlEl ? (htmlEl.getAttribute('data-theme') || 'light') : 'light';
    const lang = htmlEl ? (htmlEl.getAttribute('lang') || 'en') : 'en';
    const isDark = theme === 'dark';
    const isAr = lang === 'ar';

    // Palette aligned with DESIGN.md (Google Calendar Material 3 Dark/Light)
    const palette = isDark
      ? {
          bg: '#1B1B1B',
          headerBg: '#1B1B1B',
          headerText: '#E3E3E3',
          headerSub: '#C4C7C5',
          cellBg: '#131314',
          cellBorder: '#2E3033',
          dayBg: '#131314',
          dayText: '#E3E3E3',
          periodAltBg: '#1E1F20',
          periodText: '#E3E3E3'
        }
      : {
          bg: '#F8FAFD',
          headerBg: '#F8FAFD',
          headerText: '#1F1F1F',
          headerSub: '#444746',
          cellBg: '#FFFFFF',
          cellBorder: '#E1E3E1',
          dayBg: '#FFFFFF',
          dayText: '#1F1F1F',
          periodAltBg: '#F0F4F9',
          periodText: '#1F1F1F'
        };

    // Canvas background & header bar
    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, width, height);

    ctx.fillStyle = palette.headerBg;
    ctx.fillRect(0, 0, width, 96);

    const isRamadan = typeof ScheduleRenderer !== 'undefined' && typeof ScheduleRenderer.isRamadanTime === 'function' && ScheduleRenderer.isRamadanTime();
    const gaps = (solution.metrics && solution.metrics.totalGaps !== undefined)
      ? solution.metrics.totalGaps
      : (solution.totalGapSlots !== undefined ? solution.totalGapSlots : 0);
    const daysCount = (solution.metrics && solution.metrics.campusDays !== undefined)
      ? solution.metrics.campusDays
      : (solution.activeDaysCount !== undefined ? solution.activeDaysCount : new Set(solution.sessions.map(s => s.day)).size);
    const hasClashes = Boolean(solution.hasClashes || detectHasClashes(solution.sessions));

    if (typeof ctx.direction !== 'undefined') {
      ctx.direction = isAr ? 'rtl' : 'ltr';
    }
    const fontStack = isAr
      ? '"Readex Pro", "Segoe UI", Tahoma, sans-serif'
      : '"Plus Jakarta Sans", "Segoe UI", Tahoma, sans-serif';

    ctx.fillStyle = palette.headerText;
    ctx.textAlign = isAr ? 'right' : 'left';
    ctx.font = `bold 28px ${fontStack}`;
    const titleX = isAr ? width - 48 : 48;
    ctx.fillText(
      isAr ? `الجدول الجامعي - الخيار #${solution.rank || 1}` : `College Timetable - Option #${solution.rank || 1}`,
      titleX,
      44
    );

    ctx.font = `16px ${fontStack}`;
    ctx.fillStyle = palette.headerSub;
    const clashLabelEn = hasClashes ? 'Contains Clashes' : 'Zero Clashes Guaranteed';
    const clashLabelAr = hasClashes ? 'يوجد تعارضات' : 'بدون أي تعارض';
    const ramadanEn = isRamadan ? ' | Ramadan Time (9:00 AM - 3:00 PM)' : '';
    const ramadanAr = isRamadan ? ' | توقيت رمضان (9:00 ص - 3:00 م)' : '';
    ctx.fillText(
      isAr
        ? `الفراغات: ${gaps} | أيام الجامعة: ${daysCount} | ${clashLabelAr}${ramadanAr}`
        : `Gaps: ${gaps} slots | Campus Days: ${daysCount} | ${clashLabelEn}${ramadanEn}`,
      titleX,
      74
    );

    // Dynamic grid dimensions (expand Friday & Periods 7-8 only when used)
    const hasFriday = solution.sessions.some(s => s && s.day === 'Friday');
    const DAYS = hasFriday
      ? ['Saturday', 'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']
      : ['Saturday', 'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday'];

    let maxSlotUsed = 12;
    solution.sessions.forEach(s => {
      const es = parseInt(s.endSlot, 10);
      if (es > maxSlotUsed) maxSlotUsed = es;
    });
    const totalPeriods = Math.min(8, Math.max(6, Math.ceil(maxSlotUsed / 2)));

    const sideMargin = 40;
    const dayColW = 128;
    const gridTop = 152;
    const gridWidth = width - sideMargin * 2 - dayColW;
    const gridHeight = height - gridTop - 36;
    const gridLeft = isAr ? sideMargin : sideMargin + dayColW;
    const dayColX = isAr ? width - sideMargin - dayColW : sideMargin;

    const slotW = gridWidth / totalPeriods;
    const dayH = gridHeight / DAYS.length;

    const periodBlocks = getPeriodBlocksList(totalPeriods);
    const PERIOD_LABELS = periodBlocks.map(pb => ({
      name: isAr ? `ف${pb.num}` : `P${pb.num}`,
      time: String(pb.time || '').replace(/\s*-\s*/, '-')
    }));

    // Draw Period Headers (mirrored right-to-left when Arabic)
    for (let p = 1; p <= totalPeriods; p++) {
      const visualCol = isAr ? (totalPeriods - p) : (p - 1);
      const x = gridLeft + visualCol * slotW;
      ctx.fillStyle = p % 2 === 1 ? palette.headerBg : palette.periodAltBg;
      ctx.fillRect(x, gridTop - 38, slotW - 1, 34);

      ctx.fillStyle = palette.periodText;
      ctx.font = `bold 13px ${fontStack}`;
      ctx.textAlign = 'center';
      const pl = PERIOD_LABELS[p - 1];
      ctx.fillText(`${pl.name} (${pl.time})`, x + slotW / 2, gridTop - 16);
    }

    // Draw Day Rows
    DAYS.forEach((day, dIdx) => {
      const y = gridTop + dIdx * dayH;

      ctx.fillStyle = palette.dayBg;
      ctx.fillRect(dayColX, y, dayColW - 4, dayH - 4);
      ctx.strokeStyle = palette.cellBorder;
      ctx.lineWidth = 1;
      ctx.strokeRect(dayColX, y, dayColW - 4, dayH - 4);

      ctx.fillStyle = palette.dayText;
      ctx.font = `bold 15px ${fontStack}`;
      ctx.textAlign = 'center';
      ctx.fillText(isAr ? (DAY_LABELS_AR[day] || day) : day, dayColX + (dayColW - 4) / 2, y + dayH / 2 + 5);

      for (let p = 1; p <= totalPeriods; p++) {
        const visualCol = isAr ? (totalPeriods - p) : (p - 1);
        const x = gridLeft + visualCol * slotW;
        ctx.fillStyle = palette.cellBg;
        ctx.fillRect(x, y, slotW - 1, dayH - 4);
        ctx.strokeStyle = palette.cellBorder;
        ctx.lineWidth = 1;
        ctx.strokeRect(x, y, slotW - 1, dayH - 4);
      }
    });

    function drawTruncatedLine(text, tx, ty, maxWidth) {
      if (!text) return;
      let disp = String(text);
      if (ctx.measureText(disp).width > maxWidth) {
        while (disp.length > 2 && ctx.measureText(disp + '...').width > maxWidth) {
          disp = disp.slice(0, -1);
        }
        disp += '...';
      }
      ctx.fillText(disp, tx, ty);
    }

    // Draw Sessions
    solution.sessions.forEach(session => {
      const dayIdx = DAYS.indexOf(session.day);
      if (dayIdx === -1) return;

      const p1 = Math.max(1, Math.min(totalPeriods, Math.ceil(parseInt(session.startSlot, 10) / 2)));
      const p2 = Math.max(p1, Math.min(totalPeriods, Math.ceil(parseInt(session.endSlot, 10) / 2)));
      const span = p2 - p1 + 1;

      const visualStartCol = isAr ? (totalPeriods - p2) : (p1 - 1);
      const y = gridTop + dayIdx * dayH + 2;
      const x = gridLeft + visualStartCol * slotW + 2;
      const spanW = span * slotW - 5;
      const spanH = dayH - 8;

      const fillHex = session.color || '#54A7E2';
      const isLightFill = parseColorLuminance(fillHex) > 0.42;
      const textMain = isLightFill ? '#0B141A' : '#FFFFFF';
      const textSub = isLightFill ? '#1E2C36' : '#E8F0FE';

      if (typeof ctx.save === 'function') ctx.save();
      ctx.fillStyle = fillHex;
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(x, y, spanW, spanH, 8);
      } else {
        ctx.fillRect(x, y, spanW, spanH);
      }
      ctx.fill();

      if (typeof ctx.clip === 'function' && typeof ctx.rect === 'function') {
        ctx.beginPath();
        ctx.rect(x + 2, y + 2, Math.max(0, spanW - 4), Math.max(0, spanH - 4));
        ctx.clip();
      }

      const maxTextW = Math.max(20, spanW - 18);
      const tx = isAr ? (x + spanW - 9) : (x + 9);
      ctx.textAlign = isAr ? 'right' : 'left';

      ctx.fillStyle = textMain;
      ctx.font = `bold 13px ${fontStack}`;
      drawTruncatedLine(session.courseCode || session.courseName, tx, y + 19, maxTextW);

      let cleanSubject = session.courseName || '';
      if (session.courseCode) {
        const escapedCode = String(session.courseCode).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        cleanSubject = cleanSubject
          .replace(new RegExp(`\\s*\\(?\\s*${escapedCode}\\s*\\)?\\s*$`, 'i'), '')
          .replace(new RegExp(`^\\s*\\(?\\s*${escapedCode}\\s*\\)?\\s*[-–—:]?\\s*`, 'i'), '')
          .replace(new RegExp(`\\s*[-–—:]\\s*${escapedCode}\\b`, 'i'), '')
          .replace(new RegExp(`\\(${escapedCode}\\)`, 'i'), '')
          .trim();
      }
      const hasDistinctSubject = cleanSubject && cleanSubject.toLowerCase() !== (session.courseCode || '').toLowerCase();

      let textY = y + 35;
      if (hasDistinctSubject && textY <= y + spanH - 6) {
        ctx.font = `600 11px ${fontStack}`;
        ctx.fillStyle = textSub;
        drawTruncatedLine(cleanSubject, tx, textY, maxTextW);
        textY += 15;
      }

      if (textY <= y + spanH - 6) {
        ctx.font = `11px ${fontStack}`;
        ctx.fillStyle = textSub;
        drawTruncatedLine(
          isAr ? `${session.type} - مجموعة ${session.group}` : `${session.type} - Group ${session.group}`,
          tx,
          textY,
          maxTextW
        );
        textY += 15;
      }

      if (session.room && textY <= y + spanH - 6) {
        ctx.font = `10px ${fontStack}`;
        ctx.fillStyle = textSub;
        drawTruncatedLine(isAr ? `القاعة: ${session.room}` : `Room: ${session.room}`, tx, textY, maxTextW);
        textY += 14;
      }

      if (session.instructor && session.instructor !== 'Not Specified' && textY <= y + spanH - 6) {
        ctx.font = `10px ${fontStack}`;
        ctx.fillStyle = textSub;
        drawTruncatedLine(session.instructor, tx, textY, maxTextW);
      }

      if (typeof ctx.restore === 'function') ctx.restore();
    });

    // Export as download
    const link = document.createElement('a');
    link.download = fileName;
    link.href = canvas.toDataURL('image/png');
    const isDomNode = typeof Node !== 'undefined' && link instanceof Node;
    if (isDomNode && document.body && typeof document.body.appendChild === 'function') {
      document.body.appendChild(link);
    }
    link.click();
    if (isDomNode && link.parentNode && typeof link.parentNode.removeChild === 'function') {
      link.parentNode.removeChild(link);
    }
  }

  /**
   * Generates a UTF-8 BOM Excel-compatible CSV string of the schedule.
   * Neutralizes spreadsheet formula injection on all text cells.
   */
  function generateCsv(solution, allCourses = [], lang = 'en') {
    if (!solution || !Array.isArray(solution.sessions)) return '';
    const isAr = lang === 'ar';
    const dayOrder = { Saturday: 0, Sunday: 1, Monday: 2, Tuesday: 3, Wednesday: 4, Thursday: 5, Friday: 6 };
    const headers = isAr
      ? ['اليوم', 'الفترة', 'الوقت', 'كود المادة', 'اسم المادة', 'النوع', 'المجموعة', 'المحاضر / المعيد', 'القاعة']
      : ['Day', 'Period', 'Time', 'Course Code', 'Course Name', 'Type', 'Group', 'Instructor', 'Room'];

    const sorted = solution.sessions.slice().sort((a, b) => {
      const da = dayOrder[a.day] ?? 9;
      const db = dayOrder[b.day] ?? 9;
      if (da !== db) return da - db;
      return (parseInt(a.startSlot, 10) || 0) - (parseInt(b.startSlot, 10) || 0);
    });

    const rows = sorted.map(s => {
      const p1 = Math.max(1, Math.ceil((parseInt(s.startSlot, 10) || 1) / 2));
      const p2 = Math.max(p1, Math.ceil((parseInt(s.endSlot, 10) || p1 * 2) / 2));
      const periodLabel = p1 === p2 ? `P${p1}` : `P${p1}-P${p2}`;
      const timeRange = safeFormatTimeRange(s.startSlot, s.endSlot);
      const dayLabel = isAr ? (DAY_LABELS_AR[s.day] || s.day) : s.day;
      let courseName = s.courseName || '';
      if ((!courseName || courseName === s.courseCode) && Array.isArray(allCourses)) {
        const match = allCourses.find(c => c && (c.id === s.courseId || c.code === s.courseCode));
        if (match && match.name) courseName = match.name;
      }
      return [
        formatCsvCell(dayLabel),
        formatCsvCell(periodLabel),
        formatCsvCell(timeRange),
        formatCsvCell(s.courseCode || ''),
        formatCsvCell(courseName),
        formatCsvCell(s.type || ''),
        formatCsvCell(s.group || ''),
        formatCsvCell(s.instructor || ''),
        formatCsvCell(s.room || '')
      ].join(',');
    });

    return '\uFEFF' + [headers.map(formatCsvCell).join(','), ...rows].join('\r\n');
  }

  /**
   * Downloads the schedule as a UTF-8 BOM Excel-compatible CSV file.
   */
  function downloadCsvFile(solution, fileName = null, allCourses = [], lang = 'en') {
    const csv = generateCsv(solution, allCourses, lang);
    if (!csv) return false;
    const name = fileName || `Schedule_Option_${solution.rank || 1}.csv`;
    triggerBlobDownload(csv, 'text/csv;charset=utf-8', name);
    return true;
  }

  /**
   * Triggers native browser print
   */
  function printTimetable() {
    window.print();
  }

  /**
   * Exports courses data as JSON file via Blob URL (no data-URI size cap).
   */
  function exportCoursesJson(courses, filename = 'courses_data.json') {
    triggerBlobDownload(JSON.stringify(courses, null, 2), 'application/json;charset=utf-8', filename);
  }

  /**
   * Generates formatted text content for a timetable solution.
   * Format: <Course Code/ID>: <Group>
   * Example:
   * CCS3203: F
   * CIT3200: F
   * CCS3501: A
   * CSE3402: C
   * CGM3101: A
   * CAI3101: 6
   */
  function generateScheduleText(solution, allCourses = []) {
    if (!solution) return '';

    const courseMap = new Map();

    const findCourse = (id, code, name) => {
      return (allCourses || []).find(c =>
        (id && c.id === id) ||
        (code && c.code === code) ||
        (name && c.name === name)
      );
    };

    // Priority 1: solution.selectedGroups (standard optimizer solutions)
    if (solution.selectedGroups && Array.isArray(solution.selectedGroups) && solution.selectedGroups.length > 0) {
      solution.selectedGroups.forEach(sg => {
        const matching = findCourse(sg.courseId, sg.courseCode, sg.courseName);
        const code = extractCleanCourseCode(sg.courseCode, sg.courseId, sg.courseName, matching);
        const grp = cleanGroupName(sg.group);
        const key = sg.courseId || code;
        courseMap.set(key, { code, grp, courseId: sg.courseId, courseName: sg.courseName });
      });
    } else if (solution.sessions && Array.isArray(solution.sessions) && solution.sessions.length > 0) {
      // Priority 2: Derive from sessions
      const grouped = new Map();
      solution.sessions.forEach(s => {
        const cKey = s.courseId || s.courseCode || s.courseName;
        if (!cKey) return;
        if (!grouped.has(cKey)) {
          grouped.set(cKey, {
            courseId: s.courseId,
            courseCode: s.courseCode,
            courseName: s.courseName,
            sessions: []
          });
        }
        grouped.get(cKey).sessions.push(s);
      });

      grouped.forEach((data, cKey) => {
        const matching = findCourse(data.courseId, data.courseCode, data.courseName);
        const code = extractCleanCourseCode(data.courseCode, data.courseId, data.courseName, matching);

        const grpSet = new Set(data.sessions.map(s => cleanGroupName(s.group)).filter(Boolean));
        let grpStr = '';
        if (grpSet.size === 1) {
          grpStr = Array.from(grpSet)[0];
        } else if (grpSet.size > 1) {
          const parts = [];
          const lectSess = data.sessions.filter(s => (s.type || '').toLowerCase().includes('lect'));
          const secSess = data.sessions.filter(s => (s.type || '').toLowerCase().includes('sec'));
          const labSess = data.sessions.filter(s => (s.type || '').toLowerCase().includes('lab'));

          if (lectSess.length > 0) parts.push(`Lect ${cleanGroupName(lectSess[0].group)}`);
          if (secSess.length > 0) parts.push(`Sec ${cleanGroupName(secSess[0].group)}`);
          if (labSess.length > 0) parts.push(`Lab ${cleanGroupName(labSess[0].group)}`);

          grpStr = parts.length > 0 ? parts.join(', ') : Array.from(grpSet).join(', ');
        }
        courseMap.set(cKey, { code, grp: grpStr, courseId: data.courseId, courseName: data.courseName });
      });
    }

    const entries = Array.from(courseMap.values());
    if (allCourses && allCourses.length > 0) {
      const orderIndex = new Map();
      allCourses.forEach((c, idx) => {
        if (c.id && !orderIndex.has(c.id)) orderIndex.set(c.id, idx);
        if (c.code && !orderIndex.has(c.code)) orderIndex.set(c.code, idx);
        if (c.name && !orderIndex.has(c.name)) orderIndex.set(c.name, idx);
      });
      entries.sort((a, b) => {
        const idxA = orderIndex.get(a.courseId) ?? orderIndex.get(a.code) ?? orderIndex.get(a.courseName) ?? -1;
        const idxB = orderIndex.get(b.courseId) ?? orderIndex.get(b.code) ?? orderIndex.get(b.courseName) ?? -1;
        if (idxA !== -1 && idxB !== -1) return idxA - idxB;
        if (idxA !== -1) return -1;
        if (idxB !== -1) return 1;
        return 0;
      });
    }

    return entries.map(e => `${e.code}: ${e.grp}`).join('\r\n');
  }

  function extractCleanCourseCode(code, id, name, matchingCourse) {
    const candidates = [
      code,
      matchingCourse?.code,
      id,
      matchingCourse?.id,
      name,
      matchingCourse?.name
    ];

    for (const cand of candidates) {
      if (!cand || typeof cand !== 'string') continue;
      const trimmed = cand.trim();
      const m = trimmed.match(/\b([A-Za-z]{2,5})\s*(\d{3,4}[A-Za-z]?)\b/);
      if (m) {
        return `${m[1].toUpperCase()}${m[2].toUpperCase()}`;
      }
    }

    if (matchingCourse && matchingCourse.code) return matchingCourse.code.trim();
    if (code) return code.trim();
    if (matchingCourse && matchingCourse.name) return matchingCourse.name.trim();
    if (name) return name.trim();
    if (id && !id.startsWith('course_')) return id.trim();
    return 'COURSE';
  }

  function cleanGroupName(grp) {
    if (!grp) return '';
    return String(grp).replace(/^(?:Group|Grp|مجموعة|مجموعه)\s*[:\-]?\s*/i, '').trim();
  }

  /**
   * Triggers download of schedule as a .txt file.
   */
  function downloadTxtFile(solution, fileName = null, allCourses = []) {
    const textContent = generateScheduleText(solution, allCourses);
    if (!textContent) return false;

    const rank = solution.rank || 1;
    const name = fileName || `Schedule_Option_${rank}_Groups.txt`;
    triggerBlobDownload(textContent, 'text/plain;charset=utf-8', name);
    return true;
  }

  /**
   * Generates and downloads all solutions formatted into a single text file.
   */
  function downloadAllSchedulesTxt(solutions, fileName = 'All_Schedules_Groups.txt', allCourses = []) {
    if (!solutions || !solutions.length) return false;

    const blocks = solutions.map((sol, idx) => {
      const rank = sol.rank || (idx + 1);
      const text = generateScheduleText(sol, allCourses);
      return `=== Schedule Option #${rank} ===\r\n${text}`;
    });

    const fullContent = blocks.join('\r\n\r\n');
    triggerBlobDownload(fullContent, 'text/plain;charset=utf-8', fileName);
    return true;
  }

  return {
    generateIcs,
    downloadIcsFile,
    exportToPng,
    generateCsv,
    downloadCsvFile,
    printTimetable,
    exportCoursesJson,
    generateScheduleText,
    downloadTxtFile,
    downloadAllSchedulesTxt,
    cleanGroupName,
    extractCleanCourseCode
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = ScheduleExporter;
}
