import { Router } from "express"
import { z } from "zod"
import { query } from "../db/pool.js"
import { authenticate, adminOnly } from "../middleware/auth.js"
import { recalcMarketValue } from "../services/marketValue.js"
import { recalcForm } from "../services/form.js"

const router = Router()

// Get current season number from app_settings
async function getCurrentSeason() {
  try {
    const res = await query("SELECT value FROM app_settings WHERE key = 'current_season'")
    return parseInt(res.rows[0]?.value || "6")
  } catch { return 6 }
}


;(async () => {
  try {
    await query(`ALTER TABLE players ADD COLUMN IF NOT EXISTS removed_at TIMESTAMPTZ`)
    await query(`ALTER TABLE match_records ADD COLUMN IF NOT EXISTS team_id INT REFERENCES teams(id) ON DELETE SET NULL`)
  } catch (e) { console.error("[records] removed_at migration:", e.message) }
})()

// GET /api/records/season/:season — all records for a specific season (public)
router.get("/season/:season", async (req, res, next) => {
  try {
    const result = await query(`
      SELECT
        mr.id, mr.result,
        mr.match_type     AS "matchType",
        mr.player_score   AS "playerScore",
        mr.opponent_score AS "opponentScore",
        mr.recorded_at    AS date,
        mr.season_number  AS "seasonNumber",
        mr.is_walkover    AS "isWalkover",
        p.id   AS "playerId",   p.name AS "playerName",
        pt.name AS "playerTeam",
        opp.id AS "opponentId", opp.name AS "opponentName",
        ot.name AS "opponentTeam",
        (p.removed_at IS NOT NULL)   AS "playerRemoved",
        (opp.removed_at IS NOT NULL) AS "opponentRemoved"
      FROM match_records mr
      JOIN players p   ON mr.player_id   = p.id
      JOIN players opp ON mr.opponent_id = opp.id
      LEFT JOIN teams pt ON p.team_id   = pt.id
      LEFT JOIN teams ot ON opp.team_id = ot.id
      WHERE mr.season_number = $1
      ORDER BY mr.recorded_at DESC, mr.id DESC
    `, [req.params.season])
    res.json(result.rows)
  } catch (err) { next(err) }
})

// GET /api/records — admin only
router.get("/", authenticate, adminOnly, async (req, res, next) => {
  try {
    const result = await query(`
      SELECT
        mr.id,
        mr.result,
        mr.match_type     AS "matchType",
        mr.opponent_grade AS "opponentGrade",
        mr.player_score   AS "playerScore",
        mr.opponent_score AS "opponentScore",
        mr.recorded_at    AS date,
        p.id              AS "playerId",
        p.name            AS "playerName",
        opp.id            AS "opponentId",
        opp.name          AS "opponentName"
      FROM match_records mr
      JOIN players p   ON mr.player_id   = p.id
      JOIN players opp ON mr.opponent_id = opp.id
      ORDER BY mr.recorded_at DESC, mr.id DESC
    `)
    res.json(result.rows)
  } catch (err) { next(err) }
})

// GET /api/records/fixture/:fixtureId — team owner fetches already-logged results for a fixture
router.get("/fixture/:fixtureId", authenticate, async (req, res, next) => {
  try {
    const result = await query(`
      SELECT
        mr.id,
        mr.result,
        mr.player_score   AS "playerScore",
        mr.opponent_score AS "opponentScore",
        mr.recorded_at    AS date,
        mr.is_walkover    AS "isWalkover",
        p.id              AS "playerId",
        p.name            AS "playerName",
        p.team_id         AS "playerTeamId",
        opp.id            AS "opponentId",
        opp.name          AS "opponentName",
        opp.team_id       AS "opponentTeamId"
      FROM match_records mr
      JOIN players p   ON mr.player_id   = p.id
      JOIN players opp ON mr.opponent_id = opp.id
      WHERE mr.match_type = 'league' AND mr.fixture_id = $1
      ORDER BY mr.recorded_at DESC, mr.id DESC
    `, [req.params.fixtureId])
    res.json(result.rows)
  } catch (err) { next(err) }
})

const createSchema = z.object({
  playerId:      z.number().int().positive(),
  opponentId:    z.number().int().positive(),
  result:        z.enum(["win", "draw", "loss"]),
  matchType:     z.enum(["league", "ucl", "weekly"]).default("league"),
  playerScore:   z.number().int().min(0).optional(),
  opponentScore: z.number().int().min(0).optional(),
  date:          z.string().optional(),
  isWalkover:    z.boolean().optional().default(false),
  fixtureId:     z.number().int().positive().optional(),
})

// POST /api/records/team — team owner logs a Team League result
router.post("/team", authenticate, async (req, res, next) => {
  try {
    if (!req.user.teamId) {
      return res.status(403).json({ error: "No team associated with your account" })
    }

    const { playerId, opponentId, result, playerScore, opponentScore, fixtureId, isWalkover } = z.object({
      playerId:      z.number().int().positive(),
      opponentId:    z.number().int().positive(),
      result:        z.enum(["win", "draw", "loss"]),
      playerScore:   z.number().int().min(0).optional(),
      opponentScore: z.number().int().min(0).optional(),
      fixtureId:     z.number().int().positive(),
      isWalkover:    z.boolean().optional().default(false),
    }).parse(req.body)

    if (playerId === opponentId) {
      return res.status(400).json({ error: "Player cannot play against themselves" })
    }

    // Verify player belongs to logged-in user's team
    const playerCheck = await query("SELECT team_id FROM players WHERE id = $1", [playerId])
    if (!playerCheck.rows[0]) return res.status(404).json({ error: "Player not found" })
    if (playerCheck.rows[0].team_id !== req.user.teamId) {
      return res.status(403).json({ error: "You can only log results for your own team's players" })
    }

    // Verify fixture involves this team and is still upcoming
    const fixRes = await query("SELECT home_team_id, away_team_id, status FROM fixtures WHERE id = $1", [fixtureId])
    if (!fixRes.rows[0]) return res.status(404).json({ error: "Fixture not found" })
    const fix = fixRes.rows[0]
    if (fix.status !== "upcoming") {
      return res.status(400).json({ error: "Results can only be logged for upcoming fixtures" })
    }
    const isInvolved = fix.home_team_id === req.user.teamId || fix.away_team_id === req.user.teamId
    if (!isInvolved) {
      return res.status(403).json({ error: "Your team is not part of this fixture" })
    }

    // Verify opponent belongs to the other team in this fixture
    const oppTeamId = fix.home_team_id === req.user.teamId ? fix.away_team_id : fix.home_team_id
    const oppCheck = await query("SELECT team_id, grade FROM players WHERE id = $1", [opponentId])
    if (!oppCheck.rows[0]) return res.status(404).json({ error: "Opponent not found" })
    if (oppCheck.rows[0].team_id !== oppTeamId) {
      return res.status(403).json({ error: "Opponent must be from the opposing team in this fixture" })
    }

    const seasonNumber = await getCurrentSeason()
    const ins = await query(`
      INSERT INTO match_records
        (player_id, opponent_id, result, opponent_grade, match_type, player_score, opponent_score, recorded_at, recorded_by, season_number, fixture_id, team_id, is_walkover)
      VALUES ($1,$2,$3,$4,'league',$5,$6,$7,$8,$9,$10,$11,$12)
      RETURNING *
    `, [
      playerId, opponentId, result, oppCheck.rows[0].grade,
      playerScore ?? null, opponentScore ?? null,
      new Date().toISOString().slice(0, 10),
      req.user.id, seasonNumber, fixtureId,
      playerCheck.rows[0].team_id ?? null,
      isWalkover ?? false,
    ])

    // Live GF/GA only — score_points (league table Pts) are awarded in bulk
    // (3/1/0 per fixture) only when admin closes the fixture, not per slot.
    const pScore = playerScore ?? 0
    const oScore = opponentScore ?? 0
    await query(`UPDATE teams SET gf = gf + $1, ga = ga + $2 WHERE id = $3`,
      [pScore, oScore, playerCheck.rows[0].team_id])
    await query(`UPDATE teams SET gf = gf + $1, ga = ga + $2 WHERE id = $3`,
      [oScore, pScore, oppTeamId])

    let recalcError = null
    try {
      await recalcMarketValue(playerId)
      await recalcMarketValue(opponentId)
      await recalcForm(playerId)
      await recalcForm(opponentId)
    } catch (recalcErr) {
      // Match record + team stats already saved above — don't fail the
      // whole request over a market-value/form recalculation problem.
      console.error("Post-result recalc failed (match + team stats still saved):", recalcErr)
      recalcError = recalcErr.message
    }

    const fresh = await query(
      `SELECT id, name, grade, market_value AS "marketValue", bdr_points AS "bdrPoints", form FROM players WHERE id = $1`,
      [playerId]
    )
    res.status(201).json({ record: ins.rows[0], player: fresh.rows[0], recalcError })
  } catch (err) { next(err) }
})

// PATCH /api/records/team/:id — team owner edits a Team League result they
// logged themselves. Scoped strictly to their own team's player — a team
// can never edit a result belonging to another team's player.
router.patch("/team/:id", authenticate, async (req, res, next) => {
  try {
    if (!req.user.teamId) {
      return res.status(403).json({ error: "No team associated with your account" })
    }

    const { result, playerScore, opponentScore } = z.object({
      result:        z.enum(["win", "draw", "loss"]),
      playerScore:   z.number().int().min(0).optional(),
      opponentScore: z.number().int().min(0).optional(),
    }).parse(req.body)

    const existing = await query(`
      SELECT mr.id, mr.player_id, mr.opponent_id, mr.result, mr.player_score, mr.opponent_score,
             p.team_id AS player_team_id, opp.team_id AS opponent_team_id
      FROM match_records mr
      JOIN players p   ON mr.player_id   = p.id
      JOIN players opp ON mr.opponent_id = opp.id
      WHERE mr.id = $1 AND mr.match_type = 'league'
    `, [req.params.id])
    const record = existing.rows[0]
    if (!record) return res.status(404).json({ error: "Record not found" })
    if (record.player_team_id !== req.user.teamId) {
      return res.status(403).json({ error: "You can only edit your own team's logged results" })
    }

    // Reverse OLD GF/GA contribution only (score_points moved to close-fixture)
    const oldPScore = record.player_score ?? 0
    const oldOScore = record.opponent_score ?? 0
    await query(`UPDATE teams SET gf = gf - $1, ga = ga - $2 WHERE id = $3`,
      [oldPScore, oldOScore, record.player_team_id])
    await query(`UPDATE teams SET gf = gf - $1, ga = ga - $2 WHERE id = $3`,
      [oldOScore, oldPScore, record.opponent_team_id])

    await query(
      `UPDATE match_records SET result = $1, player_score = $2, opponent_score = $3 WHERE id = $4`,
      [result, playerScore ?? null, opponentScore ?? null, req.params.id]
    )

    // Apply NEW GF/GA contribution
    const newPScore = playerScore ?? 0
    const newOScore = opponentScore ?? 0
    await query(`UPDATE teams SET gf = gf + $1, ga = ga + $2 WHERE id = $3`,
      [newPScore, newOScore, record.player_team_id])
    await query(`UPDATE teams SET gf = gf + $1, ga = ga + $2 WHERE id = $3`,
      [newOScore, newPScore, record.opponent_team_id])

    await recalcMarketValue(record.player_id)
    await recalcMarketValue(record.opponent_id)
    await recalcForm(record.player_id)
    await recalcForm(record.opponent_id)

    res.json({ updated: true })
  } catch (err) { next(err) }
})

// DELETE /api/records/team/:id — team owner OR admin deletes a logged result
router.delete("/team/:id", authenticate, async (req, res, next) => {
  try {
    // Admins can delete any record; team owners can only delete their own team's records
    const isAdmin = req.user.role === "admin"
    if (!isAdmin && !req.user.teamId) {
      return res.status(403).json({ error: "No team associated with your account" })
    }

    const existing = await query(`
      SELECT mr.player_id, mr.opponent_id, mr.result, mr.player_score, mr.opponent_score,
             p.team_id AS player_team_id, opp.team_id AS opponent_team_id
      FROM match_records mr
      JOIN players p   ON mr.player_id   = p.id
      JOIN players opp ON mr.opponent_id = opp.id
      WHERE mr.id = $1 AND mr.match_type = 'league'
    `, [req.params.id])
    const record = existing.rows[0]
    if (!record) return res.status(404).json({ error: "Record not found" })
    if (!isAdmin && record.player_team_id !== req.user.teamId) {
      return res.status(403).json({ error: "You can only delete your own team's logged results" })
    }

    const pScore = record.player_score ?? 0
    const oScore = record.opponent_score ?? 0

    await query("DELETE FROM match_records WHERE id = $1", [req.params.id])

    // Reverse GF/GA only (score_points managed by close/reopen fixture)
    await query(`UPDATE teams SET gf = gf - $1, ga = ga - $2 WHERE id = $3`,
      [pScore, oScore, record.player_team_id])
    await query(`UPDATE teams SET gf = gf - $1, ga = ga - $2 WHERE id = $3`,
      [oScore, pScore, record.opponent_team_id])

    await recalcMarketValue(record.player_id)
    await recalcMarketValue(record.opponent_id)
    await recalcForm(record.player_id)
    await recalcForm(record.opponent_id)

    res.json({ deleted: true })
  } catch (err) { next(err) }
})

// POST /api/records — admin logs any result
router.post("/", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { playerId, opponentId, result, matchType, playerScore, opponentScore, date, isWalkover, fixtureId } =
      createSchema.parse(req.body)

    if (playerId === opponentId) {
      return res.status(400).json({ error: "Player cannot play against themselves" })
    }

    const oppRes = await query("SELECT grade FROM players WHERE id = $1", [opponentId])
    if (!oppRes.rows[0]) return res.status(404).json({ error: "Opponent not found" })
    const opponentGrade = oppRes.rows[0].grade

    // A result logged from a fixture must belong to it
    let teamId = null
    if (fixtureId) {
      const check = await query(`
        SELECT p.team_id AS "teamId",
          EXISTS (SELECT 1 FROM match_records m WHERE m.fixture_id = f.id
                  AND (m.player_id IN ($2, $3) OR m.opponent_id IN ($2, $3))) AS "alreadyLogged"
        FROM fixtures f
        JOIN players p ON p.id = $2
        JOIN players o ON o.id = $3
        WHERE f.id = $1
          AND p.team_id IN (f.home_team_id, f.away_team_id)
          AND o.team_id IN (f.home_team_id, f.away_team_id)
          AND p.team_id <> o.team_id
      `, [fixtureId, playerId, opponentId])
      if (!check.rows[0]) return res.status(400).json({ error: "These players are not from this fixture's two teams" })
      if (check.rows[0].alreadyLogged) return res.status(409).json({ error: "One of these players already has a result in this fixture" })
      teamId = check.rows[0].teamId
    }

    const seasonNumber = await getCurrentSeason()
    const ins = await query(`
      INSERT INTO match_records
        (player_id, opponent_id, result, opponent_grade, match_type, player_score, opponent_score, recorded_at, recorded_by, season_number, is_walkover, fixture_id, team_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
      RETURNING *
    `, [
      playerId, opponentId, result, opponentGrade, matchType,
      playerScore ?? null, opponentScore ?? null,
      date || new Date().toISOString().slice(0, 10),
      req.user.id, seasonNumber, isWalkover ?? false, fixtureId ?? null, teamId,
    ])

    const letter = result === "win" ? "W" : result === "draw" ? "D" : "L"
    await query(`UPDATE players SET form = (SELECT ARRAY(SELECT unnest(ARRAY[$1::char(1)] || form) LIMIT 5)) WHERE id = $2`, [letter, playerId])

    const oppLetter = result === "win" ? "L" : result === "loss" ? "W" : "D"
    await query(`UPDATE players SET form = (SELECT ARRAY(SELECT unnest(ARRAY[$1::char(1)] || form) LIMIT 5)) WHERE id = $2`, [oppLetter, opponentId])

    let recalcError = null
    try {
      await recalcMarketValue(playerId)
      await recalcMarketValue(opponentId)
    } catch (recalcErr) {
      console.error("Post-result market value recalc failed (match record still saved):", recalcErr)
      recalcError = recalcErr.message
    }

    const fresh = await query(
      `SELECT id, name, grade, market_value AS "marketValue", bdr_points AS "bdrPoints", form FROM players WHERE id = $1`,
      [playerId]
    )

    res.status(201).json({
      recalcError,
      record: { ...ins.rows[0], matchType, playerScore: playerScore ?? null, opponentScore: opponentScore ?? null },
      player: fresh.rows[0],
    })
  } catch (err) { next(err) }
})

// PATCH /api/records/:id — admin edits an existing match record
router.patch("/:id", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { result, playerScore, opponentScore } = z.object({
      result:        z.enum(["win", "draw", "loss"]),
      playerScore:   z.number().int().min(0).optional(),
      opponentScore: z.number().int().min(0).optional(),
    }).parse(req.body)

    // Fetch existing record — include old scores, result, teams, and match_type
    const existing = await query(`
      SELECT mr.player_id, mr.opponent_id, mr.result, mr.match_type::text AS match_type,
             mr.player_score, mr.opponent_score,
             p.team_id AS player_team_id, opp.team_id AS opponent_team_id
      FROM match_records mr
      JOIN players p   ON mr.player_id   = p.id
      JOIN players opp ON mr.opponent_id = opp.id
      WHERE mr.id = $1
    `, [req.params.id])
    if (!existing.rows[0]) return res.status(404).json({ error: "Record not found" })
    const record = existing.rows[0]
    const { player_id: playerId, opponent_id: opponentId } = record

    // For league matches: reverse old GF/GA, apply new GF/GA only
    // (score_points are managed by close/reopen fixture, not per record)
    if (record.match_type === "league" && record.player_team_id && record.opponent_team_id) {
      const oldPScore = record.player_score ?? 0
      const oldOScore = record.opponent_score ?? 0
      await query(`UPDATE teams SET gf = gf - $1, ga = ga - $2 WHERE id = $3`,
        [oldPScore, oldOScore, record.player_team_id])
      await query(`UPDATE teams SET gf = gf - $1, ga = ga - $2 WHERE id = $3`,
        [oldOScore, oldPScore, record.opponent_team_id])
    }

    await query(`
      UPDATE match_records
      SET result = $1, player_score = $2, opponent_score = $3
      WHERE id = $4
    `, [result, playerScore ?? null, opponentScore ?? null, req.params.id])

    if (record.match_type === "league" && record.player_team_id && record.opponent_team_id) {
      const newPScore = playerScore ?? 0
      const newOScore = opponentScore ?? 0
      await query(`UPDATE teams SET gf = gf + $1, ga = ga + $2 WHERE id = $3`,
        [newPScore, newOScore, record.player_team_id])
      await query(`UPDATE teams SET gf = gf + $1, ga = ga + $2 WHERE id = $3`,
        [newOScore, newPScore, record.opponent_team_id])
    }

    // Rebuild form and MV for both players since result may have changed
    let recalcError = null
    try {
      await recalcMarketValue(playerId)
      await recalcMarketValue(opponentId)
      await recalcForm(playerId)
      await recalcForm(opponentId)
    } catch (recalcErr) {
      console.error("Post-edit recalc failed (result edit still saved):", recalcErr)
      recalcError = recalcErr.message
    }

    const fresh = await query(
      `SELECT id, name, grade, market_value AS "marketValue", bdr_points AS "bdrPoints", form FROM players WHERE id = $1`,
      [playerId]
    )
    res.json({ updated: true, player: fresh.rows[0], recalcError })
  } catch (err) { next(err) }
})

// DELETE /api/records/:id — admin only
router.delete("/:id", authenticate, adminOnly, async (req, res, next) => {
  try {
    const mrId = req.params.id

    // This match_records row may be referenced by a UCL fixture, UCL
    // knockout match, or Weekly tournament match — Postgres blocks deleting
    // it while any of those still point to it via match_record_id. Reset
    // the referencing row back to "pending" (no score/winner) first, so the
    // delete succeeds and that fixture just goes back to awaiting a result,
    // the same state as using "Edit result" > clearing it would leave it in.
    await query(`UPDATE ucl_fixtures SET match_record_id = NULL, status = 'pending', player1_score = NULL, player2_score = NULL WHERE match_record_id = $1`, [mrId])
    await query(`UPDATE ucl_knockout_matches SET match_record_id = NULL, status = 'pending', winner_id = NULL, player1_score = NULL, player2_score = NULL WHERE match_record_id = $1`, [mrId])
    await query(`UPDATE weekly_tournament_matches SET match_record_id = NULL, status = 'pending', winner_id = NULL, player1_score = NULL, player2_score = NULL WHERE match_record_id = $1`, [mrId])
    await query(`UPDATE duo_fixtures SET set1_match_record_id = NULL WHERE set1_match_record_id = $1`, [mrId])
    await query(`UPDATE duo_fixtures SET set2_match_record_id = NULL WHERE set2_match_record_id = $1`, [mrId])
    await query(`UPDATE duo_fixtures SET decider_match_record_id = NULL WHERE decider_match_record_id = $1`, [mrId])
    await query(`UPDATE revolution_matches SET match_record_id = NULL, status = 'pending', winner_id = NULL, player1_score = NULL, player2_score = NULL WHERE match_record_id = $1`, [mrId])

    const result = await query(
      "DELETE FROM match_records WHERE id = $1 RETURNING player_id, opponent_id",
      [mrId]
    )
    if (!result.rows[0]) return res.status(404).json({ error: "Record not found" })

    await recalcMarketValue(result.rows[0].player_id)
    await recalcMarketValue(result.rows[0].opponent_id)
    await recalcForm(result.rows[0].player_id)
    await recalcForm(result.rows[0].opponent_id)

    const fresh = await query(
      `SELECT id, market_value AS "marketValue" FROM players WHERE id = $1`,
      [result.rows[0].player_id]
    )
    res.json({ deleted: true, player: fresh.rows[0] })
  } catch (err) { next(err) }
})

export default router