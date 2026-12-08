import { Router } from "express"
import { z } from "zod"
import { query, withTransaction } from "../db/pool.js"
import { authenticate, adminOnly } from "../middleware/auth.js"
import { recalcMarketValue } from "../services/marketValue.js"
import { recalcForm } from "../services/form.js"
import { claimAward, addBdr, addBdrWithLabel, upsertBdrForSource } from "../services/bdrAwards.js"
import { incrementHistory } from "../services/tournamentHistoryService.js"

const router = Router()

// POST /api/ucl/generate — wipe any existing UCL group stage and recreate 8 fresh
// groups with the given players. Safe to click more than once: previously this
// blindly INSERTed 8 new "Group A".."Group H" rows every call, which produced
// duplicate same-named groups (one empty, one populated) whenever it was run
// more than once — leaving stale groups/fixtures behind that looked like
// "deleted" data reappearing. Now it's a full wipe-and-recreate, like a reset.
router.post("/generate", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { playerIds } = z.object({
      playerIds: z.array(z.number().int().positive()).min(1)
    }).parse(req.body)

    const GROUP_COUNT = 8
    const GROUP_NAMES = ["Group A","Group B","Group C","Group D","Group E","Group F","Group G","Group H"]

    // Shuffle players randomly
    const shuffled = [...playerIds].sort(() => Math.random() - 0.5)

    let affectedPlayerIds = []
    let groups = []

    await withTransaction(async ({ query: q }) => {
      const existingGroups = await q("SELECT id FROM ucl_groups")
      const existingGroupIds = existingGroups.rows.map(g => g.id)

      if (existingGroupIds.length > 0) {
        // Collect players whose match value needs recalculating once their
        // UCL match records are wiped (both sides of every fixture).
        const mrRes = await q(
          "SELECT match_record_id, player1_id, player2_id FROM ucl_fixtures WHERE group_id = ANY($1::int[]) AND match_record_id IS NOT NULL",
          [existingGroupIds]
        )
        affectedPlayerIds = [...new Set(mrRes.rows.flatMap(r => [r.player1_id, r.player2_id]))]
        const mrIds = mrRes.rows.map(r => r.match_record_id)
        if (mrIds.length > 0) await q("DELETE FROM match_records WHERE id = ANY($1::int[])", [mrIds])

        await q("DELETE FROM ucl_fixtures WHERE group_id = ANY($1::int[])", [existingGroupIds])
        await q("UPDATE ucl_knockout_players SET group_id = NULL WHERE group_id = ANY($1::int[])", [existingGroupIds])
        await q("UPDATE players SET ucl_group_id = NULL WHERE ucl_group_id = ANY($1::int[])", [existingGroupIds])
        await q("DELETE FROM ucl_groups WHERE id = ANY($1::int[])", [existingGroupIds])
      }

      // Create 8 fresh groups with pending_draw status
      for (const name of GROUP_NAMES) {
        const res = await q(
          "INSERT INTO ucl_groups (name, status) VALUES ($1, 'pending_draw') RETURNING *", [name]
        )
        groups.push(res.rows[0])
      }

      // Distribute players round-robin across groups
      // This ensures extras go 1-per-group starting from Group A
      for (let i = 0; i < shuffled.length; i++) {
        const groupId = groups[i % GROUP_COUNT].id
        await q("UPDATE players SET ucl_group_id = $1 WHERE id = $2", [groupId, shuffled[i]])
      }
    })

    // Recalc market value for anyone whose old UCL match records were just wiped
    for (const pid of affectedPlayerIds) await recalcMarketValue(pid)
    for (const pid of affectedPlayerIds) await recalcForm(pid)

    res.status(201).json({ groups, distributed: shuffled.length })
  } catch (err) { next(err) }
})




// GET /api/ucl/admin-groups — all groups including pending_draw (admin only)
router.get("/admin-groups", authenticate, adminOnly, async (req, res, next) => {
  try {
    const groupsRes = await query("SELECT * FROM ucl_groups ORDER BY name ASC")
    const playersRes = await query(`
      SELECT p.id, p.name, p.ucl_group_id AS "groupId", t.name AS team, t.logo_url AS "teamLogo", p.avatar_id AS "avatarId", p.avatar_url AS "avatarUrl"
      FROM players p
      LEFT JOIN teams t ON p.team_id = t.id
      WHERE p.ucl_group_id IS NOT NULL
      ORDER BY p.name ASC
    `)
    const groups = groupsRes.rows.map(g => ({
      ...g,
      players: playersRes.rows.filter(p => p.groupId === g.id),
    }))
    res.json(groups)
  } catch (err) { next(err) }
})

// Helper: generate round-robin schedule using circle method
function generateRoundRobin(playerIds) {
  const list = [...playerIds]
  if (list.length % 2 !== 0) list.push(null) // bye for odd count
  const total = list.length
  const rounds = []
  const seen = new Set() // track pairs to prevent duplicates

  for (let r = 0; r < total - 1; r++) {
    const round = []
    for (let i = 0; i < total / 2; i++) {
      const p1 = list[i]
      const p2 = list[total - 1 - i]
      if (!p1 || !p2) continue
      // Deduplicate — key is always smaller id first
      const key = [p1, p2].sort().join("-")
      if (!seen.has(key)) {
        seen.add(key)
        round.push({ p1, p2 })
      }
    }
    if (round.length > 0) rounds.push(round)
    // Rotate: keep first fixed, rotate the rest clockwise
    list.splice(1, 0, list.pop())
  }
  return rounds
}

// POST /api/ucl/activate — mark all pending_draw groups as active and generate fixtures
router.post("/activate", authenticate, adminOnly, async (req, res, next) => {
  try {
    await query("UPDATE ucl_groups SET status = 'active' WHERE status = 'pending_draw'")

    // Generate round-robin fixtures for every active group
    const groupsRes = await query("SELECT id FROM ucl_groups WHERE status = 'active'")
    for (const group of groupsRes.rows) {
      // Skip if fixtures already exist for this group
      const existing = await query("SELECT id FROM ucl_fixtures WHERE group_id = $1 LIMIT 1", [group.id])
      if (existing.rows.length > 0) continue

      const playersRes = await query("SELECT id FROM players WHERE ucl_group_id = $1", [group.id])
      const playerIds = playersRes.rows.map(p => p.id)
      if (playerIds.length < 2) continue

      const rounds = generateRoundRobin(playerIds)
      for (let r = 0; r < rounds.length; r++) {
        for (const { p1, p2 } of rounds[r]) {
          await query(
            "INSERT INTO ucl_fixtures (group_id, round_number, player1_id, player2_id) VALUES ($1,$2,$3,$4) ON CONFLICT (group_id, round_number, player1_id, player2_id) DO NOTHING",
            [group.id, r + 1, p1, p2]
          )
        }
      }
    }
    res.json({ activated: true })
  } catch (err) { next(err) }
})

// GET /api/ucl/fixtures — all fixtures with player and group info (admin)
// GET /api/ucl/fixtures/public/:groupId — read-only fixture results for one group
router.get("/fixtures/public/:groupId", async (req, res, next) => {
  try {
    const result = await query(`
      SELECT
        f.id, f.round_number AS "roundNumber",
        f.player1_score AS "player1Score", f.player2_score AS "player2Score",
        f.status, f.is_walkover AS "isWalkover",
        p1.id AS "player1Id", p1.name AS "player1Name",
        p2.id AS "player2Id", p2.name AS "player2Name"
      FROM ucl_fixtures f
      LEFT JOIN players p1 ON f.player1_id = p1.id
      LEFT JOIN players p2 ON f.player2_id = p2.id
      WHERE f.group_id = $1
      ORDER BY f.round_number ASC
    `, [req.params.groupId])
    res.json(result.rows)
  } catch (err) { next(err) }
})

router.get("/fixtures", authenticate, adminOnly, async (req, res, next) => {
  try {
    const result = await query(`
      SELECT
        f.id, f.group_id AS "groupId", f.round_number AS "roundNumber",
        f.player1_score AS "player1Score", f.player2_score AS "player2Score",
        f.status, f.match_record_id AS "matchRecordId",
        f.is_walkover AS "isWalkover",
        g.name AS "groupName",
        p1.id AS "player1Id", p1.name AS "player1Name",
        p2.id AS "player2Id", p2.name AS "player2Name"
      FROM ucl_fixtures f
      JOIN ucl_groups g ON f.group_id = g.id
      LEFT JOIN players p1 ON f.player1_id = p1.id
      LEFT JOIN players p2 ON f.player2_id = p2.id
      ORDER BY f.round_number ASC, g.name ASC
    `)
    res.json(result.rows)
  } catch (err) { next(err) }
})

// PATCH /api/ucl/fixtures/:id — save or update result
router.patch("/fixtures/:id", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { player1Score, player2Score, isWalkover } = z.object({
      player1Score: z.number().int().min(0),
      player2Score: z.number().int().min(0),
      isWalkover:   z.boolean().optional().default(false),
    }).parse(req.body)

    const fixRes = await query(`
      SELECT f.*
      FROM ucl_fixtures f
      WHERE f.id = $1
    `, [req.params.id])
    const fix = fixRes.rows[0]
    if (!fix) return res.status(404).json({ error: "Fixture not found" })

    const result = player1Score > player2Score ? "win"
                 : player2Score > player1Score ? "loss" : "draw"

    const oldMatchRecordId = fix.match_record_id

    const seasonRes = await query("SELECT value FROM app_settings WHERE key = 'current_season'")
    const season = parseInt(seasonRes.rows[0]?.value || "6")
    const oppGradeRes = await query("SELECT grade FROM players WHERE id = $1", [fix.player2_id])
    const oppGrade = oppGradeRes.rows[0]?.grade || "C"

    const mrRes = await query(`
      INSERT INTO match_records
        (player_id, opponent_id, result, opponent_grade, match_type, player_score, opponent_score, recorded_at, season_number, is_walkover)
      VALUES ($1,$2,$3,$4,'ucl',$5,$6,NOW(),$7,$8)
      RETURNING id
    `, [fix.player1_id, fix.player2_id, result, oppGrade, player1Score, player2Score, season, isWalkover])

    await query(`
      UPDATE ucl_fixtures
      SET player1_score=$1, player2_score=$2, status='completed', match_record_id=$3, is_walkover=$4
      WHERE id=$5
    `, [player1Score, player2Score, mrRes.rows[0].id, isWalkover, req.params.id])

    // Now safe to delete the old match record, if this was an edit
    if (oldMatchRecordId) {
      await query("DELETE FROM match_records WHERE id = $1", [oldMatchRecordId])
    }

    // Recalc market value for both players — the DB trigger alone only
    // handles the player_id side and skips the BDR swing (see marketValue.js).
    await recalcMarketValue(fix.player1_id)
    await recalcMarketValue(fix.player2_id)
    await recalcForm(fix.player1_id)
    await recalcForm(fix.player2_id)

    // Check if this specific group is now fully complete (every fixture
    // in it played), and if so, award the group's 1st place player once.
    const remainingRes = await query(
      "SELECT COUNT(*) FROM ucl_fixtures WHERE group_id = $1 AND status != 'completed'",
      [fix.group_id]
    )
    if (parseInt(remainingRes.rows[0].count) === 0) {
      if (await claimAward("ucl_group", fix.group_id)) {
        const seasonRes2 = await query("SELECT value FROM app_settings WHERE key = 'current_season'")
        const currentSeason = parseInt(seasonRes2.rows[0]?.value || "1")

        const standingsRes = await query(`
          SELECT
            p.id,
            SUM(CASE WHEN (mr.player_id=p.id AND mr.result='win') OR (mr.opponent_id=p.id AND mr.result='loss') THEN 1 ELSE 0 END) AS won,
            SUM(CASE WHEN mr.result='draw' THEN 1 ELSE 0 END) AS drawn,
            SUM(CASE WHEN p.id=mr.player_id THEN COALESCE(mr.player_score,0) ELSE COALESCE(mr.opponent_score,0) END) AS gf,
            SUM(CASE WHEN p.id=mr.player_id THEN COALESCE(mr.opponent_score,0) ELSE COALESCE(mr.player_score,0) END) AS ga
          FROM players p
          LEFT JOIN match_records mr ON (mr.player_id=p.id OR mr.opponent_id=p.id)
            AND mr.match_type='ucl'
            AND mr.season_number = $2
          WHERE p.ucl_group_id = $1
          GROUP BY p.id
        `, [fix.group_id, currentSeason])

        const ranked = standingsRes.rows
          .map(r => ({
            id: r.id,
            points: parseInt(r.won) * 3 + parseInt(r.drawn),
            gd: parseInt(r.gf) - parseInt(r.ga),
            gf: parseInt(r.gf),
          }))
          .sort((a, b) => b.points - a.points || b.gd - a.gd || b.gf - a.gf)

        if (ranked[0]) await upsertBdrForSource(ranked[0].id, 2, `UCL S${season}`, season, `ucl_s${season}_player_${ranked[0].id}`)
      }
    }

    res.json({ updated: true })
  } catch (err) { next(err) }
})

// DELETE /api/ucl/fixtures/:id/result — clear a fixture result
router.delete("/fixtures/:id/result", authenticate, adminOnly, async (req, res, next) => {
  try {
    const fix = await query("SELECT match_record_id, player1_id, player2_id FROM ucl_fixtures WHERE id = $1", [req.params.id])
    if (fix.rows[0]?.match_record_id) {
      await query("DELETE FROM match_records WHERE id = $1", [fix.rows[0].match_record_id])
    }
    await query("UPDATE ucl_fixtures SET player1_score=NULL, player2_score=NULL, status='pending', match_record_id=NULL WHERE id=$1", [req.params.id])
    if (fix.rows[0]) {
      await recalcMarketValue(fix.rows[0].player1_id)
      await recalcMarketValue(fix.rows[0].player2_id)
      await recalcForm(fix.rows[0].player1_id)
      await recalcForm(fix.rows[0].player2_id)
    }
    res.json({ cleared: true })
  } catch (err) { next(err) }
})

// POST /api/ucl/groups/:id/regenerate-fixtures — regenerate fixtures for one group
router.post("/groups/:id/regenerate-fixtures", authenticate, adminOnly, async (req, res, next) => {
  try {
    const groupId = parseInt(req.params.id)

    // Delete existing fixtures and their match records
    const oldFixRes = await query("SELECT match_record_id, player1_id, player2_id FROM ucl_fixtures WHERE group_id=$1 AND match_record_id IS NOT NULL", [groupId])
    const mrIds = oldFixRes.rows.map(r => r.match_record_id)
    if (mrIds.length > 0) await query("DELETE FROM match_records WHERE id = ANY($1::int[])", [mrIds])
    await query("DELETE FROM ucl_fixtures WHERE group_id=$1", [groupId])

    // Recalc market value for every player whose match record was just removed
    const affectedIds = [...new Set(oldFixRes.rows.flatMap(r => [r.player1_id, r.player2_id]))]
    for (const pid of affectedIds) await recalcMarketValue(pid)
    for (const pid of affectedIds) await recalcForm(pid)

    // Regenerate with current players
    const playersRes = await query("SELECT id FROM players WHERE ucl_group_id = $1", [groupId])
    const playerIds = playersRes.rows.map(p => p.id)
    if (playerIds.length < 2) return res.json({ generated: 0 })

    const rounds = generateRoundRobin(playerIds)
    let count = 0
    for (let r = 0; r < rounds.length; r++) {
      for (const { p1, p2 } of rounds[r]) {
        await query(
          "INSERT INTO ucl_fixtures (group_id, round_number, player1_id, player2_id) VALUES ($1,$2,$3,$4) ON CONFLICT (group_id, round_number, player1_id, player2_id) DO NOTHING",
          [groupId, r + 1, p1, p2]
        )
        count++
      }
    }
    res.json({ generated: count })
  } catch (err) { next(err) }
})

// POST /api/ucl/groups/:id/reset-fixtures — delete fixtures + match records for a group
router.post("/groups/:id/reset-fixtures", authenticate, adminOnly, async (req, res, next) => {
  try {
    const mrRes = await query("SELECT match_record_id, player1_id, player2_id FROM ucl_fixtures WHERE group_id=$1 AND match_record_id IS NOT NULL", [req.params.id])
    const mrIds = mrRes.rows.map(r => r.match_record_id)
    if (mrIds.length > 0) {
      await query(`DELETE FROM match_records WHERE id = ANY($1::int[])`, [mrIds])
    }
    await query("DELETE FROM ucl_fixtures WHERE group_id=$1", [req.params.id])

    const affectedIds = [...new Set(mrRes.rows.flatMap(r => [r.player1_id, r.player2_id]))]
    for (const pid of affectedIds) await recalcMarketValue(pid)
    for (const pid of affectedIds) await recalcForm(pid)

    res.json({ reset: true })
  } catch (err) { next(err) }
})

// GET /api/ucl/groups
router.get("/groups", async (req, res, next) => {
  try {
    const groupsRes = await query("SELECT * FROM ucl_groups WHERE status = 'active' ORDER BY name ASC")
    const playersRes = await query(`
      SELECT p.id, p.name, p.ucl_group_id AS "groupId", t.name AS team, t.logo_url AS "teamLogo", p.avatar_id AS "avatarId", p.avatar_url AS "avatarUrl"
      FROM players p
      LEFT JOIN teams t ON p.team_id = t.id
      WHERE p.ucl_group_id IS NOT NULL
      ORDER BY p.name ASC
    `)
    const groups = groupsRes.rows.map(g => ({
      ...g,
      players: playersRes.rows.filter(p => p.groupId === g.id),
    }))
    res.json(groups)
  } catch (err) { next(err) }
})

// GET /api/ucl/unassigned — players not yet in any UCL group (admin)
router.get("/unassigned", authenticate, adminOnly, async (req, res, next) => {
  try {
    const result = await query(`
      SELECT p.id, p.name, t.name AS team, t.logo_url AS "teamLogo", p.avatar_id AS "avatarId", p.avatar_url AS "avatarUrl"
      FROM players p
      LEFT JOIN teams t ON p.team_id = t.id
      WHERE p.ucl_group_id IS NULL
      ORDER BY p.name ASC
    `)
    res.json(result.rows)
  } catch (err) { next(err) }
})

// POST /api/ucl/groups — create a new group
router.post("/groups", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { name } = z.object({ name: z.string().min(1) }).parse(req.body)
    const existing = await query("SELECT id FROM ucl_groups WHERE name = $1", [name])
    if (existing.rows[0]) return res.status(400).json({ error: `A group named "${name}" already exists` })
    const result = await query(
      "INSERT INTO ucl_groups (name, status) VALUES ($1, 'active') RETURNING *", [name]
    )
    res.status(201).json(result.rows[0])
  } catch (err) { next(err) }
})

// PATCH /api/ucl/groups/:id — rename group
router.patch("/groups/:id", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { name } = z.object({ name: z.string().min(1) }).parse(req.body)
    const existing = await query("SELECT id FROM ucl_groups WHERE name = $1 AND id != $2", [name, req.params.id])
    if (existing.rows[0]) return res.status(400).json({ error: `A group named "${name}" already exists` })
    const result = await query(
      "UPDATE ucl_groups SET name = $1 WHERE id = $2 RETURNING *", [name, req.params.id]
    )
    if (!result.rows[0]) return res.status(404).json({ error: "Group not found" })
    res.json(result.rows[0])
  } catch (err) { next(err) }
})

// DELETE /api/ucl/groups/:id — delete group, fixtures, and unassign players
router.delete("/groups/:id", authenticate, adminOnly, async (req, res, next) => {
  try {
    const id = req.params.id

    // Delete match records for fixtures in this group
    const mrRes = await query(
      "SELECT match_record_id, player1_id, player2_id FROM ucl_fixtures WHERE group_id=$1 AND match_record_id IS NOT NULL", [id]
    )
    const mrIds = mrRes.rows.map(r => r.match_record_id)
    if (mrIds.length > 0) await query("DELETE FROM match_records WHERE id = ANY($1::int[])", [mrIds])

    // Delete fixtures for this group
    await query("DELETE FROM ucl_fixtures WHERE group_id=$1", [id])

    // Null out any knockout player references to this group
    await query("UPDATE ucl_knockout_players SET group_id = NULL WHERE group_id = $1", [id])

    // Unassign players from this group
    await query("UPDATE players SET ucl_group_id = NULL WHERE ucl_group_id = $1", [id])

    // Delete the group
    await query("DELETE FROM ucl_groups WHERE id = $1", [id])

    // Recalc market value for every player whose match record was just removed
    const affectedIds = [...new Set(mrRes.rows.flatMap(r => [r.player1_id, r.player2_id]))]
    for (const pid of affectedIds) await recalcMarketValue(pid)
    for (const pid of affectedIds) await recalcForm(pid)

    res.json({ deleted: true })
  } catch (err) { next(err) }
})

// POST /api/ucl/groups/:id/players — assign a player to this group
router.post("/groups/:id/players", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { playerId } = z.object({ playerId: z.number().int().positive() }).parse(req.body)
    const result = await query(
      "UPDATE players SET ucl_group_id = $1 WHERE id = $2 RETURNING id, name, ucl_group_id AS \"groupId\"",
      [req.params.id, playerId]
    )
    if (!result.rows[0]) return res.status(404).json({ error: "Player not found" })
    res.json(result.rows[0])
  } catch (err) { next(err) }
})

// POST /api/ucl/players/:playerId/replace
// Replaces a player in their UCL group with a new player.
// Updates all fixtures in the group to use the new player.
// Existing completed match records are kept as-is (historical results stay).
router.post("/players/:playerId/replace", authenticate, adminOnly, async (req, res, next) => {
  try {
    const playerId      = parseInt(req.params.playerId)
    const { replacementId } = req.body
    if (!replacementId) return res.status(400).json({ error: "replacementId is required" })

    // Get old player's current group
    const playerRes = await query("SELECT ucl_group_id FROM players WHERE id = $1", [playerId])
    const groupId   = playerRes.rows[0]?.ucl_group_id
    if (!groupId) return res.status(400).json({ error: "Player is not in any UCL group" })

    // Verify replacement is not already in a group
    const replRes = await query("SELECT ucl_group_id, name FROM players WHERE id = $1", [replacementId])
    if (!replRes.rows[0]) return res.status(404).json({ error: "Replacement player not found" })
    if (replRes.rows[0].ucl_group_id) return res.status(400).json({ error: `${replRes.rows[0].name} is already in a UCL group` })

    // Swap player references in all fixtures of this group
    await query(
      "UPDATE ucl_fixtures SET player1_id = $1 WHERE group_id = $2 AND player1_id = $3",
      [replacementId, groupId, playerId]
    )
    await query(
      "UPDATE ucl_fixtures SET player2_id = $1 WHERE group_id = $2 AND player2_id = $3",
      [replacementId, groupId, playerId]
    )

    // Move group assignment — replacement joins, old player leaves
    await query("UPDATE players SET ucl_group_id = $1 WHERE id = $2", [groupId, replacementId])
    await query("UPDATE players SET ucl_group_id = NULL WHERE id = $1", [playerId])

    res.json({ replaced: true, groupId, replacementId })
  } catch (err) { next(err) }
})
// Also cleans up any fixtures (and their match records) this player already
// had within that group — otherwise their old fixtures kept showing up in
// UCL Results with their name, even though the group correctly showed them
// as no longer a member.
router.delete("/players/:playerId/group", authenticate, adminOnly, async (req, res, next) => {
  try {
    const playerId = parseInt(req.params.playerId)
    const playerRes = await query("SELECT ucl_group_id FROM players WHERE id = $1", [playerId])
    const groupId = playerRes.rows[0]?.ucl_group_id

    let affectedOpponentIds = []

    if (groupId) {
      const fixRes = await query(
        `SELECT id, match_record_id, player1_id, player2_id FROM ucl_fixtures
         WHERE group_id = $1 AND (player1_id = $2 OR player2_id = $2)`,
        [groupId, playerId]
      )

      const mrIds = fixRes.rows.map(f => f.match_record_id).filter(Boolean)
      if (mrIds.length > 0) await query("DELETE FROM match_records WHERE id = ANY($1::int[])", [mrIds])

      affectedOpponentIds = fixRes.rows.map(f => f.player1_id === playerId ? f.player2_id : f.player1_id)

      const fixIds = fixRes.rows.map(f => f.id)
      if (fixIds.length > 0) await query("DELETE FROM ucl_fixtures WHERE id = ANY($1::int[])", [fixIds])
    }

    await query("UPDATE players SET ucl_group_id = NULL WHERE id = $1", [playerId])

    // Recalc market value for the removed player and anyone they had a
    // (now-deleted) fixture against.
    await recalcMarketValue(playerId)
    for (const oppId of affectedOpponentIds) await recalcMarketValue(oppId)
    await recalcForm(playerId)
    for (const oppId of affectedOpponentIds) await recalcForm(oppId)

    res.json({ removed: true })
  } catch (err) { next(err) }
})

// GET /api/ucl/standings — computed group-stage standings (public)
router.get("/standings", async (req, res, next) => {
  try {
    const groupsRes = await query("SELECT * FROM ucl_groups WHERE status = 'active' ORDER BY name ASC")

    const statsRes = await query(`
      SELECT
        p.id, p.name, p.ucl_group_id AS "groupId", t.name AS team, t.logo_url AS "teamLogo",
        p.avatar_id AS "avatarId", p.avatar_url AS "avatarUrl",
        COUNT(mr.id) AS played,
        SUM(CASE
          WHEN (mr.player_id = p.id AND mr.result = 'win') OR (mr.opponent_id = p.id AND mr.result = 'loss') THEN 1 ELSE 0
        END) AS won,
        SUM(CASE WHEN mr.result = 'draw' THEN 1 ELSE 0 END) AS drawn,
        SUM(CASE
          WHEN (mr.player_id = p.id AND mr.result = 'loss') OR (mr.opponent_id = p.id AND mr.result = 'win') THEN 1 ELSE 0
        END) AS lost,
        SUM(CASE WHEN mr.player_id = p.id THEN COALESCE(mr.player_score,0) ELSE COALESCE(mr.opponent_score,0) END) AS gf,
        SUM(CASE WHEN mr.player_id = p.id THEN COALESCE(mr.opponent_score,0) ELSE COALESCE(mr.player_score,0) END) AS ga
      FROM players p
      LEFT JOIN teams t ON p.team_id = t.id
      LEFT JOIN match_records mr
        ON (mr.player_id = p.id OR mr.opponent_id = p.id)
        AND mr.match_type = 'ucl'
        -- Only count matches that belong to the current active UCL fixtures
        -- This prevents old UCL seasons' matches from appearing in the new group stage
        AND EXISTS (
          SELECT 1 FROM ucl_fixtures uf
          JOIN ucl_groups ug ON uf.group_id = ug.id
          WHERE uf.match_record_id = mr.id
          AND ug.status = 'active'
        )
        AND NOT EXISTS (SELECT 1 FROM ucl_knockout_matches km WHERE km.match_record_id = mr.id)
      WHERE p.ucl_group_id IS NOT NULL
      GROUP BY p.id, p.name, p.ucl_group_id, t.name, t.logo_url, p.avatar_id, p.avatar_url
    `)

    const groups = groupsRes.rows.map(g => {
      const players = statsRes.rows
        .filter(p => p.groupId === g.id)
        .map(p => {
          const won = parseInt(p.won) || 0
          const drawn = parseInt(p.drawn) || 0
          const lost = parseInt(p.lost) || 0
          const gf = parseInt(p.gf) || 0
          const ga = parseInt(p.ga) || 0
          return {
            id: p.id, name: p.name, team: p.team, teamLogo: p.teamLogo,
            avatarId: p.avatarId, avatarUrl: p.avatarUrl,
            played: parseInt(p.played) || 0,
            won, drawn, lost, gf, ga,
            gd: gf - ga,
            points: won * 3 + drawn,
          }
        })
        .sort((a, b) => b.points - a.points || b.gd - a.gd || b.gf - a.gf)

      return { id: g.id, name: g.name, players }
    })

    res.json(groups)
  } catch (err) { next(err) }
})

// GET /api/ucl/top-scorers — top 10 players by goals in UCL group stage (public)
router.get("/top-scorers", async (req, res, next) => {
  try {
    const seasonRes = await query("SELECT value FROM app_settings WHERE key = 'current_season'")
    const season = parseInt(seasonRes.rows[0]?.value || "6")
    const result = await query(`
      SELECT
        p.id,
        p.name,
        t.name AS team,
        t.logo_url AS "teamLogo",
        p.avatar_id AS "avatarId",
        p.avatar_url AS "avatarUrl",
        g.name AS "groupName",
        COALESCE(SUM(
          CASE
            WHEN mr.player_id   = p.id THEN COALESCE(mr.player_score, 0)
            WHEN mr.opponent_id = p.id THEN COALESCE(mr.opponent_score, 0)
            ELSE 0
          END
        ), 0) AS goals,
        COALESCE(SUM(
          CASE
            WHEN mr.player_id   = p.id THEN COALESCE(mr.opponent_score, 0)
            WHEN mr.opponent_id = p.id THEN COALESCE(mr.player_score, 0)
            ELSE 0
          END
        ), 0) AS conceded
      FROM players p
      LEFT JOIN match_records mr
        ON (mr.player_id = p.id OR mr.opponent_id = p.id)
        AND mr.match_type = 'ucl'
        AND mr.season_number = $1
      LEFT JOIN teams t      ON p.team_id      = t.id
      LEFT JOIN ucl_groups g ON p.ucl_group_id = g.id
      WHERE p.ucl_group_id IS NOT NULL AND g.status = 'active'
      GROUP BY p.id, p.name, t.name, t.logo_url, p.avatar_id, p.avatar_url, g.name
      ORDER BY goals DESC, conceded ASC, p.name ASC
      LIMIT 10
    `, [season])
    res.json(result.rows)
  } catch (err) { next(err) }
})

// POST /api/ucl/finalize-groups — admin triggers after UCL group stage ends.
// Computes each player's final position within their group and stores in
// player_tournament_history. Safe to run multiple times (uses upsert logic
// via count incrementing, so only call ONCE per group stage season).
router.post("/finalize-groups", authenticate, adminOnly, async (req, res, next) => {
  try {
    // Get all active UCL groups and their players with standings
    const groupsRes  = await query("SELECT * FROM ucl_groups WHERE status = 'active' ORDER BY name ASC")
    const statsRes   = await query(`
      SELECT
        p.id, p.ucl_group_id AS "groupId",
        SUM(CASE
          WHEN (mr.player_id = p.id AND mr.result = 'win') OR (mr.opponent_id = p.id AND mr.result = 'loss') THEN 3
          WHEN mr.result = 'draw' THEN 1 ELSE 0
        END) AS pts,
        SUM(CASE WHEN mr.player_id = p.id THEN COALESCE(mr.player_score,0) ELSE COALESCE(mr.opponent_score,0) END)
        - SUM(CASE WHEN mr.player_id = p.id THEN COALESCE(mr.opponent_score,0) ELSE COALESCE(mr.player_score,0) END) AS gd,
        SUM(CASE WHEN mr.player_id = p.id THEN COALESCE(mr.player_score,0) ELSE COALESCE(mr.opponent_score,0) END) AS gf
      FROM players p
      LEFT JOIN match_records mr
        ON (mr.player_id = p.id OR mr.opponent_id = p.id) AND mr.match_type = 'ucl'
        AND EXISTS (
          SELECT 1 FROM ucl_fixtures uf JOIN ucl_groups ug ON uf.group_id = ug.id
          WHERE uf.match_record_id = mr.id AND ug.status = 'active'
        )
        AND NOT EXISTS (SELECT 1 FROM ucl_knockout_matches km WHERE km.match_record_id = mr.id)
      WHERE p.ucl_group_id IS NOT NULL
      GROUP BY p.id, p.ucl_group_id
    `)

    let recorded = 0
    for (const group of groupsRes.rows) {
      const players = statsRes.rows
        .filter(p => p.groupId === group.id)
        .sort((a, b) => (b.pts - a.pts) || (b.gd - a.gd) || (b.gf - a.gf))

      for (let i = 0; i < players.length; i++) {
        const position = i + 1
        await incrementHistory(players[i].id, "ucl", "group", String(position)).catch(() => {})
        recorded++
      }
    }

    res.json({ success: true, recorded, groups: groupsRes.rows.length })
  } catch (err) { next(err) }
})

export default router