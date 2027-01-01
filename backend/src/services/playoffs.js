// services/playoffs.js
import { query } from "../db/pool.js"

// Generates the Top-5 Double-Chance bracket used by leaguePlayoffLogic.js:
//   Qualifier 1 (1st v 2nd), Eliminator (4th v 5th), Qualifier 2 (3rd v
//   Eliminator winner), Challenger Final and Grand Final.
// Returns true if it generated something, false if playoffs already exist for
// this season or there aren't 5 teams yet.

// Same ranking as the league table on the dashboard: completed league
// fixtures only, ordered by points, then goal difference, then goals for.
const STANDINGS_SQL = `
  WITH per_team AS (
    SELECT s.team_id, s.gf, s.ga,
      CASE WHEN s.mine > s.theirs THEN 3 WHEN s.mine = s.theirs THEN 1 ELSE 0 END AS pts
    FROM fixtures f
    CROSS JOIN LATERAL (VALUES
      (f.home_team_id, COALESCE(f.home_goals,0), COALESCE(f.away_goals,0), COALESCE(f.home_score,0), COALESCE(f.away_score,0)),
      (f.away_team_id, COALESCE(f.away_goals,0), COALESCE(f.home_goals,0), COALESCE(f.away_score,0), COALESCE(f.home_score,0))
    ) AS s(team_id, gf, ga, mine, theirs)
    WHERE f.status = 'completed' AND NOT COALESCE(f.is_knockout_leg, false)
  )
  SELECT team_id AS id FROM per_team
  GROUP BY team_id
  ORDER BY SUM(pts) DESC, SUM(gf) - SUM(ga) DESC, SUM(gf) DESC
  LIMIT 5`

export async function generatePlayoffs(season) {
  const existing = await query("SELECT id FROM team_league_playoffs WHERE season_number = $1 LIMIT 1", [season])
  if (existing.rows.length > 0) return false

  const standings = await query(STANDINGS_SQL)
  if (standings.rows.length < 5) return false

  const [first, second, third, fourth, fifth] = standings.rows.map(r => r.id)

  const rows = [
    ["qualifier1",       first,  second],
    ["eliminator",       fourth, fifth],
    ["qualifier2",       third,  null],
    ["challenger_final", null,   null],
    ["grand_final",      null,   null],
  ]
  for (const [type, team1, team2] of rows) {
    await query(
      "INSERT INTO team_league_playoffs (season_number, match_type, team1_id, team2_id) VALUES ($1,$2,$3,$4)",
      [season, type, team1, team2]
    )
  }
  return true
}