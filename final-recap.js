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
      if((day.unit||"main")==="main") for(const f of source.recapFTO||[]) if(isoDate(f.date)===isoDate(day.date)) {for(const n of f.winners) {runningScores.set(n,(runningScores.get(n)||0)+(f.points||1));runningWins.set(n,(runningWins.get(n)||0)+1);}for(const p of f.penalties||[])runningScores.set(p.name,(runningScores.get(p.name)||0)+Number(p.points||0));}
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
    const leaderboard = [...list].map(p=>{const ftoWins=(source.recapFTO||[]).filter(f=>(f.winners||[]).includes(p.name)).length;return {...p,score:p.score+(source.recapFTO||[]).reduce((sum,f)=>sum+((f.winners||[]).includes(p.name)?(f.points||1):0)+(f.penalties||[]).filter(x=>x.name===p.name).reduce((n,x)=>n+Number(x.points||0),0),0),wins:p.wins+ftoWins};}).sort((a,b) => b.score-a.score || b.wins-a.wins || a.name.localeCompare(b.name));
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
    return {days,list,leaderboard,totalBets,totalForgot,noWinnerEntries,exactDays,closestWrong,furthestNoWinner,furthestWinningDay,leadChanges:source.recapLeadership?.changes||source.recapLeadChanges||leadChanges,mostAccurate,leastAccurate,mostAccurateRanking,leastAccurateRanking,mostReliable,mostForgot,exactPlayers,longestStreak,closeWrongLeaders,bestWinRate,winRateRanking};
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
        ? (score === previousScore && wins === previousWins ? previousRank : previousRank + 1)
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

    const topRows = topGroups.map(group => `<div class="fw-standing-medal" data-rank="${group.rank}"><b>${group.rank}</b><strong>${group.players.map(player => esc(player.name)).join(' · ')}</strong><small>${group.score} pts · ${group.wins} W</small></div>`).join('');
    const half = Math.ceil(rest.length/2);
    const column = entries => `<div class="fw-standing-column"><div class="fw-standing-line fw-standing-head"><span>POS</span><strong>PLAYER</strong><b>PTS</b><span>W</span></div>${entries.map(entry=>`<div class="fw-standing-line"><span>${esc(entry.rank)}</span><strong>${esc(entry.name)}</strong><b>${entry.score}</b><span>${entry.wins}</span></div>`).join('')}</div>`;
    return `<div class="final-recap-thankyou-standings fw-compact-board" style="--board-rows:${Math.max(1,half)}"><div class="fw-standing-medals">${topRows}</div><div class="fw-standing-list">${column(rest.slice(0,half))}${column(rest.slice(half))}</div><div class="fw-standing-legend">PTS = points · W = total wins</div></div>`;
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
    const info=state.recapLeadership||{};
    const award=(label,item)=>item?.count?`<div class="fw-lead-award"><small>${label}</small><strong>${esc(item.names.join(', '))}</strong><b>${item.count} ${word(item.count,'day','days')}</b></div>`:'';
    return `<div class="fw-lead-summary">${award('Longest consecutive reign',info.longest)}${award('Most days at the top',info.total)}</div><div class="final-recap-lead-grid">${changes.map(c=>`<div class="final-recap-lead-change"><small>${c.dayIndex>0?'DAY '+c.dayIndex:esc(formatDate(c.date))}</small><span>${esc(c.from)} → <strong>${esc(c.to)}</strong></span></div>`).join('')||'<div>No lead changes yet.</div>'}</div>`;
  }
  function screen(kicker, title, copy='', content='', className='', afterTitle='') {
    return `<section class="final-recap-screen ${className}">
      <div class="fw-kicker">${esc(kicker)}</div><div class="final-recap-title">${title}</div>
      ${afterTitle}
      ${copy ? `<p class="final-recap-copy">${copy}</p>` : ''}
      ${content}
      <img class="fw-slide-brand" src="imgs/totoswrap.png" alt="TotoWrap Upgraded">
    </section>`;
  }

  function buildScreens(data, cfg={}) {
    const projectDays = data.days.length;
    const projectMainDays = displayedProjectTotalDays(projectDays);
    const openingTitle = `THE FINAL WRAP`;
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
      const rows = (players || []).slice(1,6);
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
    const exactEvents = data.days.flatMap((day,i) => [...new Set(winnerNames(day))].filter(name=>isExactWinner(name,day)).map(name=>({name,day:i+1,date:day.date||day.approvedDate,time:String(day.wrapTime||'').slice(0,5)})));
    const exactTotal = exactEvents.length;
    const exactCards = `<div class="fw-precision fw-exact-story"><div class="fw-exact-hero"><b>${exactTotal}</b><div><strong>Right on the minute.</strong><span>${word(exactTotal,'Exact WRAP prediction','Exact WRAP predictions')}</span></div></div><div class="fw-exact-events" style="--exact-count:${Math.max(1,exactTotal)}">${exactEvents.map(e=>`<article><small>DAY ${String(e.day).padStart(2,'0')} · ${esc(formatDate(e.date))}</small><div><strong>${esc(e.name)}</strong><b>${esc(e.time)}</b></div></article>`).join('') || '<p>Nobody landed an exact WRAP prediction.</p>'}</div><div class="fw-precision-meta">${data.exactDays} shooting ${word(data.exactDays,'day','days')} · ${data.exactPlayers.length} ${word(data.exactPlayers.length,'player','players')}</div></div>`;
    const screens = [
      screen('TOTOWRAPPED',openingTitle,(cfg.letter?esc(cfg.letter).replace(/\n/g,"<br>"):openingCopy)+(cfg.signature?"<br><span class=\"fw-letter-signature\">"+esc(cfg.signature)+"</span>":""),'','final-recap-opening-screen'),
      screen('The project in numbers',projectDayTitle,'',`<div class="final-recap-stat-grid">${stat(players,word(players,'Player','Players'))}${stat(data.totalBets,word(data.totalBets,'Bet placed','Bets placed'))}${stat(data.totalForgot,word(data.totalForgot,'Forgotten bet','Forgotten bets'))}</div>`,'fw-project-screen'),
      screen('TOTOWRAPPED','Perfect timing.','',exactCards,'final-recap-exact-screen'),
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
        ${data.longestStreak[0]?.longestWinStreak >= 2 ? splitShowcaseAward('Longest winning streak',data.longestStreak.length ? data.longestStreak.map(item => item.name).join(', ') : '—',data.longestStreak.length ? `${data.longestStreak[0].longestWinStreak} consecutive ${word(data.longestStreak[0].longestWinStreak,'win','wins')}` : '—','gold') : ''}
      </div>`),
      screen('The race for first','Leaderboard lead changes',`${data.leadChanges.length} ${word(data.leadChanges.length,'change','changes')} at the top · ${state.recapLeadership?.leaders||0} different leaders.`,leadChangeRows(data.leadChanges),'final-recap-lead-screen'),
      screen('Final standings','The podium','Third place. Second place. And the winner.',podiumHtml),
      screen('','Thank you!',esc(cfg.closingMessage||'').replace(/\n/g,'<br>')+(cfg.closingSignature?'<br><span class="fw-letter-signature">'+esc(cfg.closingSignature)+'</span>':''),'','final-recap-shirt-screen')
    ];
    const near=(state.recapNear||[]).filter(r=>r.nearMisses>0);
    const nearLeaders=near.filter(r=>r.nearMisses===near[0]?.nearMisses);
    const nearOthers=near.filter(r=>r.nearMisses!==near[0]?.nearMisses).slice(0,4);
    screens.splice(7,0,screen('Near misses','NEAR MISSES','So close. So often. For absolutely nothing.',`<div class="fw-near">${nearLeaders.length ? `<div class="fw-near-hero"><b>${nearLeaders[0].nearMisses}</b><strong>${nearLeaders.map(r=>esc(r.name)).join(' · ')}</strong><small>Near misses${nearLeaders.length>1?' each':''}</small></div>${nearOthers.map(r=>`<div><strong>${esc(r.name)}</strong><span>${r.nearMisses} near misses</span></div>`).join('')}` : 'No near misses yet'}</div>`));
    const modes=state.recapModes||[];
    screens.splice(11,0,modes.length?screen('Special days','Breaking the Rules.','One game. Many ways to ruin your day.',`<div class="fw-mosaic">${modes.map((m,i)=>`<article class="${m.name==='First Take of the Day'||(i===modes.length-1 && modes.filter(x=>x.name!=='First Take of the Day').length%2===1)?'fw-mode-wide':''}" data-mode="${esc(m.name)}"><header class="fw-mode-heading"><strong>${esc(m.name)}</strong><small>${m.count} ${word(m.count,'game','games')}</small></header><div class="fw-mode-details" style="--mode-count:${Math.max(1,(m.details||[]).length)}">${(m.details||[]).map(([label,value])=>`<div class="fw-mode-stat"><b class="${String(value).length>18?'fw-mode-long':''}">${esc(String(value))}</b><small>${esc(label)}</small></div>`).join('')}</div><small class="fw-mode-copy">${esc(m.copy)}</small></article>`).join('')}</div>`):'');
    screens.splice(12,0,cfg.media?.length?screen('Production memories','Previously on TotoWrap®…','The numbers tell one story. The footage tells another.',`<div class="fw-media">${cfg.media.filter(m=>m.url).map(m=>`<figure>${m.type.startsWith('video/')?`<video controls playsinline ${m.audio?'':'muted'} src="${esc(m.url)}"></video>`:`<img src="${esc(m.url)}" alt="${esc(m.caption||m.name)}">`}<figcaption>${esc(m.caption||'')}</figcaption></figure>`).join('')}</div>`):'');
    screens.push(screen('TOTOWRAPPED','Final standings.','',thankYouStandings(data),'final-recap-shirt-screen fw-high-density'));
    return screens.map((html,i)=>html&&html.replace('<section class="final-recap-screen ',`<section data-chapter="${Math.min(i+1,15)}" class="final-recap-screen `)).filter(Boolean);
  }

  let revealStep=0;
  const revealSelector=' .fw-precision,.final-recap-title-player,.final-recap-copy,.final-recap-stat,.final-recap-exact-winner,.final-recap-exact-others,.final-recap-empty,.final-recap-no-winner-grid,.fw-lead-summary,.final-recap-lead-grid,.final-recap-showcase-card,.final-recap-specific-stat,.final-recap-podium-place,.final-recap-runner-ups,.fw-near,.fw-mosaic>article,.fw-media>figure,.final-recap-thankyou-standings';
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
      if(!window.html2canvas) await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js';script.onload=resolve;script.onerror=reject;document.head.append(script);});
      const width=540, height=960;
      const brand=new Image();brand.src=new URL('imgs/totoswrap.png',document.baseURI).href;await brand.decode();
      const paper=getComputedStyle(screen).getPropertyValue('--paper').trim();
      const canvas=await window.html2canvas(screen,{scale:1080/width,useCORS:true,backgroundColor:paper,onclone:async(doc,copy)=>{
        copy.querySelectorAll('.fw-pending,.fw-revealed').forEach(n=>{n.classList.remove('fw-pending','fw-revealed');n.inert=false;});
        copy.querySelectorAll('button,.fw-slide-brand').forEach(n=>n.remove());
        copy.classList.add('fw-export');
        for(const [key,value] of Object.entries({height:'auto','min-height':(height-width*.14)+'px',width:width+'px','max-height':'none',overflow:'visible','border-radius':'0'}))copy.style.setProperty(key,value,'important');
        copy.scrollTop=0;
        copy.style.setProperty('padding','24px','important');
        copy.style.setProperty('max-width','none','important');
        copy.style.setProperty('min-height','884px','important');
        await doc.fonts?.ready;
        await Promise.all([...copy.querySelectorAll('img')].map(img=>img.decode().catch(()=>{})));
        if(copy.querySelector('.fw-mosaic')){
          for(let density=1;density>=.65 && copy.scrollHeight>884;density-=.05)copy.style.setProperty('--mode-density',String(density-.05));
        }
      }});
      const output=document.createElement('canvas');output.width=1080;output.height=1920;const ctx=output.getContext('2d');ctx.fillStyle=paper;ctx.fillRect(0,0,1080,1920);
      const footer=152, ratio=Math.min(1080/canvas.width,(1920-footer)/canvas.height);ctx.drawImage(canvas,(1080-canvas.width*ratio)/2,(1920-footer-canvas.height*ratio)/2,canvas.width*ratio,canvas.height*ratio);
      const bw=Math.min(180,100*brand.naturalWidth/brand.naturalHeight),bh=bw*brand.naturalHeight/brand.naturalWidth;ctx.drawImage(brand,(1080-bw)/2,1920-footer+(footer-bh)/2,bw,bh);
      const blob=await new Promise(resolve=>output.toBlob(resolve,'image/jpeg',.94));if(!blob)throw Error('JPEG unavailable');const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=`TotoWrap-${String(screenIndex+1).padStart(2,'0')}.jpg`;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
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
    document.querySelectorAll('.final-recap-entry,.fw-final-celebration').forEach(el=>el.remove());
    if (!state || !displayedProgressIsFinal()) return;
    const podium=document.querySelector('.fw-today-finale .fw-celebration-podium');
    if(podium){
      const key='tw-final-podium-'+state.productionDays+'-'+(state.days||[]).map(d=>d.date+'|'+d.wrapTime).join(';');
      if(podium.closest('.sec.on'))try{if(localStorage.getItem('tw-final-podium-seen')!==key){podium.classList.add('fw-podium-reveal');localStorage.setItem('tw-final-podium-seen',key);}}catch{}
    }
  }
  let wrappedOpening=false;
  const wrappedSeen=new Set();
  function wrappedKey(){return 'tw-wrapped-seen-'+(state?.productionDays||'')+'-'+(state?.days||[]).map(d=>d.date+'|'+d.wrapTime).join(';');}
  function wrappedWasSeen(){const key=wrappedKey();try{return wrappedSeen.has(key)||localStorage.getItem('tw-wrapped-seen')===key;}catch{return wrappedSeen.has(key);}}
  function markWrappedSeen(){const key=wrappedKey();wrappedSeen.add(key);try{localStorage.setItem('tw-wrapped-seen',key);}catch{}}
  function prepareWrappedLaunch(){const button=document.querySelector('[data-fw-today-launch]');if(!button||!state?.recapReady)return;if(!wrappedWasSeen())button.classList.add('fw-wrapped-intro');if(wrappedOpening){button.disabled=true;button.setAttribute('aria-busy','true');}}
  document.addEventListener('animationstart',event=>{if(event.animationName==='fw-wrapped-intro'&&event.target.matches('[data-fw-today-launch]'))markWrappedSeen();});
  document.addEventListener('click',async event=>{
    const button=event.target.closest('[data-fw-today-launch]');if(!button||wrappedOpening||recap||!state?.recapReady)return;
    wrappedOpening=true;markWrappedSeen();button.classList.remove('fw-wrapped-intro');button.disabled=true;button.setAttribute('aria-busy','true');
    try{await openRecap();}catch(error){console.error('TotoWrapped opening failed',error);}finally{wrappedOpening=false;document.querySelectorAll('[data-fw-today-launch]').forEach(el=>{el.disabled=false;el.removeAttribute('aria-busy');});}
  });
  function receiveState() {
    state = window.__TOTOWRAP_RECAP_STATE__;
    showEntry();
    prepareWrappedLaunch();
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
