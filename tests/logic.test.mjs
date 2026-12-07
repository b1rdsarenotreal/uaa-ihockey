// Logic tests: run with `node tests/logic.test.mjs`
import assert from 'node:assert/strict';
import { ALIGNMENT, newLeague, currentSeason, simGames, startNextSeason, beginOffseason, draftWarnings, clearResult, estimateHE, migrateLeague, addConference, rebuildSchedule, weekName, defaultSettings } from '../js/league.js';
import { simulateGame, winProbability, simulatedWinRate, matchOdds, ovr } from '../js/sim.js';
import { DEFAULT_REG_WEEKS, dateOf, breakWeek } from '../js/schedule.js';
import { isFinal, isTie, winnerOf, resultFor } from '../js/standings.js';
import { gameVenue, postseasonFinish, postseasonRecord, wsTeams, ncaaProblems, fieldSize, DEFAULT_NCAA, postWeeks, aqConferences, autoBids } from '../js/postseason.js';
import { recordBook } from '../js/records.js';
import { readAauLogos, applyAauLogos } from '../js/logo-import.js';
import { seedTeams, splitOvr, COACHES, MEN_COACHES, CONFERENCES, SIDES } from '../js/data.js';
import { existsSync } from 'node:fs';
import { rng } from '../js/util.js';

const t0 = Date.now();
let n = 0;
const check = (name, fn) => {
  try { fn(); } catch (e) { console.error(`✗ ${name}`); throw e; }
  n++;
};
const reg = s => s.games.filter(g => g.type === 'regular');
const count = (games, pick = () => true) => { const c = {}; for (const g of games) for (const t of [g.home, g.away]) if (pick(g, t)) c[t] = (c[t] || 0) + 1; return c; };
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const absDay = g => g.week * 7 + DAYS.indexOf(g.day);

check("the AAU hockey programs: women's in the commissioner's conferences, men's in West and East", () => {
  assert.deepEqual(Object.keys(SIDES), ['women', 'men']);
  const W = seedTeams('women'), M = seedTeams('men');
  assert.equal(Object.keys(W).length, 13); assert.equal(Object.keys(M).length, 17);
  const sizes = T => { const z = {}; for (const t of Object.values(T)) z[t.conference] = (z[t.conference] || 0) + 1; return z; };
  assert.deepEqual(sizes(W), { 'Big Ten': 4, 'Ivy League': 6, 'Metro Conference': 3 });
  assert.deepEqual(sizes(M), { 'Eastern Hockey Conference': 9, 'Western Hockey Conference': 8 });
  for (const T of [W, M]) {
    assert.ok(Object.values(T).every(t => t.stadium && t.city && t.color && t.mascot), 'rinks, cities, colors, mascots');
    for (const t of Object.values(T)) assert.ok(Math.abs(ovr(t) - (t.off * 0.4 + t.pit * 0.3 + t.def * 0.3)) < 1);
  }
  assert.equal(M.Michigan.coach, 'Brandon Naurato'); assert.equal(W.Wisconsin.coach, 'Mark Johnson');
  assert.equal(M.Wisconsin.stadium, 'Kohl Center'); assert.equal(W.Wisconsin.stadium, 'LaBahn Arena');
  assert.ok(ovr(W.Wisconsin) >= 92, 'the 2026 women\'s champion leads');
  assert.equal(new Set(Object.values(MEN_COACHES)).size, Object.keys(MEN_COACHES).length);
  for (const c of Object.keys(CONFERENCES)) if (CONFERENCES[c].logo) assert.ok((/^https:\/\//.test(CONFERENCES[c].logo) || existsSync(new URL(`../${CONFERENCES[c].logo}`, import.meta.url))), `${c} logo`);
  assert.equal(newLeague({ side: 'men' }).sport, 'hockey');
});

check('games: three periods; regular-season overtime then a tie; postseason sudden death', () => {
  const T = seedTeams('men'), A = T.Cornell, B = T.Harvard;
  let ties = 0, ots = 0, goals = 0;
  const N = 3000;
  for (let i = 0; i < N; i++) {
    const r = simulateGame(A, B, { type: 'regular' }, { seed: i + 1 });
    assert.ok(r.homeLine.length === 3 || r.homeLine.length === 4);
    assert.equal(r.home.R, r.homeLine.reduce((a, b) => a + b, 0));
    if (r.homeLine.length === 4) { ots++; assert.ok(r.homeLine[3] + r.awayLine[3] <= 1, 'sudden death'); }
    if (r.home.R === r.away.R) { ties++; assert.equal(r.homeLine.length, 4, 'a tie only after overtime'); }
    goals += r.home.R + r.away.R;
    const p = simulateGame(A, B, { type: 'regional' }, { seed: i + 1 });
    assert.notEqual(p.home.R, p.away.R, 'no postseason ties');
  }
  console.log(`  ${(goals / N / 2).toFixed(2)} goals per team, ${(100 * ots / N).toFixed(1)}% overtime, ${(100 * ties / N).toFixed(1)}% ties`);
  assert.ok(goals / N / 2 > 2.5 && goals / N / 2 < 3.8);
  assert.ok(ties > 0 && ties < ots);
  const o = matchOdds(A, B, { type: 'regular' });
  assert.ok(Math.abs(o.win + o.tie + o.loss - 1) < 1e-9 && o.tie > 0.05);
  const est = winProbability(A, B, { type: 'regular' }), simd = simulatedWinRate(A, B, { type: 'regular' }, {}, 1500);
  assert.ok(Math.abs(est - simd) < 0.05, `win chance ${est.toFixed(2)} vs simulated ${simd.toFixed(2)}`);
  const g = { type: 'regular', home: 'A', away: 'B', homeR: 2, awayR: 2, final: true, homeLine: [1, 1, 0, 0], awayLine: [0, 1, 1, 0] };
  assert.ok(isTie(g)); assert.equal(resultFor(g, 'A'), 'T'); assert.equal(winnerOf(g), null);
  const L = newLeague(), s = currentSeason(L), x = reg(s)[0];
  const e = estimateHE(s, x, [1, 2, 0], [0, 1, 1]);
  assert.ok(e.home.H >= 3 && e.home.E >= 2);
});

// Every game in a two-game series at one rink; conferences of 7 or fewer
// play everyone twice (a series at each rink), bigger ones once (the host
// swapping every year); non-conference series fill to about 34 games.
const seriesOf = g => { const m = {}; for (const x of g) (m[`${x.week}|${[x.home, x.away].sort().join('|')}`] ||= []).push(x); return Object.values(m); };
for (const side of ['women', 'men']) check(`${side}'s schedule: two-game series, conference and non-conference`, () => {
  const L = newLeague({ side }), s = currentSeason(L), g = reg(s);
  assert.equal(dateOf(s.year, 1, 'Mon').toISOString().slice(0, 10), '2030-10-07', 'the first Monday in October');
  assert.ok(g.every(x => ['Fri', 'Sat'].includes(x.day)), 'Friday and Saturday');
  for (const x of g) assert.ok(!breakWeek(s.year, x.week), 'no games over the holiday break');
  const seen = new Set();
  for (const x of g) for (const t of [x.home, x.away]) { const k = `${t}|${x.week}|${x.day}`; assert.ok(!seen.has(k), k); seen.add(k); }
  for (const ser of seriesOf(g)) { assert.equal(ser.length, 2, 'a two-game series'); assert.equal(ser[0].home, ser[1].home, 'at one rink'); assert.equal(ser[0].confGame, ser[1].confGame); }
  const size = {};
  for (const t of Object.values(s.teams)) size[t.conference] = (size[t.conference] || 0) + 1;
  const meets = {};
  for (const x of g) (meets[[x.home, x.away].sort().join('|')] ||= []).push(x);
  const names = Object.keys(s.teams);
  for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
    const [a, b] = [names[i], names[j]], list = meets[[a, b].sort().join('|')] || [];
    if (s.teams[a].conference !== s.teams[b].conference) { assert.ok(list.length <= 2 || list.length === 4, `${a}-${b}`); assert.ok(list.every(x => !x.confGame)); continue; }
    assert.ok(list.every(x => x.confGame));
    if (size[s.teams[a].conference] <= 7) { assert.ok(list.length >= 4, `${a}-${b}`); assert.ok(list.some(x => x.home === a) && list.some(x => x.home === b), 'a series at each rink'); }
    else if (side === 'women') assert.equal(list.length, 2, `${a}-${b}: one series`);
    else { assert.ok(list.length === 2 || list.length === 4, `${a}-${b}: one or two series`); if (list.length === 4) assert.equal(list.filter(x => x.home === a).length, 2, 'a second series at the other rink'); }
  }
  // Men's: every team plays at least 24 conference games (the owner's rule).
  const conf = {};
  for (const x of g) if (x.confGame) for (const t of [x.home, x.away]) conf[t] = (conf[t] || 0) + 1;
  if (side === 'men') assert.ok(Object.values(conf).every(n => n >= 24), `conference games ${Math.min(...Object.values(conf))}`);
  const totals = Object.values(count(g));
  assert.ok(Math.min(...totals) >= 32 && Math.max(...totals) <= 34, `${Math.min(...totals)}–${Math.max(...totals)} games`);
  console.log(`  ${side}: ${Math.min(...totals)}–${Math.max(...totals)} games per team over ${s.regWeeks} weeks`);
  assert.ok(s.regWeeks <= DEFAULT_REG_WEEKS + 2);
});

check('a conference of 8 or more: one series each, the host swaps every year', () => {
  const L = newLeague({ side: 'men' }), s = currentSeason(L);
  // Pairs meeting once in both years (men's add second meetings to reach 24
  // conference games; those are at each rink).
  const hostOf = se => { const m = new Map(); for (const x of reg(se)) if (x.confGame && x.slot === 0) { const k = [x.home, x.away].sort().join('|'); m.set(k, [...(m.get(k) || []), x.home]); } return m; };
  const h1 = hostOf(s);
  simGames(s, undefined, { autoLock: true, max: 9000 }); beginOffseason(L); startNextSeason(L);
  const h2 = hostOf(currentSeason(L));
  let once = 0;
  for (const [k, v] of h1) {
    const w = h2.get(k);
    if (v.length === 2) assert.notEqual(v[0], v[1], `${k} at each rink`);
    if (v.length !== 1 || w?.length !== 1) continue;
    once++; assert.notEqual(w[0], v[0], k);
  }
  assert.ok(once > 10, `${once} once-a-year pairs`);
});

check('older saves switch to two-game series', () => {
  const L = newLeague({ side: 'men' }), s = currentSeason(L);
  Object.assign(s.settings, { confSeries: 'split', nonConf: 'single', maxMatches: 40 }); rebuildSchedule(s, null); delete L.scheduleVersion;
  assert.ok(reg(s).some(x => x.home !== reg(s).find(y => y.week === x.week && [y.home, y.away].sort().join() === [x.home, x.away].sort().join() && y !== x)?.home), 'home-and-home before');
  migrateLeague(L);
  assert.equal(s.settings.nonConf, 'fill');
  for (const ser of seriesOf(reg(s))) assert.equal(ser[0].home, ser[1].home);
});

check('automatic bids for conferences of 4 or more; 8-team format; week names', () => {
  const L = newLeague(), s = currentSeason(L);
  assert.deepEqual(aqConferences(s).sort(), ['Big Ten', 'Ivy League']);
  assert.equal(aqConferences(currentSeason(newLeague({ side: 'men' }))).length, 2);
  assert.equal(fieldSize(DEFAULT_NCAA), 8);
  assert.deepEqual(ncaaProblems(DEFAULT_NCAA, 13), []);
  const W = postWeeks(s);
  assert.equal(weekName(W.regional, s), 'Quarterfinals');
  assert.equal(weekName(W.mcws, s), 'Frozen Four');
  const g = reg(s).find(x => !x.neutral);
  assert.equal(gameVenue(s, g).stadium, s.teams[g.home].stadium);
});

const leagues = {};
for (const side of ['women', 'men']) {
  const league = newLeague({ side });
  const s = currentSeason(league);
  simGames(s, undefined, { autoLock: true, max: 9000 });
  leagues[side] = league;
  check(`${side}'s season: conference tournaments, campus quarterfinals, the Frozen Four`, () => {
    assert.equal(s.phase, 'complete');
    const R = reg(s);
    assert.ok(R.every(isFinal));
    assert.ok(R.some(isTie), 'regular-season ties happen');
    assert.ok(!s.games.filter(g => g.type !== 'regular').some(isTie), 'no postseason ties');
    for (const ev of Object.values(s.post.confT)) assert.equal(ev.size, 4);
    assert.equal(s.post.field.length, 8);
    for (const ev of s.post.regionals) {
      const [g] = s.games.filter(x => x.event === ev.id);
      assert.ok(!g.neutral && g.home === ev.seeds[0], 'the higher seed hosts the quarterfinal');
    }
    const ff = s.games.filter(g => g.type === 'mcws');
    assert.equal(ff.length, 3);
    assert.ok(ff.every(g => g.neutral && gameVenue(s, g).stadium === s.settings.mcwsVenue));
    assert.deepEqual(ff.map(g => g.day).sort(), side === 'men' ? ['Sat', 'Thu', 'Thu'] : ['Fri', 'Fri', 'Sun']);
    assert.equal(postseasonFinish(s, s.post.champion), 'National champion');
    assert.equal(postseasonRecord(s, s.post.champion).ncaa.w, 3);
    assert.ok(s.polls.final);
  });
}

// A game's date: its week and day, a week later when `order` says so.
const dateOfGame = (s, g) => dateOf(s.year, g.week, g.day).getTime() + ((g.order ?? 0) >= 7 ? 7 * 864e5 : 0);
check('national tournament rounds come in date order, for every field', () => {
  for (const side of ['women', 'men']) for (const ncaa of [null, { regionals: 0, wsSize: 6 }, { regionals: 0, wsSize: 8 }, { regionals: 2, perRegional: 4, wsSize: 4 }]) {
    const league = newLeague({ side }), s = currentSeason(league);
    if (ncaa) s.settings.ncaa = { ...s.settings.ncaa, ...ncaa };
    simGames(s, undefined, { autoLock: true, max: 9000 });
    assert.equal(s.phase, 'complete', `${side} ${JSON.stringify(ncaa)}`);
    const post = s.games.filter(g => g.type !== 'regular' && g.type !== 'conf');
    const lastConf = Math.max(...s.games.filter(g => g.type === 'conf').map(g => dateOfGame(s, g)));
    for (const g of post) {
      assert.ok(dateOfGame(s, g) > lastConf, `${side}: ${g.label} after the conference tournaments`);
      // Each game is after every game its teams played earlier in the tournament.
      const before = post.filter(x => x.id !== g.id && (x.home === g.home || x.away === g.home || x.home === g.away || x.away === g.away) && x.id < g.id);
      for (const x of before) assert.ok(dateOfGame(s, x) < dateOfGame(s, g), `${side} ${JSON.stringify(ncaa)}: ${x.label} (${x.day}) before ${g.label} (${g.day})`);
    }
    const days = s.games.filter(g => g.type === 'mcws').map(g => g.day);
    if (ncaa?.wsSize === 6) assert.deepEqual([...new Set(days)], side === 'men' ? ['Tue', 'Thu', 'Sat'] : ['Wed', 'Fri', 'Sun']);
  }
});

check('older saves: early-week national games moved back to their week', () => {
  const league = newLeague({ side: 'men' }), s = currentSeason(league);
  s.settings.ncaa = { ...s.settings.ncaa, regionals: 0, wsSize: 6 };
  simGames(s, undefined, { autoLock: true, max: 9000 });
  const qf = s.games.filter(g => g.type === 'mcws' && g.day === 'Tue');
  for (const g of qf) g.order += 7; // as older versions saved them
  migrateLeague(league);
  const sf = s.games.find(g => g.type === 'mcws' && g.day === 'Thu');
  assert.ok(qf.every(g => g.order < 7 && dateOfGame(s, g) < dateOfGame(s, sf)));
});

check('clearing a result', () => {
  const s = currentSeason(leagues.women);
  const copy = { ...s.games.find(isFinal) };
  clearResult(copy);
  assert.ok(!copy.final && copy.homeR == null);
});

check('logos from the AAU Dynasty', () => {
  const L = newLeague();
  const backup = { schools: [{ id: 'x', name: 'Cornell University', short: 'Cornell', logo: 'data:image/png;base64,AAAA' }], conferences: { c1: { name: 'Ivy League', logo: 'https://e.com/ivy.png' } } };
  const got = applyAauLogos(L, readAauLogos(backup));
  assert.deepEqual(got, { teams: ['Cornell'], conferences: ['Ivy League'] });
  assert.throws(() => readAauLogos({ seasons: {} }));
});

check('an unstarted saved dynasty picks up the commissioner\'s conferences', () => {
  const L = newLeague(), s0 = currentSeason(L);
  delete L.alignment;
  s0.teams.Yale.conference = 'Big Ten';
  migrateLeague(L);
  assert.equal(L.alignment, ALIGNMENT);
  assert.equal(s0.teams.Yale.conference, 'Ivy League');
});

check('record book', () => {
  const B = recordBook(leagues.men);
  assert.ok(B.games.length > 150);
  assert.ok(B.programs.some(x => x.titles === 1));
});

check('offseason and the next season', () => {
  const league = leagues.men, prev = currentSeason(league);
  beginOffseason(league);
  assert.ok(Array.isArray(draftWarnings(league)));
  addConference(league, 'West Coast', { abbr: 'WC', color: '#123456' });
  for (const t of ['Arizona State', 'Notre Dame', 'Michigan']) league.draft.teams[t].conference = 'West Coast';
  const s2 = startNextSeason(league);
  assert.equal(s2.year, 2031);
  const conf = count(reg(s2).filter(g => g.confGame && s2.teams[g.home].conference === 'West Coast'));
  assert.deepEqual(Object.values(conf), [12, 12, 12], 'a 3-team conference: a series at each rink with both opponents, and a third (men\'s 24-game minimum, one more meeting at most)');
  rebuildSchedule(s2, prev);
  assert.ok(reg(s2).length > 150);
});

check('a saved league loads again', () => {
  const copy = JSON.parse(JSON.stringify(leagues.men));
  delete copy.sport;
  migrateLeague(copy);
  assert.equal(copy.currentYear, 2031);
  assert.equal(copy.sport, 'hockey');
});


console.log(`${n} checks ok in ${Date.now() - t0} ms`);

// ---- NPI ----
{
  const { npi, rating, NPI_DIALS, records } = await import('../js/standings.js');
  const lg = newLeague({ side: 'men' }), s = currentSeason(lg);
  assert.equal(s.settings.index, 'npi', 'new leagues use the NPI');
  simGames(s, g => g.type === 'regular', { max: 6000 });
  const n = npi(s), r = rating(s);
  const vals = Object.values(n).map(x => x.npi);
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  assert.ok(Math.abs(mean - 50) < 3, `NPI averages near 50 (${mean.toFixed(2)})`);
  for (const [t, x] of Object.entries(n)) {
    assert.equal(r[t].rpi, x.npi, 'rating() is the NPI');
    assert.ok(x.adj.w >= Math.min(NPI_DIALS.minWins, records(s)[t].w), `${t} keeps at least ${NPI_DIALS.minWins} wins`);
    assert.equal(x.adj.l, records(s)[t].l, 'losses are never dropped');
  }
  const order = Object.keys(n).sort((a, b) => n[a].rank - n[b].rank);
  assert.ok(n[order[0]].npi >= n[order[order.length - 1]].npi);
  // Older saves switch to the NPI for the season in progress.
  const old = JSON.parse(JSON.stringify(lg)); delete old.indexVersion; delete currentSeason(old).settings.index;
  migrateLeague(old);
  assert.equal(currentSeason(old).settings.index, 'npi');
  console.log('NPI ok');
}

// ---- Regionals keep conference rivals apart in the first round ----
{
  const P = await import('../js/postseason.js');
  const lg = newLeague({ side: 'women' }), s = currentSeason(lg);
  simGames(s, g => g.type === 'regular' || g.type === 'conf', { max: 15000 });
  if (!s.post?.field) P.proposeField(s);
  const cfg = P.ncaaConfig(s);
  if (cfg.regionals) {
    const field = [...s.post.field].sort((a, b) => a.seed - b.seed);
    const plain = P.pods(field, cfg.regionals), fixed = P.pods(field, cfg.regionals, s);
    assert.ok(P.confClashes(fixed, s).length <= P.confClashes(plain, s).length, 'never more first-round rivals than the plain serpentine');
    assert.deepEqual(fixed.map(t => t[0]), plain.map(t => t[0]), 'the top line stays put');
    assert.deepEqual(fixed.flat().sort(), plain.flat().sort(), 'same teams');
    P.lockField(s);
    assert.deepEqual(s.post.regionals.map(ev => ev.seeds), fixed, 'the announced regionals match the preview');
  }
  console.log('conference matchups ok');
}

// A realignment from AAU Dynasty's Realignment page: moves, a school that
// plays this sport joining, a new conference with its logo; applied once.
{
  const store = {};
  globalThis.localStorage = { getItem: k => store[k] ?? null, setItem: (k, v) => (store[k] = String(v)), removeItem: k => delete store[k] };
  const R = await import('../js/realign.js');
  const { AAU_SCHOOLS: SCH, AAU_PROGRAMS: PROG } = await import('../js/aau-schools.js');
  const LG = await import('../js/league.js');
  const assert2 = (await import('node:assert/strict')).default;
  const d = LG.newLeague({ side: 'women' });
  d.draft = { year: d.currentYear + 1, teams: structuredClone(d.seasons[d.currentYear].teams), removed: {}, moves: [] };
  const T = d.draft.teams, names = Object.keys(T);
  const mover = names[0], joiner = Object.keys(PROG['women'] || {}).find(x => !T[x] && SCH[x]);
  const schools = Object.fromEntries(names.map(n => [n, T[n].conference]));
  schools[mover] = 'Greater South Conference';
  if (joiner) schools[joiner] = 'Greater South Conference';
  store['aau-realignment'] = JSON.stringify({ id: 't1', saved: new Date().toISOString(), schools, conferences: { 'Greater South Conference': { abbr: 'GSC', color: '#14284B', logo: 'img/conf/gsc.svg' } }, joins: joiner ? [joiner] : [], left: [], info: {} });
  const r = R.realignmentFor(d);
  assert2.equal(r.moves.length, 1); assert2.deepEqual(r.newConfs, ['Greater South Conference']);
  R.applyRealignment(d, r, new Set([mover, ...(joiner ? [joiner] : [])]));
  assert2.equal(T[mover].conference, 'Greater South Conference');
  assert2.equal(d.conferences['Greater South Conference'].logo, 'img/conf/gsc.svg');
  if (joiner) assert2.equal(T[joiner].conference, 'Greater South Conference');
  assert2.equal(R.realignmentFor(d), null, 'applied once');
  console.log('realignment ok' + (joiner ? ` (${joiner} joins)` : ''));
}

// Conference home and away (the owner's rule, Nov. 2026): no team plays more
// than two conference weekends in a row away, or three at home, this season
// or the next (when once-a-year pairs swap hosts).
{
  const LG = await import('../js/league.js');
  const SC = await import('../js/schedule.js');
  const { homeAwayRuns, MAX_AWAY, MAX_HOME } = await import('../js/homeaway.js');
  const assert3 = (await import('node:assert/strict')).default;
  for (const side of ['women', 'men']) {
    const s = LG.currentSeason(LG.newLeague({ side }));
    let prev = null, over = 0, teams = 0;
    for (let y = 0; y < 3; y++) {
      const games = SC.generateSchedule(s, 900 + y, prev);
      const runs = homeAwayRuns(games, s.teams);
      const bad = Object.entries(runs).filter(([, v]) => v.away > MAX_AWAY || v.home > MAX_HOME);
      if (!prev) assert3.equal(bad.length, 0, `${side}: ${bad.map(([t, v]) => `${t} ${v.away} away, ${v.home} home`).join('; ')}`);
      over += bad.length; teams += Object.keys(runs).length;
      // A pair that meets twice still plays once at each school.
      const hosts = {};
      for (const g of games) if (g.type === 'regular' && g.confGame && !g.neutral) { const k = [g.home, g.away].sort().join('|'); (hosts[k] ||= new Set()).add(g.home); }
      const twice = {};
      for (const g of games) if (g.type === 'regular' && g.confGame && !g.neutral) { const k = [g.home, g.away].sort().join('|'); (twice[k] ||= new Set()).add(g.week); }
      for (const [k, w] of Object.entries(twice)) if (w.size > 1) assert3.equal(hosts[k].size, 2, `${k} meets twice, once at each school`);
      prev = { games };
    }
    // With last year's hosts swapped, the rule holds for nearly every team.
    assert3.ok(over <= Math.ceil(teams * 0.02), `${side}: ${over} of ${teams} teams over the limit`);
  }
  console.log('conference home and away ok');
}

// Recruiting, the transfer portal, the coaching shortlist, past classes and
// the KPI (from MCS Dynasty, Nov. 2026).
{ const LG = await import('../js/league.js'), RC = await import('../js/recruiting.js'), ST = await import('../js/standings.js');
  const Lr = LG.newLeague(), y0 = Lr.currentYear, s0 = Lr.seasons[y0];
  const n0 = Object.keys(s0.teams).length;
  assert.ok(Object.values(s0.teams).every(t => t.units?.length === 4 && t.units.every(u => u.kind === 'class' && u.rank)), 'a new dynasty starts with four ranked classes on every team');
  assert.deepEqual(Object.values(s0.teams).map(t => t.units.find(u => u.year === y0).rank).sort((a, b) => a - b), Array.from({ length: n0 }, (_, i) => i + 1));
  LG.simGames(s0, undefined, { autoLock: true });
  assert.equal(s0.phase, 'complete');
  // The KPI: every game -1 to +1, averaged; a Rankings tab and a Settings option.
  const K = ST.kpi(s0);
  const played = Object.keys(s0.teams).filter(t => K[t].games);
  assert.ok(played.length === n0 && played.every(t => K[t].kpi >= -1 && K[t].kpi <= 1 && K[t].best >= K[t].worst));
  const top = played.find(t => K[t].rank === 1), bottom = played.find(t => K[t].rank === n0);
  assert.ok(K[top].kpi > 0.2 && K[bottom].kpi < 0, `KPI spreads teams out (${K[top].kpi.toFixed(3)} to ${K[bottom].kpi.toFixed(3)})`);
  const was = s0.settings.index;
  s0.settings.index = 'kpi';
  assert.equal(ST.indexName(s0), 'KPI');
  assert.equal(ST.rating(s0)[top].rank, 1);
  s0.settings.index = was;
  { const PS = await import('../js/postseason.js'); assert.equal(PS.committeeSheet(s0).stat[top].kpiRank, 1); assert.ok(PS.COMMITTEE_TIERS[1].items.some(([k]) => k === 'kpi'), 'the KPI is a Tier 2 criterion'); }
  // The offseason: classes, the portal and development on top.
  const d = LG.beginOffseason(Lr);
  assert.ok(d.plan && Object.keys(d.plan.classes).length === n0, 'every team signs a class');
  assert.ok(Object.values(d.teams).every(t => t.dev.recruit && Math.abs(t.dev.recruit.total) <= 30));
  const vac = Object.keys(d.teams).sort()[0];
  d.teams[vac].coachId = null;
  const sl = LG.coachShortlist(Lr, vac);
  assert.ok(sl.length >= 3 && sl.some(c => c.kind === 'unnamed'), 'an open job gets a shortlist');
  const cand = sl.find(c => c.kind === 'unnamed'), id = LG.hireUnnamed(Lr, vac, cand, 'Pat Example');
  assert.equal(d.teams[vac].coachId, id);
  assert.equal(LG.prestigeOf(Lr, LG.coachResumes(Lr), id), cand.prestige, 'an unnamed hire starts at their pedigree');
  const s1 = LG.startNextSeason(Lr);
  assert.ok(Object.values(s1.teams).every(t => t.units.some(u => u.year === y0 + 1 && u.kind === 'class') && t.units.every(u => RC.lastYear(u) >= y0 + 1)), 'the new class in, the seniors out');
  assert.ok(s1.recruiting?.classes && Array.isArray(s1.recruiting.portal));
  assert.ok(s1.recruiting.portal.every(e => e.reason && e.to), 'each season keeps its portal moves');
  // An older save gets its past classes, ranked, from the season before.
  const old = JSON.parse(JSON.stringify(Lr));
  for (const se of Object.values(old.seasons)) { delete se.recruiting; for (const t of Object.values(se.teams)) delete t.units; }
  delete old.recruitVersion;
  LG.migrateLeague(old);
  for (const se of Object.values(old.seasons)) assert.ok(Object.values(se.teams).every(t => t.units?.length >= 4) && se.recruiting?.past);
  const c1 = Object.values(old.seasons[y0 + 1].teams).map(t => t.units.find(u => u.year === y0 + 1));
  assert.ok(c1.every(u => u && !u.legacy && u.rank >= 1), 'later classes come from the season before');
  console.log(`  recruiting ok: KPI ${top} ${K[top].kpi.toFixed(3)}, ${d.plan.entries.filter(e => e.to).length} transfers`);
}

// Custom brackets from AAU Dynasty's bracket editor (the owner's ask, Dec. 2026):
// pool play to semifinals, and double elimination with an if-necessary game.
{ const LG = await import('../js/league.js'), PS = await import('../js/postseason.js'), CB = await import('../js/custom-bracket.js'), ST = await import('../js/standings.js');
  const L = LG.newLeague({ side: 'men' }), s = LG.currentSeason(L);
  const confs = [...new Set(Object.values(s.teams).map(t => t.conference))].map(c => [c, Object.values(s.teams).filter(t => t.conference === c).length]).sort((a, b) => b[1] - a[1]);
  const nPool = confs[0][1] >= 8 ? 8 : 6, nDe = Math.min(6, confs[1][1]);
  const pool = CB.finish({ ...CB.poolPlayTemplate({ teams: nPool, pools: 2, advance: 'semis' }), id: 'b-pool' }, 'Pool play');
  const de = CB.finish({ ...CB.doubleElimTemplate({ teams: nDe }), id: 'b-de' }, 'Double elimination');
  assert.equal(CB.validate(pool).errors.length + CB.validate(de).errors.length, 0);
  s.settings.customBrackets = { [pool.id]: pool, [de.id]: de };
  s.settings.confFormat ||= {};
  s.settings.confFormat[confs[0][0]] = 'custom:b-pool';
  s.settings.confFormat[confs[1][0]] = 'custom:b-de';
  LG.simGames(s, g => g.type === 'regular');
  const evP = s.post.confT[confs[0][0]], evD = s.post.confT[confs[1][0]];
  assert.equal(evP.kind, 'custom'); assert.equal(evP.seeds.length, nPool); assert.equal(evD.kind, 'custom'); assert.equal(evD.seeds.length, nDe);
  LG.simGames(s, g => g.type === 'conf');
  for (const ev of [evP, evD]) {
    assert.ok(ev.champion && ev.seeds.includes(ev.champion), `${ev.bracketName} crowns a champion`);
    assert.ok(PS.runnerUp(ev) && PS.runnerUp(ev) !== ev.champion, 'and a runner-up');
    const games = s.games.filter(g => g.event === ev.id);
    assert.ok(games.every(g => ST.isFinal(g)));
    for (const g of games) assert.equal(g.day, ev.nodes.find(n => n.key === g.node).day, 'games on the bracket\'s days');
  }
  const perPool = pool.pools.reduce((a, p) => a + p.seeds.length * (p.seeds.length - 1) / 2, 0);
  assert.equal(s.games.filter(g => g.event === evP.id && evP.nodes.find(n => n.key === g.node).pool).length, perPool, 'a round robin in each pool');
  const sf = s.games.find(g => g.event === evP.id && g.node === 'SF1');
  const stA = CB.poolStandings(evP, 'A'), stB = CB.poolStandings(evP, 'B');
  assert.deepEqual(new Set([sf.home, sf.away]), new Set([stA.teams[0].team, stB.teams[1].team]), 'A1 v B2');
  const ifn = s.games.find(g => g.event === evD.id && g.node === 'IF'), ch = s.games.find(g => g.event === evD.id && g.node === 'CH');
  assert.equal(!!ifn, ST.winnerOf(ch) !== evD.nodes.find(n => n.code === 'W-Final').winner, 'the if-necessary game only when needed');
  console.log('  custom brackets ok');
}

// Up to 16 teams a region (the owner's ask, Dec. 2026): a field of four
// regions plays through to a champion, no team twice in a day.
{ const LG = await import('../js/league.js'), D = await import('../js/data.js'), PS = await import('../js/postseason.js');
  assert.deepEqual(PS.ncaaProblems({ regionals: 4, perRegional: 16, wsSize: 4 }, 72), []);
  assert.ok(PS.ncaaProblems({ regionals: 4, perRegional: 17, wsSize: 4 }, 90).length);
  for (const per of [10]) {
    const teams = D.seedTeams('women'), base = Object.values(teams);
    for (let i = 0; Object.keys(teams).length < 4 * per + 4; i++) { const t = base[i % base.length]; teams[`${t.school} B${i}`] = { ...JSON.parse(JSON.stringify(t)), school: `${t.school} B${i}`, coachId: null }; }
    const L = LG.newLeague({ side: 'women', teams }), s = LG.currentSeason(L);
    s.settings.ncaa = { ...(s.settings.ncaa || {}), regionals: 4, perRegional: per, wsSize: 4 };
    LG.simGames(s, () => true, { autoLock: true });
    assert.equal(s.phase, 'complete'); assert.equal(s.post.field.length, 4 * per);
    const reg = s.games.filter(g => g.type === 'regional');
    assert.equal(reg.length, 4 * (per - 1), `${per} a region: every round played`);
    const seen = new Set();
    for (const g of reg) for (const t of [g.home, g.away]) { const k = `${t}|${g.week}|${g.day}`; assert.ok(!seen.has(k), `${t} twice on week ${g.week} ${g.day}`); seen.add(k); }
  }
  console.log('  up to 16 a region ok');
}

// Custom brackets with home fields, series and re-seeding (the owner's ask,
// Dec. 2026): first round at the higher seed's field, re-seeded best-of-three
// semifinals, then the final at the host site.
{ const LG = await import('../js/league.js'), CB = await import('../js/custom-bracket.js'), ST = await import('../js/standings.js');
  const L = LG.newLeague({ side: 'men' }), s = LG.currentSeason(L);
  const confs = [...new Set(Object.values(s.teams).map(t => t.conference))].map(c => [c, Object.values(s.teams).filter(t => t.conference === c).length]).sort((a, b) => b[1] - a[1]);
  const conf = confs[0][0], n = Math.min(8, confs[0][1]);
  const br = CB.finish({ ...CB.singleElimTemplate({ teams: n, reseed: true, best: [1, 3, 1], sites: ['home'] }), id: 'b-ser' }, 'Series');
  assert.deepEqual(CB.validate(br).errors, []);
  s.settings.customBrackets = { [br.id]: br }; s.settings.confFormat = { ...(s.settings.confFormat || {}), [conf]: 'custom:b-ser' };
  LG.simGames(s, g => g.type === 'regular');
  LG.simGames(s, g => g.type === 'conf');
  const ev = s.post.confT[conf], games = s.games.filter(g => g.event === ev.id), seedOf = t => ev.seeds.indexOf(t);
  assert.ok(ev.champion, 'a champion');
  const r1 = games.filter(g => /^R1-/.test(g.node));
  for (const g of r1) assert.ok(!g.neutral && seedOf(g.home) < seedOf(g.away), 'first round at the higher seed\'s field');
  const sf = games.filter(g => /^R2-/.test(g.node));
  for (const k of [...new Set(ev.nodes.filter(x => x.series).map(x => x.series))]) {
    const sg = games.filter(g => ev.nodes.find(x => x.key === g.node)?.series === k), w = {};
    sg.forEach(g => (w[ST.winnerOf(g)] = (w[ST.winnerOf(g)] || 0) + 1));
    assert.equal(Math.max(...Object.values(w)), 2, `${k}: best of three`);
    assert.equal(sg.length, Object.keys(w).length === 1 ? 2 : 3, `${k}: game 3 only after a split`);
  }
  if (n === 8 && sf.length) {
    const left = r1.map(g => ST.winnerOf(g)).sort((a, b) => seedOf(a) - seedOf(b));
    const g1 = sf.find(g => g.node === 'R2-1-G1');
    assert.deepEqual([g1.home, g1.away].sort((a, b) => seedOf(a) - seedOf(b)), [left[0], left[3]], 're-seeded: best left v worst left');
  }
  console.log('  custom brackets with series, re-seeding and home fields ok');
}

// Teams with the same poll points share a rank (the owner's ask, Dec. 2026).
{ const P = await import('../js/polls.js');
  const poll = { ranks: [['A', 100], ['B', 90], ['C', 90], ['D', 80], ['E', 80], ['F', 80], ['G', 70]].map(([team, pts]) => ({ team, pts })) };
  assert.deepEqual(P.pollTies(poll.ranks).map(P.tieLabel), ['1', 'T-2', 'T-2', 'T-4', 'T-4', 'T-4', '7']);
  assert.deepEqual(P.pollRankMap(poll), { A: 1, B: 2, C: 2, D: 4, E: 4, F: 4, G: 7 });
  console.log('  tied poll ranks ok');
}
