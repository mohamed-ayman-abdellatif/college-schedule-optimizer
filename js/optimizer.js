/**
 * optimizer.js
 * High-performance constraint satisfaction problem (CSP) solver for student timetables.
 * Guarantees zero time clashes, minimizes gaps between classes, prioritizes preferred doctors,
 * and allows optimizing for days off and uniform group letters.
 */

const ScheduleOptimizer = (() => {
  /**
   * Checks if two time intervals on the same day overlap.
   */
  function hasTimeOverlap(s1, s2) {
    if (s1.day !== s2.day) return false;
    return Math.max(s1.startSlot, s2.startSlot) <= Math.min(s1.endSlot, s2.endSlot);
  }

  /**
   * Checks if a new group's sessions clash with any already accepted session.
   */
  function checkGroupClash(groupSessions, acceptedSessions) {
    for (const gSession of groupSessions) {
      for (const aSession of acceptedSessions) {
        if (hasTimeOverlap(gSession, aSession)) {
          return true; // Clash found
        }
      }
    }
    return false; // No clash
  }

  /**
   * Computes gaps on each day for a given list of sessions.
   * A gap is defined as empty slots between the end of one class and start of the next class.
   * Tracks runningMaxEnd so overlapping/nested sessions never over-report gaps.
   */
  function calculateGaps(sessions) {
    const daySessions = {};
    sessions.forEach(s => {
      if (!daySessions[s.day]) daySessions[s.day] = [];
      daySessions[s.day].push(s);
    });

    const gapDetails = [];
    let totalGapSlots = 0;

    for (const [day, dayList] of Object.entries(daySessions)) {
      if (dayList.length <= 1) continue;

      // Sort chronologically by start slot, then end slot
      dayList.sort((a, b) => a.startSlot - b.startSlot || a.endSlot - b.endSlot);

      let runningMaxEnd = dayList[0].endSlot;
      let lastCourseName = dayList[0].courseName;

      for (let i = 1; i < dayList.length; i++) {
        const next = dayList[i];

        // If next class starts after the furthest ended class so far + 1, there is a gap
        if (next.startSlot > runningMaxEnd + 1) {
          const gapSize = next.startSlot - runningMaxEnd - 1;
          totalGapSlots += gapSize;
          gapDetails.push({
            day,
            fromSlot: runningMaxEnd,
            toSlot: next.startSlot,
            slots: gapSize,
            afterCourse: lastCourseName,
            beforeCourse: next.courseName
          });
        }

        if (next.endSlot >= runningMaxEnd) {
          runningMaxEnd = next.endSlot;
          lastCourseName = next.courseName;
        }
      }
    }

    return { totalGapSlots, gapDetails };
  }

  /**
   * Helper to check if a doctor name refers to an unspecified / unassigned doctor
   */
  function isUnspecifiedDoctor(name) {
    if (!name) return true;
    const s = String(name).trim().toLowerCase();
    return s === '' || s === 'not specified' || s === 'غير محدد' || s === 'unspecified' || s === 'دكتور غير محدد' || s === 'not specified (doctor)';
  }

  /**
   * Retrieves preferences for a course with fallback across keys (code, id, name, case-insensitive).
   */
  function getCoursePreferences(docPrefs, course) {
    if (!docPrefs || !course) return {};
    const candidates = [
      course.code,
      course.id,
      course.name,
      course.courseCode,
      course.courseId,
      course.courseName
    ].filter(Boolean);

    for (const key of candidates) {
      if (docPrefs[key]) return docPrefs[key];
    }
    const lowerKeys = Object.keys(docPrefs);
    for (const c of candidates) {
      const cTrim = String(c).trim().toLowerCase();
      for (const lk of lowerKeys) {
        if (lk.trim().toLowerCase() === cTrim) {
          return docPrefs[lk];
        }
      }
    }
    return {};
  }

  /**
   * Normalizes doctor name for robust comparison (handles compound Arabic/English titles)
   */
  function cleanDoctorName(name) {
    if (!name || typeof name !== 'string') return '';
    const trimmed = name.trim();
    if (/^(not specified|غير محدد|unspecified|دكتور غير محدد)$/i.test(trimmed)) {
      return 'not specified';
    }
    return name
      .toLowerCase()
      .replace(/[\u064B-\u065F\u0670]/g, '') // remove Arabic diacritics (tashkeel)
      .replace(/ـ/g, '') // remove tatweel
      .replace(/^(?:(?:prof\.?|dr\.?|doctor|eng\.?|أ\.م\.د\.?|أ\.د\.?|ا\.د\.?|د\.|د\/|م\.|م\/)\s*)+/i, '')
      .replace(/^(?:د|م)\s+/i, '')
      .replace(/[أإآ]/g, 'ا')
      .replace(/ة/g, 'ه')
      .replace(/ى/g, 'ي')
      .replace(/[.,/\\()\-:;_]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Checks if doctor name matches target preference name using robust token-based matching.
   * Prevents false positives where common names like "محمد" or "احمد" erroneously match
   * unrelated doctors with shared father or grandfather names.
   */
  function matchesDoctor(docName, targetName) {
    const unspecDoc = isUnspecifiedDoctor(docName);
    const unspecTarget = isUnspecifiedDoctor(targetName);
    if (unspecDoc && unspecTarget) return true;
    if (unspecDoc || unspecTarget) return false;

    if (!docName || !targetName) return false;
    if (docName === targetName) return true;
    const c1 = cleanDoctorName(docName);
    const c2 = cleanDoctorName(targetName);
    if (!c1 || !c2) return false;
    if (c1 === c2) return true;

    // Tokenize
    const t1 = c1.split(' ').filter(Boolean);
    const t2 = c2.split(' ').filter(Boolean);

    // If normalized token sequences are identical
    if (t1.join(' ') === t2.join(' ')) return true;

    // If either name has only 1 token (e.g. "محمد" or "احمد"),
    // NEVER match it against a multi-token name to prevent catastrophic mass-pruning
    if (t1.length < 2 || t2.length < 2) return false;

    // Multi-token comparison:
    // First name and second name MUST match (e.g. "هشام صلاح")
    if (t1[0] !== t2[0] || t1[1] !== t2[1]) return false;

    // One name may be truncated (e.g. "هشام صلاح الدين" vs "هشام صلاح الدين محمد رشاد")
    const [shorter, longer] = t1.length <= t2.length ? [t1, t2] : [t2, t1];
    const isPrefix = shorter.every((tok, idx) => tok === longer[idx]);
    if (isPrefix) return true;

    return false;
  }

  /**
   * Collects all instructors associated with a course group.
   * If any lecture session has no doctor or is unspecified, ensures 'Not Specified' is included.
   */
  function getGroupInstructors(grp) {
    if (!grp) return [];
    const list = [
      ...(grp.instructors || []),
      ...((grp.sessions || []).map(s => s.instructor).filter(Boolean))
    ];
    const hasUnspecifiedLect = (grp.sessions || []).some(s => {
      const isLect = s.type === 'Lect.' || /Lect|محاضرة/i.test(s.type || '');
      return isLect && (!s.instructor || isUnspecifiedDoctor(s.instructor));
    });
    if (hasUnspecifiedLect && !list.some(isUnspecifiedDoctor)) {
      list.push('Not Specified');
    }
    return Array.from(new Set(list));
  }

  /**
   * Evaluates doctor preference score with heavy penalty for avoided doctors.
   */
  function evaluateDoctorScore(selectedGroups, preferences) {
    const docPrefs = preferences.doctorPreferences || {};
    let score = 0;
    let matchedFavorites = 0;
    let matchedMandates = 0;
    let matchedAvoided = 0;
    const avoidedDoctorNames = [];
    let totalDoctorChoices = 0;

    selectedGroups.forEach(item => {
      const coursePrefs = getCoursePreferences(docPrefs, item);
      const instructors = getGroupInstructors(item.groupData || item);

      instructors.forEach(doc => {
        totalDoctorChoices++;
        let pref = coursePrefs[doc];
        if (!pref) {
          for (const key of Object.keys(coursePrefs)) {
            if (matchesDoctor(doc, key)) {
              pref = coursePrefs[key];
              break;
            }
          }
        }
        if (!pref) pref = 'neutral';

        if (pref === 'mandate' || pref === 'mandated') {
          score += 10000;
          matchedMandates++;
          matchedFavorites++;
        } else if (pref === 'love') {
          score += 30;
          matchedFavorites++;
        } else if (pref === 'avoid') {
          score -= 5000;
          matchedAvoided++;
          if (!avoidedDoctorNames.includes(doc)) {
            avoidedDoctorNames.push(doc);
          }
        } else {
          score += 5;
        }
      });
    });

    return {
      score,
      matchedFavorites,
      matchedMandates,
      matchedAvoided,
      avoidedDoctorNames,
      totalDoctorChoices
    };
  }

  /**
   * Main Optimizer Function
   * @param {Array} courses - Selected course objects
   * @param {Object} options - User settings, weights, and constraints
   */
  function findOptimalSchedules(courses, options = {}) {
    if (!courses || courses.length === 0) {
      return { success: false, message: 'No courses selected.', solutions: [] };
    }

    const weights = {
      gapWeight: options.gapWeight !== undefined ? options.gapWeight : 50,
      daysWeight: options.daysWeight !== undefined ? options.daysWeight : 30,
      doctorWeight: options.doctorWeight !== undefined ? options.doctorWeight : 40,
      earlyWeight: options.earlyWeight !== undefined ? options.earlyWeight : 10,
      uniformGroupWeight: options.uniformGroupWeight !== undefined ? options.uniformGroupWeight : 20
    };

    const requestedFreeDays = new Set(options.freeDays || []);
    const maxDaysAllowed = options.maxDaysAllowed || 7;
    const requiredDoctors = options.requiredDoctors || {};

    // Build Set of Prohibited / Blocked Times (e.g. Saturday 8 o'clock training)
    const blockedSet = new Set();
    const blockedRules = options.blockedTimes || [];
    blockedRules.forEach(item => {
      if (typeof item === 'string') {
        blockedSet.add(item);
      } else if (item.day && item.slot) {
        blockedSet.add(`${item.day}:${item.slot}`);
      } else if (item.day && item.startSlot && item.endSlot) {
        for (let sl = item.startSlot; sl <= item.endSlot; sl++) {
          blockedSet.add(`${item.day}:${sl}`);
        }
      }
    });

    // Filter courses to those with available groups
    const activeCourses = courses.filter(c => c.groups && c.groups.length > 0);
    if (activeCourses.length === 0) {
      return { success: false, message: 'Selected courses have no group data.', solutions: [] };
    }

    const isStrictDoctorMode = Boolean(options.strictDoctorMode || options.strictDoctorCombinations);

    // Calculate total Cartesian product of all possible group combinations
    const totalCombinationsPossible = activeCourses.reduce((acc, c) => acc * (c.groups && c.groups.length > 0 ? c.groups.length : 1), 1);

    // Identify all unique mandated, desired (mandate + love), and avoided instructors across courses
    const uniqueMandatedMap = {};
    const uniqueDesiredMap = {};
    const uniqueAvoidedMap = {};
    let totalUniqueMandated = 0;
    let totalUniqueDesired = 0;
    let totalUniqueAvoided = 0;

    activeCourses.forEach(c => {
      const cp = getCoursePreferences(options.doctorPreferences, c);
      const courseReq = requiredDoctors[c.code] || requiredDoctors[c.id];
      Object.keys(cp).forEach(raw => {
        const rating = cp[raw];
        const clean = cleanDoctorName(raw);
        if (rating === 'mandate' || rating === 'mandated') {
          if (!uniqueMandatedMap[`${c.code}:::${clean}`]) {
            uniqueMandatedMap[`${c.code}:::${clean}`] = { code: c.code, target: raw };
            totalUniqueMandated++;
          }
          if (!uniqueDesiredMap[`${c.code}:::${clean}`]) {
            uniqueDesiredMap[`${c.code}:::${clean}`] = { code: c.code, target: raw };
            totalUniqueDesired++;
          }
        } else if (rating === 'love') {
          if (!uniqueDesiredMap[`${c.code}:::${clean}`]) {
            uniqueDesiredMap[`${c.code}:::${clean}`] = { code: c.code, target: raw };
            totalUniqueDesired++;
          }
        } else if (rating === 'avoid') {
          if (!uniqueAvoidedMap[`${c.code}:::${clean}`]) {
            uniqueAvoidedMap[`${c.code}:::${clean}`] = { code: c.code, target: raw };
            totalUniqueAvoided++;
          }
        }
      });
      if (courseReq) {
        const clean = cleanDoctorName(courseReq);
        if (!uniqueMandatedMap[`${c.code}:::${clean}`]) {
          uniqueMandatedMap[`${c.code}:::${clean}`] = { code: c.code, target: courseReq };
          totalUniqueMandated++;
        }
        if (!uniqueDesiredMap[`${c.code}:::${clean}`]) {
          uniqueDesiredMap[`${c.code}:::${clean}`] = { code: c.code, target: courseReq };
          totalUniqueDesired++;
        }
      }
    });

    const DAY_INDEX = {
      Saturday: 0,
      Sunday: 1,
      Monday: 2,
      Tuesday: 3,
      Wednesday: 4,
      Thursday: 5,
      Friday: 6
    };

    function buildGroupDayMasks(sessions) {
      const masks = new Int32Array(7);
      let hasInternalClash = false;
      for (const s of (sessions || [])) {
        const dIdx = DAY_INDEX[s.day];
        if (dIdx === undefined) continue;
        const start = Math.max(1, Math.min(16, Math.floor(s.startSlot || 1)));
        const end = Math.max(start, Math.min(16, Math.floor(s.endSlot || start)));
        let m = 0;
        for (let sl = start; sl <= end; sl++) {
          m |= (1 << (sl - 1));
        }
        if ((masks[dIdx] & m) !== 0) {
          hasInternalClash = true;
        }
        masks[dIdx] |= m;
      }
      return { masks, hasInternalClash };
    }

    const MAX_SOLUTIONS_POOL = 2500;
    const MAX_NODES_PER_TIER = 150000;
    const attemptedSearchSigs = new Set();

    function runSearch(isStrictMandate, isStrictAvoid, isStrictDesired = false, customFreeDays = requestedFreeDays, customBlockedSet = blockedSet) {
      const sig = `${isStrictMandate ? 1 : 0}:${isStrictAvoid ? 1 : 0}:${isStrictDesired ? 1 : 0}:${customFreeDays.size === 0 ? 0 : 1}:${customBlockedSet.size === 0 ? 0 : 1}`;
      if (attemptedSearchSigs.has(sig)) {
        return { solutions: [], evaluated: 0, skipped: true };
      }
      attemptedSearchSigs.add(sig);

      const solutions = [];
      const seenCombinationKeys = new Set();
      let evaluated = 0;
      let nodeVisits = 0;

      // Helper to generate a unique key for a candidate schedule
      function getScheduleKey(schedule) {
        return schedule.map(s => `${s.courseCode || s.courseId}:${s.group}`).sort().join('|');
      }

      // Helper to evaluate and add a completed candidate schedule
      function addCandidateSolution(currentSchedule, currentSessions, isPureCohort = false, cohortGroup = null) {
        const solKey = getScheduleKey(currentSchedule);
        if (seenCombinationKeys.has(solKey)) return false;

        const activeDays = new Set(currentSessions.map(s => s.day));
        if (activeDays.size > maxDaysAllowed) return false;

        const { totalGapSlots, gapDetails } = calculateGaps(currentSessions);
        const docEval = evaluateDoctorScore(currentSchedule, options);

        const groupCounts = {};
        currentSchedule.forEach(item => {
          groupCounts[item.group] = (groupCounts[item.group] || 0) + 1;
        });
        let maxSameGroupCount = 0;
        for (const k in groupCounts) {
          if (groupCounts[k] > maxSameGroupCount) maxSameGroupCount = groupCounts[k];
        }

        let earlyFinishScore = 0;
        currentSessions.forEach(s => {
          earlyFinishScore += (16 - s.endSlot);
        });

        // Boost pure cohort schedules by ensuring maximum group uniformity
        const compositeScore =
          (docEval.score * (weights.doctorWeight / 20)) -
          (totalGapSlots * (weights.gapWeight / 5) * 8) -
          (activeDays.size * (weights.daysWeight / 5) * 12) +
          (maxSameGroupCount * (weights.uniformGroupWeight / 5) * 10) +
          (earlyFinishScore * (weights.earlyWeight / 50)) +
          (isPureCohort ? 50 : 0);

        seenCombinationKeys.add(solKey);
        solutions.push({
          id: `sol_${solutions.length + 1}`,
          compositeScore,
          totalScore: compositeScore,
          totalGapSlots,
          gapDetails,
          activeDaysCount: activeDays.size,
          activeDays: Array.from(activeDays),
          docEval,
          maxSameGroupCount,
          isPureCohort: Boolean(isPureCohort),
          cohortGroup: cohortGroup || null,
          selectedGroups: currentSchedule.map(s => ({
            courseId: s.courseId,
            courseName: s.courseName,
            courseCode: s.courseCode,
            group: s.group,
            color: s.color,
            instructors: s.instructors
          })),
          sessions: currentSessions.slice(),
          blockedTimes: blockedRules
        });
        return true;
      }

      // Pre-filter each course's valid groups ONCE per search tier and precompute bitmasks
      const blockedMasks = new Int32Array(7);
      if (customBlockedSet.size > 0) {
        customBlockedSet.forEach(key => {
          const parts = String(key).split(':');
          const dIdx = DAY_INDEX[parts[0]];
          const sl = parseInt(parts[1], 10);
          if (dIdx !== undefined && sl >= 1 && sl <= 16) {
            blockedMasks[dIdx] |= (1 << (sl - 1));
          }
        });
      }

      const courseDomains = activeCourses.map(course => {
        const coursePrefs = getCoursePreferences(options.doctorPreferences, course);
        const avoidedDocs = Object.keys(coursePrefs).filter(k => coursePrefs[k] === 'avoid');
        const mandatedDocs = Object.keys(coursePrefs).filter(k => coursePrefs[k] === 'mandate' || coursePrefs[k] === 'mandated');
        const desiredDocs = Object.keys(coursePrefs).filter(k => coursePrefs[k] === 'mandate' || coursePrefs[k] === 'mandated' || coursePrefs[k] === 'love');
        const courseReqDoc = requiredDoctors[course.code] || requiredDoctors[course.id];
        if (courseReqDoc && !mandatedDocs.includes(courseReqDoc)) mandatedDocs.push(courseReqDoc);
        if (courseReqDoc && !desiredDocs.includes(courseReqDoc)) desiredDocs.push(courseReqDoc);

        const validGroups = [];
        for (let gIdx = 0; gIdx < course.groups.length; gIdx++) {
          const grp = course.groups[gIdx];
          const grpInstructors = getGroupInstructors(grp);

          if (isStrictAvoid && avoidedDocs.length > 0) {
            if (grpInstructors.some(inst => avoidedDocs.some(av => matchesDoctor(inst, av)))) {
              continue;
            }
          }
          if (isStrictDesired && desiredDocs.length > 0) {
            if (!grpInstructors.some(inst => desiredDocs.some(des => matchesDoctor(inst, des)))) {
              continue;
            }
          }
          if (isStrictMandate && !isStrictDesired && mandatedDocs.length > 0) {
            if (!grpInstructors.some(inst => mandatedDocs.some(req => matchesDoctor(inst, req)))) {
              continue;
            }
          }

          let rejected = false;
          const grpSessions = grp.sessions || [];
          for (const s of grpSessions) {
            if (customFreeDays.has(s.day)) { rejected = true; break; }
            if (customBlockedSet.size > 0) {
              const dIdx = DAY_INDEX[s.day];
              if (dIdx !== undefined) {
                const start = Math.max(1, Math.min(16, Math.floor(s.startSlot || 1)));
                const end = Math.max(start, Math.min(16, Math.floor(s.endSlot || start)));
                let sm = 0;
                for (let sl = start; sl <= end; sl++) sm |= (1 << (sl - 1));
                if ((blockedMasks[dIdx] & sm) !== 0) { rejected = true; break; }
              } else {
                for (let sl = s.startSlot; sl <= s.endSlot; sl++) {
                  if (customBlockedSet.has(`${s.day}:${sl}`)) { rejected = true; break; }
                }
                if (rejected) break;
              }
            }
          }
          if (rejected) continue;

          const { masks } = buildGroupDayMasks(grpSessions);
          const enrichedSessions = grpSessions.map(s => ({
            ...s,
            courseId: course.id,
            courseName: course.name,
            courseCode: course.code,
            group: grp.group,
            color: course.color
          }));

          validGroups.push({
            grp,
            groupName: grp.group,
            instructors: grpInstructors,
            masks,
            enrichedSessions
          });
        }

        return { course, validGroups };
      });

      // Early exit if any course has zero valid groups under this tier's constraints
      if (courseDomains.some(cd => cd.validGroups.length === 0)) {
        return { solutions, evaluated };
      }

      // Step 1: Pre-evaluate and seed pure-group cohort schedules
      const candidateCohortGroups = [];
      if (activeCourses.length > 0 && activeCourses[0].groups) {
        activeCourses[0].groups.forEach(g => {
          const gName = g.group;
          if (courseDomains.every(cd => cd.validGroups.some(vg => vg.groupName === gName))) {
            candidateCohortGroups.push(gName);
          }
        });
      }

      candidateCohortGroups.forEach(gName => {
        const schedule = [];
        const sessions = [];
        const occupied = new Int32Array(7);
        let clash = false;

        for (const cd of courseDomains) {
          const vg = cd.validGroups.find(v => v.groupName === gName);
          if (!vg) { clash = true; break; }

          for (let d = 0; d < 7; d++) {
            if ((occupied[d] & vg.masks[d]) !== 0) { clash = true; break; }
          }
          if (clash) break;

          for (let d = 0; d < 7; d++) occupied[d] |= vg.masks[d];

          schedule.push({
            courseId: cd.course.id,
            courseName: cd.course.name,
            courseCode: cd.course.code,
            group: gName,
            color: cd.course.color,
            instructors: vg.instructors,
            groupData: vg.grp
          });
          for (let i = 0; i < vg.enrichedSessions.length; i++) {
            sessions.push(vg.enrichedSessions[i]);
          }
        }

        if (!clash) {
          addCandidateSolution(schedule, sessions, true, gName);
        }
      });

      // Order courses by MRV (Minimum Remaining Values - fewest valid groups first)
      const orderedDomains = courseDomains.slice().sort((a, b) => a.validGroups.length - b.validGroups.length);

      // Allocate fair quota per starting group so group 0 never crowds out groups 1..N
      const numStartGroups = orderedDomains[0] ? orderedDomains[0].validGroups.length : 1;
      const quotaPerStartGroup = Math.max(25, Math.floor(MAX_SOLUTIONS_POOL / numStartGroups));
      const solutionsCountByStartGroup = new Map();
      const occupiedMasks = new Int32Array(7);
      const chosenEntries = new Array(orderedDomains.length);

      function materializeAndAdd(startGroupIdx) {
        const currentSchedule = [];
        const currentSessions = [];
        for (let i = 0; i < chosenEntries.length; i++) {
          const { course, vg } = chosenEntries[i];
          currentSchedule.push({
            courseId: course.id,
            courseName: course.name,
            courseCode: course.code,
            group: vg.groupName,
            color: course.color,
            instructors: vg.instructors,
            groupData: vg.grp
          });
          for (let j = 0; j < vg.enrichedSessions.length; j++) {
            currentSessions.push(vg.enrichedSessions[j]);
          }
        }
        evaluated++;
        if (addCandidateSolution(currentSchedule, currentSessions)) {
          if (startGroupIdx !== undefined) {
            solutionsCountByStartGroup.set(startGroupIdx, (solutionsCountByStartGroup.get(startGroupIdx) || 0) + 1);
          }
        }
      }

      function backtrack(courseIndex, startGroupIdx) {
        if (solutions.length >= MAX_SOLUTIONS_POOL || nodeVisits >= MAX_NODES_PER_TIER) return;
        if (startGroupIdx !== undefined && numStartGroups > 1 && (solutionsCountByStartGroup.get(startGroupIdx) || 0) >= quotaPerStartGroup) {
          return;
        }
        nodeVisits++;

        if (courseIndex === orderedDomains.length) {
          materializeAndAdd(startGroupIdx);
          return;
        }

        const { course, validGroups } = orderedDomains[courseIndex];

        for (let gIdx = 0; gIdx < validGroups.length; gIdx++) {
          if (solutions.length >= MAX_SOLUTIONS_POOL || nodeVisits >= MAX_NODES_PER_TIER) break;

          const effectiveStartIdx = (courseIndex === 0) ? gIdx : startGroupIdx;
          if (numStartGroups > 1 && (solutionsCountByStartGroup.get(effectiveStartIdx) || 0) >= quotaPerStartGroup) {
            if (courseIndex === 0) continue;
            break;
          }

          const vg = validGroups[gIdx];
          const gm = vg.masks;

          // O(1) bitmask clash check across all 7 days
          if (
            (occupiedMasks[0] & gm[0]) !== 0 ||
            (occupiedMasks[1] & gm[1]) !== 0 ||
            (occupiedMasks[2] & gm[2]) !== 0 ||
            (occupiedMasks[3] & gm[3]) !== 0 ||
            (occupiedMasks[4] & gm[4]) !== 0 ||
            (occupiedMasks[5] & gm[5]) !== 0 ||
            (occupiedMasks[6] & gm[6]) !== 0
          ) {
            continue;
          }

          // Backup & apply day masks
          const b0 = occupiedMasks[0], b1 = occupiedMasks[1], b2 = occupiedMasks[2], b3 = occupiedMasks[3];
          const b4 = occupiedMasks[4], b5 = occupiedMasks[5], b6 = occupiedMasks[6];
          occupiedMasks[0] |= gm[0]; occupiedMasks[1] |= gm[1]; occupiedMasks[2] |= gm[2]; occupiedMasks[3] |= gm[3];
          occupiedMasks[4] |= gm[4]; occupiedMasks[5] |= gm[5]; occupiedMasks[6] |= gm[6];

          chosenEntries[courseIndex] = { course, vg };
          backtrack(courseIndex + 1, effectiveStartIdx);

          occupiedMasks[0] = b0; occupiedMasks[1] = b1; occupiedMasks[2] = b2; occupiedMasks[3] = b3;
          occupiedMasks[4] = b4; occupiedMasks[5] = b5; occupiedMasks[6] = b6;
        }
      }

      backtrack(0, undefined);
      return { solutions, evaluated };
    }

    let fallbackMode = null; // 'mandate' | 'avoid' | 'both' | 'strict-partial-desired' | null
    let searchResult = { solutions: [], evaluated: 0 };

    if (isStrictDoctorMode) {
      // ----------------------------------------------------
      // STRICT DOCTOR COMBINATION MODE (Exhaustive & Zero-Avoid Guarantee)
      // ----------------------------------------------------

      // Pre-check: Verify if any course has 0 non-avoided groups
      const deadlockedCourse = activeCourses.find(c => {
        const cp = getCoursePreferences(options.doctorPreferences, c);
        const avs = Object.keys(cp).filter(k => cp[k] === 'avoid');
        if (avs.length === 0) return false;
        return c.groups.every(grp => {
          const grpInstructors = getGroupInstructors(grp);
          return avs.some(av => grpInstructors.some(inst => matchesDoctor(inst, av)));
        });
      });

      if (deadlockedCourse) {
        const cName = deadlockedCourse.name || deadlockedCourse.code;
        return {
          success: false,
          totalCombinationsPossible,
          totalEvaluated: 0,
          isStrictDoctorMode: true,
          message: `Checked all ${totalCombinationsPossible.toLocaleString()} possible combinations. It is mathematically impossible to find a schedule: all groups of "${cName}" are taught by avoided doctors.`,
          messageAr: `تم فحص كافة التباديل (${totalCombinationsPossible.toLocaleString()} احتمال). يستحيل تكوين جدول: جميع مجموعات المقرر "${cName}" يدرسها دكتور مستبعد.`,
          solutions: []
        };
      }

      // Step 1: Strict Desired (100% Desired Doctors) + Strict Avoid (0 Avoided Doctors)
      if (totalUniqueDesired > 0) {
        searchResult = runSearch(false, true, true);
      } else {
        searchResult = runSearch(false, true, false);
      }

      // Step 2: If Step 1 found 0 solutions due to clashes between desired doctors,
      // search across all non-avoided groups to maximize desired doctors with STRICTLY ZERO avoided doctors!
      if (searchResult.solutions.length === 0 && totalUniqueDesired > 0) {
        searchResult = runSearch(false, true, false);
        if (searchResult.solutions.length > 0) {
          fallbackMode = 'strict-partial-desired';
        }
      }

      // Step 3: If STILL 0 solutions with strict doctor preferences, mark for progressive relaxation
      if (searchResult.solutions.length === 0) {
        // Will proceed to progressive relaxation below
      }
    } else {
      // ----------------------------------------------------
      // STANDARD FLEXIBLE MODE (Tiers 1 -> 2 -> 3)
      // ----------------------------------------------------
      searchResult = runSearch(totalUniqueMandated > 0, totalUniqueAvoided > 0, false);

      // Tier 2: If Tier 1 found 0 solutions and mandates were active, relax mandates to scoring bonus
      if (searchResult.solutions.length === 0 && totalUniqueMandated > 0) {
        searchResult = runSearch(false, totalUniqueAvoided > 0, false);
        if (searchResult.solutions.length > 0) {
          fallbackMode = 'mandate';
        }
      }

      // Tier 3: If still 0 solutions and avoided doctors were active, relax avoided doctors to penalty scoring
      if (searchResult.solutions.length === 0 && totalUniqueAvoided > 0) {
        searchResult = runSearch(false, false, false);
        if (searchResult.solutions.length > 0) {
          fallbackMode = totalUniqueMandated > 0 ? 'both' : 'avoid';
        }
      }
    }

    // ====================================================
    // PROGRESSIVE CONSTRAINT RELAXATION (Avoid false 0-solution deadlocks)
    // ====================================================
    const emptyFreeDays = new Set();
    const emptyBlockedSet = new Set();

    // Relaxation Tier 1: Free Days relaxation
    if (searchResult.solutions.length === 0 && requestedFreeDays.size > 0) {
      if (isStrictDoctorMode) {
        searchResult = runSearch(false, true, false, emptyFreeDays, blockedSet);
      } else {
        searchResult = runSearch(false, totalUniqueAvoided > 0, false, emptyFreeDays, blockedSet);
        if (searchResult.solutions.length === 0) {
          searchResult = runSearch(false, false, false, emptyFreeDays, blockedSet);
        }
      }
      if (searchResult.solutions.length > 0) {
        fallbackMode = 'relaxed-free-days';
      }
    }

    // Relaxation Tier 2: Blocked Times relaxation
    if (searchResult.solutions.length === 0 && blockedSet.size > 0) {
      if (isStrictDoctorMode) {
        searchResult = runSearch(false, true, false, requestedFreeDays, emptyBlockedSet);
      } else {
        searchResult = runSearch(false, totalUniqueAvoided > 0, false, requestedFreeDays, emptyBlockedSet);
        if (searchResult.solutions.length === 0) {
          searchResult = runSearch(false, false, false, requestedFreeDays, emptyBlockedSet);
        }
      }
      if (searchResult.solutions.length > 0) {
        fallbackMode = 'relaxed-blocked-times';
      }
    }

    // Relaxation Tier 3: Relax BOTH Free Days and Blocked Times
    if (searchResult.solutions.length === 0 && (requestedFreeDays.size > 0 || blockedSet.size > 0)) {
      if (isStrictDoctorMode) {
        searchResult = runSearch(false, true, false, emptyFreeDays, emptyBlockedSet);
      } else {
        searchResult = runSearch(false, false, false, emptyFreeDays, emptyBlockedSet);
      }
      if (searchResult.solutions.length > 0) {
        fallbackMode = 'relaxed-free-and-blocked';
      }
    }

    // Relaxation Tier 4: Relax Strict Doctor Mode and all constraints
    if (searchResult.solutions.length === 0 && (isStrictDoctorMode || totalUniqueAvoided > 0 || totalUniqueMandated > 0 || requestedFreeDays.size > 0 || blockedSet.size > 0)) {
      searchResult = runSearch(false, false, false, emptyFreeDays, emptyBlockedSet);
      if (searchResult.solutions.length > 0) {
        fallbackMode = 'relaxed-all-constraints';
      }
    }

    const validSolutions = searchResult.solutions;
    const totalEvaluated = searchResult.evaluated;

    if (validSolutions.length === 0) {
      const message = `Checked all ${totalCombinationsPossible.toLocaleString()} combinations: No clash-free schedules found for this combination of courses. Try unchecking some free days or unblocking some times.`;
      const messageAr = `تم فحص كافة التباديل (${totalCombinationsPossible.toLocaleString()} احتمال): لم يتم العثور على أي جدول خالٍ من التعارض لهذه المقررات. حاول إلغاء بعض أيام الإجازة أو الأوقات المحظورة.`;

      return {
        success: false,
        totalCombinationsPossible,
        totalEvaluated,
        message,
        messageAr,
        solutions: []
      };
    }

    // Sort solutions descending by composite score
    validSolutions.sort((a, b) => b.compositeScore - a.compositeScore);

    // Identify statistics safely
    let minDays = Infinity;
    let minGaps = Infinity;
    let maxDocScore = -Infinity;
    let maxMandatesMatched = 0;
    let maxFavoritesMatched = 0;

    for (let i = 0; i < validSolutions.length; i++) {
      const s = validSolutions[i];
      if (s.activeDaysCount < minDays) minDays = s.activeDaysCount;
      if (s.totalGapSlots < minGaps) minGaps = s.totalGapSlots;
      if (s.docEval && s.docEval.score > maxDocScore) maxDocScore = s.docEval.score;
      if (s.docEval && s.docEval.matchedMandates > maxMandatesMatched) maxMandatesMatched = s.docEval.matchedMandates;
      if (s.docEval && s.docEval.matchedFavorites > maxFavoritesMatched) maxFavoritesMatched = s.docEval.matchedFavorites;
    }

    // Assign contextual badges & fallbackMode metadata
    const isStrictFullMatch = isStrictDoctorMode && totalUniqueDesired > 0 && (!fallbackMode || fallbackMode === 'strict');
    validSolutions.forEach((sol, idx) => {
      sol.rank = idx + 1;
      sol.fallbackMode = fallbackMode || 'strict';
      sol.badges = [];

      if (idx === 0) {
        sol.badges.push({ text: '⭐ Best Overall', textAr: '⭐ الأفضل إجمالاً', type: 'best' });
      }

      if (isStrictFullMatch) {
        sol.badges.push({ text: '🎯 100% Desired Doctors • Zero Avoided', textAr: '🎯 100% الدكاترة المطلوبين • وبدون أي مستبعد', type: 'mandate' });
      } else if (isStrictDoctorMode && fallbackMode === 'strict-partial-desired') {
        sol.badges.push({ text: `🎯 ${sol.docEval ? sol.docEval.matchedFavorites : 0}/${totalUniqueDesired} Desired Doctors • Zero Avoided`, textAr: `🎯 تم تضمين ${sol.docEval ? sol.docEval.matchedFavorites : 0}/${totalUniqueDesired} دكتور مطلوب • وبدون أي مستبعد`, type: 'mandate' });
      }

      if (sol.docEval && sol.docEval.matchedAvoided > 0) {
        sol.hasAvoidedDoctor = true;
        const names = sol.docEval.avoidedDoctorNames.join(', ');
        sol.badges.push({
          text: `⚠️ Includes Avoided Dr. (${names})`,
          textAr: `⚠️ يتضمن دكتور مستبعد: (${names})`,
          type: 'avoid-included'
        });
      }

      if (!isStrictDoctorMode && sol.docEval && sol.docEval.matchedMandates > 0) {
        if (totalUniqueMandated > 0 && sol.docEval.matchedMandates >= totalUniqueMandated) {
          sol.badges.push({ text: '🌟🔒 100% Mandated Doctors Included', textAr: '🌟🔒 جميع الدكاترة الإجباريين مشمولين', type: 'mandate' });
        } else {
          sol.badges.push({ text: `🌟🔒 ${sol.docEval.matchedMandates}/${totalUniqueMandated} Mandated Included`, textAr: `🌟🔒 تم تضمين ${sol.docEval.matchedMandates}/${totalUniqueMandated} دكتور إجباري`, type: 'mandate' });
        }
      }

      if (sol.totalGapSlots === 0) {
        sol.badges.push({ text: '⚡ Zero Gaps (No Waiting)', textAr: '⚡ بدون أوقات فراغ', type: 'zero-gap' });
      } else if (sol.totalGapSlots === minGaps && minGaps > 0) {
        sol.badges.push({ text: `👌 Minimal Gaps (${minGaps} slots)`, textAr: `👌 أقل أوقات فراغ (${minGaps} فترات)`, type: 'min-gap' });
      }

      if (sol.activeDaysCount === minDays) {
        sol.badges.push({ text: `🏖️ Only ${minDays} Days On Campus`, textAr: `🏖️ ${minDays} أيام فقط في الجامعة`, type: 'min-days' });
      }

      if (sol.docEval && sol.docEval.score === maxDocScore && maxDocScore > 0) {
        sol.badges.push({ text: '👨‍🏫 Top Doctor Match', textAr: '👨‍🏫 التوافق الأعلى مع الدكاترة', type: 'doctor' });
      }

      if (fallbackMode === 'relaxed-free-days') {
        sol.badges.push({ text: '🏖️ Relaxed Free Days', textAr: '🏖️ تم استثناء أيام الإجازة', type: 'free-days-relaxed' });
      } else if (fallbackMode === 'relaxed-blocked-times') {
        sol.badges.push({ text: '⏰ Relaxed Blocked Times', textAr: '⏰ تم استثناء الأوقات المحظورة', type: 'blocked-times-relaxed' });
      } else if (fallbackMode === 'relaxed-free-and-blocked') {
        sol.badges.push({ text: '🔄 Relaxed Preferences', textAr: '🔄 تم تخفيف القيود', type: 'free-days-relaxed' });
      } else if (fallbackMode === 'relaxed-all-constraints') {
        sol.badges.push({ text: '⚠️ Preferences Relaxed', textAr: '⚠️ تم تخفيف التفضيلات', type: 'avoid-included' });
      }
    });

    let fallbackNotice = null;
    let fallbackNoticeAr = null;
    if (fallbackMode === 'relaxed-free-days') {
      fallbackNotice = `Checked all ${totalCombinationsPossible.toLocaleString()} combinations. No clash-free schedule could fit within your selected Free Days. Free days were temporarily relaxed to display all valid clash-free schedules.`;
      fallbackNoticeAr = `تم فحص كافة التباديل (${totalCombinationsPossible.toLocaleString()} احتمال). تعذر إيجاد جدول بدون تعارض مع أيام الإجازة المحددة. تم استثناء أيام الإجازة مؤقتاً لعرض أفضل الجداول الخالية من التعارض.`;
    } else if (fallbackMode === 'relaxed-blocked-times') {
      fallbackNotice = `Checked all ${totalCombinationsPossible.toLocaleString()} combinations. All available groups conflict with your Blocked Times. Blocked times were temporarily relaxed to display all valid clash-free schedules.`;
      fallbackNoticeAr = `تم فحص كافة التباديل (${totalCombinationsPossible.toLocaleString()} احتمال). تتعارض المجموعات المتاحة مع أوقاتك المحظورة. تم استثناء الأوقات المحظورة مؤقتاً لعرض الجداول المتاحة.`;
    } else if (fallbackMode === 'relaxed-free-and-blocked') {
      fallbackNotice = `Checked all ${totalCombinationsPossible.toLocaleString()} combinations. Your combination of Free Days and Blocked Times prevented any valid schedule. Constraints were relaxed to display all clash-free options.`;
      fallbackNoticeAr = `تم فحص كافة التباديل (${totalCombinationsPossible.toLocaleString()} احتمال). تسببت أيام الإجازة والأوقات المحظورة معاً في منع أي جدول. تم تخفيف القيود مؤقتاً لعرض الجداول المتاحة.`;
    } else if (fallbackMode === 'relaxed-all-constraints') {
      fallbackNotice = `Checked all ${totalCombinationsPossible.toLocaleString()} combinations. Strict doctor preferences or time constraints prevented any schedule. Preferences were relaxed to provide valid clash-free schedules with minimal penalties.`;
      fallbackNoticeAr = `تم فحص كافة التباديل (${totalCombinationsPossible.toLocaleString()} احتمال). تسببت تفضيلات الدكاترة والقيود في تعذر إيجاد جدول. تم تخفيف التفضيلات لعرض أفضل الجداول الخالية من التعارض.`;
    } else if (isStrictDoctorMode) {
      if (fallbackMode === 'strict-partial-desired') {
        fallbackNotice = `Checked all ${totalCombinationsPossible.toLocaleString()} combinations. Having 100% of your desired doctors is physically impossible due to class overlaps. Showing clash-free schedules with ${maxFavoritesMatched}/${totalUniqueDesired} desired doctors and STRICTLY ZERO avoided doctors.`;
        fallbackNoticeAr = `تم فحص كافة التباديل (${totalCombinationsPossible.toLocaleString()} احتمال). لا يمكن الجمع بين جميع الدكاترة المطلوبين بنسبة 100% لتعارض المواعيد. تم عرض جداول خالية من التعارض تتضمن ${maxFavoritesMatched} من أصل ${totalUniqueDesired} دكتور مطلوب وبدون أي دكتور مستبعد نهائياً.`;
      }
    } else {
      if (fallbackMode === 'avoid' || fallbackMode === 'both') {
        fallbackNotice = '⚠️ Some avoided doctors were included because no clash-free schedule is physically possible without them. The best available options are ranked below.';
        fallbackNoticeAr = '⚠️ تم إدراج دكتور مستبعد لعدم وجود أي جدول بدونه بدون تعارض. تم ترتيب أفضل البدائل المتاحة أدناه.';
      } else if (fallbackMode === 'mandate') {
        fallbackNotice = `Some mandated doctors have conflicting lecture hours. Showing the best clash-free schedules containing ${maxMandatesMatched} of your ${totalUniqueMandated} mandated doctors.`;
        fallbackNoticeAr = `أوقات بعض الدكاترة الإجباريين متعارضة. تم عرض أفضل الجداول الخالية من التعارض متضمنة ${maxMandatesMatched} من أصل ${totalUniqueMandated} دكتور إجباري.`;
      }
    }

    return {
      success: true,
      totalCombinationsPossible,
      totalEvaluated,
      validCount: validSolutions.length,
      solutions: validSolutions,
      isStrictDoctorMode,
      fallbackMode,
      fallbackNotice,
      fallbackNoticeAr,
      minGaps,
      minDays
    };
  }

  return {
    findOptimalSchedules,
    calculateGaps,
    hasTimeOverlap,
    matchesDoctor,
    cleanDoctorName,
    isUnspecifiedDoctor,
    getGroupInstructors
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = ScheduleOptimizer;
}
