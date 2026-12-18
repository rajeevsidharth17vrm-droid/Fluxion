import { useNavigate, useSearchParams } from "react-router-dom"
import { Target, Trophy, Crown } from "lucide-react"
import { cn } from "../../lib/utils"
import { useTopScorers, useTeamLeaguePlayoffs, useFixtures, useSeasonMatchRecords, useSettings } from "../../lib/queries"
import { useState, lazy, Suspense } from "react"
import { TeamAvatar, TeamLogoIcon } from "../common/TeamLogo"
import PlayerAvatarIcon from "../common/PlayerAvatarIcon"
import RankBadge from "../common/RankBadge"
import { useRankChanges } from "../../hooks/useRankChanges"
import teamLeagueTrophy from "../../../images/Team League.png"
import goldenBoot from "../../../images/Golden Boot.png"

const TeamKnockoutDashboard = lazy(() => import("./TeamKnockoutDashboard"))

// One playoff match card — shows both teams, leg scores (match points), and
// highlights the winner in green. `label` is the match name shown above it.
function PlayoffMatchCard({ label, match }) {
  const isCompleted    = match?.status === "completed"
  const needsDecision  = match?.status === "needs_decision"
  const inProgress     = match?.team1Name && match?.team2Name && !isCompleted && !needsDecision
  const t1Won = isCompleted && match.winnerTeamId === match.team1Id
  const t2Won = isCompleted && match.winnerTeamId === match.team2Id

  // Aggregate points across both legs
  const t1Total = (match?.team1Leg1 ?? 0) + (match?.team1Leg2 ?? 0)
  const t2Total = (match?.team2Leg1 ?? 0) + (match?.team2Leg2 ?? 0)
  const hasLegData = match?.team1Leg1 !== null && match?.team1Leg1 !== undefined

  return (
    <div className="bg-pitch-800 border border-surface-border rounded-xl px-4 py-3 w-full max-w-[17rem]">
      <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-2 text-center">{label}</p>

      {/* Team 1 row */}
      <div className="flex items-center gap-1.5">
        <TeamLogoIcon logoUrl={match?.team1Logo} name={match?.team1Name} />
        <span className={cn("text-sm font-medium truncate flex-1",
          !match?.team1Name ? "text-slate-600 italic" : t1Won ? "text-emerald-400 font-bold" : "text-white"
        )}>
          {match?.team1Name ?? "TBD"}
          {t1Won && <span className="ml-1 text-[10px]">🏆</span>}
        </span>
        {hasLegData && (
          <span className={cn("text-xs font-mono font-bold flex-shrink-0 ml-1",
            t1Won ? "text-emerald-400" : needsDecision ? "text-amber-400" : "text-slate-400"
          )}>
            {t1Total}
          </span>
        )}
      </div>

      {/* Leg score breakdown */}
      {hasLegData && (
        <div className="flex justify-end gap-3 text-[10px] text-slate-600 mt-0.5 mb-0.5 pr-0.5">
          <span>L1: {match.team1Leg1 ?? "—"}</span>
          <span>L2: {match.team1Leg2 ?? "—"}</span>
        </div>
      )}

      {/* Divider */}
      <div className="border-t border-surface-border/40 my-1.5" />

      {/* Team 2 row */}
      <div className="flex items-center gap-1.5">
        <TeamLogoIcon logoUrl={match?.team2Logo} name={match?.team2Name} />
        <span className={cn("text-sm font-medium truncate flex-1",
          !match?.team2Name ? "text-slate-600 italic" : t2Won ? "text-emerald-400 font-bold" : "text-white"
        )}>
          {match?.team2Name ?? "TBD"}
          {t2Won && <span className="ml-1 text-[10px]">🏆</span>}
        </span>
        {hasLegData && (
          <span className={cn("text-xs font-mono font-bold flex-shrink-0 ml-1",
            t2Won ? "text-emerald-400" : needsDecision ? "text-amber-400" : "text-slate-400"
          )}>
            {t2Total}
          </span>
        )}
      </div>

      {/* Leg score breakdown for team 2 */}
      {hasLegData && (
        <div className="flex justify-end gap-3 text-[10px] text-slate-600 mt-0.5 pr-0.5">
          <span>L1: {match.team2Leg1 ?? "—"}</span>
          <span>L2: {match.team2Leg2 ?? "—"}</span>
        </div>
      )}

      {/* Status line */}
      {!match?.team1Name || !match?.team2Name ? (
        <p className="text-[10px] text-slate-600 text-center mt-2">Awaiting</p>
      ) : needsDecision ? (
        <p className="text-[10px] text-amber-500 text-center mt-2 animate-pulse">⚡ Tiebreaker in progress</p>
      ) : inProgress && !hasLegData ? (
        <p className="text-[10px] text-slate-600 text-center mt-2">In progress</p>
      ) : null}
    </div>
  )
}

export default function StandingsTable({ teams, players, onPlayerClick, view: controlledView, onViewChange }) {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const leagueRankChanges  = useRankChanges("league-table", teams.map(t => t.id))
  const [internalView, setInternalView] = useState("table")
  const { data: scorers = [] } = useTopScorers()
  const rawView = controlledView || internalView
  const view    = rawView
  const setView = onViewChange || setInternalView
  const scorerRankChanges = useRankChanges("league-golden-boot", scorers.map(s => s.id))
  const { data: playoffsData } = useTeamLeaguePlayoffs()
  const { data: fixtures = [] } = useFixtures()
  const [activeFixtureRound, setActiveFixtureRound] = useState(1)

  // MVP — derive current season from settings or fixtures
  const { data: settings = {} } = useSettings()
  const currentSeason = parseInt(settings.current_season) || fixtures[0]?.season || null
  const { data: seasonRecords = [] } = useSeasonMatchRecords(currentSeason)

  // Aggregate: wins, draws, losses, goals per player from league fixtures only
  // 3rd place team = loser of the Challenger Final → its players get +20 MVP points
  const cfMatch = playoffsData?.matches?.find(m => m.matchType === "challenger_final")
  const thirdPlaceTeamId = cfMatch?.status === "completed"
    ? (cfMatch.winnerTeamId === cfMatch.team1Id ? cfMatch.team2Id : cfMatch.team1Id)
    : null

  const mvpRankings = (() => {
    const map = {}
    const credit = (id, name, team, result) => {
      if (!id) return
      if (!map[id]) map[id] = { id, name, team, wins: 0, draws: 0, losses: 0, played: 0 }
      const e = map[id]
      e.played++
      if (result === "win") e.wins++
      else if (result === "draw") e.draws++
      else e.losses++
    }
    for (const rec of seasonRecords) {
      if (rec.matchType !== "league") continue // Auction Tour matches only
      // Each record is stored from the "home" player's side — credit both players
      const oppResult = rec.result === "win" ? "loss" : rec.result === "loss" ? "win" : "draw"
      credit(rec.playerId,   rec.playerName,   rec.playerTeam,   rec.result)
      credit(rec.opponentId, rec.opponentName, rec.opponentTeam, oppResult)
    }
    // Points: 3 per win, 1 per draw, -1 per loss, +20 for 3rd-place team players. Ties → more wins → fewer losses.
    return Object.values(map)
      .map(e => {
        const onThirdPlaceTeam = thirdPlaceTeamId != null && players?.find(pl => pl.id === e.id)?.teamId === thirdPlaceTeamId
        return { ...e, points: e.wins * 3 + e.draws - e.losses + (onThirdPlaceTeam ? 20 : 0) }
      })
      .sort((a, b) => b.points - a.points || b.wins - a.wins || a.losses - b.losses)
      .slice(0, 15)
  })()

  // Same progressive-unlock rule as UCL fixtures — a round only becomes
  // browsable once every fixture in every round before it is closed.
  const roundsByNumber = fixtures.reduce((acc, f) => {
    (acc[f.round] ??= []).push(f)
    return acc
  }, {})
  const allRoundNumbers = Object.keys(roundsByNumber).map(Number).sort((a, b) => a - b)
  const firstIncompleteRound = allRoundNumbers.find(r => roundsByNumber[r].some(f => f.status !== "completed"))
  const unlockedFixtureRounds = firstIncompleteRound != null
    ? allRoundNumbers.filter(r => r <= firstIncompleteRound)
    : allRoundNumbers
  const currentFixtureRound = unlockedFixtureRounds.includes(activeFixtureRound)
    ? activeFixtureRound
    : (unlockedFixtureRounds[unlockedFixtureRounds.length - 1] ?? 1)
  const visibleFixtures = roundsByNumber[currentFixtureRound] || []

  return (
    <div className="card overflow-hidden">
      {/* Header with dropdown */}
      <div className="px-5 py-4 border-b border-surface-border flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <img
            src={view === "scorers" ? goldenBoot : teamLeagueTrophy}
            alt={view === "scorers" ? "Golden Boot" : "Auction Tour"}
            className="w-9 h-9 object-contain flex-shrink-0"
          />
          <div>
            <p className="section-label mb-0.5">Auction Tour</p>
            <h2 className="text-base font-semibold text-white">
              {view === "table" ? "Season standings" : view === "fixtures" ? "Fixtures" : view === "playoffs" ? "Playoffs" : view === "teamknockout" ? "Team Knockout" : view === "mvp" ? "MVP Rankings" : "Golden Boot"}
            </h2>
          </div>
        </div>
        <select
          value={view}
          onChange={e => setView(e.target.value)}
          className="bg-pitch-800 border border-surface-border rounded-xl px-3 py-1.5 text-sm text-white focus:outline-none focus:border-accent/40 transition-colors"
        >
          <option value="table">League table</option>
          <option value="fixtures">Fixtures</option>
          <option value="playoffs">Playoffs</option>
          <option value="scorers">Golden Boot</option>
          <option value="mvp">MVP</option>
        </select>
      </div>

      {/* Fixtures — round-by-round results, only revealing a round once
          every fixture in the round before it is completed */}
      {view === "fixtures" && (
        fixtures.length === 0 ? (
          <div className="px-5 py-10 text-center">
            <p className="text-sm text-slate-500">No fixtures generated yet</p>
          </div>
        ) : (
          <>
            <div className="flex gap-1.5 px-5 py-3 overflow-x-auto border-b border-surface-border/60">
              {unlockedFixtureRounds.map(r => (
                <button key={r} onClick={() => setActiveFixtureRound(r)}
                  className={cn("px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors",
                    r === currentFixtureRound ? "bg-accent text-white" : "bg-pitch-800 text-slate-500 hover:text-white"
                  )}>
                  Round {r}
                </button>
              ))}
            </div>
            <div>
              {visibleFixtures.map(f => {
                const isCompleted = f.status === "completed"
                const homeWon = isCompleted && f.homeScore > f.awayScore
                const awayWon = isCompleted && f.awayScore > f.homeScore
                return (
                  <div key={f.id} className="border-b border-surface-border/50">
                    <div className="flex items-center justify-between px-5 py-3">
                      <span
                        className={cn("flex-1 min-w-0 flex items-center justify-end gap-1.5 truncate font-medium text-right pr-3",
                          homeWon ? "text-emerald-400" : "text-white"
                        )}>
                        {f.home ?? "TBD"}
                        <TeamLogoIcon logoUrl={f.homeLogo} name={f.home} />
                      </span>
                      <span className="flex-shrink-0 text-xs px-2">
                        {isCompleted ? (
                          <span className="font-mono font-bold text-white bg-pitch-800 px-2 py-0.5 rounded">
                            {f.homeScore} - {f.awayScore}
                          </span>
                        ) : (
                          <span className="text-slate-600">vs</span>
                        )}
                      </span>
                      <span
                        className={cn("flex-1 min-w-0 flex items-center gap-1.5 truncate font-medium pl-3",
                          awayWon ? "text-emerald-400" : "text-white"
                        )}>
                        <TeamLogoIcon logoUrl={f.awayLogo} name={f.away} />
                        {f.away ?? "TBD"}
                      </span>
                    </div>
                    {f.liveResultsLogged !== undefined && (
                      <div className="flex justify-end px-5 pb-2">
                        <span className={cn(
                          "text-[10px] font-semibold px-2 py-0.5 rounded-full",
                          isCompleted
                            ? "bg-emerald-400/15 text-emerald-400"
                            : f.liveResultsLogged > 0
                              ? "bg-amber-400/15 text-amber-400"
                              : "bg-surface-border text-slate-600"
                        )}>
                          {f.liveResultsLogged}/{f.totalPlayers ?? 10} logged
                        </span>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </>
        )
      )}

      {/* Playoffs — Top 5 Double-Chance bracket:
          Q1 (1v2) + Eliminator (4v5) → Q2 (3 v Elim winner) → Challenger Final (Q1 loser v Q2 winner) → Grand Final */}
      {view === "playoffs" && (
        !playoffsData?.matches || playoffsData.matches.length === 0 ? (
          <div className="px-5 py-10 text-center">
            <Trophy className="w-6 h-6 text-slate-600 mx-auto mb-2" />
            <p className="text-sm text-slate-500">Playoffs haven't started yet</p>
            <p className="text-xs text-slate-600 mt-1">They'll appear here once the group stage finishes</p>
          </div>
        ) : (() => {
          const find = (type) => playoffsData.matches.find(m => m.matchType === type)
          const q1 = find("qualifier1"), elim = find("eliminator"), q2 = find("qualifier2")
          const cf = find("challenger_final"), gf = find("grand_final")
          const championName = gf?.status === "completed"
            ? (gf.winnerTeamId === gf.team1Id ? gf.team1Name : gf.team2Name)
            : null
          return (
            <div className="px-5 py-8">
              {championName && (
                <div className="flex items-center justify-center gap-2 mb-6 text-gold">
                  <Trophy className="w-5 h-5" />
                  <span className="font-bold text-lg">{championName}</span>
                  <span className="text-sm text-slate-400">are Auction Tour Champions!</span>
                </div>
              )}
              <div className="flex flex-col items-center gap-6">
                {/* Round 1: Qualifier 1 + Eliminator side by side */}
                <div className="flex flex-wrap items-start justify-center gap-6 w-full">
                  <div className="flex flex-col items-center gap-1.5">
                    <PlayoffMatchCard label="Qualifier 1 · 1st v 2nd" match={q1} />
                    <p className="text-[10px] text-slate-600">Winner → Grand Final · Loser → Challenger Final</p>
                  </div>
                  <div className="flex flex-col items-center gap-1.5">
                    <PlayoffMatchCard label="Eliminator · 4th v 5th" match={elim} />
                    <p className="text-[10px] text-slate-600">Winner → Qualifier 2 · Loser is out</p>
                  </div>
                </div>

                {/* Round 2: Qualifier 2 */}
                <div className="flex flex-col items-center gap-1.5">
                  <PlayoffMatchCard label="Qualifier 2 · 3rd v Elim winner" match={q2} />
                  <p className="text-[10px] text-slate-600">Winner → Challenger Final · Loser is out</p>
                </div>

                {/* Round 3: Challenger Final */}
                <div className="flex flex-col items-center gap-1.5">
                  <PlayoffMatchCard label="Challenger Final" match={cf} />
                  <p className="text-[10px] text-slate-600">Winner → Grand Final · Loser is out</p>
                </div>

                {/* Round 4: Grand Final */}
                <div className="flex flex-col items-center gap-1.5">
                  <PlayoffMatchCard label="Grand Final 🏆" match={gf} />
                </div>
              </div>
            </div>
          )
        })()
      )}

      {/* League Table View */}
      {view === "table" && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-surface-border">
                {["#", "Team", "P", "W", "D", "L", "GF", "GA", "GD", "Pts"].map((h) => (
                  <th
                    key={h}
                    className={cn(
                      "py-2.5 text-xs font-semibold text-slate-500 tracking-wide",
                      h === "Team" ? "text-left px-4" : "text-center px-2",
                      h === "Pts"  && "text-gold"
                    )}
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {teams.map((team, idx) => {
                const pos     = Number(team.position)
                const isFirst = pos === 1
                const change  = leagueRankChanges[team.id]
                return (
                  <tr
                    key={team.id}
                    onClick={() => navigate(`/team-roster/${team.id}?${searchParams.toString()}`)}
                    style={{ animationDelay: `${idx * 50}ms` }}
                    className={cn(
                      "border-b border-surface-border/50 cursor-pointer",
                      "table-row-hover",
                      isFirst && "bg-gold/5 border-l-2 border-l-gold/60",
                      change > 0 ? "animate-rank-up" : change < 0 ? "animate-rank-down" : "transition-all duration-500"
                    )}
                  >
                    <td className="py-3 px-3 text-center">
                      <div className="flex items-center justify-center gap-0.5">
                        <span className={cn("text-sm font-medium",
                            pos <= 5 ? "text-emerald-400" : "text-slate-500"
                          )}>{pos}</span>
                        <RankBadge change={leagueRankChanges[team.id]} />
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-2">
                        <TeamAvatar
                          logoUrl={team.logoUrl}
                          name={team.name}
                          fallbackClassName={isFirst ? "bg-gold/25 text-gold" : "bg-surface-border text-slate-400"}
                        />
                        <span className={cn("font-medium", isFirst ? "text-gold" : "text-slate-300")}>
                          {team.name}
                        </span>
                      </div>
                    </td>
                    {[team.played, team.won, team.drawn, team.lost, team.gf, team.ga].map((val, i) => (
                      <td key={i} className="py-3 px-2 text-center text-slate-400">{val}</td>
                    ))}
                    <td className={cn("py-3 px-2 text-center font-medium text-sm",
                      team.gd > 0 ? "text-emerald-400" : team.gd < 0 ? "text-rose-400" : "text-slate-400"
                    )}>
                      {team.gd > 0 ? `+${team.gd}` : team.gd}
                    </td>
                    <td className={cn(
                      "py-3 px-2 text-center font-bold text-sm",
                      isFirst ? "text-gold" : "text-white"
                    )}>
                      {team.points}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {view === "table" && teams.length >= 5 && (
        <div className="px-5 py-3 border-t border-surface-border/60 flex items-center gap-4 text-xs text-slate-500">
          <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-emerald-400/60" /> Top 5 qualify for Playoffs</span>
        </div>
      )}

      {/* Top 10 Goal Scorers View */}
      {view === "scorers" && (
        scorers.length === 0 ? (
          <div className="px-5 py-10 text-center">
            <Target className="w-6 h-6 text-slate-600 mx-auto mb-2" />
            <p className="text-sm text-slate-500">No goals logged yet</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-surface-border">
                  <th className="py-2.5 px-3 text-center text-xs font-semibold text-slate-500 tracking-wide w-10">#</th>
                  <th className="py-2.5 px-4 text-left text-xs font-semibold text-slate-500 tracking-wide">Player</th>
                  <th className="py-2.5 px-4 text-left text-xs font-semibold text-slate-500 tracking-wide">Team</th>
                  <th className="py-2.5 px-3 text-center text-xs font-semibold text-emerald-400 tracking-wide">Goals</th>
                </tr>
              </thead>
              <tbody>
                {scorers.map((scorer, idx) => {
                  const isFirst = idx === 0
                  const player  = players?.find(p => p.id === scorer.id)
                  return (
                    <tr
                      key={scorer.id}
                      onClick={() => player && onPlayerClick?.(player)}
                      className={cn(
                        "border-b border-surface-border/50 transition-colors",
                        player ? "cursor-pointer table-row-hover" : "",
                        isFirst && "bg-emerald-400/5"
                      )}
                    >
                      <td className="py-3 px-3 text-center">
                        <div className="flex items-center justify-center gap-0.5">
                          {isFirst
                            ? <span className="rank-gold text-sm">1</span>
                            : <span className="text-slate-500 text-sm">{idx + 1}</span>
                          }
                          <RankBadge change={scorerRankChanges[scorer.id]} />
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <span className={cn("inline-flex items-center gap-2 font-medium", isFirst ? "text-white" : "text-slate-300")}>
                          <PlayerAvatarIcon player={scorer} />
                          {scorer.name}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-slate-400 text-xs">
                        <span className="inline-flex items-center gap-1.5">
                          <TeamLogoIcon logoUrl={scorer.teamLogo} name={scorer.team} />
                          {scorer.team ?? "—"}
                        </span>
                      </td>
                      <td className="py-3 px-3 text-center">
                        <span className={cn("font-bold font-mono text-sm", isFirst ? "text-emerald-400" : "text-white")}>
                          {scorer.goals}
                        </span>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )
      )}
      {/* MVP Rankings — points list with bar scaled to the leader */}
      {view === "mvp" && (
        mvpRankings.length === 0 ? (
          <div className="px-5 py-10 text-center">
            <Crown className="w-6 h-6 text-slate-600 mx-auto mb-2" />
            <p className="text-sm text-slate-500">No match records yet</p>
          </div>
        ) : (() => {
          const topPts = Math.max(...mvpRankings.map(m => m.points), 1)
          return (
            <div>
              {mvpRankings.map((p, idx) => {
                const isFirst   = idx === 0
                const playerObj = players?.find(pl => pl.id === p.id)
                const pct       = Math.max(2, Math.round((p.points / topPts) * 100))
                return (
                  <div
                    key={p.id}
                    onClick={() => playerObj && onPlayerClick?.(playerObj)}
                    className={cn(
                      "flex items-center gap-3 px-4 py-3 border-b border-surface-border/50 transition-colors",
                      playerObj ? "cursor-pointer table-row-hover" : "",
                      isFirst && "bg-emerald-400/5"
                    )}
                  >
                    <span className="w-8 flex-shrink-0 text-center">
                      {isFirst
                        ? <Crown className="w-4 h-4 text-gold mx-auto" />
                        : <span className="text-xs text-slate-500">#{idx + 1}</span>}
                    </span>
                    <PlayerAvatarIcon player={playerObj || p} />
                    <div className="flex-1 min-w-0">
                      <p className={cn("text-sm font-semibold truncate", isFirst ? "text-white" : "text-slate-200")}>{p.name}</p>
                      <div className="mt-1.5 h-1.5 rounded-full bg-pitch-800 overflow-hidden">
                        <div
                          className={cn("h-full rounded-full", isFirst ? "bg-emerald-400" : "bg-emerald-500/70")}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                    <div className="text-right flex-shrink-0 w-16">
                      <p className={cn("text-sm font-bold font-mono", isFirst ? "text-emerald-400" : "text-white")}>{p.points}</p>
                      <p className="text-[10px] text-slate-500">{p.played} {p.played === 1 ? "match" : "matches"}</p>
                    </div>
                  </div>
                )
              })}
            </div>
          )
        })()
      )}

      {view === "teamknockout" && (
        <div className="px-5 py-4">
          <Suspense fallback={<div className="text-slate-500 text-sm py-4 text-center">Loading…</div>}>
            <TeamKnockoutDashboard />
          </Suspense>
        </div>
      )}
    </div>
  )
}