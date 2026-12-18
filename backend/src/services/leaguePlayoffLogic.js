// services/leaguePlayoffLogic.js
// Winner determination + team advancement for league_knockout format playoffs
// Top-5 Double-Chance format:
//   Qualifier 1 → winner: Grand Final (t1); loser: Challenger Final (t1)
//   Eliminator  → winner: Qualifier 2 (t2); loser: eliminated (5th)
//   Qualifier 2 → winner: Challenger Final (t2); loser: eliminated (4th)
//   Challenger Final → winner: Grand Final (t2); loser: eliminated (3rd)
//   Grand Final → Champion + BDR for all 5 finishers

import { query } from "../db/pool.js"

// Advance winner to the next playoff round.
export async function advanceLeaguePlayoffWinner(match, winnerId) {
  const loserId = winnerId === match.team1_id ? match.team2_id : match.team1_id
  const season  = match.season_number

  if (match.match_type === "qualifier1") {
    // Winner → Grand Final (team1 slot); Loser → Challenger Final (team1 slot)
    await query("UPDATE team_league_playoffs SET team1_id = $1 WHERE season_number = $2 AND match_type = 'grand_final'",      [winnerId, season])
    await query("UPDATE team_league_playoffs SET team1_id = $1 WHERE season_number = $2 AND match_type = 'challenger_final'", [loserId,  season])

  } else if (match.match_type === "eliminator") {
    // Winner → Qualifier 2 (team2 slot); Loser eliminated (5th place)
    await query("UPDATE team_league_playoffs SET team2_id = $1 WHERE season_number = $2 AND match_type = 'qualifier2'", [winnerId, season])

  } else if (match.match_type === "qualifier2") {
    // Winner → Challenger Final (team2 slot); Loser eliminated (4th place)
    await query("UPDATE team_league_playoffs SET team2_id = $1 WHERE season_number = $2 AND match_type = 'challenger_final'", [winnerId, season])

  } else if (match.match_type === "challenger_final") {
    // Winner → Grand Final (team2 slot); Loser eliminated (3rd place)
    await query("UPDATE team_league_playoffs SET team2_id = $1 WHERE season_number = $2 AND match_type = 'grand_final'", [winnerId, season])

  } else if (match.match_type === "grand_final") {
    // ── Champion decided ───────────────────────────────────────────────────
    const { reconcileTeamTrophy }   = await import("./teamTrophyAwards.js")
    const { reconcileTrophyRoster } = await import("./trophyAwards.js")
    const { claimAward, upsertBdrForSource, addLeagueBdr, addTeamChampionshipPts, awardAuctionGoldenBootBdr } = await import("./bdrAwards.js")
    const { saveActiveCelebration } = await import("./tournamentHistoryService.js")
    const { updateSeasonRecord }    = await import("./seasonRecord.js")

    // ── Team trophy + player trophies for champion ─────────────────────────
    await reconcileTeamTrophy({ tournament: "team_league", teamId: winnerId, seasonNumber: season })

    const champPlayersRes = await query("SELECT id, name FROM players WHERE team_id = $1", [winnerId])
    await reconcileTrophyRoster({
      sourceKey:    `league-knockout-final-s${season}`,
      trophyColumn: "trophy2_count",
      playerIds:    champPlayersRes.rows.map(p => p.id),
      seasonNumber: season,
    })

    const teamLogoRes = await query("SELECT name, logo_url FROM teams WHERE id = $1", [winnerId])
    const tl = teamLogoRes.rows[0]
    await saveActiveCelebration("dshann", {
      teamName: tl?.name,
      teamLogo: tl?.logo_url,
      players:  champPlayersRes.rows.map(p => p.name),
    })
    await updateSeasonRecord(season, {
      team_league_winner:  tl?.name ?? null,
      team_league_players: champPlayersRes.rows.map(p => p.name),
    })

    // ── BDR for all 5 finishers (runs once per season) ────────────────────
    if (await claimAward("league_knockout_champion_bdr", season)) {
      // Look up the other 3 finishers from their respective matches
      const cfRes  = await query("SELECT team1_id, team2_id, winner_team_id FROM team_league_playoffs WHERE season_number=$1 AND match_type='challenger_final'", [season])
      const q2Res  = await query("SELECT team1_id, team2_id, winner_team_id FROM team_league_playoffs WHERE season_number=$1 AND match_type='qualifier2'",       [season])
      const elimRes= await query("SELECT team1_id, team2_id, winner_team_id FROM team_league_playoffs WHERE season_number=$1 AND match_type='eliminator'",        [season])

      const cf   = cfRes.rows[0]
      const q2   = q2Res.rows[0]
      const elim = elimRes.rows[0]

      const thirdId  = cf   ? (cf.winner_team_id   === cf.team1_id   ? cf.team2_id   : cf.team1_id)   : null
      const fourthId = q2   ? (q2.winner_team_id   === q2.team1_id   ? q2.team2_id   : q2.team1_id)   : null
      const fifthId  = elim ? (elim.winner_team_id === elim.team1_id ? elim.team2_id : elim.team1_id) : null

      const placements = [
        // Auction Tour BDR: only Champion (50) and Runner-up (30). 3rd-5th get no BDR.
        // (pts = team championship points, unchanged)
        { teamId: winnerId, bdr: 50, pts: 12, label: "Team League Champion"  },
        { teamId: loserId,  bdr: 30, pts: 9,  label: "Team League Runner-up" },
        ...(thirdId  ? [{ teamId: thirdId,  bdr: 0, pts: 7, label: "Team League 3rd Place" }] : []),
        ...(fourthId ? [{ teamId: fourthId, bdr: 0, pts: 5, label: "Team League 4th Place" }] : []),
        ...(fifthId  ? [{ teamId: fifthId,  bdr: 0, pts: 3, label: "Team League 5th Place" }] : []),
      ]

      for (const { teamId, bdr, pts, label } of placements) {
        if (bdr > 0) {
          const players = await query("SELECT id FROM players WHERE team_id = $1", [teamId])
          for (const p of players.rows) {
            await upsertBdrForSource(p.id, bdr, `${label} S${season}`, season, `ds_league_s${season}_player_${p.id}`)
            await addLeagueBdr(p.id, bdr)
          }
        }
        await addTeamChampionshipPts(teamId, pts)
      }
    }

    // Golden Boot BDR (+15) for the league top scorer — edit-safe
    await awardAuctionGoldenBootBdr(season)
  }
}