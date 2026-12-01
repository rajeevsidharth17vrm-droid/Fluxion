import { Router } from "express"
import { z } from "zod"
import { query, withTransaction } from "../db/pool.js"
import { authenticate, adminOnly } from "../middleware/auth.js"
import { recalcMarketValue } from "../services/marketValue.js"
import { recalcForm } from "../services/form.js"
import { addBdr, addBdrWithLabel, upsertBdrForSource } from "../services/bdrAwards.js"
import { reconcileTrophyRoster, awardOrReassignTrophy } from "../services/trophyAwards.js"
import { updateSeasonRecord } from "../services/seasonRecord.js"
import { incrementHistory, saveActiveCelebration } from "../services/tournamentHistoryService.js"

const router = Router()

// ── Inline column migration ───────────────────────────────────────────────────
;(async () => {
  try {
    // ── Core duo tables (safe to run on every startup) ─────────────────────
    await query(`
      CREATE TABLE IF NOT EXISTS duo_pairs (
        id              SERIAL PRIMARY KEY,
        season_number   INT NOT NULL,
        set1_player_id  INT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        set2_player_id  INT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        duo_name        TEXT NOT NULL,
        logo_url        TEXT,
        created_at      TIMESTAMPTZ DEFAULT NOW()
      )
    `)
    await query(`
      CREATE TABLE IF NOT EXISTS duo_groups (
        id            SERIAL PRIMARY KEY,
        season_number INT NOT NULL,
        name          TEXT NOT NULL,
        status        TEXT NOT NULL DEFAULT 'active',
        created_at    TIMESTAMPTZ DEFAULT NOW()
      )
    `)
    await query(`
      CREATE TABLE IF NOT EXISTS duo_group_members (
        id           SERIAL PRIMARY KEY,
        group_id     INT NOT NULL REFERENCES duo_groups(id) ON DELETE CASCADE,
        duo_pair_id  INT NOT NULL REFERENCES duo_pairs(id) ON DELETE CASCADE,
        played INT DEFAULT 0, won INT DEFAULT 0, drawn INT DEFAULT 0,
        lost INT DEFAULT 0, gf INT DEFAULT 0, ga INT DEFAULT 0, points INT DEFAULT 0
      )
    `)
    await query(`
      CREATE TABLE IF NOT EXISTS duo_fixtures (
        id                    SERIAL PRIMARY KEY,
        group_id              INT REFERENCES duo_groups(id) ON DELETE CASCADE,
        home_pair_id          INT NOT NULL REFERENCES duo_pairs(id) ON DELETE CASCADE,
        away_pair_id          INT NOT NULL REFERENCES duo_pairs(id) ON DELETE CASCADE,
        round_number          INT,
        match_number          INT,
        knockout_round        TEXT,
        status                TEXT NOT NULL DEFAULT 'pending',
        set1_home_score       INT,
        set1_away_score       INT,
        set2_home_score       INT,
        set2_away_score       INT,
        set1_match_record_id  INT REFERENCES match_records(id) ON DELETE SET NULL,
        set2_match_record_id  INT REFERENCES match_records(id) ON DELETE SET NULL,
        winner_pair_id        INT REFERENCES duo_pairs(id) ON DELETE SET NULL,
        created_at            TIMESTAMPTZ DEFAULT NOW()
      )
    `)
    // duo_selections: admin-chosen Set 1 / Set 2 players per season
    await query(`
      CREATE TABLE IF NOT EXISTS duo_selections (
        id            SERIAL PRIMARY KEY,
        season_number INT NOT NULL,
        set_number    INT NOT NULL CHECK (set_number IN (1,2)),
        player_id     INT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        UNIQUE(season_number, player_id)
      )
    `)
    // Add logo_url to duo_pairs if it doesn't exist yet
    await query(`ALTER TABLE duo_pairs ADD COLUMN IF NOT EXISTS logo_url TEXT`)
    // Ensure all extended trophy columns exist (trophy8/9 may not be in base migrate.js)
    await query(`ALTER TABLE players ADD COLUMN IF NOT EXISTS trophy8_count  INT DEFAULT 0`)
    await query(`ALTER TABLE players ADD COLUMN IF NOT EXISTS trophy9_count  INT DEFAULT 0`)
    await query(`ALTER TABLE players ADD COLUMN IF NOT EXISTS trophy10_count INT DEFAULT 0`)
    await query(`ALTER TABLE players ADD COLUMN IF NOT EXISTS trophy11_count INT DEFAULT 0`)
    await query(`ALTER TABLE players ADD COLUMN IF NOT EXISTS trophy12_count INT DEFAULT 0`)
    await query(`ALTER TABLE players ADD COLUMN IF NOT EXISTS trophy13_count INT DEFAULT 0`)
    await query(`DROP VIEW IF EXISTS players_full`)
    await query(`
      CREATE VIEW players_full AS
      SELECT
        p.id, p.name, p.alias, p.grade,
        p.auction_price AS "auctionPrice",
        p.market_value  AS "marketValue",
        p.bdr_points    AS "bdrPoints",
        p.form,
        p.trophy1_count  AS "trophy1Count",
        p.trophy2_count  AS "trophy2Count",
        p.trophy3_count  AS "trophy3Count",
        p.trophy4_count  AS "trophy4Count",
        p.trophy5_count  AS "trophy5Count",
        p.trophy6_count  AS "trophy6Count",
        p.trophy7_count  AS "trophy7Count",
        p.trophy8_count  AS "trophy8Count",
        p.trophy9_count  AS "trophy9Count",
        p.trophy10_count AS "trophy10Count",
        p.trophy11_count AS "trophy11Count",
        p.trophy12_count AS "trophy12Count",
        p.trophy13_count AS "trophy13Count",
        p.is_captain     AS "isCaptain",
        p.grade_floor    AS "gradeFloor",
        p.grade_ceiling  AS "gradeCeiling",
        t.name           AS team,
        t.id             AS "teamId",
        t.logo_url       AS "teamLogo",
        p.avatar_id      AS "avatarId",
        p.avatar_url     AS "avatarUrl",
        p.avatar_bg_url  AS "avatarBgUrl",
        p.image_url      AS "imageUrl"
      FROM players p
      LEFT JOIN teams t ON p.team_id = t.id
    `)
  } catch (e) { console.error("[duo] players_full view migration:", e.message) }
  // Player setup columns for group stage (which player plays Set 1 vs Set 2)
  try {
    await query(`ALTER TABLE duo_fixtures ADD COLUMN IF NOT EXISTS set1_home_player_id INT REFERENCES players(id)`)
    await query(`ALTER TABLE duo_fixtures ADD COLUMN IF NOT EXISTS set1_away_player_id INT REFERENCES players(id)`)
  } catch (e) { console.error('[duo] player setup migration:', e.message) }
  // Trio support: team_type and substitute player
  try {
    await query(`ALTER TABLE duo_pairs ADD COLUMN IF NOT EXISTS team_type TEXT DEFAULT 'duo'`)
    await query(`ALTER TABLE duo_pairs ADD COLUMN IF NOT EXISTS player3_id INT REFERENCES players(id)`)
  } catch (e) { console.error('[duo] trio migration:', e.message) }
  // Decider match columns for 1-1 knockout ties
  try {
    await query(`ALTER TABLE duo_fixtures ADD COLUMN IF NOT EXISTS decider_home_player_id INT REFERENCES players(id)`)
    await query(`ALTER TABLE duo_fixtures ADD COLUMN IF NOT EXISTS decider_away_player_id INT REFERENCES players(id)`)
    await query(`ALTER TABLE duo_fixtures ADD COLUMN IF NOT EXISTS decider_home_score INT`)
    await query(`ALTER TABLE duo_fixtures ADD COLUMN IF NOT EXISTS decider_away_score INT`)
    await query(`ALTER TABLE duo_fixtures ADD COLUMN IF NOT EXISTS decider_match_record_id INT REFERENCES match_records(id)`)
  } catch (e) { console.error('[duo] decider migration:', e.message) }
  // New single-step knockout decider table
  try {
    await query(`
      CREATE TABLE IF NOT EXISTS duo_knockout_deciders (
        id              SERIAL PRIMARY KEY,
        fixture_id      INT NOT NULL UNIQUE REFERENCES duo_fixtures(id) ON DELETE CASCADE,
        home_player_id  INT NOT NULL REFERENCES players(id),
        away_player_id  INT NOT NULL REFERENCES players(id),
        home_score      INT NOT NULL,
        away_score      INT NOT NULL,
        match_record_id INT REFERENCES match_records(id) ON DELETE SET NULL,
        created_at      TIMESTAMPTZ DEFAULT NOW()
      )
    `)
  } catch (e) { console.error('[duo] duo_knockout_deciders migration:', e.message) }
})()

const GROUP_NAMES  = ["Group A","Group B","Group C","Group D","Group E","Group F","Group G","Group H"]

// ── Helpers ───────────────────────────────────────────────────────────────────

// ── claimAward — idempotent BDR guard (uses app_settings as a flag store) ─────
async function claimAward(type, fixtureId) {
  const key = `duo_award_${type}_${fixtureId}`
  try {
    const r = await query(
      "INSERT INTO app_settings (key, value) VALUES ($1,'claimed') ON CONFLICT (key) DO NOTHING",
      [key]
    )
    return r.rowCount > 0  // true = first time, award it; false = already awarded
  } catch { return true }  // if something goes wrong, allow the award
}

function shuffle(arr) {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

// Generate double round-robin fixtures (home & away legs) using circle method.
// With n teams: (n-1) first-leg rounds + (n-1) return-leg rounds = 2*(n-1) rounds total.
// E.g. 4 teams → 6 rounds; 3 teams → 6 rounds (padded to 4).
function roundRobinFixtures(pairIds) {
  const n = pairIds.length
  if (n < 2) return []

  // Pad to even number with a "bye" (null)
  const teams = n % 2 === 0 ? [...pairIds] : [...pairIds, null]
  const legsRounds = teams.length - 1   // rounds per leg
  const half       = teams.length / 2
  const firstLeg   = []

  for (let round = 0; round < legsRounds; round++) {
    for (let i = 0; i < half; i++) {
      const home = teams[i]
      const away = teams[teams.length - 1 - i]
      if (home !== null && away !== null) {
        firstLeg.push({ home, away, roundNumber: round + 1 })
      }
    }
    // Rotate all except first element (circle method)
    const last = teams.pop()
    teams.splice(1, 0, last)
  }

  // Return legs: swap home/away, offset round numbers by legsRounds
  const returnLeg = firstLeg.map(f => ({
    home: f.away,
    away: f.home,
    roundNumber: f.roundNumber + legsRounds,
  }))

  return [...firstLeg, ...returnLeg]
}

// ── GET /api/duo/current — public: current season data ────────────────────────
router.get("/current", async (req, res, next) => {
  try {
    const { season } = req.query

    // Get latest season if not specified
    let seasonNum = season
    if (!seasonNum) {
      try {
        const r = await query("SELECT MAX(season_number) AS s FROM duo_groups")
        seasonNum = r.rows[0]?.s
      } catch { return res.json(null) }
    }
    if (!seasonNum) return res.json(null)

    // Groups + standings
    let groups
    try {
      groups = await query(`
        SELECT g.id, g.name, g.status,
          dgm.duo_pair_id AS "duoPairId",
          dp.duo_name AS "duoName",
          dp.logo_url AS "logoUrl",
          p1.name AS "set1Name", p1.id AS "set1Id", p1.grade::text AS "set1Grade",
          p2.name AS "set2Name", p2.id AS "set2Id", p2.grade::text AS "set2Grade",
          dgm.played, dgm.won, dgm.drawn, dgm.lost,
          dgm.gf, dgm.ga, dgm.gf - dgm.ga AS gd, dgm.points
        FROM duo_groups g
        JOIN duo_group_members dgm ON dgm.group_id = g.id
        JOIN duo_pairs dp ON dp.id = dgm.duo_pair_id
        JOIN players p1 ON p1.id = dp.set1_player_id
        JOIN players p2 ON p2.id = dp.set2_player_id
        WHERE g.season_number = $1
        ORDER BY g.name ASC, dgm.points DESC, (dgm.gf - dgm.ga) DESC, dgm.gf DESC
      `, [seasonNum])
    } catch (e) {
      console.error('[duo] groups query failed:', e.message)
      return res.json(null)
    }

    // Fixtures
    const fixtures = await query(`
      SELECT
        df.*,
        dp1.duo_name AS "homeDuoName", dp2.duo_name AS "awayDuoName",
        p1s1.id AS "homeSet1Id", p1s1.name AS "homeSet1Name",
        p1s1.avatar_id AS "homeSet1AvatarId", p1s1.avatar_url AS "homeSet1AvatarUrl", p1s1.avatar_bg_url AS "homeSet1AvatarBg",
        p1s2.id AS "homeSet2Id", p1s2.name AS "homeSet2Name",
        p1s2.avatar_id AS "homeSet2AvatarId", p1s2.avatar_url AS "homeSet2AvatarUrl", p1s2.avatar_bg_url AS "homeSet2AvatarBg",
        p2s1.id AS "awaySet1Id", p2s1.name AS "awaySet1Name",
        p2s1.avatar_id AS "awaySet1AvatarId", p2s1.avatar_url AS "awaySet1AvatarUrl", p2s1.avatar_bg_url AS "awaySet1AvatarBg",
        p2s2.id AS "awaySet2Id", p2s2.name AS "awaySet2Name",
        p2s2.avatar_id AS "awaySet2AvatarId", p2s2.avatar_url AS "awaySet2AvatarUrl", p2s2.avatar_bg_url AS "awaySet2AvatarBg",
        g.name AS "groupName",
        -- player-setup fields (group stage)
        df.set1_home_player_id, df.set1_away_player_id,
        psh.name AS "set1HomePlayerName", psa.name AS "set1AwayPlayerName",
        ps2h.name AS "set2HomePlayerName", ps2a.name AS "set2AwayPlayerName",
        -- knockout decider fields
        dkd.id AS "koDeciderId",
        dkd.home_score AS "koDeciderHomeScore",
        dkd.away_score AS "koDeciderAwayScore",
        dkdhp.name AS "koDeciderHomePlayerName",
        dkdap.name AS "koDeciderAwayPlayerName"
      FROM duo_fixtures df
      JOIN duo_pairs dp1 ON dp1.id = df.home_pair_id
      JOIN duo_pairs dp2 ON dp2.id = df.away_pair_id
      JOIN players p1s1 ON p1s1.id = dp1.set1_player_id
      JOIN players p1s2 ON p1s2.id = dp1.set2_player_id
      JOIN players p2s1 ON p2s1.id = dp2.set1_player_id
      JOIN players p2s2 ON p2s2.id = dp2.set2_player_id
      LEFT JOIN duo_groups g ON g.id = df.group_id
      -- player-setup joins (group stage)
      LEFT JOIN players psh  ON psh.id  = df.set1_home_player_id
      LEFT JOIN players psa  ON psa.id  = df.set1_away_player_id
      LEFT JOIN players ps2h ON ps2h.id = (
        SELECT CASE WHEN dp1.set1_player_id = df.set1_home_player_id THEN dp1.set2_player_id
                    ELSE dp1.set1_player_id END
        FROM duo_pairs dp1 WHERE dp1.id = df.home_pair_id
      )
      LEFT JOIN players ps2a ON ps2a.id = (
        SELECT CASE WHEN dp2.set1_player_id = df.set1_away_player_id THEN dp2.set2_player_id
                    ELSE dp2.set1_player_id END
        FROM duo_pairs dp2 WHERE dp2.id = df.away_pair_id
      )
      -- knockout decider joins
      LEFT JOIN duo_knockout_deciders dkd  ON dkd.fixture_id = df.id
      LEFT JOIN players dkdhp ON dkdhp.id = dkd.home_player_id
      LEFT JOIN players dkdap ON dkdap.id = dkd.away_player_id
      WHERE (g.season_number = $1 OR df.knockout_round IS NOT NULL AND EXISTS (
        SELECT 1 FROM duo_pairs dp3 WHERE dp3.id = df.home_pair_id AND dp3.season_number = $1
      ))
      ORDER BY df.knockout_round NULLS FIRST, df.match_number ASC, df.id ASC
    `, [seasonNum])

    // Top scorers (Golden Boot)
    const topScorers = await query(`
      SELECT
        p.id, p.name, p.grade,
        p.avatar_id  AS "avatarId",
        p.avatar_url AS "avatarUrl",
        COALESCE(SUM(
          CASE WHEN mr.player_id   = p.id THEN COALESCE(mr.player_score, 0)
               WHEN mr.opponent_id = p.id THEN COALESCE(mr.opponent_score, 0)
               ELSE 0 END
        ), 0)::int AS goals
      FROM players p
      JOIN match_records mr ON (mr.player_id = p.id OR mr.opponent_id = p.id)
      WHERE mr.match_type = 'duo'
        AND mr.season_number = $1
      GROUP BY p.id, p.name, p.grade, p.avatar_id, p.avatar_url
      ORDER BY goals DESC, p.name ASC
      LIMIT 10
    `, [seasonNum]).catch(() => ({ rows: [] }))

    // Find champion pair from completed final
    const finalFixture = fixtures.rows.find(f => f.knockout_round === 'final' && f.status === 'completed' && f.winner_pair_id)
    let champion = null
    if (finalFixture) {
      const isHomeWinner = finalFixture.winner_pair_id === finalFixture.home_pair_id
      champion = {
        set1Name:       isHomeWinner ? finalFixture.homeSet1Name : finalFixture.awaySet1Name,
        set2Name:       isHomeWinner ? finalFixture.homeSet2Name : finalFixture.awaySet2Name,
        set1Id:         isHomeWinner ? finalFixture.homeSet1Id   : finalFixture.awaySet1Id,
        set2Id:         isHomeWinner ? finalFixture.homeSet2Id   : finalFixture.awaySet2Id,
        set1AvatarId:   isHomeWinner ? finalFixture.homeSet1AvatarId  : finalFixture.awaySet1AvatarId,
        set1AvatarUrl:  isHomeWinner ? finalFixture.homeSet1AvatarUrl : finalFixture.awaySet1AvatarUrl,
        set1AvatarBg:   isHomeWinner ? finalFixture.homeSet1AvatarBg  : finalFixture.awaySet1AvatarBg,
        set2AvatarId:   isHomeWinner ? finalFixture.homeSet2AvatarId  : finalFixture.awaySet2AvatarId,
        set2AvatarUrl:  isHomeWinner ? finalFixture.homeSet2AvatarUrl : finalFixture.awaySet2AvatarUrl,
        set2AvatarBg:   isHomeWinner ? finalFixture.homeSet2AvatarBg  : finalFixture.awaySet2AvatarBg,
        duoName:        isHomeWinner ? finalFixture.homeDuoName        : finalFixture.awayDuoName,
      }
    }

    // Draw status
    const statusRes = await query(
      "SELECT value FROM app_settings WHERE key = $1",
      [`duo_draw_status_${seasonNum}`]
    ).catch(() => ({ rows: [] }))
    const drawStatus = statusRes.rows[0]?.value || "pending"

    // Hide groups/fixtures until revealed
    if (drawStatus !== "revealed") {
      return res.json({
        seasonNumber: seasonNum,
        drawStatus,
        groups: [],
        fixtures: [],
        topScorers: [],
        champion: null,
      })
    }

    res.json({
      seasonNumber: seasonNum,
      drawStatus,
      groups: groups.rows,
      fixtures: fixtures.rows,
      topScorers: topScorers.rows,
      champion,
    })
  } catch (err) { next(err) }
})

// ── POST /api/duo/generate — admin: assign manually-created pairs to groups ───
router.post("/generate", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { seasonNumber } = z.object({ seasonNumber: z.number().int().positive() }).parse(req.body)

    // Load existing manually-created pairs for this season
    const pairsRes = await query(
      `SELECT dp.id, dp.duo_name,
              p1.id AS set1_id, p1.name AS set1_name,
              p2.id AS set2_id, p2.name AS set2_name
       FROM duo_pairs dp
       JOIN players p1 ON p1.id = dp.set1_player_id
       JOIN players p2 ON p2.id = dp.set2_player_id
       WHERE dp.season_number = $1
       ORDER BY dp.id ASC`,
      [seasonNumber]
    )
    const pairs = pairsRes.rows
    if (pairs.length < 24) {
      return res.status(400).json({ error: `Need at least 24 duo pairs to run the draw (minimum 3 per group across 8 groups). Currently have ${pairs.length}.` })
    }

    await withTransaction(async ({ query: q }) => {
      // Wipe existing groups / fixtures for re-draw (keeps the pairs)
      const existingGroups = await q("SELECT id FROM duo_groups WHERE season_number = $1", [seasonNumber])
      const gIds = existingGroups.rows.map(r => r.id)
      if (gIds.length > 0) {
        await q("DELETE FROM duo_fixtures WHERE group_id = ANY($1::int[])", [gIds])
        await q("DELETE FROM duo_group_members WHERE group_id = ANY($1::int[])", [gIds])
        await q("DELETE FROM duo_groups WHERE id = ANY($1::int[])", [gIds])
      }

      // Always 8 groups, minimum 3 teams each (requires >= 24 pairs)
      const shuffledPairs  = shuffle(pairs)
      const groupCount     = 8
      const usedGroupNames = GROUP_NAMES.slice(0, groupCount)

      const groups = []
      for (const name of usedGroupNames) {
        const gr = await q(
          "INSERT INTO duo_groups (season_number, name, status) VALUES ($1,$2,'active') RETURNING id",
          [seasonNumber, name]
        )
        groups.push({ id: gr.rows[0].id, name, pairIds: [] })
      }

      // Round-robin assignment
      shuffledPairs.forEach((pair, idx) => {
        groups[idx % groupCount].pairIds.push(pair.id)
      })

      // Insert members + fixtures for each group
      for (const group of groups) {
        for (const pairId of group.pairIds) {
          await q(
            "INSERT INTO duo_group_members (group_id, duo_pair_id) VALUES ($1,$2)",
            [group.id, pairId]
          )
        }
        const fixtures = roundRobinFixtures(group.pairIds)
        for (const fix of fixtures) {
          await q(
            "INSERT INTO duo_fixtures (group_id, home_pair_id, away_pair_id, round_number, status) VALUES ($1,$2,$3,$4,'pending')",
            [group.id, fix.home, fix.away, fix.roundNumber]
          )
        }
      }

      // Mark draw as done (hidden from public until revealed)
      await q(`
        INSERT INTO app_settings (key, value) VALUES ($1, 'drawn')
        ON CONFLICT (key) DO UPDATE SET value = 'drawn'
      `, [`duo_draw_status_${seasonNumber}`])
    })

    res.json({ success: true, message: `${pairs.length} pairs drawn into groups for Season ${seasonNumber}` })
  } catch (err) { next(err) }
})

// ── POST /api/duo/fixtures/:id/score — admin: enter scores ───────────────────
router.post("/fixtures/:id/score", authenticate, adminOnly, async (req, res, next) => {
  try {
    // Accept both knockout (homeScore/awayScore) and group-stage (4 set scores) payloads
    const rawBody = z.object({
      homeScore:     z.number().int().min(0).optional(),
      awayScore:     z.number().int().min(0).optional(),
      set1HomeScore: z.number().int().min(0).optional(),
      set1AwayScore: z.number().int().min(0).optional(),
      set2HomeScore: z.number().int().min(0).optional(),
      set2AwayScore: z.number().int().min(0).optional(),
    }).parse(req.body)

    const fixRes = await query("SELECT * FROM duo_fixtures WHERE id = $1", [req.params.id])
    const fix = fixRes.rows[0]
    if (!fix) return res.status(404).json({ error: "Fixture not found" })

    // ── KNOCKOUT: two randomly-assigned matches (Set 1 + Set 2), same logic as group stage ──
    // Set 1: randomly assigned player from each pair (stored at fixture creation)
    // Set 2: the other player from each pair (also stored at fixture creation)
    // If one team wins both → winner; if 1-1 → needs_decider (admin picks decider players)
    if (fix.knockout_round) {
      const { set1HomeScore, set1AwayScore, set2HomeScore, set2AwayScore } = z.object({
        set1HomeScore: z.number().int().min(0),
        set1AwayScore: z.number().int().min(0),
        set2HomeScore: z.number().int().min(0),
        set2AwayScore: z.number().int().min(0),
      }).parse(rawBody)

      const homeSets = (set1HomeScore > set1AwayScore ? 1 : 0) + (set2HomeScore > set2AwayScore ? 1 : 0)
      const awaySets = (set1AwayScore > set1HomeScore ? 1 : 0) + (set2AwayScore > set2HomeScore ? 1 : 0)

      let winnerPairId = null
      let needsDecider = false
      if (homeSets > awaySets)      winnerPairId = fix.home_pair_id
      else if (awaySets > homeSets) winnerPairId = fix.away_pair_id
      else                          needsDecider = true  // 1-1 → admin picks decider

      await withTransaction(async ({ query: q }) => {
        const homePair = (await q("SELECT * FROM duo_pairs WHERE id = $1", [fix.home_pair_id])).rows[0]
        const awayPair = (await q("SELECT * FROM duo_pairs WHERE id = $1", [fix.away_pair_id])).rows[0]

        // Use randomly-assigned players stored at fixture creation
        const set1HomePlayerId = fix.set1_home_player_id || homePair.set1_player_id
        const set1AwayPlayerId = fix.set1_away_player_id || awayPair.set1_player_id
        const set2HomePlayerId = fix.set2_home_player_id ||
          (set1HomePlayerId === homePair.set1_player_id ? homePair.set2_player_id : homePair.set1_player_id)
        const set2AwayPlayerId = fix.set2_away_player_id ||
          (set1AwayPlayerId === awayPair.set1_player_id ? awayPair.set2_player_id : awayPair.set1_player_id)

        const allPlayerIds = [set1HomePlayerId, set1AwayPlayerId, set2HomePlayerId, set2AwayPlayerId].filter(Boolean)
        const gradesRes = await q("SELECT id, grade FROM players WHERE id = ANY($1::int[])", [allPlayerIds])
        const gradeMap = Object.fromEntries(gradesRes.rows.map(p => [p.id, p.grade]))

        // Set 1 match record
        if (fix.set1_match_record_id) await q("DELETE FROM match_records WHERE id = $1", [fix.set1_match_record_id])
        const result1 = set1HomeScore > set1AwayScore ? "win" : set1HomeScore < set1AwayScore ? "loss" : "draw"
        const s1r = await q(`
          INSERT INTO match_records (player_id, opponent_id, result, player_score, opponent_score, match_type, season_number, opponent_grade)
          VALUES ($1,$2,$3,$4,$5,'duo',$6,$7) RETURNING id`,
          [set1HomePlayerId, set1AwayPlayerId, result1, set1HomeScore, set1AwayScore,
           homePair.season_number, gradeMap[set1AwayPlayerId] || "C"]
        )

        // Set 2 match record
        if (fix.set2_match_record_id) await q("DELETE FROM match_records WHERE id = $1", [fix.set2_match_record_id])
        const result2 = set2HomeScore > set2AwayScore ? "win" : set2HomeScore < set2AwayScore ? "loss" : "draw"
        const s2r = await q(`
          INSERT INTO match_records (player_id, opponent_id, result, player_score, opponent_score, match_type, season_number, opponent_grade)
          VALUES ($1,$2,$3,$4,$5,'duo',$6,$7) RETURNING id`,
          [set2HomePlayerId, set2AwayPlayerId, result2, set2HomeScore, set2AwayScore,
           homePair.season_number, gradeMap[set2AwayPlayerId] || "C"]
        )

        await q(`
          UPDATE duo_fixtures SET
            set1_home_score = $1, set1_away_score = $2,
            set2_home_score = $3, set2_away_score = $4,
            set1_match_record_id = $5, set2_match_record_id = $6,
            winner_pair_id = $7, status = $8
          WHERE id = $9`,
          [set1HomeScore, set1AwayScore, set2HomeScore, set2AwayScore,
           s1r.rows[0].id, s2r.rows[0].id,
           winnerPairId,
           needsDecider ? 'needs_decider' : 'completed',
           fix.id]
        )

        // Recalc MV + form for all four assigned players
        for (const pid of [set1HomePlayerId, set1AwayPlayerId, set2HomePlayerId, set2AwayPlayerId].filter(Boolean)) {
          await recalcMarketValue(pid)
          await recalcForm(pid)
        }

        // ── Bracket auto-advance (same logic as knockout-decider endpoint) ───
        if (winnerPairId && fix.knockout_round !== "final") {
          const NEXT_ROUND = { r16: "qf", qf: "sf", sf: "final" }
          const nextRound  = NEXT_ROUND[fix.knockout_round]
          if (nextRound) {
            const col         = fix.match_number % 2 !== 0 ? "home_pair_id" : "away_pair_id"
            const targetMatch = Math.ceil(fix.match_number / 2)
            await q(`
              UPDATE duo_fixtures SET ${col} = $1
              WHERE knockout_round = $2 AND match_number = $3
              AND (
                home_pair_id IN (SELECT id FROM duo_pairs WHERE season_number = $4)
                OR away_pair_id IN (SELECT id FROM duo_pairs WHERE season_number = $4)
                OR (home_pair_id IS NULL AND away_pair_id IS NULL)
              )`,
              [winnerPairId, nextRound, targetMatch, homePair.season_number]
            )
          }
        }

        if (winnerPairId) {
          // ── Tournament history ─────────────────────────────────────────────
          try {
            const loserKoPairId = winnerPairId === fix.home_pair_id ? fix.away_pair_id : fix.home_pair_id
            const loserKoPair   = await q("SELECT set1_player_id, set2_player_id FROM duo_pairs WHERE id = $1", [loserKoPairId])
            const lp = loserKoPair.rows[0]
            if (lp) {
              for (const pid of [lp.set1_player_id, lp.set2_player_id].filter(Boolean)) {
                await incrementHistory(pid, "duo", "knockout", fix.knockout_round).catch(() => {})
              }
            }
            if (fix.knockout_round === "final") {
              const winnerKoPair = await q("SELECT set1_player_id, set2_player_id FROM duo_pairs WHERE id = $1", [winnerPairId])
              const wp = winnerKoPair.rows[0]
              if (wp) {
                for (const pid of [wp.set1_player_id, wp.set2_player_id].filter(Boolean)) {
                  await incrementHistory(pid, "duo", "knockout", "winner").catch(() => {})
                }
                const p1 = (await q(`SELECT name, avatar_url AS "avatarUrl" FROM players WHERE id=$1`, [wp.set1_player_id])).rows[0]
                const p2 = (await q(`SELECT name, avatar_url AS "avatarUrl" FROM players WHERE id=$1`, [wp.set2_player_id])).rows[0]
                await saveActiveCelebration("duo", {
                  p1Name: p1?.name, p1Avatar: p1?.avatarUrl,
                  p2Name: p2?.name, p2Avatar: p2?.avatarUrl,
                })
              }
            }
          } catch (e) { console.error("[duo] ko history:", e.message) }

          // ── BDR awards ────────────────────────────────────────────────────
          const loserPairId = winnerPairId === fix.home_pair_id ? fix.away_pair_id : fix.home_pair_id
          const loserPair   = winnerPairId === fix.home_pair_id ? awayPair : homePair
          const winnerPair  = winnerPairId === fix.home_pair_id ? homePair : awayPair

          // Tour BDR: Winner=30, Runner-up=20, 3rd(SF loser)=10, QF loser=0 (same for Duo & Trio)
          const LOSER_BDR  = { qf: 0, sf: 10, final: 20 }
          const WINNER_BDR = { final: 30 }
          const loserBdr   = LOSER_BDR[fix.knockout_round]
          const winnerBdr  = WINNER_BDR[fix.knockout_round]
          const loserSn1      = loserPair.season_number
          const loserTag1     = loserPair.team_type === "trio" ? "Trio" : "Duo"
          const loserLabel1   = loserSn1 ? `S${loserSn1} ${loserTag1}` : loserTag1

          if (loserBdr && await claimAward(`duo_${fix.knockout_round}_loser`, fix.id)) {
            // Include sub (player3_id) for trio teams
            const loserPids1 = [loserPair.set1_player_id, loserPair.set2_player_id, loserPair.player3_id].filter(Boolean)
            for (const pid of loserPids1) {
              await upsertBdrForSource(pid, loserBdr, loserLabel1, loserSn1, `duo_s${loserSn1}_player_${pid}`)
            }
          }
          if (winnerBdr && await claimAward(`duo_${fix.knockout_round}_winner`, fix.id)) {
            const winnerSn1    = winnerPair.season_number
            const winnerTag1   = winnerPair.team_type === "trio" ? "Trio" : "Duo"
            const winnerLabel1 = winnerSn1 ? `S${winnerSn1} ${winnerTag1}` : winnerTag1
            // Include sub (player3_id) for trio teams
            const winnerPids1 = [winnerPair.set1_player_id, winnerPair.set2_player_id, winnerPair.player3_id].filter(Boolean)
            for (const pid of winnerPids1) {
              await upsertBdrForSource(pid, winnerBdr, winnerLabel1, winnerSn1, `duo_s${winnerSn1}_player_${pid}`)
            }
          }

          // ── Final extras ──────────────────────────────────────────────────
          if (fix.knockout_round === "final") {
            const seasonNum = homePair.season_number
            await reconcileTrophyRoster({
              sourceKey:    `duo_champion_s${seasonNum}`,
              trophyColumn: "trophy10_count",
              playerIds:    [winnerPair.set1_player_id, winnerPair.set2_player_id].filter(Boolean),
              seasonNumber: seasonNum,
            })
            const duoWinnerNamesRes = await query(
              "SELECT name FROM players WHERE id = ANY($1::int[])",
              [[winnerPair.set1_player_id, winnerPair.set2_player_id].filter(Boolean)]
            )
            const duoWinnerLabel = duoWinnerNamesRes.rows.map(r => r.name).join(" & ")
            await updateSeasonRecord(seasonNum, { duo_winner: duoWinnerLabel })
            await query(`
              INSERT INTO app_settings (key, value) VALUES ($1, $2)
              ON CONFLICT (key) DO UPDATE SET value = $2
            `, [`duo_champion_completed_at_${seasonNum}`, new Date().toISOString()])

            const gbRes = await q(`
              SELECT mr.player_id, SUM(mr.player_score) AS goals
              FROM match_records mr
              WHERE mr.match_type = 'duo' AND mr.season_number = $1
              GROUP BY mr.player_id ORDER BY goals DESC LIMIT 1
            `, [seasonNum])
            const topScorer = gbRes.rows[0]
            if (topScorer?.goals > 0) {
              // Trio Tour Golden Boot = 15 BDR; Duo Tour = 10 BDR
          const isTrio  = winnerPair.team_type === "trio"
          const gbBdr   = isTrio ? 15 : 10
          const gbLabel = `S${seasonNum} ${isTrio ? "Trio" : "Duo"} Golden Boot`
          await upsertBdrForSource(topScorer.player_id, gbBdr, gbLabel, seasonNum, `duo_golden_boot_s${seasonNum}_player_${topScorer.player_id}`)
              await awardOrReassignTrophy({
                sourceKey:    `duo_golden_boot_s${seasonNum}`,
                trophyColumn: "trophy11_count",
                playerId:     topScorer.player_id,
                seasonNumber: seasonNum,
              })
            }
          }
        }
      })

      return res.json({ success: true })
    }

    // ── GROUP STAGE: two-set format ──────────────────────────────────────────
    const { set1HomeScore, set1AwayScore, set2HomeScore, set2AwayScore } = z.object({
      set1HomeScore: z.number().int().min(0),
      set1AwayScore: z.number().int().min(0),
      set2HomeScore: z.number().int().min(0),
      set2AwayScore: z.number().int().min(0),
    }).parse(rawBody)

    const homeAgg = set1HomeScore + set2HomeScore
    const awayAgg = set1AwayScore + set2AwayScore

    const homeSets = (set1HomeScore > set1AwayScore ? 1 : 0) + (set2HomeScore > set2AwayScore ? 1 : 0)
    const awaySets = (set1AwayScore > set1HomeScore ? 1 : 0) + (set2AwayScore > set2HomeScore ? 1 : 0)

    let groupWinnerPairId = null
    if (homeSets > awaySets)      groupWinnerPairId = fix.home_pair_id
    else if (awaySets > homeSets) groupWinnerPairId = fix.away_pair_id

    await withTransaction(async ({ query: q }) => {
      const homePair = (await q("SELECT * FROM duo_pairs WHERE id = $1", [fix.home_pair_id])).rows[0]
      const awayPair = (await q("SELECT * FROM duo_pairs WHERE id = $1", [fix.away_pair_id])).rows[0]

      const allPlayerIds = [
        homePair.set1_player_id, homePair.set2_player_id,
        awayPair.set1_player_id, awayPair.set2_player_id
      ].filter(Boolean)
      const gradesRes = await q(
        "SELECT id, grade FROM players WHERE id = ANY($1::int[])",
        [allPlayerIds]
      )
      const gradeMap = Object.fromEntries(gradesRes.rows.map(p => [p.id, p.grade]))

      const set1HomePlayerId = fix.set1_home_player_id || homePair.set1_player_id
      const set1AwayPlayerId = fix.set1_away_player_id || awayPair.set1_player_id
      const set2HomePlayerId = (set1HomePlayerId === homePair.set1_player_id)
        ? homePair.set2_player_id : homePair.set1_player_id
      const set2AwayPlayerId = (set1AwayPlayerId === awayPair.set1_player_id)
        ? awayPair.set2_player_id : awayPair.set1_player_id

      let set1RecordId = fix.set1_match_record_id
      if (set1RecordId) await q("DELETE FROM match_records WHERE id = $1", [set1RecordId])
      const result1 = set1HomeScore > set1AwayScore ? "win" : set1HomeScore < set1AwayScore ? "loss" : "draw"
      const s1r = await q(`
        INSERT INTO match_records (player_id, opponent_id, result, player_score, opponent_score, match_type, season_number, opponent_grade)
        VALUES ($1,$2,$3,$4,$5,'duo',$6,$7) RETURNING id`,
        [set1HomePlayerId, set1AwayPlayerId, result1, set1HomeScore, set1AwayScore,
         homePair.season_number, gradeMap[set1AwayPlayerId] || "C"]
      )
      set1RecordId = s1r.rows[0].id

      let set2RecordId = fix.set2_match_record_id
      if (set2RecordId) await q("DELETE FROM match_records WHERE id = $1", [set2RecordId])
      const result2 = set2HomeScore > set2AwayScore ? "win" : set2HomeScore < set2AwayScore ? "loss" : "draw"
      const s2r = await q(`
        INSERT INTO match_records (player_id, opponent_id, result, player_score, opponent_score, match_type, season_number, opponent_grade)
        VALUES ($1,$2,$3,$4,$5,'duo',$6,$7) RETURNING id`,
        [set2HomePlayerId, set2AwayPlayerId, result2, set2HomeScore, set2AwayScore,
         homePair.season_number, gradeMap[set2AwayPlayerId] || "C"]
      )
      set2RecordId = s2r.rows[0].id

      await q(`
        UPDATE duo_fixtures SET
          set1_home_score = $1, set1_away_score = $2,
          set2_home_score = $3, set2_away_score = $4,
          set1_match_record_id = $5, set2_match_record_id = $6,
          winner_pair_id = $7, status = 'completed'
        WHERE id = $8`,
        [set1HomeScore, set1AwayScore, set2HomeScore, set2AwayScore,
         set1RecordId, set2RecordId, groupWinnerPairId, fix.id]
      )

      // Update group standings
      if (fix.group_id) {
        const homeResult = homeSets > awaySets ? "win" : homeSets < awaySets ? "loss" : "draw"
        const awayResult = homeResult === "win" ? "loss" : homeResult === "loss" ? "win" : "draw"

        if (fix.status === 'completed' || fix.status === 'needs_decider') {
          const oldHomeSets = ((fix.set1_home_score > fix.set1_away_score ? 1 : 0) +
                               (fix.set2_home_score > fix.set2_away_score ? 1 : 0))
          const oldAwaySets = ((fix.set1_away_score > fix.set1_home_score ? 1 : 0) +
                               (fix.set2_away_score > fix.set2_home_score ? 1 : 0))
          const oldHomeAgg  = (fix.set1_home_score || 0) + (fix.set2_home_score || 0)
          const oldAwayAgg  = (fix.set1_away_score || 0) + (fix.set2_away_score || 0)
          const oldHomeResult = oldHomeSets > oldAwaySets ? "win" : oldHomeSets < oldAwaySets ? "loss" : "draw"
          const oldAwayResult = oldHomeResult === "win" ? "loss" : oldHomeResult === "loss" ? "win" : "draw"

          const reverseStandings = async (pairId, result, gf, ga) => {
            await q(`
              UPDATE duo_group_members SET
                played = GREATEST(played - 1, 0),
                won    = GREATEST(won    - $2::int, 0),
                drawn  = GREATEST(drawn  - $3::int, 0),
                lost   = GREATEST(lost   - $4::int, 0),
                gf     = GREATEST(gf     - $5, 0),
                ga     = GREATEST(ga     - $6, 0),
                points = GREATEST(points - $7, 0)
              WHERE group_id = $8 AND duo_pair_id = $1`,
              [pairId,
               result === "win"  ? 1 : 0,
               result === "draw" ? 1 : 0,
               result === "loss" ? 1 : 0,
               gf, ga,
               result === "win" ? 3 : result === "draw" ? 1 : 0,
               fix.group_id]
            )
          }
          await reverseStandings(fix.home_pair_id, oldHomeResult, oldHomeAgg, oldAwayAgg)
          await reverseStandings(fix.away_pair_id, oldAwayResult, oldAwayAgg, oldHomeAgg)
        }

        const updateStandings = async (pairId, result, gf, ga) => {
          await q(`
            UPDATE duo_group_members SET
              played = played + 1,
              won    = won   + $2::int,
              drawn  = drawn + $3::int,
              lost   = lost  + $4::int,
              gf = gf + $5, ga = ga + $6,
              points = points + $7
            WHERE group_id = $8 AND duo_pair_id = $1`,
            [pairId,
             result === "win"  ? 1 : 0,
             result === "draw" ? 1 : 0,
             result === "loss" ? 1 : 0,
             gf, ga,
             result === "win" ? 3 : result === "draw" ? 1 : 0,
             fix.group_id]
          )
        }
        await updateStandings(fix.home_pair_id, homeResult, homeAgg, awayAgg)
        await updateStandings(fix.away_pair_id, awayResult, awayAgg, homeAgg)
      }

      const playerIds = [homePair.set1_player_id, homePair.set2_player_id, awayPair.set1_player_id, awayPair.set2_player_id]
      for (const pid of playerIds) {
        await recalcMarketValue(pid)
        await recalcForm(pid)
      }
    })

    res.json({ success: true })
  } catch (err) { next(err) }
})

// ── POST /api/duo/knockout/generate — admin: advance qualifiers to knockout ───
// Accepts optional selectedPairIds for manual qualification; falls back to
// auto top-2 from each group when not provided.
router.post("/knockout/generate", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { seasonNumber, selectedPairIds } = z.object({
      seasonNumber:    z.number().int().positive(),
      selectedPairIds: z.array(z.number().int().positive()).optional(),
    }).parse(req.body)

    // Full standings (always fetched — needed for group history recording)
    const standings = await query(`
      SELECT
        dgm.duo_pair_id AS "duoPairId", dgm.points, dgm.gf - dgm.ga AS gd, dgm.gf,
        g.id AS "groupId", g.name AS "groupName",
        RANK() OVER (PARTITION BY dgm.group_id ORDER BY dgm.points DESC, dgm.gf - dgm.ga DESC, dgm.gf DESC) AS rnk
      FROM duo_group_members dgm
      JOIN duo_groups g ON g.id = dgm.group_id
      WHERE g.season_number = $1
    `, [seasonNumber])

    let qualifiers
    if (selectedPairIds && selectedPairIds.length >= 2) {
      // Manual: use the admin-selected pairs, preserving their standings rank info
      qualifiers = standings.rows.filter(r => selectedPairIds.includes(Number(r.duoPairId)))
      // Within each group, re-rank by standings so winners/runners-up are correct
      const byGroup = {}
      for (const q of qualifiers) {
        if (!byGroup[q.groupId]) byGroup[q.groupId] = []
        byGroup[q.groupId].push(q)
      }
      // Sort each group's qualifiers by their existing rnk and re-assign 1/2
      qualifiers = Object.values(byGroup).flatMap(gqs => {
        const sorted = [...gqs].sort((a, b) => Number(a.rnk) - Number(b.rnk))
        return sorted.map((q, i) => ({ ...q, rnk: i + 1 }))
      })
    } else {
      // Auto: top 2 from each group
      qualifiers = standings.rows.filter(r => r.rnk <= 2)
    }

    if (qualifiers.length < 4) return res.status(400).json({ error: "Not enough qualifiers" })

    // Separate into group winners (rank 1) and runners-up (rank 2)
    const winners    = shuffle(qualifiers.filter(r => r.rnk == 1))
    const runnersUp  = qualifiers.filter(r => r.rnk == 2)

    // Cross-group draw: each winner is paired with a runner-up from a DIFFERENT group.
    // We pick randomly from eligible (different-group) runners-up for each winner.
    const remainingRU = [...runnersUp]
    const pairs = []
    for (const winner of winners) {
      const eligible = remainingRU.filter(r => r.groupId !== winner.groupId)
      // Fallback (shouldn't happen in a normal 8-group tournament)
      const pool = eligible.length > 0 ? eligible : remainingRU
      const pick  = pool[Math.floor(Math.random() * pool.length)]
      remainingRU.splice(remainingRU.indexOf(pick), 1)
      pairs.push([winner, pick])
    }

    const matchCount = pairs.length

    // Delete existing knockout fixtures for this season
    await query(`
      DELETE FROM duo_fixtures WHERE knockout_round IS NOT NULL
      AND home_pair_id IN (SELECT id FROM duo_pairs WHERE season_number = $1)
    `, [seasonNumber])

    const round = matchCount >= 8 ? "r16" : matchCount >= 4 ? "qf" : "sf"

    for (let i = 0; i < matchCount; i++) {
      const homePairId = pairs[i][0].duoPairId   // group winner
      const awayPairId = pairs[i][1].duoPairId   // runner-up from different group
      const fixRes = await query(
        "INSERT INTO duo_fixtures (home_pair_id, away_pair_id, knockout_round, match_number, status) VALUES ($1,$2,$3,$4,'pending') RETURNING id",
        [homePairId, awayPairId, round, i+1]
      )
      // Randomly assign players — set1 = match player, set2 = decider/other player
      // Both are shown on dashboards before the match so everyone knows the draw upfront
      const homePair = (await query("SELECT set1_player_id, set2_player_id FROM duo_pairs WHERE id = $1", [homePairId])).rows[0]
      const awayPair = (await query("SELECT set1_player_id, set2_player_id FROM duo_pairs WHERE id = $1", [awayPairId])).rows[0]
      if (homePair && awayPair) {
        const homePlayerId      = Math.random() < 0.5 ? homePair.set1_player_id : homePair.set2_player_id
        const homeOtherPlayerId = homePlayerId === homePair.set1_player_id ? homePair.set2_player_id : homePair.set1_player_id
        const awayPlayerId      = Math.random() < 0.5 ? awayPair.set1_player_id : awayPair.set2_player_id
        const awayOtherPlayerId = awayPlayerId === awayPair.set1_player_id ? awayPair.set2_player_id : awayPair.set1_player_id
        await query(
          "UPDATE duo_fixtures SET set1_home_player_id = $1, set1_away_player_id = $2, set2_home_player_id = $3, set2_away_player_id = $4 WHERE id = $5",
          [homePlayerId, awayPlayerId, homeOtherPlayerId, awayOtherPlayerId, fixRes.rows[0].id]
        )
      }
    }

    // ── Record group stage positions in tournament history ───────────────────
    // All pairs and their final group rankings are known at this point
    try {
      for (const row of standings.rows) {
        const pairRes = await query("SELECT set1_player_id, set2_player_id FROM duo_pairs WHERE id = $1", [row.duoPairId])
        const pair = pairRes.rows[0]
        if (pair) {
          for (const pid of [pair.set1_player_id, pair.set2_player_id].filter(Boolean)) {
            await incrementHistory(pid, "duo", "group", String(parseInt(row.rnk)))
          }
        }
      }
    } catch (e) { console.error("[duo] group history:", e.message) }

    res.json({ success: true, round, matches: matchCount })
  } catch (err) { next(err) }
})

// ── POST /api/duo/knockout/advance — admin: advance winners to next round ─────
router.post("/knockout/advance", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { seasonNumber, fromRound } = z.object({
      seasonNumber: z.number().int().positive(),
      fromRound:    z.string()
    }).parse(req.body)

    const NEXT_ROUND = { r16: "qf", qf: "sf", sf: "final" }
    const nextRound  = NEXT_ROUND[fromRound]
    if (!nextRound) return res.status(400).json({ error: "No next round after final" })

    const completedRes = await query(`
      SELECT winner_pair_id FROM duo_fixtures
      WHERE knockout_round = $1 AND status IN ('completed', 'needs_decider')
      AND (
        home_pair_id IN (SELECT id FROM duo_pairs WHERE season_number = $2)
        OR away_pair_id IN (SELECT id FROM duo_pairs WHERE season_number = $2)
      )
      ORDER BY match_number ASC
    `, [fromRound, seasonNumber])

    const winners = completedRes.rows.map(r => r.winner_pair_id).filter(Boolean)
    if (winners.length < 2) return res.status(400).json({ error: "Not enough completed matches" })

    // Keep bracket order — QF1 winner vs QF2 winner, QF3 winner vs QF4 winner etc.
    // Do NOT shuffle: the bracket pairing must follow match order, not random draw.
    const ordered = winners

    // Delete existing next round fixtures for this season (handles NULL slots too)
    await query(`
      DELETE FROM duo_fixtures WHERE knockout_round = $1
      AND (
        home_pair_id IN (SELECT id FROM duo_pairs WHERE season_number = $2)
        OR away_pair_id IN (SELECT id FROM duo_pairs WHERE season_number = $2)
        OR (home_pair_id IS NULL AND away_pair_id IS NULL)
      )
    `, [nextRound, seasonNumber])

    for (let i = 0; i < Math.floor(ordered.length / 2); i++) {
      const homePairId = ordered[i*2]
      const awayPairId = ordered[i*2+1]
      const fixRes = await query(
        "INSERT INTO duo_fixtures (home_pair_id, away_pair_id, knockout_round, match_number, status) VALUES ($1,$2,$3,$4,'pending') RETURNING id",
        [homePairId, awayPairId, nextRound, i+1]
      )
      // Randomly assign players — set1 = match player, set2 = decider/other player
      const homePair = (await query("SELECT set1_player_id, set2_player_id FROM duo_pairs WHERE id = $1", [homePairId])).rows[0]
      const awayPair = (await query("SELECT set1_player_id, set2_player_id FROM duo_pairs WHERE id = $1", [awayPairId])).rows[0]
      if (homePair && awayPair) {
        const homePlayerId      = Math.random() < 0.5 ? homePair.set1_player_id : homePair.set2_player_id
        const homeOtherPlayerId = homePlayerId === homePair.set1_player_id ? homePair.set2_player_id : homePair.set1_player_id
        const awayPlayerId      = Math.random() < 0.5 ? awayPair.set1_player_id : awayPair.set2_player_id
        const awayOtherPlayerId = awayPlayerId === awayPair.set1_player_id ? awayPair.set2_player_id : awayPair.set1_player_id
        await query(
          "UPDATE duo_fixtures SET set1_home_player_id = $1, set1_away_player_id = $2, set2_home_player_id = $3, set2_away_player_id = $4 WHERE id = $5",
          [homePlayerId, awayPlayerId, homeOtherPlayerId, awayOtherPlayerId, fixRes.rows[0].id]
        )
      }
    }

    res.json({ success: true, nextRound, matches: Math.floor(ordered.length / 2) })
  } catch (err) { next(err) }
})

// ── GET /api/duo/pairs — get all pairs for a season (with group if assigned) ──
router.get("/pairs", async (req, res, next) => {
  try {
    const { season } = req.query
    const result = await query(`
      SELECT
        dp.id, dp.duo_name AS "duoName", dp.season_number AS "seasonNumber",
        dp.logo_url AS "logoUrl",
        COALESCE(dp.team_type, 'duo') AS "teamType",
        p1.id AS "set1Id", p1.name AS "set1Name", p1.grade::text AS "set1Grade",
        p2.id AS "set2Id", p2.name AS "set2Name", p2.grade::text AS "set2Grade",
        p3.id AS "player3Id", p3.name AS "player3Name", p3.grade::text AS "player3Grade",
        dg.name AS "groupName"
      FROM duo_pairs dp
      JOIN players p1 ON p1.id = dp.set1_player_id
      JOIN players p2 ON p2.id = dp.set2_player_id
      LEFT JOIN players p3 ON p3.id = dp.player3_id
      LEFT JOIN duo_group_members dgm ON dgm.duo_pair_id = dp.id
      LEFT JOIN duo_groups dg ON dg.id = dgm.group_id AND dg.season_number = dp.season_number
      WHERE dp.season_number = $1
      ORDER BY dg.name ASC NULLS LAST, dp.id ASC
    `, [season || 1])
    res.json(result.rows)
  } catch (err) { next(err) }
})

// ── POST /api/duo/pairs — admin: manually create a duo/trio pair ──────────────
router.post("/pairs", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { seasonNumber, player1Id, player2Id, player3Id, duoName, logoUrl, teamType } = z.object({
      seasonNumber: z.number().int().positive(),
      teamType:     z.enum(["duo", "trio"]).default("duo"),
      player1Id:    z.number().int().positive(),
      player2Id:    z.number().int().positive(),
      player3Id:    z.number().int().positive().optional().nullable(),
      duoName:      z.string().min(1).max(80),
      logoUrl:      z.string().url().optional().nullable(),
    }).parse(req.body)

    if (player1Id === player2Id) {
      return res.status(400).json({ error: "A pair must have two different players" })
    }
    if (teamType === "trio") {
      if (!player3Id) return res.status(400).json({ error: "Trio requires a 3rd player (substitute)" })
      if (player1Id === player3Id || player2Id === player3Id) {
        return res.status(400).json({ error: "All 3 players in a trio must be different" })
      }
    }

    // Prevent players from appearing in multiple pairs this season
    const playerIds = teamType === "trio" ? [player1Id, player2Id, player3Id] : [player1Id, player2Id]
    const dupCheck = await query(`
      SELECT dp.duo_name FROM duo_pairs dp
      WHERE dp.season_number = $1
        AND (
          dp.set1_player_id = ANY($2::int[])
          OR dp.set2_player_id = ANY($2::int[])
          OR (dp.player3_id IS NOT NULL AND dp.player3_id = ANY($2::int[]))
        )
    `, [seasonNumber, playerIds])
    if (dupCheck.rows.length > 0) {
      return res.status(400).json({ error: "One or more players are already in a pair this season" })
    }

    // Cannot add pairs once draw has started
    const statusRes = await query(
      "SELECT value FROM app_settings WHERE key = $1",
      [`duo_draw_status_${seasonNumber}`]
    ).catch(() => ({ rows: [] }))
    const drawStatus = statusRes.rows[0]?.value
    if (drawStatus === "drawn" || drawStatus === "revealed") {
      return res.status(400).json({ error: "Cannot add pairs after the draw has been made" })
    }

    const pr = await query(
      "INSERT INTO duo_pairs (season_number, set1_player_id, set2_player_id, duo_name, logo_url, team_type, player3_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
      [seasonNumber, player1Id, player2Id, duoName, logoUrl || null, teamType, player3Id || null]
    )

    const fresh = await query(`
      SELECT dp.id, dp.duo_name AS "duoName", dp.season_number AS "seasonNumber",
        dp.logo_url AS "logoUrl",
        COALESCE(dp.team_type, 'duo') AS "teamType",
        p1.id AS "set1Id", p1.name AS "set1Name", p1.grade::text AS "set1Grade",
        p2.id AS "set2Id", p2.name AS "set2Name", p2.grade::text AS "set2Grade",
        p3.id AS "player3Id", p3.name AS "player3Name", p3.grade::text AS "player3Grade"
      FROM duo_pairs dp
      JOIN players p1 ON p1.id = dp.set1_player_id
      JOIN players p2 ON p2.id = dp.set2_player_id
      LEFT JOIN players p3 ON p3.id = dp.player3_id
      WHERE dp.id = $1
    `, [pr.rows[0].id])

    res.json(fresh.rows[0])
  } catch (err) { next(err) }
})

// ── DELETE /api/duo/pairs/:id — admin: delete a pair (only before draw) ───────
router.delete("/pairs/:id", authenticate, adminOnly, async (req, res, next) => {
  try {
    const pairRes = await query("SELECT * FROM duo_pairs WHERE id = $1", [req.params.id])
    const pair = pairRes.rows[0]
    if (!pair) return res.status(404).json({ error: "Pair not found" })

    // Cannot delete once draw is done
    const statusRes = await query(
      "SELECT value FROM app_settings WHERE key = $1",
      [`duo_draw_status_${pair.season_number}`]
    ).catch(() => ({ rows: [] }))
    const drawStatus = statusRes.rows[0]?.value
    if (drawStatus === "drawn" || drawStatus === "revealed") {
      return res.status(400).json({ error: "Cannot delete pairs after the draw has been made" })
    }

    await query("DELETE FROM duo_pairs WHERE id = $1", [req.params.id])
    res.json({ success: true })
  } catch (err) { next(err) }
})

// ── PATCH /api/duo/pairs/:id/logo — admin: set/update logo for a duo pair ─────
router.patch("/pairs/:id/logo", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { logoUrl } = z.object({
      logoUrl: z.string().url().nullable(),
    }).parse(req.body)

    const pairRes = await query("SELECT id FROM duo_pairs WHERE id = $1", [req.params.id])
    if (!pairRes.rows[0]) return res.status(404).json({ error: "Pair not found" })

    await query("UPDATE duo_pairs SET logo_url = $1 WHERE id = $2", [logoUrl, req.params.id])
    res.json({ success: true, logoUrl })
  } catch (err) { next(err) }
})

// ── POST /api/duo/reveal — admin: reveal the draw to the public ───────────────
router.post("/reveal", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { seasonNumber } = z.object({ seasonNumber: z.number().int().positive() }).parse(req.body)

    const statusRes = await query(
      "SELECT value FROM app_settings WHERE key = $1",
      [`duo_draw_status_${seasonNumber}`]
    ).catch(() => ({ rows: [] }))
    const drawStatus = statusRes.rows[0]?.value

    if (drawStatus !== "drawn") {
      return res.status(400).json({ error: "Draw must be completed before revealing" })
    }

    await query(`
      INSERT INTO app_settings (key, value) VALUES ($1, 'revealed')
      ON CONFLICT (key) DO UPDATE SET value = 'revealed'
    `, [`duo_draw_status_${seasonNumber}`])

    res.json({ success: true })
  } catch (err) { next(err) }
})

// ── GET /api/duo/draw-status — get draw status for a season ──────────────────
router.get("/draw-status", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { season } = req.query
    if (!season) return res.status(400).json({ error: "season required" })
    const statusRes = await query(
      "SELECT value FROM app_settings WHERE key = $1",
      [`duo_draw_status_${season}`]
    ).catch(() => ({ rows: [] }))
    res.json({ drawStatus: statusRes.rows[0]?.value || "pending" })
  } catch (err) { next(err) }
})

// ── GET /api/duo/admin-groups — admin: groups for reveal page (regardless of reveal status) ──
router.get("/admin-groups", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { season } = req.query
    if (!season) return res.status(400).json({ error: "season required" })

    const result = await query(`
      SELECT
        g.name        AS "groupName",
        dgm.duo_pair_id AS "pairId",
        dp.duo_name   AS "duoName",
        dp.logo_url   AS "logoUrl",
        p1.name       AS "set1Name",
        p2.name       AS "set2Name"
      FROM duo_groups g
      JOIN duo_group_members dgm ON dgm.group_id = g.id
      JOIN duo_pairs dp          ON dp.id = dgm.duo_pair_id
      JOIN players p1            ON p1.id = dp.set1_player_id
      JOIN players p2            ON p2.id = dp.set2_player_id
      WHERE g.season_number = $1
      ORDER BY g.name ASC, dp.id ASC
    `, [season])

    // Collapse rows into { groupName, pairs[] }
    const map = {}
    for (const row of result.rows) {
      if (!map[row.groupName]) map[row.groupName] = { groupName: row.groupName, pairs: [] }
      map[row.groupName].pairs.push({
        pairId:   row.pairId,
        duoName:  row.duoName,
        logoUrl:  row.logoUrl || null,
        set1Name: row.set1Name,
        set2Name: row.set2Name,
      })
    }

    res.json({ groups: Object.values(map) })
  } catch (err) { next(err) }
})

// ── PATCH /api/duo/pairs/:id — replace set1 or set2 player in a pair ──────────
// When a player is swapped, any existing fixture scores involving this pair are
// reset to pending (match records deleted) so results reflect the new player.
router.patch("/pairs/:id", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { set1PlayerId, set2PlayerId } = z.object({
      set1PlayerId: z.number().int().positive().optional(),
      set2PlayerId: z.number().int().positive().optional(),
    }).parse(req.body)

    if (!set1PlayerId && !set2PlayerId) {
      return res.status(400).json({ error: "Provide set1PlayerId or set2PlayerId to update" })
    }

    const pairRes = await query("SELECT * FROM duo_pairs WHERE id = $1", [req.params.id])
    const pair = pairRes.rows[0]
    if (!pair) return res.status(404).json({ error: "Pair not found" })

    const newSet1Id = set1PlayerId ?? pair.set1_player_id
    const newSet2Id = set2PlayerId ?? pair.set2_player_id

    if (newSet1Id === newSet2Id) {
      return res.status(400).json({ error: "Set 1 and Set 2 players must be different" })
    }

    // Build new duo_name from first names
    const namesRes = await query(
      "SELECT id, name FROM players WHERE id = ANY($1::int[])",
      [[newSet1Id, newSet2Id]]
    )
    const nameMap = Object.fromEntries(namesRes.rows.map(p => [p.id, p.name]))
    const duoName = `${nameMap[newSet1Id]?.split(" ")[0]} & ${nameMap[newSet2Id]?.split(" ")[0]}`

    await withTransaction(async ({ query: q }) => {
      // Update the pair
      await q(`
        UPDATE duo_pairs SET set1_player_id = $1, set2_player_id = $2, duo_name = $3 WHERE id = $4
      `, [newSet1Id, newSet2Id, duoName, req.params.id])

      // Find all fixtures involving this pair and reset any that have scores
      const fixtures = await q(`
        SELECT id, group_id, home_pair_id, away_pair_id,
               set1_match_record_id, set2_match_record_id,
               set1_home_score, set1_away_score,
               set2_home_score, set2_away_score,
               winner_pair_id
        FROM duo_fixtures
        WHERE (home_pair_id = $1 OR away_pair_id = $1)
          AND status IN ('completed', 'needs_decider')
      `, [pair.id])

      for (const fix of fixtures.rows) {
        // Delete match records so MV/form are recalculated without the old result
        if (fix.set1_match_record_id) {
          await q("DELETE FROM match_records WHERE id = $1", [fix.set1_match_record_id])
        }
        if (fix.set2_match_record_id) {
          await q("DELETE FROM match_records WHERE id = $1", [fix.set2_match_record_id])
        }

        // Reverse the OPPONENT pair's group standings for this specific fixture
        // so both sides of the match are consistent after the reset
        if (fix.group_id) {
          const oppPairId = fix.home_pair_id === pair.id ? fix.away_pair_id : fix.home_pair_id
          const isHome    = fix.home_pair_id === pair.id

          const homeAgg = (fix.set1_home_score ?? 0) + (fix.set2_home_score ?? 0)
          const awayAgg = (fix.set1_away_score ?? 0) + (fix.set2_away_score ?? 0)
          const homeSets = ((fix.set1_home_score > fix.set1_away_score ? 1 : 0) +
                            (fix.set2_home_score > fix.set2_away_score ? 1 : 0))
          const awaySets = ((fix.set1_away_score > fix.set1_home_score ? 1 : 0) +
                            (fix.set2_away_score > fix.set2_home_score ? 1 : 0))

          // Determine opponent's result from their perspective
          const oppResult = isHome
            ? (awaySets > homeSets ? "win" : awaySets < homeSets ? "loss" : "draw")
            : (homeSets > awaySets ? "win" : homeSets < awaySets ? "loss" : "draw")
          const oppGf = isHome ? awayAgg : homeAgg
          const oppGa = isHome ? homeAgg : awayAgg

          await q(`
            UPDATE duo_group_members SET
              played = GREATEST(played - 1, 0),
              won    = GREATEST(won    - $1, 0),
              drawn  = GREATEST(drawn  - $2, 0),
              lost   = GREATEST(lost   - $3, 0),
              gf     = GREATEST(gf     - $4, 0),
              ga     = GREATEST(ga     - $5, 0),
              points = GREATEST(points - $6, 0)
            WHERE group_id = $7 AND duo_pair_id = $8
          `, [
            oppResult === "win"  ? 1 : 0,
            oppResult === "draw" ? 1 : 0,
            oppResult === "loss" ? 1 : 0,
            oppGf, oppGa,
            oppResult === "win" ? 3 : oppResult === "draw" ? 1 : 0,
            fix.group_id, oppPairId
          ])
        }

        // Reset fixture back to pending, clear scores
        await q(`
          UPDATE duo_fixtures SET
            set1_home_score = NULL, set1_away_score = NULL,
            set2_home_score = NULL, set2_away_score = NULL,
            set1_match_record_id = NULL, set2_match_record_id = NULL,
            winner_pair_id = NULL, status = 'pending'
          WHERE id = $1
        `, [fix.id])
      }

      // Reset the edited pair's own standings to 0
      if (fixtures.rows.length > 0) {
        await q(`
          UPDATE duo_group_members SET
            played = 0, won = 0, drawn = 0, lost = 0, gf = 0, ga = 0, points = 0
          WHERE duo_pair_id = $1
        `, [pair.id])
      }
    })

    // Recalc MV/form for all 4 affected players
    const allPlayerIds = [pair.set1_player_id, pair.set2_player_id, newSet1Id, newSet2Id]
    for (const pid of [...new Set(allPlayerIds)]) {
      await recalcMarketValue(pid)
      await recalcForm(pid)
    }

    const fresh = await query(`
      SELECT dp.id, dp.duo_name AS "duoName",
        COALESCE(dp.team_type, 'duo') AS "teamType",
        p1.id AS "set1Id", p1.name AS "set1Name", p1.grade::text AS "set1Grade",
        p2.id AS "set2Id", p2.name AS "set2Name", p2.grade::text AS "set2Grade",
        p3.id AS "player3Id", p3.name AS "player3Name", p3.grade::text AS "player3Grade"
      FROM duo_pairs dp
      JOIN players p1 ON p1.id = dp.set1_player_id
      JOIN players p2 ON p2.id = dp.set2_player_id
      LEFT JOIN players p3 ON p3.id = dp.player3_id
      WHERE dp.id = $1
    `, [req.params.id])

    res.json(fresh.rows[0])
  } catch (err) { next(err) }
})

// ── PATCH /api/duo/pairs/:id/swap-sub — trio: swap sub with a playing player ─
// Admin swaps player3 (sub) with either set1 or set2 player mid-season.
// Only resets player assignments on PENDING fixtures — completed scores remain.
router.patch("/pairs/:id/swap-sub", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { swapWith } = z.object({
      swapWith: z.enum(["set1", "set2"]),
    }).parse(req.body)

    const pairRes = await query("SELECT * FROM duo_pairs WHERE id = $1", [req.params.id])
    const pair = pairRes.rows[0]
    if (!pair) return res.status(404).json({ error: "Pair not found" })
    if (pair.team_type !== "trio") return res.status(400).json({ error: "Only trio teams can swap subs" })
    if (!pair.player3_id) return res.status(400).json({ error: "No substitute player set for this trio" })

    const subId = pair.player3_id
    let newSet1Id = pair.set1_player_id
    let newSet2Id = pair.set2_player_id
    let newPlayer3Id

    if (swapWith === "set1") {
      newPlayer3Id = pair.set1_player_id   // old set1 becomes sub
      newSet1Id    = subId                  // sub takes set1 spot
    } else {
      newPlayer3Id = pair.set2_player_id   // old set2 becomes sub
      newSet2Id    = subId                  // sub takes set2 spot
    }

    await query(
      "UPDATE duo_pairs SET set1_player_id = $1, set2_player_id = $2, player3_id = $3 WHERE id = $4",
      [newSet1Id, newSet2Id, newPlayer3Id, pair.id]
    )

    // Reset player slot assignments on pending fixtures so admin re-picks for next matchday
    await query(`
      UPDATE duo_fixtures SET set1_home_player_id = NULL, set1_away_player_id = NULL
      WHERE (home_pair_id = $1 OR away_pair_id = $1) AND status = 'pending'
    `, [pair.id])

    // Recalc MV/form for affected players
    for (const pid of [...new Set([subId, pair.set1_player_id, pair.set2_player_id])]) {
      await recalcMarketValue(pid).catch(() => {})
      await recalcForm(pid).catch(() => {})
    }

    const fresh = await query(`
      SELECT dp.id, dp.duo_name AS "duoName",
        COALESCE(dp.team_type, 'duo') AS "teamType",
        p1.id AS "set1Id", p1.name AS "set1Name", p1.grade::text AS "set1Grade",
        p2.id AS "set2Id", p2.name AS "set2Name", p2.grade::text AS "set2Grade",
        p3.id AS "player3Id", p3.name AS "player3Name", p3.grade::text AS "player3Grade"
      FROM duo_pairs dp
      JOIN players p1 ON p1.id = dp.set1_player_id
      JOIN players p2 ON p2.id = dp.set2_player_id
      LEFT JOIN players p3 ON p3.id = dp.player3_id
      WHERE dp.id = $1
    `, [req.params.id])

    res.json(fresh.rows[0])
  } catch (err) { next(err) }
})

// ── DELETE /api/duo/season/:seasonNumber — admin: wipe all duo data ──────────
router.delete("/season/:seasonNumber", authenticate, adminOnly, async (req, res, next) => {
  try {
    const sn = parseInt(req.params.seasonNumber)

    await withTransaction(async ({ query: q }) => {
      // Get all group IDs for this season
      const groups = await q("SELECT id FROM duo_groups WHERE season_number = $1", [sn])
      const gIds = groups.rows.map(r => r.id)

      if (gIds.length > 0) {
        // Delete match records linked to duo fixtures
        const fixtures = await q(
          "SELECT set1_match_record_id, set2_match_record_id FROM duo_fixtures WHERE group_id = ANY($1::int[])",
          [gIds]
        )
        const mrIds = fixtures.rows.flatMap(r => [r.set1_match_record_id, r.set2_match_record_id]).filter(Boolean)
        if (mrIds.length > 0) await q("DELETE FROM match_records WHERE id = ANY($1::int[])", [mrIds])

        await q("DELETE FROM duo_fixtures WHERE group_id = ANY($1::int[])", [gIds])
        await q("DELETE FROM duo_group_members WHERE group_id = ANY($1::int[])", [gIds])
        await q("DELETE FROM duo_groups WHERE id = ANY($1::int[])", [gIds])
      }

      // Delete knockout fixtures for this season
      await q(`
        DELETE FROM duo_fixtures WHERE knockout_round IS NOT NULL
        AND home_pair_id IN (SELECT id FROM duo_pairs WHERE season_number = $1)
      `, [sn])

      // Delete pairs
      await q("DELETE FROM duo_pairs WHERE season_number = $1", [sn])
    })

    res.json({ success: true, message: `Season ${sn} duo data deleted` })
  } catch (err) { next(err) }
})

// ── POST /api/duo/sets — admin saves Set 1 and Set 2 player selections ────────
router.post("/sets", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { seasonNumber, set1PlayerIds, set2PlayerIds } = z.object({
      seasonNumber:  z.number().int().positive(),
      set1PlayerIds: z.array(z.number().int().positive()).min(1).max(32),
      set2PlayerIds: z.array(z.number().int().positive()).min(1).max(32),
    }).parse(req.body)

    if (set1PlayerIds.length !== set2PlayerIds.length) {
      return res.status(400).json({ error: "Set 1 and Set 2 must have the same number of players" })
    }
    const overlap = set1PlayerIds.filter(id => set2PlayerIds.includes(id))
    if (overlap.length > 0) {
      return res.status(400).json({ error: "A player cannot be in both sets" })
    }

    await withTransaction(async ({ query: q }) => {
      await q("DELETE FROM duo_selections WHERE season_number = $1", [seasonNumber])
      for (const pid of set1PlayerIds) {
        await q("INSERT INTO duo_selections (season_number, set_number, player_id) VALUES ($1,1,$2)", [seasonNumber, pid])
      }
      for (const pid of set2PlayerIds) {
        await q("INSERT INTO duo_selections (season_number, set_number, player_id) VALUES ($1,2,$2)", [seasonNumber, pid])
      }
    })
    res.json({ saved: true, set1Count: set1PlayerIds.length, set2Count: set2PlayerIds.length })
  } catch (err) { next(err) }
})

// ── GET /api/duo/sets — get saved selections ──────────────────────────────────
router.get("/sets", async (req, res, next) => {
  try {
    const seasonNumber = parseInt(req.query.season)
    const rows = await query(`
      SELECT ds.set_number, p.id, p.name, p.grade::text AS grade, p.team_id,
             t.name AS team_name
      FROM duo_selections ds
      JOIN players p ON p.id = ds.player_id
      LEFT JOIN teams t ON t.id = p.team_id
      WHERE ds.season_number = $1
      ORDER BY ds.set_number, p.name
    `, [seasonNumber])
    const set1 = rows.rows.filter(r => r.set_number === 1)
    const set2 = rows.rows.filter(r => r.set_number === 2)
    res.json({ set1, set2, confirmed: set1.length > 0 && set2.length > 0 })
  } catch (err) { next(err) }
})

// ── DELETE /api/duo/sets — clear selections ───────────────────────────────────
router.delete("/sets", authenticate, adminOnly, async (req, res, next) => {
  try {
    const seasonNumber = parseInt(req.query.season)
    await query("DELETE FROM duo_selections WHERE season_number = $1", [seasonNumber])
    res.json({ cleared: true })
  } catch (err) { next(err) }
})

// ── POST /api/duo/fixtures/:id/player-setup ──────────────────────────────────
// Admin assigns Set 1 players for a GROUP STAGE fixture.
// set1HomePlayerId / set1AwayPlayerId = null clears the assignment.
router.post("/fixtures/:id/player-setup", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { set1HomePlayerId, set1AwayPlayerId } = z.object({
      set1HomePlayerId: z.number().int().positive().nullable(),
      set1AwayPlayerId: z.number().int().positive().nullable(),
    }).parse(req.body)

    const fixRes = await query("SELECT * FROM duo_fixtures WHERE id = $1", [req.params.id])
    const fix = fixRes.rows[0]
    if (!fix) return res.status(404).json({ error: "Fixture not found" })
    if (fix.knockout_round) return res.status(400).json({ error: "Player setup is only for group stage fixtures" })
    if (fix.status === "completed") return res.status(400).json({ error: "Cannot change players on a completed fixture" })

    if (set1HomePlayerId !== null && set1AwayPlayerId !== null) {
      // Validate players belong to their pairs
      const homePair = (await query("SELECT * FROM duo_pairs WHERE id = $1", [fix.home_pair_id])).rows[0]
      const awayPair = (await query("SELECT * FROM duo_pairs WHERE id = $1", [fix.away_pair_id])).rows[0]
      const homeValid = set1HomePlayerId === homePair.set1_player_id || set1HomePlayerId === homePair.set2_player_id
      const awayValid = set1AwayPlayerId === awayPair.set1_player_id || set1AwayPlayerId === awayPair.set2_player_id
      if (!homeValid) return res.status(400).json({ error: "Home Set 1 player must belong to the home pair" })
      if (!awayValid) return res.status(400).json({ error: "Away Set 1 player must belong to the away pair" })
    }

    await query(
      "UPDATE duo_fixtures SET set1_home_player_id = $1, set1_away_player_id = $2 WHERE id = $3",
      [set1HomePlayerId, set1AwayPlayerId, fix.id]
    )

    res.json({ success: true })
  } catch (err) { next(err) }
})

// ── POST /api/duo/fixtures/:id/knockout-decider ───────────────────────────────
// Single-step knockout decider: admin picks players + enters score in one call.
// Replaces the two-step decider/setup + decider/result flow for knockout fixtures.
router.post("/fixtures/:id/knockout-decider", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { homePlayerId, awayPlayerId, homeScore, awayScore } = z.object({
      homePlayerId: z.number().int().positive(),
      awayPlayerId: z.number().int().positive(),
      homeScore:    z.number().int().min(0),
      awayScore:    z.number().int().min(0),
    }).parse(req.body)

    if (homeScore === awayScore) {
      return res.status(400).json({ error: "Decider must have a winner — scores cannot be equal" })
    }

    const fixRes = await query("SELECT * FROM duo_fixtures WHERE id = $1", [req.params.id])
    const fix = fixRes.rows[0]
    if (!fix) return res.status(404).json({ error: "Fixture not found" })
    if (!fix.knockout_round) return res.status(400).json({ error: "Knockout decider is only for knockout fixtures" })
    if (fix.status !== "needs_decider") {
      return res.status(400).json({ error: "Fixture is not awaiting a decider (status must be needs_decider)" })
    }

    const homePair = (await query("SELECT * FROM duo_pairs WHERE id = $1", [fix.home_pair_id])).rows[0]
    const awayPair = (await query("SELECT * FROM duo_pairs WHERE id = $1", [fix.away_pair_id])).rows[0]

    const homeValid = homePlayerId === homePair.set1_player_id || homePlayerId === homePair.set2_player_id
    const awayValid = awayPlayerId === awayPair.set1_player_id || awayPlayerId === awayPair.set2_player_id
    if (!homeValid) return res.status(400).json({ error: "Home player must belong to the home pair" })
    if (!awayValid) return res.status(400).json({ error: "Away player must belong to the away pair" })

    const winnerPairId = homeScore > awayScore ? fix.home_pair_id : fix.away_pair_id
    const loserPairId  = winnerPairId === fix.home_pair_id ? fix.away_pair_id : fix.home_pair_id

    await withTransaction(async ({ query: q }) => {
      // Delete old decider record if re-saving
      const oldDecider = (await q("SELECT * FROM duo_knockout_deciders WHERE fixture_id = $1", [fix.id])).rows[0]
      if (oldDecider?.match_record_id) {
        await q("DELETE FROM match_records WHERE id = $1", [oldDecider.match_record_id])
      }
      if (oldDecider) {
        await q("DELETE FROM duo_knockout_deciders WHERE fixture_id = $1", [fix.id])
      }

      // Create match record for decider players
      const deciderResult   = homeScore > awayScore ? "win" : "loss"
      const homeGrade = (await q("SELECT grade FROM players WHERE id = $1", [homePlayerId])).rows[0]?.grade || "C"
      const awayGrade = (await q("SELECT grade FROM players WHERE id = $1", [awayPlayerId])).rows[0]?.grade || "C"
      const mrRes = await q(`
        INSERT INTO match_records
          (player_id, opponent_id, result, player_score, opponent_score, match_type, season_number, opponent_grade)
        VALUES ($1,$2,$3,$4,$5,'duo',$6,$7) RETURNING id
      `, [homePlayerId, awayPlayerId, deciderResult, homeScore, awayScore, homePair.season_number, awayGrade])
      const matchRecordId = mrRes.rows[0].id

      // Insert decider row
      await q(`
        INSERT INTO duo_knockout_deciders
          (fixture_id, home_player_id, away_player_id, home_score, away_score, match_record_id)
        VALUES ($1,$2,$3,$4,$5,$6)
      `, [fix.id, homePlayerId, awayPlayerId, homeScore, awayScore, matchRecordId])

      // Mark fixture completed
      await q(`
        UPDATE duo_fixtures SET winner_pair_id = $1, status = 'completed' WHERE id = $2
      `, [winnerPairId, fix.id])

      // Recalc MV + form for decider players
      await recalcMarketValue(homePlayerId)
      await recalcMarketValue(awayPlayerId)
      await recalcForm(homePlayerId)
      await recalcForm(awayPlayerId)

      // BDR awards
      const winnerPair = winnerPairId === fix.home_pair_id ? homePair : awayPair
      const loserPair  = loserPairId  === fix.home_pair_id ? homePair : awayPair
      // Tour BDR: Winner=30, Runner-up=20, 3rd(SF loser)=10, QF loser=0 (same for Duo & Trio)
      const LOSER_BDR  = { qf: 0, sf: 10, final: 20 }
      const WINNER_BDR = { final: 30 }
      const loserBdr   = LOSER_BDR[fix.knockout_round]
      const winnerBdr  = WINNER_BDR[fix.knockout_round]
      const loserSn      = loserPair.season_number
      const loserTourTag = loserPair.team_type === "trio" ? "Trio" : "Duo"
      const loserLabel   = loserSn ? `S${loserSn} ${loserTourTag}` : loserTourTag

      if (loserBdr && await claimAward(`duo_${fix.knockout_round}_loser`, fix.id)) {
        // Include sub (player3_id) for trio teams
        const loserPids = [loserPair.set1_player_id, loserPair.set2_player_id, loserPair.player3_id].filter(Boolean)
        for (const pid of loserPids) {
          await upsertBdrForSource(pid, loserBdr, loserLabel, loserSn, `duo_s${loserSn}_player_${pid}`)
        }
      }
      if (winnerBdr && await claimAward(`duo_${fix.knockout_round}_winner`, fix.id)) {
        const winnerSn      = winnerPair.season_number
        const winnerTourTag = winnerPair.team_type === "trio" ? "Trio" : "Duo"
        const winnerLabel   = winnerSn ? `S${winnerSn} ${winnerTourTag}` : winnerTourTag
        // Include sub (player3_id) for trio teams
        const winnerPids = [winnerPair.set1_player_id, winnerPair.set2_player_id, winnerPair.player3_id].filter(Boolean)
        for (const pid of winnerPids) {
          await upsertBdrForSource(pid, winnerBdr, winnerLabel, winnerSn, `duo_s${winnerSn}_player_${pid}`)
        }
      }

      // Bracket advancement
      if (fix.knockout_round !== "final") {
        const NEXT_ROUND = { r16: "qf", qf: "sf", sf: "final" }
        const nextRound  = NEXT_ROUND[fix.knockout_round]
        if (nextRound) {
          const col        = fix.match_number % 2 !== 0 ? "home_pair_id" : "away_pair_id"
          const targetMatch = Math.ceil(fix.match_number / 2)
          await q(`
            UPDATE duo_fixtures SET ${col} = $1
            WHERE knockout_round = $2 AND match_number = $3
            AND (
              home_pair_id IN (SELECT id FROM duo_pairs WHERE season_number = $4)
              OR away_pair_id IN (SELECT id FROM duo_pairs WHERE season_number = $4)
              OR (home_pair_id IS NULL AND away_pair_id IS NULL)
            )
          `, [winnerPairId, nextRound, targetMatch, homePair.season_number])
        }
      }

      // Tournament history
      try {
        const loserPairPlayers = await q("SELECT set1_player_id, set2_player_id FROM duo_pairs WHERE id = $1", [loserPairId])
        const lp = loserPairPlayers.rows[0]
        if (lp) {
          for (const pid of [lp.set1_player_id, lp.set2_player_id].filter(Boolean)) {
            await incrementHistory(pid, "duo", "knockout", fix.knockout_round).catch(() => {})
          }
        }
      } catch (e) { console.error("[duo] ko decider history:", e.message) }

      // Final extras
      if (fix.knockout_round === "final") {
        const seasonNum = homePair.season_number
        await reconcileTrophyRoster({
          sourceKey:    `duo_champion_s${seasonNum}`,
          trophyColumn: "trophy10_count",
          playerIds:    [winnerPair.set1_player_id, winnerPair.set2_player_id].filter(Boolean),
          seasonNumber: seasonNum,
        })
        const duoWinnerNamesRes = await query(
          "SELECT name FROM players WHERE id = ANY($1::int[])",
          [[winnerPair.set1_player_id, winnerPair.set2_player_id].filter(Boolean)]
        )
        await updateSeasonRecord(seasonNum, { duo_winner: duoWinnerNamesRes.rows.map(r => r.name).join(" & ") })
        await query(`
          INSERT INTO app_settings (key, value) VALUES ($1, $2)
          ON CONFLICT (key) DO UPDATE SET value = $2
        `, [`duo_champion_completed_at_${seasonNum}`, new Date().toISOString()])

        const p1 = (await q(`SELECT name, avatar_url AS "avatarUrl" FROM players WHERE id=$1`, [winnerPair.set1_player_id])).rows[0]
        const p2 = (await q(`SELECT name, avatar_url AS "avatarUrl" FROM players WHERE id=$1`, [winnerPair.set2_player_id])).rows[0]
        await saveActiveCelebration("duo", {
          p1Name: p1?.name, p1Avatar: p1?.avatarUrl,
          p2Name: p2?.name, p2Avatar: p2?.avatarUrl,
        })

        const gbRes = await q(`
          SELECT mr.player_id, SUM(mr.player_score) AS goals
          FROM match_records mr
          WHERE mr.match_type = 'duo' AND mr.season_number = $1
          GROUP BY mr.player_id ORDER BY goals DESC LIMIT 1
        `, [seasonNum])
        const topScorer = gbRes.rows[0]
        if (topScorer?.goals > 0) {
          // Trio Tour Golden Boot = 15 BDR; Duo Tour = 10 BDR
          const isTrio  = winnerPair.team_type === "trio"
          const gbBdr   = isTrio ? 15 : 10
          const gbLabel = `S${seasonNum} ${isTrio ? "Trio" : "Duo"} Golden Boot`
          await upsertBdrForSource(topScorer.player_id, gbBdr, gbLabel, seasonNum, `duo_golden_boot_s${seasonNum}_player_${topScorer.player_id}`)
          await awardOrReassignTrophy({
            sourceKey:    `duo_golden_boot_s${seasonNum}`,
            trophyColumn: "trophy11_count",
            playerId:     topScorer.player_id,
            seasonNumber: seasonNum,
          })
        }
      }
    })

    res.json({ success: true, winnerPairId })
  } catch (err) { next(err) }
})

// ── POST /api/duo/fixtures/:id/decider/setup ─────────────────────────────────
// Admin picks one player from each pair to play the decider 1v1.
// Only allowed when fixture status = 'needs_decider'.
router.post("/fixtures/:id/decider/setup", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { homePlayerId, awayPlayerId } = z.object({
      homePlayerId: z.number().int().positive(),
      awayPlayerId: z.number().int().positive(),
    }).parse(req.body)

    const fixRes = await query("SELECT * FROM duo_fixtures WHERE id = $1", [req.params.id])
    const fix = fixRes.rows[0]
    if (!fix) return res.status(404).json({ error: "Fixture not found" })
    if (fix.status !== "needs_decider") {
      return res.status(400).json({ error: "Fixture does not need a decider — only allowed when 1-1 with equal aggregate" })
    }

    // Validate players belong to their respective pairs
    const homePair = (await query("SELECT * FROM duo_pairs WHERE id = $1", [fix.home_pair_id])).rows[0]
    const awayPair = (await query("SELECT * FROM duo_pairs WHERE id = $1", [fix.away_pair_id])).rows[0]

    const homeValid = homePlayerId === homePair.set1_player_id || homePlayerId === homePair.set2_player_id
    const awayValid = awayPlayerId === awayPair.set1_player_id || awayPlayerId === awayPair.set2_player_id

    if (!homeValid) return res.status(400).json({ error: "Home player must be from the home pair" })
    if (!awayValid) return res.status(400).json({ error: "Away player must be from the away pair" })

    await query(`
      UPDATE duo_fixtures
      SET decider_home_player_id = $1, decider_away_player_id = $2
      WHERE id = $3
    `, [homePlayerId, awayPlayerId, req.params.id])

    res.json({ success: true })
  } catch (err) { next(err) }
})

// ── POST /api/duo/fixtures/:id/decider/result ─────────────────────────────────
// Admin enters the decider 1v1 score. Must have a winner (no draw).
// Determines the pair winner, advances them in the bracket, awards BDR/trophies.
router.post("/fixtures/:id/decider/result", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { homeScore, awayScore } = z.object({
      homeScore: z.number().int().min(0),
      awayScore: z.number().int().min(0),
    }).parse(req.body)

    if (homeScore === awayScore) {
      return res.status(400).json({ error: "Decider must have a winner — scores cannot be equal" })
    }

    const fixRes = await query("SELECT * FROM duo_fixtures WHERE id = $1", [req.params.id])
    const fix = fixRes.rows[0]
    if (!fix) return res.status(404).json({ error: "Fixture not found" })
    if (fix.status !== "needs_decider") {
      return res.status(400).json({ error: "Fixture is not awaiting a decider" })
    }
    if (!fix.decider_home_player_id || !fix.decider_away_player_id) {
      return res.status(400).json({ error: "Set up decider players first via /decider/setup" })
    }

    const winnerPairId = homeScore > awayScore ? fix.home_pair_id : fix.away_pair_id
    const loserPairId  = winnerPairId === fix.home_pair_id ? fix.away_pair_id : fix.home_pair_id

    await withTransaction(async ({ query: q }) => {
      const homePair = (await q("SELECT * FROM duo_pairs WHERE id = $1", [fix.home_pair_id])).rows[0]
      const awayPair = (await q("SELECT * FROM duo_pairs WHERE id = $1", [fix.away_pair_id])).rows[0]

      // Delete old decider match record if re-entering
      if (fix.decider_match_record_id) {
        await q("DELETE FROM match_records WHERE id = $1", [fix.decider_match_record_id])
      }

      // Create match record for the decider players
      const deciderResult = homeScore > awayScore ? "win" : "loss"
      const deciderHomeGrade = (await q("SELECT grade FROM players WHERE id = $1", [fix.decider_home_player_id])).rows[0]?.grade || "C"
      const deciderAwayGrade = (await q("SELECT grade FROM players WHERE id = $1", [fix.decider_away_player_id])).rows[0]?.grade || "C"
      const mrRes = await q(`
        INSERT INTO match_records
          (player_id, opponent_id, result, player_score, opponent_score, match_type, season_number, opponent_grade)
        VALUES ($1, $2, $3, $4, $5, 'duo', $6, $7) RETURNING id
      `, [fix.decider_home_player_id, fix.decider_away_player_id,
          deciderResult, homeScore, awayScore, homePair.season_number, deciderAwayGrade])

      // Mark fixture completed with winner
      await q(`
        UPDATE duo_fixtures SET
          decider_home_score = $1, decider_away_score = $2,
          decider_match_record_id = $3,
          winner_pair_id = $4, status = 'completed'
        WHERE id = $5
      `, [homeScore, awayScore, mrRes.rows[0].id, winnerPairId, fix.id])

      // Recalc MV + form for decider players
      await recalcMarketValue(fix.decider_home_player_id)
      await recalcMarketValue(fix.decider_away_player_id)
      await recalcForm(fix.decider_home_player_id)
      await recalcForm(fix.decider_away_player_id)

      // BDR awards — claimAward ensures exactly once per fixture regardless of re-saves
      const winnerPair = winnerPairId === fix.home_pair_id ? homePair : awayPair
      const loserPair  = loserPairId  === fix.home_pair_id ? homePair : awayPair
      const LOSER_BDR  = { qf: 4, sf: 6, final: 8 }
      const WINNER_BDR = { final: 10 }
      const loserBdr   = LOSER_BDR[fix.knockout_round]
      const winnerBdr  = WINNER_BDR[fix.knockout_round]
      const loserSn3      = loserPair.season_number
      const loserTag3     = loserPair.team_type === "trio" ? "Trio" : "Duo"
      const loserLabel3   = loserSn3 ? `S${loserSn3} ${loserTag3}` : loserTag3
      if (loserBdr && await claimAward(`duo_${fix.knockout_round}_loser`, fix.id)) {
        // Include sub (player3_id) for trio teams
        const loserPids3 = [loserPair.set1_player_id, loserPair.set2_player_id, loserPair.player3_id].filter(Boolean)
        for (const pid of loserPids3) {
          await upsertBdrForSource(pid, loserBdr, loserLabel3, loserSn3, `duo_s${loserSn3}_player_${pid}`)
        }
      }
      if (winnerBdr && await claimAward(`duo_${fix.knockout_round}_winner`, fix.id)) {
        const winnerSn3    = winnerPair.season_number
        const winnerTag3   = winnerPair.team_type === "trio" ? "Trio" : "Duo"
        const winnerLabel3 = winnerSn3 ? `S${winnerSn3} ${winnerTag3}` : winnerTag3
        // Include sub (player3_id) for trio teams
        const winnerPids3 = [winnerPair.set1_player_id, winnerPair.set2_player_id, winnerPair.player3_id].filter(Boolean)
        for (const pid of winnerPids3) {
          await upsertBdrForSource(pid, winnerBdr, winnerLabel3, winnerSn3, `duo_s${winnerSn3}_player_${pid}`)
        }
      }

      // Advance winner in bracket
      if (fix.knockout_round && fix.knockout_round !== "final") {
        const NEXT_ROUND = { r16: "qf", qf: "sf", sf: "final" }
        const nextRound  = NEXT_ROUND[fix.knockout_round]
        if (nextRound) {
          // odd match → fills home_pair_id, even match → fills away_pair_id
          const col           = fix.match_number % 2 !== 0 ? "home_pair_id" : "away_pair_id"
          const targetMatch   = Math.ceil(fix.match_number / 2)
          const seasonNumber  = homePair.season_number

          // WHERE checks both home AND away pair ids for season match so the
          // update works regardless of which slot was filled first.
          // Also handles fully-empty slots (both NULL) for the first winner placed.
          await q(`
            UPDATE duo_fixtures SET ${col} = $1
            WHERE knockout_round = $2
            AND match_number     = $3
            AND (
              home_pair_id IN (SELECT id FROM duo_pairs WHERE season_number = $4)
              OR away_pair_id IN (SELECT id FROM duo_pairs WHERE season_number = $4)
              OR (home_pair_id IS NULL AND away_pair_id IS NULL)
            )
          `, [winnerPairId, nextRound, targetMatch, seasonNumber])
        }
      }

      // Final: trophies + golden boot
      if (fix.knockout_round === "final") {
        const seasonNum = homePair.season_number
        await reconcileTrophyRoster({
          sourceKey:    `duo_champion_s${seasonNum}`,
          trophyColumn: "trophy10_count",
          playerIds:    [winnerPair.set1_player_id, winnerPair.set2_player_id].filter(Boolean),
          seasonNumber: seasonNum,
        })
        const duoWinnerNamesRes = await query(
          "SELECT name FROM players WHERE id = ANY($1::int[])",
          [[winnerPair.set1_player_id, winnerPair.set2_player_id].filter(Boolean)]
        )
        await updateSeasonRecord(seasonNum, { duo_winner: duoWinnerNamesRes.rows.map(r => r.name).join(" & ") })
        await query(`
          INSERT INTO app_settings (key, value) VALUES ($1, $2)
          ON CONFLICT (key) DO UPDATE SET value = $2
        `, [`duo_champion_completed_at_${seasonNum}`, new Date().toISOString()])

        // ── Trigger celebration card ──────────────────────────────────────────
        const p1 = (await q(`SELECT name, avatar_url AS "avatarUrl" FROM players WHERE id=$1`, [winnerPair.set1_player_id])).rows[0]
        const p2 = (await q(`SELECT name, avatar_url AS "avatarUrl" FROM players WHERE id=$1`, [winnerPair.set2_player_id])).rows[0]
        await saveActiveCelebration("duo", {
          p1Name: p1?.name, p1Avatar: p1?.avatarUrl,
          p2Name: p2?.name, p2Avatar: p2?.avatarUrl,
        })

        const gbRes = await q(`
          SELECT mr.player_id, SUM(mr.player_score) AS goals
          FROM match_records mr
          WHERE mr.match_type = 'duo' AND mr.season_number = $1
          GROUP BY mr.player_id ORDER BY goals DESC LIMIT 1
        `, [seasonNum])
        const topScorer = gbRes.rows[0]
        if (topScorer?.goals > 0) {
          // Trio Tour Golden Boot = 15 BDR; Duo Tour = 10 BDR
          const isTrio  = winnerPair.team_type === "trio"
          const gbBdr   = isTrio ? 15 : 10
          const gbLabel = `S${seasonNum} ${isTrio ? "Trio" : "Duo"} Golden Boot`
          await upsertBdrForSource(topScorer.player_id, gbBdr, gbLabel, seasonNum, `duo_golden_boot_s${seasonNum}_player_${topScorer.player_id}`)
          await awardOrReassignTrophy({
            sourceKey:    `duo_golden_boot_s${seasonNum}`,
            trophyColumn: "trophy11_count",
            playerId:     topScorer.player_id,
            seasonNumber: seasonNum,
          })
        }
      }
    })

    res.json({ success: true, winnerPairId })
  } catch (err) { next(err) }
})


export default router