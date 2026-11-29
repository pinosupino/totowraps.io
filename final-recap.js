(() => {
  const DAY_SECONDS = 86400;
  let state = null;
  let recap = null;
  let screenIndex = 0;
  let swipeStartX = null;


  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#039;'
  }[char]));
  const word = (value, singular, plural) => Number(value) === 1 ? singular : plural;
  const nameList = names => {
    const list = (names || []).filter(Boolean).map(esc);
    if (list.length <= 1) return list[0] || '';
    if (list.length === 2) return `${list[0]} and ${list[1]}`;
    return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
  };
  const clockSec = value => {
    const parts = String(value || '').split(':').map(Number);
    if (parts.length < 2 || parts.some(Number.isNaN)) return null;
    return parts[0] * 3600 + parts[1] * 60 + (parts[2] || 0);
  };
  const isoDate = value => {
    const text = String(value || '');
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
    const match = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    return match ? `${match[3]}-${match[2].padStart(2,'0')}-${match[1].padStart(2,'0')}` : '';
  };
  const dayDiff = (from, to) => {
    const left = Date.parse(`${isoDate(from)}T00:00:00Z`);
    const right = Date.parse(`${isoDate(to)}T00:00:00Z`);
    return Number.isFinite(left) && Number.isFinite(right) ? Math.round((right - left) / (DAY_SECONDS * 1000)) : 0;
  };
  const gameSec = (time, day, explicitDate=null) => {
    const sec = clockSec(time);
    if (sec === null) return null;
    const start = clockSec(day?.approvedAt);
    const baseDate = isoDate(day?.approvedDate || day?.date);
    if (start === null) return sec;
    if (explicitDate && baseDate) return dayDiff(baseDate, explicitDate) * DAY_SECONDS + sec;
    return sec <= start ? sec + DAY_SECONDS : sec;
  };
  const alignClockSecToReference = (time, referenceSec) => {
    const sec = clockSec(time);
    if (sec === null || referenceSec === null) return null;
    const candidates = [sec - DAY_SECONDS, sec, sec + DAY_SECONDS];
    return candidates.reduce((best, candidate) =>
      Math.abs(candidate - referenceSec) < Math.abs(best - referenceSec) ? candidate : best
    );
  };
  const wrapTimelineSec = day =>
    gameSec(day?.wrapTime, day, day?.wrapDate || null);
  const betTimelineSec = (guess, referenceSec) =>
    alignClockSecToReference(guess?.time, referenceSec);
  const betGap = (guess, day) => {
    if (day?.noWinner) {
      const betClock = clockSec(guess?.time);
      const wrapClock = clockSec(day?.wrapTime);
      if (betClock === null || wrapClock === null) return null;
      const raw = Math.abs(betClock - wrapClock);
      return Math.min(raw,DAY_SECONDS - raw);
    }
    const wrap = wrapTimelineSec(day);
    const bet = betTimelineSec(guess, wrap);
    return bet === null || wrap === null ? null : Math.abs(bet - wrap);
  };
  const betMinuteGap = (guess, day) => {
    if (!guess?.time || !day?.wrapTime) return null;
    const wrap = wrapTimelineSec(day);
    const bet = betTimelineSec(guess, wrap);
    if (bet === null || wrap === null) return null;
    const betEnd = bet + 59;
    if (wrap >= bet && wrap <= betEnd) return 0;
    return wrap < bet ? bet - wrap : wrap - betEnd;
  };
  const isExactWinner = (name, day) => {
    if (!name || day?.noWinner) return false;
    const guess = (day?.guesses || []).find(item => item.name === name);
    return betMinuteGap(guess, day) === 0;
  };
  const territoryCalculationMode = day => {
    const storedMode = day?.historicalImport?.calculationMode;
    if (storedMode === 'legacy' || storedMode === 'current') return storedMode;
    return String(day?.date || '') <= '2026-06-29' ? 'legacy' : 'current';
  };
  const territoryBoundarySec = (prevSec,nextSec,mode) =>
    mode === 'legacy'
      ? Math.floor((prevSec + nextSec) / 2) + 1
      : Math.floor((prevSec + 60 + nextSec) / 2);
  const hasOuterTerritoryLimit = day => {
    const gameDate = String(day?.date || day?.approvedDate || '');
    return !gameDate || gameDate >= '2026-07-16';
  };
  const territoryBoundaries = (day, referenceSec=null) => {
    const mode = territoryCalculationMode(day);
    const outerLimit = hasOuterTerritoryLimit(day);
    const valid = (day?.guesses || []).filter(guess => guess?.time).map(guess => ({
      name:guess.name,
      sec:referenceSec === null
        ? gameSec(guess.time,day,guess.date || null)
        : betTimelineSec(guess,referenceSec)
    })).filter(guess => guess.sec !== null).sort((a,b) => a.sec-b.sec);
    const groups = [];
    valid.forEach(guess => {
      const existing = groups.find(group => group.sec === guess.sec);
      if (existing) existing.names.push(guess.name);
      else groups.push({sec:guess.sec,names:[guess.name]});
    });
    return groups.map((group,index) => ({
      names:group.names,
      start:index
        ? territoryBoundarySec(groups[index-1].sec,group.sec,mode)
        : outerLimit ? group.sec - 1800 : Number.NEGATIVE_INFINITY,
      end:index < groups.length - 1
        ? territoryBoundarySec(group.sec,groups[index+1].sec,mode) - 1
        : outerLimit ? group.sec + 59 + 1800 : Number.POSITIVE_INFINITY
    }));
  };
  const wrongTerritoryGap = (name, day) => {
    const wrap = wrapTimelineSec(day);
    const slice = territoryBoundaries(day,wrap).find(item => item.names.includes(name));
    if (wrap === null || !slice || (wrap >= slice.start && wrap <= slice.end)) return null;
    return wrap < slice.start ? slice.start - wrap : wrap - slice.end;
  };
  const territoryGapAtWrapSec = (name, day, wrapSec) => {
    const slice = territoryBoundaries(day,wrapSec).find(item => item.names.includes(name));
    if (!slice || (wrapSec >= slice.start && wrapSec <= slice.end)) return null;
    return wrapSec < slice.start ? slice.start - wrapSec : wrapSec - slice.end;
  };
  const compatibleHistoricalWrapSecs = day => {
    const wrap = wrapTimelineSec(day);
    if (wrap === null) return [];
    const winners = winnerNames(day);
    if (!winners.length) return [];

    const base = Math.floor(wrap / 60) * 60;
    const compatible = [];

    for (let second = 0; second < 60; second += 1) {
      const candidate = base + second;
      const slices = territoryBoundaries(day,candidate);
      const winningSlice = slices.find(slice =>
        candidate >= slice.start && candidate <= slice.end
      );
      if (
        winningSlice &&
        winningSlice.names.length === winners.length &&
        winners.every(name => winningSlice.names.includes(name))
      ) {
        compatible.push(candidate);
      }
    }

    return compatible;
  };
  const possiblyWrongWithinSec = (name, day, thresholdSec) => {
    const historical =
      day?.historicalImport?.source === 'migration-data.json' &&
      /^\d{1,2}:\d{2}$/.test(String(day?.wrapTime || ''));

    if (!historical) {
      const gap = wrongTerritoryGap(name,day);
      return gap !== null && gap < thresholdSec;
    }

    const candidates = compatibleHistoricalWrapSecs(day);
    if (!candidates.length) return false;

    const gaps = candidates.map(wrapSec =>
      territoryGapAtWrapSec(name,day,wrapSec)
    );

    return gaps.some(gap => gap !== null && gap < thresholdSec);
  };
  const compactTime = seconds => {
    if (seconds === null || !Number.isFinite(seconds)) return '—';
    const sec = Math.round(seconds);
    const hour = Math.floor(sec / 3600);
    const min = Math.floor((sec % 3600) / 60);
    const rest = sec % 60;
    if (hour) return `${hour}h ${min}m`;
    if (min) return `${min}m ${rest}s`;
    return `${rest}s`;
  };
  const winnerNames = day => {
    if (day?.noWinner) return [];
    if (Array.isArray(day?.winners) && day.winners.length) {
      return day.winners.map(item => typeof item === 'string' ? item : item?.name).filter(Boolean);
    }
    return day?.winner ? [day.winner] : [];
  };
  const getCompletedDays = source => {
    const days = Array.isArray(source?.days) ? [...source.days] : [];
    if (source?.today?.wrapTime) {
      const key = `${source.today.date || ''}|${source.today.wrapTime}`;
      const exists = days.some(day => `${day.date || ''}|${day.wrapTime || ''}` === key);
      if (!exists) days.push(source.today);
    }
    return days.filter(day => day?.wrapTime);
  };
  const displayedProgressIsFinal = () => {
    return state?.recapReady === true;
    /*
    const text = document.querySelector('.hdr-day')?.textContent || '';
    const match = text.match(/Day\s+(\d+)\s*\/\s*(\d+)/i);
    return Boolean(match && Number(match[1]) === Number(match[2])); */
  };
  const displayedProjectTotalDays = fallback => {
    const text = document.querySelector('.hdr-day')?.textContent || '';
    const match = text.match(/Day\s+\d+\s*\/\s*(\d+)/i);
    return match ? Number(match[1]) : fallback;
  };
  const isCogImageName = name => /\.(?:avif|gif|jpe?g|png|webp)$/i.test(String(name || ''));
  const fetchWithTimeout = (url, options={}, timeout=1800) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(),timeout);
    return fetch(url,{...options,signal:controller.signal}).finally(() => clearTimeout(timer));
  };

  function calculate(source) {
    const days = getCompletedDays(source);
    const players = (source.playerRoster || []).map(player => player.name).filter(Boolean);
    const stats = new Map(players.map(name => [name, {
      name, score:Number(source.scores?.[name] || 0), wins:0, exact:0, bets:0, forgot:0,
      gaps:[], gapPoints:[], closeWrong:0, winStreak:0, longestWinStreak:0
    }]));
    const ensure = name => {
      if (!stats.has(name)) stats.set(name, {name,score:Number(source.scores?.[name]||0),wins:0,exact:0,bets:0,forgot:0,gaps:[],gapPoints:[],closeWrong:0,winStreak:0,longestWinStreak:0});
      return stats.get(name);
    };
    let totalBets = 0;
    let totalForgot = 0;
    const noWinnerEntries = [];
    let exactDays = 0;
    let closestWrong = null;
    let furthestNoWinner = null;
    let furthestWinningDay = null;
    const leadChanges = [];
    let previousLeader = null;
    const runningScores = new Map(players.map(name => [name, 0]));
    const runningWins = new Map(players.map(name => [name, 0]));
    const streakWinsByDate = new Map();

    days.forEach(day => {
      const gameDate = isoDate(day?.date);
      if (!gameDate) return;

      if (!streakWinsByDate.has(gameDate)) {
        streakWinsByDate.set(gameDate, new Map());
      }

      const winsThisDate = streakWinsByDate.get(gameDate);

      winnerNames(day).forEach(name => {
        winsThisDate.set(
          name,
          (winsThisDate.get(name) || 0) + 1
        );
      });
    });
    
    const orderedStreakDates =
      [...streakWinsByDate.keys()].sort();
    
    stats.forEach(player => {
      let currentStreak = 0;
      let longestStreak = 0;

      orderedStreakDates.forEach(gameDate => {
        const winsThisDate =
          streakWinsByDate.get(gameDate);
        const wins =
          winsThisDate.get(player.name) || 0;

        if (wins > 0) {
          currentStreak += wins;
          longestStreak = Math.max(
            longestStreak,
            currentStreak
          );
        } else {
          currentStreak = 0;
        }
      });

      player.winStreak = currentStreak;
      player.longestWinStreak = longestStreak;
    });

    days.forEach((day, dayIndex) => {
      const winners = new Set(winnerNames(day));
      if (!winners.size) noWinnerEntries.push({
        date:day.date || day.approvedDate || '',
        estWrap:day.estWrap || '—',
        wrapTime:day.wrapTime || '—',
        dayIndex
      });
      if ([...winners].some(name => isExactWinner(name, day))) exactDays += 1;

      stats.forEach(player => {
        if (winners.has(player.name)) {
          player.wins += 1;
          if (isExactWinner(player.name, day)) player.exact += 1;
          runningScores.set(player.name, (runningScores.get(player.name) || 0) + Number((day.winners||[]).find(w=>w.name===player.name)?.points ?? day.points ?? 0));
          runningWins.set(player.name, (runningWins.get(player.name) || 0) + 1);
        }
      });

      const dayGuesses = Array.isArray(day.guesses) ? day.guesses : [];
      stats.forEach(player => {
        const guess = dayGuesses.find(item => item.name === player.name);
        if (guess && !guess.time) {
          player.forgot += 1;
          totalForgot += 1;
        }
      });
      dayGuesses.forEach(guess => {
        if (!guess?.name || !guess?.time) return;
        const player = ensure(guess.name);
        const gap = betGap(guess, day);
        player.bets += 1;
        totalBets += 1;
        if (gap !== null) {
          player.gaps.push(gap);
          player.gapPoints.push({dayIndex,gap});
        }
        const item = {name:guess.name,gap,date:day.date || '',bet:guess.time,wrap:day.wrapTime,dayIndex};
        if (
          hasOuterTerritoryLimit(day) &&
          !winners.size &&
          gap !== null &&
          (!furthestNoWinner || gap > furthestNoWinner.gap)
        ) furthestNoWinner = item;
        if (
          hasOuterTerritoryLimit(day) &&
          winners.size &&
          gap !== null &&
          (!furthestWinningDay || gap > furthestWinningDay.gap)
        ) furthestWinningDay = item;
        if (!winners.has(guess.name) && gap !== null) {
          if (possiblyWrongWithinSec(guess.name,day,60)) player.closeWrong += 1;
          const territoryGap = wrongTerritoryGap(guess.name,day);
          if (
            String(day?.date || day?.approvedDate || '') >= '2026-08-24' &&
            territoryGap !== null &&
            (!closestWrong || territoryGap < closestWrong.gap)
          ) {
            closestWrong = {...item,gap:territoryGap};
          }
        }
      });

      for(const p of day.penalties||[]) runningScores.set(p.name,(runningScores.get(p.name)||0)+Number(p.points||0));
      if((day.unit||"main")==="main") for(const f of source.recapFTO||[]) if(isoDate(f.date)===isoDate(day.date)) for(const n of f.winners) runningScores.set(n,(runningScores.get(n)||0)+1);
      const rankedLeaders = [...runningScores.entries()].sort((a,b) =>
        b[1]-a[1] ||
        (runningWins.get(b[0]) || 0) - (runningWins.get(a[0]) || 0)
      );

      let leader = rankedLeaders[0]?.[0] || null;

      if (previousLeader && leader && leader !== previousLeader) {
        const topScore = runningScores.get(leader) || 0;
        const topWins = runningWins.get(leader) || 0;
        const previousScore = runningScores.get(previousLeader) || 0;
        const previousWins = runningWins.get(previousLeader) || 0;

        if (topScore === previousScore && topWins === previousWins) {
          leader = previousLeader;
        }
      }

      if (previousLeader && leader && leader !== previousLeader) {
        leadChanges.push({dayIndex,from:previousLeader,to:leader});
      }
      if (leader) previousLeader = leader;
    });

    const list = [...stats.values()].map(player => ({
      ...player,
      avgGap:player.gaps.length ? player.gaps.reduce((sum,value) => sum + value,0) / player.gaps.length : null,
      winRate:player.bets > 0 ? player.wins / player.bets : null
    }));
    const leaderboard = [...list].sort((a,b) => b.score-a.score || b.wins-a.wins || a.name.localeCompare(b.name));
    const accuracyEligible = [...list].filter(item => item.avgGap !== null);
    const mostAccurateRanking = [...accuracyEligible].sort((a,b) => a.avgGap-b.avgGap || b.bets-a.bets);
    const leastAccurateRanking = [...accuracyEligible].sort((a,b) => b.avgGap-a.avgGap || b.bets-a.bets);
    const mostAccurate = mostAccurateRanking[0] || null;
    const leastAccurate = leastAccurateRanking[0] || null;
    const mostForgot = [...list].sort((a,b) => b.forgot-a.forgot || a.name.localeCompare(b.name))[0] || null;
    const exactPlayers = [...list].filter(item => item.exact > 0).sort((a,b) => b.exact-a.exact || b.wins-a.wins || a.name.localeCompare(b.name));
    const maxBets = Math.max(0,...list.map(item => item.bets));
    const mostReliable = list.filter(item => item.bets === maxBets).sort((a,b) => a.name.localeCompare(b.name));
    const maxStreak = Math.max(0,...list.map(item => item.longestWinStreak));
    const longestStreak = list.filter(item => item.longestWinStreak === maxStreak && maxStreak > 0).sort((a,b) => a.name.localeCompare(b.name));
    const maxCloseWrong = Math.max(0,...list.map(item => item.closeWrong));
    const closeWrongLeaders = list.filter(item => item.closeWrong === maxCloseWrong && maxCloseWrong > 0).sort((a,b) => a.name.localeCompare(b.name));
    const winRateEligible = list.filter(
      item => item.winRate !== null
    );
    const winRateRanking = [...winRateEligible].sort((a,b) =>
      (b.wins * a.bets) - (a.wins * b.bets) ||
      b.wins-a.wins ||
      b.bets-a.bets ||
      a.name.localeCompare(b.name)
    );
    const bestWinRatePlayer = winRateRanking[0] || null;
    const bestWinRate = bestWinRatePlayer
      ? winRateEligible
          .filter(item => item.wins * bestWinRatePlayer.bets === bestWinRatePlayer.wins * item.bets)
          .sort((a,b) => b.wins-a.wins || b.bets-a.bets || a.name.localeCompare(b.name))
      : [];
    return {days,list,leaderboard,totalBets,totalForgot,noWinnerEntries,exactDays,closestWrong,furthestNoWinner,furthestWinningDay,leadChanges:source.recapLeadChanges||leadChanges,mostAccurate,leastAccurate,mostAccurateRanking,leastAccurateRanking,mostReliable,mostForgot,exactPlayers,longestStreak,closeWrongLeaders,bestWinRate,winRateRanking};
  }

  function stat(value, label) {
    return `<div class="final-recap-stat"><strong>${esc(value)}</strong><span>${esc(label)}</span></div>`;
  }
  function award(label, value) {
    return `<div class="final-recap-award"><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`;
  }
  function splitShowcaseAward(label, names, value, tone='gold', detail='') {
    return `<div class="final-recap-showcase-card final-recap-showcase-split" data-tone="${tone}">
      <span>${esc(label)}</span>
      <strong>${esc(value)}</strong>
      <b>${esc(names)}</b>
      ${detail ? `<small>${esc(detail)}</small>` : ''}
    </div>`;
  }
  function rankedFinalLeaderboard(data) {
    if(Array.isArray(state?.recapBoard))return state.recapBoard;
    let previousRank = 0;
    let previousScore = null;
    let previousWins = null;
    return [...(data.leaderboard || [])].map((entry,index) => {
      const score = Number(entry.score) || 0;
      const wins = Number(entry.wins) || 0;
      const rank = score > 0
        ? (score === previousScore && wins === previousWins ? previousRank : index + 1)
        : '—';
      if (score > 0) {
        previousRank = rank;
        previousScore = score;
        previousWins = wins;
      }
      return {...entry,score,wins,rank};
    });
  }
  function groupedFinalLeaderboard(data) {
    return rankedFinalLeaderboard(data).reduce((groups,entry) => {
      if (!Number.isInteger(entry.rank) || entry.score <= 0) return groups;
      const previous = groups[groups.length - 1];
      if (previous && previous.rank === entry.rank) {
        previous.players.push(entry);
      } else {
        groups.push({ rank:entry.rank, score:entry.score, wins:entry.wins, players:[entry] });
      }
      return groups;
    }, []);
  }
  function rankedGroupNames(group) {
    return group?.players?.length
      ? group.players.map(player => `<span>${esc(player.name)}</span>`).join('')
      : '<span>—</span>';
  }
  function thankYouStandings(data) {
    const ranked = rankedFinalLeaderboard(data);
    const topGroups = groupedFinalLeaderboard(data).filter(group => Number(group.rank) <= 3);
    const rest = ranked.filter(entry => !(entry.score > 0 && Number(entry.rank) <= 3));

    const topRows = topGroups.map(group => `<div class="final-recap-thankyou-row">
      <span class="final-recap-thankyou-rank">${esc(group.rank)}</span>
      <strong class="final-recap-thankyou-names">${group.players.map(player => `<span>${esc(player.name)}</span>`).join('')}</strong>
      <span>${group.score} ${word(group.score,'pt','pts')} · ${group.wins} ${word(group.wins,'win','wins')}</span>
    </div>`).join('');

    const rows = entries => entries.map(entry => `<div class="final-recap-thankyou-row">
      <span class="final-recap-thankyou-rank">${esc(entry.rank)}</span>
      <strong>${esc(entry.name)}</strong>
      <span>${entry.score} ${word(entry.score,'pt','pts')} · ${entry.wins} ${word(entry.wins,'win','wins')}</span>
    </div>`).join('');

    return `<div class="final-recap-thankyou-standings">
      <div class="final-recap-thankyou-top">${topRows}</div>
      <div class="final-recap-thankyou-rest">${rows(rest)}</div>
      <p class="final-recap-closing-copy">It was an honor to freerun with you</p>
    </div>`;
  }

  function finalStandingsImageFrame(data) {
    if (data.finalStandingsImageSrc) {
      return `<div class="final-recap-standings-image-frame" data-final-standings-image><img class="final-recap-standings-image" src="${esc(data.finalStandingsImageSrc)}" alt="Final TotoSWrap standings"></div>`;
    }
    return '<div class="final-recap-standings-image-frame" data-final-standings-image><span>Could not create final standings image.</span></div>';
  }
  async function createFinalStandingsImageSrc(data) {
    try {
      const renderer = window.TotoWrapFinalStandingsExport;
      if (!renderer?.renderDataUrl) throw new Error('Standings renderer is not available');
      const src = await renderer.renderDataUrl(rankedFinalLeaderboard(data), {
        omitLogo: true,
        omitFooter: true,
        canvasHeight: 3000,
        contentTop: 190
      });
      const img = new Image();
      img.src = src;
      await img.decode?.().catch(() => {});
      return src;
    } catch (error) {
      console.error('Final standings image failed:', error);
      return '';
    }
  }
  function furthestComparisonCard(noWinner, winningDay) {
    const row = (label, item) => `<div class="final-recap-furthest-row">
      <span>${esc(label)}</span>
      <strong>${esc(item ? `${compactTime(item.gap)} off` : '—')}</strong>
      <b>${esc(item?.name || '—')}</b>
      <small>${esc(item ? `Day ${item.dayIndex} · ${formatDate(item.date)}` : 'No qualifying day')}</small>
    </div>`;
    return `<div class="final-recap-showcase-card final-recap-furthest-card" data-tone="red">
      <span>Furthest from the official wrap</span>
      <div>${row('Winning day',winningDay)}${row('No-winner day',noWinner)}</div>
    </div>`;
  }
  function reactionCard(label, file, tone) {
    return `<div class="final-recap-reaction-card" data-tone="${tone}">
      <span>${esc(label)}</span>
      <div class="final-recap-reaction-media">
        <video muted loop playsinline preload="auto" aria-label="${esc(label)}">
          <source src="${esc(file)}?mobile-video=2" type="video/mp4">
        </video>
        <button class="final-recap-sound-toggle" type="button" aria-label="Turn sound on">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path class="final-recap-sound-speaker" d="M4 9v6h4l5 4V5L8 9H4Z"/>
            <path class="final-recap-sound-wave" d="M16 9.5c1.3 1.4 1.3 3.6 0 5M18.5 7c2.7 2.8 2.7 7.2 0 10"/>
            <path class="final-recap-sound-slash" d="m5 5 14 14"/>
          </svg>
        </button>
        <div class="final-recap-reaction-placeholder">
          <img src="imgs/totoswrap.png" alt="">
          <b>Reaction video pending</b>
        </div>
      </div>
    </div>`;
  }
  function formatDate(value) {
    const match = isoDate(value).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return match ? `${match[3]}/${match[2]}/${match[1]}` : String(value || '—');
  }
  function tiedNames(items, valueKey) {
    return items.length ? `${items.map(item => item.name).join(', ')} · ${items[0][valueKey]}` : '—';
  }
  function noWinnerRows(entries) {
    if (!entries.length) return '<div class="final-recap-empty">Every completed day had a winner.</div>';
    return `<div class="final-recap-no-winner-grid">${entries.map(entry => `
      <div class="final-recap-no-winner-day">
        <span class="final-recap-no-winner-date">${esc(formatDate(entry.date))}</span>
        <div class="final-recap-time-compare">
          <div><span>Expected wrap</span><strong>${esc(entry.estWrap)}</strong></div>
          <span class="final-recap-time-arrow">→</span>
          <div><span>Official wrap</span><strong>${esc(entry.wrapTime)}</strong></div>
        </div>
      </div>`).join('')}</div>`;
  }
  function leadChangeRows(changes) {
    if (!changes.length) return '<div class="final-recap-empty">The same player held first place throughout the project.</div>';
    return `<div class="final-recap-lead-grid">${changes.map(change => `
      <div class="final-recap-lead-change">
        <span>Day ${change.dayIndex}</span>
        <div class="final-recap-lead-names">
          <div><small>Previous leader</small><b>${esc(change.from)}</b></div>
          <i>→</i>
          <div><small>New leader</small><strong>${esc(change.to)}</strong></div>
        </div>
      </div>`).join('')}</div>`;
  }
  function screen(kicker, title, copy='', content='', className='', afterTitle='') {
    return `<section class="final-recap-screen ${className}">
      <div class="fw-kicker">${esc(kicker)}</div><div class="final-recap-title">${title}</div>
      ${afterTitle}
      ${copy ? `<p class="final-recap-copy">${copy}</p>` : ''}
      ${content}
    </section>`;
  }

  function buildScreens(data, cfg={}) {
    const projectDays = data.days.length;
    const projectMainDays = displayedProjectTotalDays(projectDays);
    const openingTitle = `TOTOWRAPPED`;
    const openingCopy = 'Every minute. Every bet. Every shooting day.';
    const projectDayTitle = `<span class="fw-project-number">${projectMainDays}</span><span class="fw-project-label">${word(projectMainDays,'Shooting day','Shooting days')}</span>`;
    const players = data.list.length;
    const podiumByRank = new Map(groupedFinalLeaderboard(data).filter(group => group.rank <= 3).map(group => [group.rank,group]));
    const podiumOrder = [podiumByRank.get(1),podiumByRank.get(2),podiumByRank.get(3)];
    const podiumHtml = `<div class="final-recap-podium">${podiumOrder.map((group,index) => {
      const place = index+1;
      if(!group)return '';
      return `<div class="final-recap-podium-place" data-place="${place}">
        <span class="final-recap-place-num">${place}</span>
        <strong class="final-recap-place-name">${rankedGroupNames(group)}</strong>
        <span class="final-recap-place-points">${group ? `${group.score} ${word(group.score,'pt','pts')} · ${group.wins} ${word(group.wins,'win','wins')}` : '—'}</span>
      </div>`;
    }).join('')}</div>`;
    const accuracyTitle = label => `<span class="final-recap-title-nowrap">${esc(label)}</span>`;
    const accuracyName = (player, tone) => player ? `<div class="final-recap-title-player ${tone}">${esc(player.name)}</div>` : '';
    const runnerUpRows = (players, valueFor) => {
      const rows = (players || []).slice(1);
      if (!rows.length) return '';
      const ordinal = place => {
        const mod100 = place % 100;
        if (mod100 >= 11 && mod100 <= 13) return `${place}th`;
        if (place % 10 === 1) return `${place}st`;
        if (place % 10 === 2) return `${place}nd`;
        if (place % 10 === 3) return `${place}rd`;
        return `${place}th`;
      };
      return `<div class="final-recap-runner-ups">${rows.map((player,index) => `
        <div class="final-recap-runner-up">
          <span>${ordinal(index + 2)}</span>
          <strong>${esc(player.name)}</strong>
          <div class="final-recap-runner-value">
            <b>${esc(valueFor(player))}</b>
            <small>${player.bets} ${word(player.bets,'game','games')}</small>
          </div>
        </div>`).join('')}</div>`;
    };

    const accuracyCopy = data.mostAccurate
      ? `Average distance was ${esc(compactTime(data.mostAccurate.avgGap))} from the official wrap across ${data.mostAccurate.bets} ${word(data.mostAccurate.bets,'bet','bets')}.`
      : 'There is not enough completed data to calculate accuracy yet.';
    const leastAccuracyCopy = data.leastAccurate
      ? `Average distance was ${esc(compactTime(data.leastAccurate.avgGap))} from the official wrap across ${data.leastAccurate.bets} ${word(data.leastAccurate.bets,'bet','bets')}.`
      : 'There is not enough completed data to calculate accuracy yet.';
    const exactGroups = data.exactPlayers.reduce((groups,item) => {
      const group = groups.find(entry => entry.exact === item.exact);
      if (group) group.names.push(item.name);
      else groups.push({ exact:item.exact, names:[item.name] });
      return groups;
    }, []);
    const exactCards = exactGroups.length
      ? `<div class="final-recap-exact-stage">
          <div class="final-recap-exact-winner"><span>Most exact bets</span><strong>${nameList(exactGroups[0].names)}</strong><b>${exactGroups[0].exact} exact ${word(exactGroups[0].exact,'day','days')}</b></div>
          ${exactGroups.length > 1 ? `<div class="final-recap-exact-others">${exactGroups.slice(1).flatMap(item => item.names.map(name => ({ name, exact:item.exact }))).map(item => `<div><strong>${esc(item.name)}</strong><span>${item.exact} exact ${word(item.exact,'day','days')}</span></div>`).join('')}</div>` : ''}
        </div>`
      : '<div class="final-recap-empty">Nobody landed an exact bet.</div>';
    const screens = [
      screen('TOTOWRAPPED',openingTitle,(cfg.letter?esc(cfg.letter).replace(/\n/g,"<br>"):openingCopy)+(cfg.signature?"<br><span class=\"fw-letter-signature\">"+esc(cfg.signature)+"</span>":""),'','final-recap-opening-screen'),
      screen('The project in numbers',projectDayTitle,'',`<div class="final-recap-stat-grid">${stat(players,word(players,'Player','Players'))}${stat(data.totalBets,word(data.totalBets,'Bet placed','Bets placed'))}${stat(data.totalForgot,word(data.totalForgot,'Forgotten bet','Forgotten bets'))}</div>`,'fw-project-screen'),
      screen('Perfect timing',`<span class="final-recap-number">${data.exactDays}</span> exact ${word(data.exactDays,'bet','bets')}`,'',exactCards,'final-recap-exact-screen'),
      screen('Nobody won',`<span class="final-recap-number">${data.noWinnerEntries.length}</span> no-winner ${word(data.noWinnerEntries.length,'day','days')}`,'Expected wrap compared with the official wrap.',noWinnerRows(data.noWinnerEntries)),
      screen('Accuracy award',accuracyTitle('Most accurate'),accuracyCopy,`<div class="final-recap-stat-grid">${stat(compactTime(data.mostAccurate?.avgGap),'Average distance')}${stat(data.mostAccurate?.bets || 0,word(data.mostAccurate?.bets || 0,'Bet measured','Bets measured'))}${stat(data.mostAccurate?.wins || 0,word(data.mostAccurate?.wins || 0,'Win','Wins'))}</div>${runnerUpRows(data.mostAccurateRanking,player => compactTime(player.avgGap))}`,'final-recap-accuracy-screen',accuracyName(data.mostAccurate,'is-green')),
      screen('Least accurate',accuracyTitle('Least accurate'),leastAccuracyCopy,`<div class="final-recap-stat-grid">${stat(compactTime(data.leastAccurate?.avgGap),'Average distance')}${stat(data.leastAccurate?.bets || 0,word(data.leastAccurate?.bets || 0,'Bet measured','Bets measured'))}${stat(data.leastAccurate?.wins || 0,word(data.leastAccurate?.wins || 0,'Win','Wins'))}</div>${runnerUpRows(data.leastAccurateRanking,player => compactTime(player.avgGap))}`,'final-recap-accuracy-screen',accuracyName(data.leastAccurate,'is-red')),
      screen('Winning efficiency','Best win rate','',`<div class="final-recap-showcase-grid final-recap-single-showcase">
        ${splitShowcaseAward(
          'Best win rate',
          data.bestWinRate.length ? data.bestWinRate.map(item => item.name).join(', ') : '—',
          data.bestWinRate.length ? `${(data.bestWinRate[0].winRate * 100).toFixed(1)}% · ${data.bestWinRate[0].wins} ${word(data.bestWinRate[0].wins,'win','wins')} / ${data.bestWinRate[0].bets} ${word(data.bestWinRate[0].bets,'game','games')}` : '—',
          'green'
        )}
        ${runnerUpRows(
          data.winRateRanking,
          player => `${(player.winRate * 100).toFixed(1)}% · ${player.wins} ${word(player.wins,'win','wins')}`
        )}
      </div>`,'final-recap-win-rate-screen'),
      screen('The highs and lows','Every second counted','',`<div class="final-recap-showcase-grid">
        ${splitShowcaseAward('Closest wrong bet',data.closestWrong?.name || '—',data.closestWrong ? compactTime(data.closestWrong.gap) : '—','green',data.closestWrong ? `Day ${data.closestWrong.dayIndex} · ${formatDate(data.closestWrong.date)}` : '')}
        ${furthestComparisonCard(data.furthestNoWinner,data.furthestWinningDay)}

      </div>`),
      screen('Showing up matters','The regulars','',`<div class="final-recap-showcase-grid">
        ${splitShowcaseAward('Most bets placed',data.mostReliable.length ? data.mostReliable.map(item => item.name).join(', ') : '—',data.mostReliable.length ? `${data.mostReliable[0].bets} ${word(data.mostReliable[0].bets,'bet','bets')}` : '—','green')}
        ${splitShowcaseAward('Most forgotten bets',data.mostForgot?.name || '—',data.mostForgot ? `${data.mostForgot.forgot} forgotten ${word(data.mostForgot.forgot,'bet','bets')}` : '—','red')}
        ${splitShowcaseAward('Longest winning streak',data.longestStreak.length ? data.longestStreak.map(item => item.name).join(', ') : '—',data.longestStreak.length ? `${data.longestStreak[0].longestWinStreak} consecutive ${word(data.longestStreak[0].longestWinStreak,'win','wins')}` : '—','gold')}
      </div>`),
      screen('The race for first','Leaderboard lead changes',`${data.leadChanges.length} ${word(data.leadChanges.length,'change','changes')} at the top of the standings.`,leadChangeRows(data.leadChanges),'final-recap-lead-screen'),
      screen('Final standings','The podium','Third place. Second place. And the winner.',podiumHtml),
      screen('','Thank you!',esc(cfg.closingMessage||'').replace(/\n/g,'<br>')+(cfg.closingSignature?'<br><span class="fw-letter-signature">'+esc(cfg.closingSignature)+'</span>':''),`${thankYouStandings(data)}<button class="final-recap-replay" type="button" data-recap-replay>Rewatch recap again</button>`,'final-recap-shirt-screen')
    ];
    const near=state.recapNear||[];
    screens.splice(7,0,screen('Near misses','NEAR MISSES','So close. So often. For absolutely nothing.',`<div class="fw-near">${near.slice(0,5).map((r,i)=>`<div><strong>${i+1}. ${esc(r.name)}</strong><span>${r.nearMisses} near misses</span></div>`).join('')||'No eligible players yet'}</div>`));
    const modes=state.recapModes||[];
    screens.splice(11,0,modes.length?screen('Special days','Breaking the Rules.','One game. Many ways to ruin your day.',`<div class="fw-mosaic">${modes.map((m,i)=>`<article data-mode="${esc(m.name)}"><strong>${esc(m.name)}</strong><small>${m.count} ${word(m.count,'game','games')}</small>${(m.details||[]).map(([label,value])=>`<div class="fw-mode-stat"><b>${esc(String(value))}</b><small>${esc(label)}</small></div>`).join('')}<small>${esc(m.copy)}</small></article>`).join('')}</div>`):'');
    screens.splice(12,0,cfg.media?.length?screen('Production memories','Previously on TotoWrap®…','The numbers tell one story. The footage tells another.',`<div class="fw-media">${cfg.media.filter(m=>m.url).map(m=>`<figure>${m.type.startsWith('video/')?`<video controls playsinline ${m.audio?'':'muted'} src="${esc(m.url)}"></video>`:`<img src="${esc(m.url)}" alt="${esc(m.caption||m.name)}">`}<figcaption>${esc(m.caption||'')}</figcaption></figure>`).join('')}</div>`):'');
    return screens.map((html,i)=>html&&html.replace('<section class="final-recap-screen ',`<section data-chapter="${i+1}" class="final-recap-screen `)).filter(Boolean);
  }

  let revealStep=0;
  const revealSelector='.final-recap-title-player,.final-recap-copy,.final-recap-stat,.final-recap-exact-winner,.final-recap-exact-others,.final-recap-empty,.final-recap-no-winner-grid,.final-recap-lead-grid,.final-recap-showcase-card,.final-recap-specific-stat,.final-recap-podium-place,.final-recap-runner-ups,.fw-near,.fw-mosaic>article,.fw-media>figure,.final-recap-thankyou-standings';
  function steps(screen){
    const nodes=[...screen.querySelectorAll(revealSelector)].filter(n=>!n.parentElement.closest(revealSelector));
    const podium=nodes.filter(n=>n.matches('.final-recap-podium-place'));
    if(podium.length){return [...nodes.filter(n=>!podium.includes(n)),...podium.sort((a,b)=>+b.dataset.place-+a.dataset.place)];}
    return nodes;
  }
  function renderStep(scroll=false){
    const screen=currentScreen();if(!screen)return;
    const nodes=steps(screen);nodes.forEach((n,i)=>{const hidden=i>=revealStep;const wasHidden=n.classList.contains('fw-pending');n.classList.toggle('fw-pending',hidden);n.classList.toggle('fw-revealed',wasHidden&&!hidden);n.inert=hidden;});
    if(scroll&&revealStep>0){const n=nodes[revealStep-1];if(n&&n.getBoundingClientRect().bottom>screen.getBoundingClientRect().bottom)n.scrollIntoView({block:'nearest',behavior:'smooth'});}
    recap.querySelector('[data-fw-count]').textContent=`${screenIndex+1} / ${recap.querySelectorAll('.final-recap-screen').length}`;
  }
  function updateScreen(next,full=false) {
    if(!recap)return;const screens=[...recap.querySelectorAll('.final-recap-screen')];
    screenIndex=Math.max(0,Math.min(next,screens.length-1));
    screens.forEach((screen,i)=>{screen.classList.toggle('is-active',i===screenIndex);screen.hidden=i!==screenIndex;screen.inert=i!==screenIndex;});
    revealStep=full?steps(screens[screenIndex]).length:0;screens[screenIndex].scrollTop=0;renderStep();
    recap.querySelectorAll('.final-recap-dot').forEach((dot,i)=>dot.classList.toggle('on',i===screenIndex));
    recap.querySelectorAll('video').forEach(v=>v.pause());
  }
  function retreatRecap(){if(revealStep>0){revealStep--;renderStep();}else if(screenIndex>0)updateScreen(screenIndex-1,true);}
  async function exportSlide(){
    const screen=currentScreen(),button=recap.querySelector('[data-fw-share]');if(!screen||button.disabled)return;
    button.disabled=true;button.textContent='Preparing…';
    try{
      await document.fonts?.ready;
      const clone=screen.cloneNode(true);clone.hidden=false;clone.inert=false;clone.querySelectorAll('.fw-pending').forEach(n=>n.classList.remove('fw-pending'));clone.querySelectorAll('button').forEach(n=>n.remove());
      const canvas=document.createElement('canvas');canvas.width=1080;canvas.height=1920;const ctx=canvas.getContext('2d');const style=getComputedStyle(screen);const paper=style.getPropertyValue('--paper').trim(),ink=style.getPropertyValue('--ink').trim();
      const blocks=[]; const txt=n=>n?.innerText?.trim()||n?.textContent?.trim()||'';
      const add=(text,size=34,weight=500,align='center')=>{if(text)blocks.push({type:'text',text,size,weight,align});};
      const row=(cells)=>blocks.push({type:'row',cells});
      add(txt(clone.querySelector('.fw-kicker')),28,750,'left');
      add(txt(clone.querySelector('.final-recap-title')),76,850);
      for(const n of steps(clone)){
        if(n.matches('.final-recap-stat')){blocks.push({type:'stat',value:txt(n.querySelector('strong')),label:txt(n.querySelector('span'))});}
        else if(n.matches('.final-recap-runner-ups,.final-recap-exact-others,.fw-near,.final-recap-thankyou-standings')){const rows=n.matches('.final-recap-thankyou-standings')?n.querySelectorAll('.final-recap-thankyou-row'):n.children;for(const r of rows)row([...r.children].map(c=>txt(c)));}
        else if(n.matches('.final-recap-lead-grid,.final-recap-no-winner-grid')){for(const r of n.children)row([...r.children].map(c=>txt(c)));}
        else if(n.matches('.fw-media>figure')){const original=steps(screen)[steps(clone).indexOf(n)];blocks.push({type:'media',media:original?.querySelector('img,video'),text:txt(n.querySelector('figcaption'))});}
        else if(n.matches('.final-recap-podium-place')){blocks.push({type:'podium',cells:[...n.children].map(c=>txt(c)),place:n.dataset.place});}
        else if(n.matches('.final-recap-title-player'))add(txt(n),66,850);
        else if(n.matches('.final-recap-copy'))add(txt(n),34,500);
        else {const children=[...n.children];if(n.matches('.final-recap-showcase-card') && children.length>2 && children[2].matches('b')){add(txt(children[0]),28,700);add(txt(children[1]),62,850);add(txt(children[2]),58,850);for(const c of children.slice(3))add(txt(c),30,500);}else if(children.length>1){add(txt(children[0]),26,700);add(txt(children[1]),48,800);for(const c of children.slice(2))add(txt(c),30,600);}else add(txt(n),36,650);}
      }
      // Preserve the story's hierarchy: headlines, metric blocks and aligned ranking rows.
      const grouped=[];for(const b of blocks){if(b.type==='stat'){const last=grouped.at(-1);if(last?.type==='stats')last.items.push(b);else grouped.push({type:'stats',items:[b]});}else grouped.push(b);}
      const font=(size,weight)=>{ctx.font=`${weight} ${size}px "Google Sans Flex", sans-serif`;};
      const wrap=(text,width)=>{const lines=[];for(const paragraph of String(text).split(/\n/)){let line='';for(const word of paragraph.split(/\s+/)){const next=line?line+' '+word:word;if(ctx.measureText(next).width>width&&line){lines.push(line);line=word;}else line=next;}if(line)lines.push(line);}return lines;};
      const fit=(text,size,weight,width)=>{font(size,weight);return Math.min(size,size*width/Math.max(1,ctx.measureText(text).width));};
      const draw=(scale,paint)=>{let y=155;const W=920;const text=(t,x,yy,size,weight,align='center',color=ink)=>{font(size,weight);if(paint){ctx.fillStyle=color;ctx.textAlign=align;ctx.fillText(t,x,yy);}};
        const line=()=>{if(paint){ctx.strokeStyle=ink;ctx.globalAlpha=.35;ctx.beginPath();ctx.moveTo(80,y);ctx.lineTo(1000,y);ctx.stroke();ctx.globalAlpha=1;}};
        for(const b of grouped){if(b.type==='text'){const size=b.size*scale;font(size,b.weight);const lines=wrap(b.text,W);for(const l of lines){text(l,b.align==='left'?80:540,y,fit(l,size,b.weight,W),b.weight,b.align);y+=size*1.18;}y+=22*scale;}
          else if(b.type==='stats'){const cw=W/b.items.length;for(const [i,it] of b.items.entries()){const x=80+cw*(i+.5);text(it.value,x,y,fit(it.value,60*scale,850,cw-16),850);text(it.label,x,y+70*scale,fit(it.label,25*scale,600,cw-16),600);}y+=115*scale;line();y+=20*scale;}
          else if(b.type==='row'||b.type==='podium'){const cells=b.cells.filter(Boolean);const h=(b.type==='podium'?150:76)*scale;const widths=cells.length===3?[.13,.49,.38]:cells.map(()=>1/cells.length);let x=80;if(b.type==='podium'&&paint){ctx.fillStyle=({'1':'#f2da91','2':'#c4c9ce','3':'#bd8969'})[b.place]||paper;ctx.fillRect(80,y,W,h-5);}for(let i=0;i<cells.length;i++){const w=W*widths[i],v=cells[i].replace(/\s+/g,' ');const size=fit(v,(i===1?35:28)*scale,i===1?800:600,w-18);text(v,x+9,y+(h-size)/2,size,i===1?800:600,'left',b.type==='podium'?'#202124':ink);x+=w;}y+=h;if(b.type==='row')line();}
          else if(b.type==='media'){const m=b.media,w=m?.videoWidth||m?.naturalWidth,h=m?.videoHeight||m?.naturalHeight;const mh=260*scale;if(w&&h&&paint){const r=Math.min(W/w,mh/h);ctx.drawImage(m,(1080-w*r)/2,y,w*r,h*r);}y+=mh;if(b.text){text(b.text,540,y,fit(b.text,26*scale,500,W),500);y+=35*scale;}y+=12*scale;}}
        return y;};
      let scale=1;canvas.height=Math.max(1920,Math.ceil(draw(scale,false)+250));ctx.fillStyle=paper;ctx.fillRect(0,0,1080,canvas.height);ctx.textBaseline='top';ctx.fillStyle=ink;ctx.font='800 28px "Google Sans Flex", sans-serif';ctx.textAlign='left';ctx.fillText('TOTOWRAPPED',80,54);ctx.textAlign='right';ctx.fillText(`${screenIndex+1} / ${recap.querySelectorAll('.final-recap-screen').length}`,1000,54);draw(scale,true);
      const logo=new Image();logo.src='imgs/totoswrap.png';await logo.decode();const lw=230,lh=lw*logo.naturalHeight/logo.naturalWidth;ctx.drawImage(logo,(1080-lw)/2,canvas.height-70-lh,lw,lh);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.94));if(!blob)throw Error('JPEG unavailable');const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=`TotoWrap-${String(screenIndex+1).padStart(2,'0')}.jpg`;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
    }catch(err){console.error(err);alert('Could not export this slide. Media may require Firebase CORS access.');}finally{button.disabled=false;button.textContent='Share slide ↓';}
  }
  function currentScreen() {
    return recap?.querySelectorAll('.final-recap-screen')?.[screenIndex] || null;
  }
  function isLastScreen() {
    const screens = recap?.querySelectorAll('.final-recap-screen');
    return Boolean(screens?.length && screenIndex === screens.length - 1);
  }
  function advanceRecap() {
    const nodes=steps(currentScreen());if(revealStep<nodes.length){revealStep++;renderStep(true);return;}
    if (!isLastScreen()) updateScreen(screenIndex + 1);
  }
  function closeRecap() {
    if (!recap) return;
    recap.classList.remove('is-open');
    setTimeout(() => {
      recap?.remove();
      recap = null;
      document.documentElement.style.overflow = '';
    },450);
  }
  async function openRecap(event) {
    const preview=event?.detail?.preview===true && state?.recapAdmin;
    if (!state || recap || (!preview&&!state.recapReady)) return;
    let cfg=event?.detail?.config||{};
    const request=(name,detail={})=>new Promise((resolve,reject)=>{window.dispatchEvent(new CustomEvent(name,{detail:{...detail,resolve,reject}}));});
    try{if(!preview)cfg=await request('totowrap-load-final-config');cfg={...cfg,media:await Promise.all((cfg.media||[]).map(async m=>{try{return {...m,url:await request('totowrap-resolve-final-media',{path:m.path})};}catch{return m;}}))};}catch(e){console.error(e);}

    const data = calculate(state);
    data.finalStandingsImageSrc = await createFinalStandingsImageSrc(data);
    const screens = buildScreens(data,cfg);
    if(!screens.length)return;
    recap = document.createElement('div');
    recap.className = 'final-recap';
    recap.innerHTML = `
      <button class="fw-exit" type="button" data-fw-exit>×</button><div class="final-recap-top"><img class="final-recap-logo" src="imgs/totowrap.png" alt="TotoWrap"></div>
      <div class="final-recap-track">${screens.join('')}</div>
      <div class="fw-nav"><button data-fw-prev aria-label="Previous">‹</button><button data-fw-share>Share slide ↓</button><span data-fw-count></span><button data-fw-next aria-label="Next">›</button></div><div class="final-recap-progress">${screens.map((_,index) => `<button class="final-recap-dot${index===0?' on':''}" type="button" data-recap-screen="${index}" aria-label="Open recap screen ${index+1}"></button>`).join('')}</div>`;
    document.body.appendChild(recap);
    recap.querySelectorAll('.final-recap-reaction-media').forEach(media => {
      const video = media.querySelector('video');
      const soundToggle = media.querySelector('.final-recap-sound-toggle');
      const markVideoReady = () => media.classList.add('has-video');
      const playWhenVisible = () => {
        const activeScreen = recap.querySelectorAll('.final-recap-screen')[screenIndex];
        if (media.closest('.final-recap-screen') === activeScreen) {
          video.play().then(markVideoReady).catch(() => {});
        }
      };
      const updateSoundToggle = () => {
        soundToggle.classList.toggle('is-muted',video.muted);
        soundToggle.setAttribute('aria-label',video.muted ? 'Turn sound on' : 'Mute video');
      };
      const canToggleSound = () => {
        const activeScreen = recap.querySelectorAll('.final-recap-screen')[screenIndex];
        if (media.closest('.final-recap-screen') !== activeScreen) return false;
        if (!media.classList.contains('has-video') || video.readyState < 2) return false;
        const rect = video.getBoundingClientRect();
        const style = window.getComputedStyle(video);
        return rect.width > 0
          && rect.height > 0
          && rect.bottom > 0
          && rect.top < window.innerHeight
          && rect.right > 0
          && rect.left < window.innerWidth
          && style.visibility !== 'hidden'
          && Number(style.opacity) > .5;
      };
      ['loadedmetadata','loadeddata','canplay'].forEach(eventName => video.addEventListener(eventName, () => {
        markVideoReady();
        playWhenVisible();
      }));
      video.addEventListener('error', () => media.classList.remove('has-video'));
      media.addEventListener('click', event => {
        if (!canToggleSound()) return;
        event.stopPropagation();
        video.muted = !video.muted;
        if (!video.muted) {
          recap.querySelectorAll('.final-recap-reaction-media').forEach(otherMedia => {
            if (otherMedia === media) return;
            const otherVideo = otherMedia.querySelector('video');
            const otherToggle = otherMedia.querySelector('.final-recap-sound-toggle');
            if (!otherVideo) return;
            otherVideo.muted = true;
            otherToggle?.classList.add('is-muted');
            otherToggle?.setAttribute('aria-label','Turn sound on');
          });
        }
        updateSoundToggle();
        playWhenVisible();
      });
      updateSoundToggle();
      video.muted = true;
      video.defaultMuted = true;
      video.load();
    });
    document.documentElement.style.overflow = 'hidden';
    screenIndex = 0;
    updateScreen(0);
    requestAnimationFrame(() => recap?.classList.add('is-open'));
    recap.addEventListener('click', event => {
      if(event.target.closest('[data-fw-exit]')){closeRecap();if(preview)window.dispatchEvent(new CustomEvent('totowrap-return-studio',{detail:cfg}));return;}
      if(event.target.closest('[data-fw-share]'))return exportSlide();
      if(event.target.closest('video,button,input,a')&&!event.target.closest('[data-fw-prev],[data-fw-next],[data-recap-screen],[data-recap-replay]'))return;
      if(event.target.closest('[data-fw-prev]'))return retreatRecap();
      if(event.target.closest('[data-fw-next]'))return advanceRecap();
      const dot = event.target.closest('[data-recap-screen]');
      if (dot) {
        const requestedScreen = Number(dot.dataset.recapScreen);
        return updateScreen(requestedScreen);
      }
      if (event.target.closest('[data-recap-replay]')) return updateScreen(0);
      if(event.target.closest('.final-recap-screen'))advanceRecap();
    });
    recap.addEventListener('touchstart', event => { swipeStartX = event.touches[0]?.clientX ?? null; }, {passive:true});
    recap.addEventListener('touchend', event => {
      if (swipeStartX === null) return;
      const end = event.changedTouches[0]?.clientX ?? swipeStartX;
      const delta = end - swipeStartX;
      swipeStartX = null;
      if (delta < -45) return updateScreen(screenIndex+1);
      if (delta > 45) updateScreen(screenIndex - 1);
    }, {passive:true});
  }
  function showEntry() {
    const existing = document.querySelector('.final-recap-entry');
    if (!state || !displayedProgressIsFinal()) {
      existing?.remove();
      return;
    }
    if (existing) return;
    const button = document.createElement('button');
    button.className = 'final-recap-entry';
    button.type = 'button';
    button.textContent = 'THE FINAL WRAP';
    button.addEventListener('click', openRecap);
    document.body.appendChild(button);
  }
  function receiveState() {
    state = window.__TOTOWRAP_RECAP_STATE__;
    showEntry();
  }
  window.addEventListener('totowrap-recap-state-ready', receiveState);
  window.addEventListener('totowrap-open-final-recap', openRecap);
  window.addEventListener('keydown', event => {
    if (!recap) return;
    if (event.key === 'ArrowRight') {
      advanceRecap();
    }
    if (event.key === 'ArrowLeft') retreatRecap();
    if(event.key==='Escape')recap.querySelector('[data-fw-exit]').click();
  });
  if (window.__TOTOWRAP_RECAP_STATE__) receiveState();
})();
