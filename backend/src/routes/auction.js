import { Router } from "express"
import { z } from "zod"
import { query } from "../db/pool.js"
import { authenticate, adminOnly } from "../middleware/auth.js"
import { broadcastAuctionUpdate } from "../services/socket.js"

const router = Router()

const STARTING_BID = 25

async function getCurrentSeason() {
  const r = await query("SELECT value FROM app_settings WHERE key = 'current_season'")
  return parseInt(r.rows[0]?.value || "1")
}

// Fetches the full live auction state — shared by GET /current (for the
// initial page load / fallback polling) and the WebSocket broadcast that
// fires after every mutation, so both paths always return the identical
// shape and can never drift apart.
async function getFullAuctionState() {
  const sessionRes = await query(`
    SELECT
      s.id, s.season_number AS "seasonNumber", s.status, s.round,
      s.budget_per_team AS "budgetPerTeam",
      s.team_ids AS "teamIds",
      s.current_player_id AS "currentPlayerId",
      s.current_bid AS "currentBid",
      s.current_bidder_team_id AS "currentBidderTeamId",
      s.is_thunder AS "isThunder", s.thunder_from AS "thunderFrom", s.thunder_to AS "thunderTo",
      s.has_entered AS "hasEntered", s.version, s.timer_started_at AS "timerStartedAt",
           p.name AS "currentPlayerName", p.alias AS "currentPlayerAlias",
           p.grade AS "currentPlayerGrade", p.bdr_points AS "currentPlayerBdrPoints",
           p.market_value AS "currentPlayerMarketValue",
           p.avatar_url AS "currentPlayerAvatarUrl",
           p.avatar_bg_url AS "currentPlayerAvatarBgUrl",
           p.avatar_id AS "currentPlayerAvatarId",
           ap.card_type AS "currentPlayerCardType", ap.prev_team_id AS "currentPlayerPrevTeamId",
           t.name AS "currentBidderTeamName"
    FROM auction_sessions s
    LEFT JOIN players p ON s.current_player_id = p.id
    LEFT JOIN auction_pool ap ON ap.session_id = s.id AND ap.player_id = s.current_player_id
    LEFT JOIN teams t ON s.current_bidder_team_id = t.id
    WHERE s.status != 'completed'
    ORDER BY s.id DESC LIMIT 1
  `)
  const session = sessionRes.rows[0]
  if (!session) return { session: null }

  const poolRes = await query(`
    SELECT ap.id, ap.player_id AS "playerId", p.name, p.alias, p.grade,
           p.bdr_points AS "bdrPoints", p.market_value AS "marketValue",
           p.form,
           ap.card_type AS "cardType",
           ap.prev_team_id AS "prevTeamId", ap.status, ap.round_seen AS "roundSeen"
    FROM auction_pool ap JOIN players p ON ap.player_id = p.id
    WHERE ap.session_id = $1
    ORDER BY p.name
  `, [session.id])

  const salesRes = await query(`
    SELECT s.id, s.player_id AS "playerId", p.name AS "playerName",
           s.team_id AS "teamId", t.name AS "teamName", s.price, s.round, s.rtm_used AS "rtmUsed", s.rtm_team_id AS "rtmTeamId"
    FROM auction_sales s
    JOIN players p ON s.player_id = p.id
    JOIN teams t ON s.team_id = t.id
    WHERE s.session_id = $1
    ORDER BY s.sold_at DESC
  `, [session.id])

  // When team_ids is set, filter to exactly those teams.
  // When team_ids is NULL (sessions created before team selection was saved),
  // fall back to teams with budget > 0 — non-participating teams were set to
  // budget=0 during build-pool, so this correctly excludes them.
  // team_ids is aliased as "teamIds" in the SELECT — use that camelCase key.
  // It may be a native JS array (if column is int[]/jsonb) or a JSON string (text column).
  const rawTeamIds = session.teamIds
  const parsedTeamIds = rawTeamIds
    ? (Array.isArray(rawTeamIds) ? rawTeamIds : JSON.parse(rawTeamIds))
    : null

  const teamIdsFilter = parsedTeamIds && parsedTeamIds.length > 0
    ? `WHERE t.id = ANY(ARRAY[${parsedTeamIds.map(Number).join(",")}]::int[])`
    : "WHERE t.budget > 0"

  const teamsRes = await query(`
    SELECT t.id, t.name, t.budget, t.logo_url AS "logoUrl",
      t.predecessor_team_id AS "predecessorTeamId",
      COALESCE(
        json_agg(json_build_object('id', p.id, 'name', p.name) ORDER BY p.name)
        FILTER (WHERE p.id IS NOT NULL),
        '[]'
      ) AS captains
    FROM teams t
    LEFT JOIN players p ON p.team_id = t.id AND p.is_captain = true
    ${teamIdsFilter}
    GROUP BY t.id, t.name, t.budget, t.logo_url, t.predecessor_team_id
    ORDER BY t.name
  `)

  const retentionsRes = await query(`
    SELECT r.id, r.team_id AS "teamId", r.player_id AS "playerId", p.name AS "playerName", r.price
    FROM auction_retentions r JOIN players p ON r.player_id = p.id
    WHERE r.session_id = $1
  `, [session.id])

  // Recent bid-by-bid history for whoever's currently up — this is what
  // lets every connected screen detect bidding wars/fightbacks/intruders
  // identically, since it's the same shared, persisted history rather
  // than each screen's own incomplete local memory.
  let recentBids = []
  if (session.currentPlayerId) {
    const bidLogRes = await query(`
      SELECT bl.id, bl.team_id AS "teamId", t.name AS "teamName", bl.amount, bl.created_at AS "createdAt"
      FROM auction_bid_log bl JOIN teams t ON bl.team_id = t.id
      WHERE bl.session_id = $1 AND bl.player_id = $2
      ORDER BY bl.created_at DESC LIMIT 10
    `, [session.id, session.currentPlayerId])
    recentBids = bidLogRes.rows.reverse() // oldest-first, easier to detect patterns in order
  }

  return { session, pool: poolRes.rows, sales: salesRes.rows, teams: teamsRes.rows, retentions: retentionsRes.rows, recentBids }
}

// GET /api/auction/current — used for the initial page load, and as a
// low-frequency safety-net poll in case a client's WebSocket connection
// ever silently drops. No auth required (public view needs it).
router.get("/current", async (req, res, next) => {
  try {
    res.json(await getFullAuctionState())
  } catch (err) { next(err) }
})

// POST /api/auction/start — creates a new session shell. Nothing is
// released yet — retention happens first, while everyone still shows
// their real current team.
router.post("/start", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { budgetPerTeam, teamIds } = z.object({
      budgetPerTeam: z.number().int().positive().default(1100),
      teamIds: z.array(z.number().int().positive()).optional(),
    }).parse(req.body)
    const activeRes = await query("SELECT id FROM auction_sessions WHERE status != 'completed' LIMIT 1")
    if (activeRes.rows.length > 0) {
      return res.status(400).json({ error: "An auction is already in progress. Complete or delete it first." })
    }
    const season = await getCurrentSeason()
    const result = await query(
      "INSERT INTO auction_sessions (season_number, status, budget_per_team, team_ids) VALUES ($1, 'retention', $2, $3) RETURNING id",
      [season, budgetPerTeam, teamIds ?? null]
    )
    res.json({ sessionId: result.rows[0].id })
    broadcastAuctionUpdate(getFullAuctionState)
  } catch (err) { next(err) }
})

// POST /api/auction/retain — retain a player for a team at a fixed price.
// Max 2 per team, enforced here.
router.post("/retain", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { sessionId, teamId, playerId, price: submittedPrice } = z.object({
      sessionId: z.number().int(), teamId: z.number().int(),
      playerId: z.number().int(),
      price: z.number().int().min(0).optional(),
    }).parse(req.body)

    const countRes = await query("SELECT COUNT(*) FROM auction_retentions WHERE session_id=$1 AND team_id=$2", [sessionId, teamId])
    if (parseInt(countRes.rows[0].count) >= 2) {
      return res.status(400).json({ error: "This team has already retained the maximum of 2 players." })
    }

    const playerRes = await query("SELECT auction_price, market_value, base_value, team_id FROM players WHERE id=$1", [playerId])
    const p = playerRes.rows[0]

    // Use admin-submitted price; fall back to MAX(base_value, auction_price, market_value)
    const autoPrice = Math.max(p?.base_value || 0, p?.auction_price || 0, p?.market_value || 0)
    const price = (submittedPrice !== undefined && submittedPrice > 0) ? submittedPrice : autoPrice

    await query(
      "INSERT INTO auction_retentions (session_id, team_id, player_id, price) VALUES ($1,$2,$3,$4)",
      [sessionId, teamId, playerId, price]
    )
    await query("UPDATE players SET auction_price = $1 WHERE id = $2", [price, playerId])
    res.json({ success: true })
    broadcastAuctionUpdate(getFullAuctionState)
  } catch (err) {
    if (err.code === "23505") return res.status(400).json({ error: "This player is already retained." })
    next(err)
  }
})

router.delete("/retain/:id", authenticate, adminOnly, async (req, res, next) => {
  try {
    await query("DELETE FROM auction_retentions WHERE id = $1", [req.params.id])
    res.json({ success: true })
    broadcastAuctionUpdate(getFullAuctionState)
  } catch (err) { next(err) }
})

const GRADE_TO_CARD = { S: "purple", A: "gold", B: "silver", C: "silver" }

// POST /api/auction/pool/add — admin explicitly adds ONE existing player
// to this session's auction pool. Card tier is derived automatically from
// their grade (S→Purple, A→Gold, B/C→Silver) — never manually tagged.
// Captures their CURRENT team as prevTeamId for RTM/narrative use later,
// but does NOT release them yet — that happens in bulk when the auction
// actually starts, so admins can freely add/remove players beforehand.
router.post("/pool/add", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { sessionId, playerId } = z.object({ sessionId: z.number().int(), playerId: z.number().int() }).parse(req.body)

    const sessionRes = await query("SELECT status FROM auction_sessions WHERE id=$1", [sessionId])
    if (sessionRes.rows[0]?.status !== "retention") {
      return res.status(400).json({ error: "Can't add players once the auction has started — only during setup." })
    }

    const playerRes = await query("SELECT team_id, grade, is_captain FROM players WHERE id = $1", [playerId])
    const player = playerRes.rows[0]
    if (!player) return res.status(404).json({ error: "Player not found" })

    // Captains of PARTICIPATING teams cannot be auctioned.
    // Captains of NON-PARTICIPATING teams are free agents and CAN be auctioned.
    if (player.is_captain && player.team_id) {
      const sessionRes2 = await query("SELECT team_ids FROM auction_sessions WHERE id=$1", [sessionId])
      const rawTids = sessionRes2.rows[0]?.team_ids
      const teamIds = rawTids ? (Array.isArray(rawTids) ? rawTids : JSON.parse(rawTids)) : null
      if (!teamIds || teamIds.includes(player.team_id)) {
        return res.status(400).json({ error: "Captains of participating teams aren't auctioned." })
      }
    }

    const retainedRes = await query("SELECT 1 FROM auction_retentions WHERE session_id=$1 AND player_id=$2", [sessionId, playerId])
    if (retainedRes.rows.length > 0) return res.status(400).json({ error: "This player is already retained — can't also add them to the pool." })

    const cardType = GRADE_TO_CARD[player.grade] || "silver"

    // If the player's current team has a successor (relegated → promoted replacement),
    // use the successor team as prev_team_id so they get RTM/retention rights
    let effectivePrevTeamId = player.team_id
    if (player.team_id) {
      const succRes = await query("SELECT successor_team_id FROM teams WHERE id=$1", [player.team_id])
      effectivePrevTeamId = succRes.rows[0]?.successor_team_id ?? player.team_id
    }

    await query(
      "INSERT INTO auction_pool (session_id, player_id, card_type, prev_team_id, reveal_order) VALUES ($1,$2,$3,$4, floor(random()*100)::int)",
      [sessionId, playerId, cardType, effectivePrevTeamId]
    )
    res.json({ success: true, cardType })
    broadcastAuctionUpdate(getFullAuctionState)
  } catch (err) {
    if (err.code === "23505") return res.status(400).json({ error: "This player is already in the pool." })
    next(err)
  }
})

// DELETE /api/auction/pool/:id — remove a player from the pool before the
// auction has actually started (undo an add). Only allowed during the
// retention/prep phase — once the auction has started, the pool is
// locked and can't be edited.
router.delete("/pool/:id", authenticate, adminOnly, async (req, res, next) => {
  try {
    const poolEntryRes = await query("SELECT session_id FROM auction_pool WHERE id=$1", [req.params.id])
    const sessionId = poolEntryRes.rows[0]?.session_id
    if (sessionId) {
      const sessionRes = await query("SELECT status FROM auction_sessions WHERE id=$1", [sessionId])
      if (sessionRes.rows[0]?.status !== "retention") {
        return res.status(400).json({ error: "Can't remove players once the auction has started — only during setup." })
      }
    }
    const result = await query("DELETE FROM auction_pool WHERE id=$1 AND status='pending' RETURNING id", [req.params.id])
    if (result.rows.length === 0) return res.status(400).json({ error: "Can't remove a player who's already been put up for bidding or sold." })
    res.json({ success: true })
    broadcastAuctionUpdate(getFullAuctionState)
  } catch (err) { next(err) }
})

// POST /api/auction/build-pool — finalizes whoever the admin has already
// explicitly added to the pool (via /pool/add) and genuinely releases
// them (team_id = NULL), moving the session to 'active' so bidding can
// begin. Does not add anyone new itself — that's /pool/add's job.
router.post("/build-pool", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { sessionId } = z.object({ sessionId: z.number().int() }).parse(req.body)

    const sessionRes = await query("SELECT * FROM auction_sessions WHERE id = $1", [sessionId])
    if (!sessionRes.rows[0]) return res.status(404).json({ error: "Session not found" })
    if (sessionRes.rows[0].status !== "retention") {
      return res.status(400).json({ error: "This auction has already been started." })
    }

    const poolCountRes = await query("SELECT COUNT(*) FROM auction_pool WHERE session_id = $1", [sessionId])
    if (parseInt(poolCountRes.rows[0].count) === 0) {
      return res.status(400).json({ error: "Add at least one player to the pool before starting." })
    }

    // Players are assigned to their new team_id immediately when sold in the auction.
    // Reset auction_price for all pool players at the start.
    await query(
      `UPDATE players SET auction_price = 0
       WHERE id IN (SELECT player_id FROM auction_pool WHERE session_id = $1)`,
      [sessionId]
    )

    // Set budget only for participating teams. Non-participating teams get 0.
    const session = sessionRes.rows[0]
    const rawIds = session.team_ids
    const participatingTeamIds = rawIds
      ? (Array.isArray(rawIds) ? rawIds : JSON.parse(rawIds))
      : null

    if (participatingTeamIds && participatingTeamIds.length > 0) {
      // Reset all teams to 0 first
      await query("UPDATE teams SET budget = 0")
      // Then set budget only for participating teams
      const idList = participatingTeamIds.map(Number)
      await query(
        `UPDATE teams SET budget = $1 WHERE id = ANY(ARRAY[${idList.join(",")}]::int[])`,
        [session.budget_per_team]
      )
    } else {
      // No team selection made — apply to all teams (backward compatible)
      await query("UPDATE teams SET budget = $1", [session.budget_per_team])
    }

    await query(`
      UPDATE teams t SET budget = budget - COALESCE((
        SELECT SUM(r.price) FROM auction_retentions r
        WHERE r.session_id = $1 AND r.team_id = t.id
      ), 0)
    `, [sessionId])

    await query("UPDATE auction_sessions SET status = 'active', version = version + 1 WHERE id = $1", [sessionId])

    res.json({ success: true, poolCount: parseInt(poolCountRes.rows[0].count) })
    broadcastAuctionUpdate(getFullAuctionState)
  } catch (err) { next(err) }
})

// POST /api/auction/next-player — puts a player up for bidding. If no
// playerId is given, randomly draws one from the pending pool — matching
// the original app's behavior exactly (admin never hand-picks who's next,
// clicking "Start Auction" just draws randomly each time). Resets the live
// bid state to the starting bid, no bidder yet. Also decides here (once,
// server-side) whether this reveal is a "thunder" upgrade — this involves
// randomness, so it must be decided in exactly one place and shared via
// GET /current, never re-rolled independently by each viewer's browser
// (which would show different effects to different people for the same
// player).
router.post("/next-player", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { sessionId, playerId: requestedPlayerId } = z.object({
      sessionId: z.number().int(),
      playerId: z.number().int().optional(),
    }).parse(req.body)

    let poolEntry
    if (requestedPlayerId != null) {
      const poolRes = await query("SELECT * FROM auction_pool WHERE session_id=$1 AND player_id=$2", [sessionId, requestedPlayerId])
      poolEntry = poolRes.rows[0]
    } else {
      const poolRes = await query(
        "SELECT * FROM auction_pool WHERE session_id=$1 AND status='pending' ORDER BY reveal_order ASC NULLS LAST LIMIT 1",
        [sessionId]
      )
      poolEntry = poolRes.rows[0]
    }
    if (!poolEntry || poolEntry.status !== "pending") {
      return res.status(400).json({ error: "No player available to put up for bidding." })
    }
    const playerId = poolEntry.player_id

    const sessionRes = await query("SELECT * FROM auction_sessions WHERE id=$1", [sessionId])
    const session = sessionRes.rows[0]
    const newRevealIndex = session.reveal_total_index + 1

    // Use the player's auction_price as base bid; fall back to global STARTING_BID
    const playerRes = await query("SELECT auction_price FROM players WHERE id=$1", [playerId])
    const playerAuctionPrice = playerRes.rows[0]?.auction_price
    const startingBid = (playerAuctionPrice && playerAuctionPrice > 0) ? playerAuctionPrice : STARTING_BID

    const cardType = poolEntry.card_type
    const canThunder = cardType === "gold" || cardType === "purple"
    const isThunder =
      canThunder &&
      session.thunder_reveal_count < 4 &&
      newRevealIndex > 5 &&
      (newRevealIndex - session.last_thunder_reveal_index) > 5 &&
      Math.random() < 0.45

    let thunderFrom = null, thunderTo = null
    if (isThunder) {
      if (cardType === "gold") { thunderFrom = "silver"; thunderTo = "gold" }
      else { [thunderFrom, thunderTo] = Math.random() < 0.5 ? ["silver", "purple"] : ["gold", "purple"] }
    }

    await query(
      `UPDATE auction_sessions SET
         current_player_id=$1, current_bid=$2, current_bidder_team_id=NULL,
         reveal_total_index=$3,
         thunder_reveal_count = thunder_reveal_count + $4,
         last_thunder_reveal_index = CASE WHEN $4=1 THEN $3 ELSE last_thunder_reveal_index END,
         is_thunder=$5, thunder_from=$6, thunder_to=$7,
         timer_started_at = NULL
      , version = version + 1 WHERE id=$8`,
      [playerId, startingBid, newRevealIndex, isThunder ? 1 : 0, isThunder, thunderFrom, thunderTo, sessionId]
    )
    res.json({ success: true, playerId })
    broadcastAuctionUpdate(getFullAuctionState)
  } catch (err) { next(err) }
})

// POST /api/auction/team-bid — a team owner bids for their own team.
// Separate from /bid (admin-only). Team owners can only bid for themselves.
// If the bid amount is no longer higher than the current bid (someone else
// just bid), returns 409 with the current real bid so the frontend can
// prompt: "Someone just bid ₹X — do you still want to bid ₹Y?"
router.post("/team-bid", authenticate, async (req, res, next) => {
  try {
    if (req.user.role !== "team_owner") {
      return res.status(403).json({ error: "Only team owners can use this endpoint." })
    }
    const teamId = req.user.teamId
    if (!teamId) {
      return res.status(403).json({ error: "Your account is not associated with a team." })
    }

    const { sessionId, amount } = z.object({
      sessionId: z.number().int(),
      amount:    z.number().int().positive(),
    }).parse(req.body)

    const sessionRes = await query(
      "SELECT current_bid, current_player_id, status FROM auction_sessions WHERE id=$1",
      [sessionId]
    )
    const session = sessionRes.rows[0]
    if (!session) return res.status(404).json({ error: "Auction session not found." })
    if (session.status !== "active") return res.status(400).json({ error: "Auction is not currently active." })
    if (!session.current_player_id) return res.status(400).json({ error: "No player is currently up for bidding." })

    // Stale bid check — return current real price so frontend can re-prompt
    if (amount <= session.current_bid) {
      return res.status(409).json({
        error: `Someone just bid ₹${session.current_bid}. Your bid of ₹${amount} is no longer valid.`,
        currentBid: session.current_bid,
      })
    }

    const teamRes = await query("SELECT budget FROM teams WHERE id=$1", [teamId])
    if (!teamRes.rows[0]) return res.status(404).json({ error: "Team not found." })
    if (amount > teamRes.rows[0].budget) {
      return res.status(400).json({ error: `Insufficient budget. Your team only has ₹${teamRes.rows[0].budget} remaining.` })
    }

    await query(
      "UPDATE auction_sessions SET current_bid=$1, current_bidder_team_id=$2, timer_started_at=$3, version = version + 1 WHERE id=$4",
      [amount, teamId, new Date(), sessionId]
    )
    await query(
      "INSERT INTO auction_bid_log (session_id, player_id, team_id, amount) VALUES ($1,$2,$3,$4)",
      [sessionId, session.current_player_id, teamId, amount]
    )

    res.json({ success: true, currentBid: amount })
    broadcastAuctionUpdate(getFullAuctionState)
  } catch (err) { next(err) }
})

// POST /api/auction/bid — a team places a bid on the current player.
router.post("/bid", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { sessionId, teamId, amount } = z.object({
      sessionId: z.number().int(), teamId: z.number().int(), amount: z.number().int().positive(),
    }).parse(req.body)

    const sessionRes = await query("SELECT current_bid, current_player_id FROM auction_sessions WHERE id=$1", [sessionId])
    const session = sessionRes.rows[0]
    if (!session?.current_player_id) return res.status(400).json({ error: "No player is currently up for bidding." })
    if (amount <= session.current_bid) return res.status(400).json({ error: `Bid must be higher than the current ₹${session.current_bid}.` })

    const teamRes = await query("SELECT budget FROM teams WHERE id=$1", [teamId])
    if (amount > teamRes.rows[0].budget) return res.status(400).json({ error: "This team doesn't have enough budget for that bid." })

    await query("UPDATE auction_sessions SET current_bid=$1, current_bidder_team_id=$2, timer_started_at = $3, version = version + 1 WHERE id=$4", [amount, teamId, new Date(), sessionId])
    await query(
      "INSERT INTO auction_bid_log (session_id, player_id, team_id, amount) VALUES ($1,$2,$3,$4)",
      [sessionId, session.current_player_id, teamId, amount]
    )
    res.json({ success: true })
    broadcastAuctionUpdate(getFullAuctionState)
  } catch (err) { next(err) }
})

// POST /api/auction/sell — finalizes the sale of the current player.
// Normally sells to the current highest bidder at the current bid — but
// RTM can change who actually wins and at what price (the previous team
// matching, or the original bidder raising their final offer), so both
// are optionally overridable. Immediately assigns the real player to the
// real team and deducts the real budget — live, not batched.
router.post("/sell", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { sessionId, rtmUsed, overrideTeamId, overridePrice, rtmTeamId } = z.object({
      sessionId: z.number().int(),
      rtmUsed: z.boolean().default(false),
      overrideTeamId: z.number().int().optional(),
      overridePrice: z.number().int().positive().optional(),
      rtmTeamId: z.number().int().optional(), // team that triggered RTM (may differ from buyer)
    }).parse(req.body)

    // ── RTM limit check — a team can trigger RTM any number of times,
    //    but once they successfully BUY a player via RTM, they can't use it again ──
    if (rtmUsed && rtmTeamId) {
      const rtmCountRes = await query(
        "SELECT COUNT(*)::int AS count FROM auction_sales WHERE session_id=$1 AND rtm_team_id=$2",
        [sessionId, rtmTeamId]
      )
      if (rtmCountRes.rows[0].count >= 1) {
        return res.status(400).json({ error: "This team has already used their RTM — once a player is bought via RTM, it cannot be used again." })
      }
    }
    const sessionRes = await query("SELECT * FROM auction_sessions WHERE id=$1", [sessionId])
    const session = sessionRes.rows[0]
    if (!session?.current_player_id || !session.current_bidder_team_id) {
      return res.status(400).json({ error: "No active bid to sell." })
    }

    const finalTeamId = overrideTeamId ?? session.current_bidder_team_id
    const finalPrice  = overridePrice ?? session.current_bid

    const teamRes = await query("SELECT budget FROM teams WHERE id=$1", [finalTeamId])
    if (!teamRes.rows[0]) return res.status(400).json({ error: "Winning team not found." })
    if (finalPrice > teamRes.rows[0].budget) return res.status(400).json({ error: "That team doesn't have enough budget for this price." })

    await query(
      "INSERT INTO auction_sales (session_id, player_id, team_id, price, round, rtm_used, rtm_team_id) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      // rtm_team_id only set when prev team actually buys via RTM (prevTeamWins)
      // If they triggered RTM but declined, rtmTeamId is still passed but we only
      // count it when finalTeamId === rtmTeamId (prev team actually matched and bought)
      [sessionId, session.current_player_id, finalTeamId, finalPrice, session.round, rtmUsed, rtmUsed && rtmTeamId && finalTeamId === rtmTeamId ? rtmTeamId : null]
    )
    await query("UPDATE auction_pool SET status='sold' WHERE session_id=$1 AND player_id=$2", [sessionId, session.current_player_id])
    await query("UPDATE players SET team_id=$1, auction_price=$2 WHERE id=$3", [finalTeamId, finalPrice, session.current_player_id])
    await query("UPDATE teams SET budget = budget - $1 WHERE id=$2", [finalPrice, finalTeamId])
    await query("UPDATE auction_sessions SET current_player_id=NULL, current_bid=NULL, current_bidder_team_id=NULL, version = version + 1 WHERE id=$1", [sessionId])

    res.json({ success: true })
    broadcastAuctionUpdate(getFullAuctionState)
  } catch (err) { next(err) }
})

// POST /api/auction/mark-unsold — no bids came in for the current player.
router.post("/mark-unsold", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { sessionId } = z.object({ sessionId: z.number().int() }).parse(req.body)
    const sessionRes = await query("SELECT current_player_id, round FROM auction_sessions WHERE id=$1", [sessionId])
    const session = sessionRes.rows[0]
    if (!session?.current_player_id) return res.status(400).json({ error: "No player is currently up." })

    const unsoldStatus = session.round === 1 ? "unsold_r1" : "unsold_r2"
    await query("UPDATE auction_pool SET status=$1, skipped_at=NOW() WHERE session_id=$2 AND player_id=$3", [unsoldStatus, sessionId, session.current_player_id])
    await query("UPDATE auction_sessions SET current_player_id=NULL, current_bid=NULL, current_bidder_team_id=NULL, version = version + 1 WHERE id=$1", [sessionId])

    res.json({ success: true })
    broadcastAuctionUpdate(getFullAuctionState)
  } catch (err) { next(err) }
})

// POST /api/auction/advance-round — carries round-1-unsold players into
// round 2 as fresh pending pool entries.
router.post("/advance-round", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { sessionId } = z.object({ sessionId: z.number().int() }).parse(req.body)
    const result = await query(
      "UPDATE auction_pool SET status='pending', round_seen=2 WHERE session_id=$1 AND status='unsold_r1' RETURNING id",
      [sessionId]
    )
    // Assign fresh random reveal_order for round 2 players (continuing from max of round 1)
    await query(`
      UPDATE auction_pool ap
      SET reveal_order = sub.rn
      FROM (
        SELECT id,
          (SELECT COALESCE(MAX(reveal_order), 0) FROM auction_pool WHERE session_id = $1)
          + ROW_NUMBER() OVER (ORDER BY random()) AS rn
        FROM auction_pool
        WHERE session_id = $1 AND round_seen = 2 AND status = 'pending'
      ) sub
      WHERE ap.id = sub.id
    `, [sessionId])
    await query("UPDATE auction_sessions SET round=2, version = version + 1 WHERE id=$1", [sessionId])
    res.json({ success: true, playersCarriedOver: result.rows.length })
    broadcastAuctionUpdate(getFullAuctionState)
  } catch (err) { next(err) }
})

// POST /api/auction/complete — closes out the session.
router.post("/complete", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { sessionId } = z.object({ sessionId: z.number().int() }).parse(req.body)
    await query("UPDATE auction_sessions SET status='completed', completed_at=NOW(), version = version + 1 WHERE id=$1", [sessionId])
    res.json({ success: true })
    broadcastAuctionUpdate(getFullAuctionState)
  } catch (err) { next(err) }
})

// POST /api/auction/set-bidder — corrects who's currently marked as the
// leading bidder, WITHOUT changing the current bid amount (unlike a real
// bid, which must be higher than the current price). A correction tool
// for when the wrong team gets marked as leading by mistake.
router.post("/set-bidder", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { sessionId, teamId } = z.object({ sessionId: z.number().int(), teamId: z.number().int() }).parse(req.body)
    const sessionRes = await query("SELECT current_player_id FROM auction_sessions WHERE id=$1", [sessionId])
    if (!sessionRes.rows[0]?.current_player_id) return res.status(400).json({ error: "No player is currently up for bidding." })
    await query("UPDATE auction_sessions SET current_bidder_team_id=$1, version = version + 1 WHERE id=$2", [teamId, sessionId])
    res.json({ success: true })
    broadcastAuctionUpdate(getFullAuctionState)
  } catch (err) { next(err) }
})

// POST /api/auction/reduce-bid — decreases the current bid by ₹5, floored
// at the starting bid. A correction tool for a bid entered too high.
// POST /api/auction/extra-time — gives 30 more seconds on the shared
// countdown by shifting timer_started_at back 30s, since every screen
// computes its remaining time from that single timestamp now (not a
// local per-client counter). Purely dramatic, same as the timer itself.
router.post("/extra-time", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { sessionId } = z.object({ sessionId: z.number().int() }).parse(req.body)
    await query(
      "UPDATE auction_sessions SET timer_started_at = COALESCE(timer_started_at, NOW()) + INTERVAL '30 seconds', version = version + 1 WHERE id=$1",
      [sessionId]
    )
    res.json({ success: true })
    broadcastAuctionUpdate(getFullAuctionState)
  } catch (err) { next(err) }
})

router.post("/reduce-bid", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { sessionId } = z.object({ sessionId: z.number().int() }).parse(req.body)
    const sessionRes = await query("SELECT current_bid, current_player_id FROM auction_sessions WHERE id=$1", [sessionId])
    const session = sessionRes.rows[0]
    if (!session?.current_player_id) return res.status(400).json({ error: "No player is currently up for bidding." })
    if (session.current_bid <= STARTING_BID) return res.status(400).json({ error: `Can't go below the starting bid of ₹${STARTING_BID}.` })
    await query("UPDATE auction_sessions SET current_bid = current_bid - 5, version = version + 1 WHERE id=$1", [sessionId])
    res.json({ success: true })
    broadcastAuctionUpdate(getFullAuctionState)
  } catch (err) { next(err) }
})

// POST /api/auction/undo-last-sale — reverses the most recent action
// (sale OR skip) for this session. Compares the latest sale's sold_at
// with the latest skipped player's skipped_at to determine which happened
// last, then undoes that one.
router.post("/undo-last-sale", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { sessionId } = z.object({ sessionId: z.number().int() }).parse(req.body)

    // Get the most recent sale
    const lastSaleRes = await query(
      "SELECT * FROM auction_sales WHERE session_id=$1 ORDER BY sold_at DESC LIMIT 1",
      [sessionId]
    )
    const lastSale = lastSaleRes.rows[0]

    // Get the most recently skipped player (skipped_at may be NULL for old entries)
    const lastSkipRes = await query(
      "SELECT * FROM auction_pool WHERE session_id=$1 AND status IN ('unsold_r1','unsold_r2') ORDER BY skipped_at DESC NULLS LAST LIMIT 1",
      [sessionId]
    )
    const lastSkip = lastSkipRes.rows[0]

    if (!lastSale && !lastSkip) return res.status(400).json({ error: "Nothing to undo." })

    // Pick whichever happened most recently.
    // If skipped_at is NULL (old entry skipped before this feature), undo the skip only
    // if there's no sale at all — otherwise we can't tell order, so undo the sale.
    const undoSkip = lastSkip && (
      !lastSale ||
      (lastSkip.skipped_at && new Date(lastSkip.skipped_at) > new Date(lastSale.sold_at))
    )

    if (undoSkip) {
      // Undo a skip — restore player to pending and bring back as current
      await query(
        "UPDATE auction_pool SET status='pending', skipped_at=NULL WHERE session_id=$1 AND player_id=$2",
        [sessionId, lastSkip.player_id]
      )
      // If another player is currently being bid on, put them back to pending first
      const curSession = await query("SELECT current_player_id FROM auction_sessions WHERE id=$1", [sessionId])
      if (curSession.rows[0]?.current_player_id && curSession.rows[0].current_player_id !== lastSkip.player_id) {
        await query(
          "UPDATE auction_pool SET status='pending' WHERE session_id=$1 AND player_id=$2",
          [sessionId, curSession.rows[0].current_player_id]
        )
        await query("DELETE FROM auction_bid_log WHERE session_id=$1 AND player_id=$2", [sessionId, curSession.rows[0].current_player_id])
      }
      await query(
        "UPDATE auction_sessions SET current_player_id=$1, current_bid=$2, current_bidder_team_id=NULL, timer_started_at=NULL, version = version + 1 WHERE id=$3",
        [lastSkip.player_id, STARTING_BID, sessionId]
      )
      res.json({ success: true, restoredAsCurrent: true, undidSkip: true })
    } else {
      // Undo a sale — refund budget, remove from sales, restore to current.
      // Restore player's team_id to their pre-auction team (stored in auction_pool.prev_team_id).
      await query("UPDATE teams SET budget = budget + $1 WHERE id=$2", [lastSale.price, lastSale.team_id])
      await query(
        `UPDATE players SET team_id = ap.prev_team_id, auction_price = 0
         FROM auction_pool ap
         WHERE players.id = $1 AND ap.session_id = $2 AND ap.player_id = $1`,
        [lastSale.player_id, sessionId]
      )
      await query("UPDATE auction_pool SET status='pending' WHERE session_id=$1 AND player_id=$2", [sessionId, lastSale.player_id])
      await query("DELETE FROM auction_sales WHERE id=$1", [lastSale.id])
      await query("DELETE FROM auction_bid_log WHERE session_id=$1 AND player_id=$2", [sessionId, lastSale.player_id])

      // If another player is currently being bid on, put them back to pending first
      const curSession = await query("SELECT current_player_id FROM auction_sessions WHERE id=$1", [sessionId])
      if (curSession.rows[0]?.current_player_id && curSession.rows[0].current_player_id !== lastSale.player_id) {
        await query(
          "UPDATE auction_pool SET status='pending' WHERE session_id=$1 AND player_id=$2",
          [sessionId, curSession.rows[0].current_player_id]
        )
        await query("DELETE FROM auction_bid_log WHERE session_id=$1 AND player_id=$2", [sessionId, curSession.rows[0].current_player_id])
      }

      await query(
        "UPDATE auction_sessions SET current_player_id=$1, current_bid=$2, current_bidder_team_id=NULL, timer_started_at=NULL, version = version + 1 WHERE id=$3",
        [lastSale.player_id, STARTING_BID, sessionId]
      )
      res.json({ success: true, restoredAsCurrent: true, undidSkip: false })
    }

    broadcastAuctionUpdate(getFullAuctionState, { skipReveal: true })
  } catch (err) { next(err) }
})


// PATCH /api/auction/:sessionId/team-ids — updates which teams participate
// in an existing session. Useful when team_ids was NULL due to a prior bug.
router.patch("/:sessionId/team-ids", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { teamIds } = z.object({
      teamIds: z.array(z.number().int().positive()),
    }).parse(req.body)
    await query(
      "UPDATE auction_sessions SET team_ids = $1 WHERE id = $2",
      [teamIds, req.params.sessionId]
    )
    res.json({ success: true })
    broadcastAuctionUpdate(getFullAuctionState)
  } catch (err) { next(err) }
})

// DELETE /api/auction/:sessionId — abandons an auction entirely and lets
// a new one start. During retention this is a simple delete (nothing
// real has happened yet). Once live, it first REVERSES every sale
// recorded so far — refunding each team's spent budget and un-assigning
// every sold player — before deleting, so nothing is left corrupted
// (a team stuck with the wrong budget, a player stuck assigned to a
// deleted auction). Retentions/pool/sales all cascade-delete via schema.
router.delete("/:sessionId", authenticate, adminOnly, async (req, res, next) => {
  try {
    const sessionRes = await query("SELECT status FROM auction_sessions WHERE id=$1", [req.params.sessionId])
    if (!sessionRes.rows[0]) return res.status(404).json({ error: "Session not found" })

    if (sessionRes.rows[0].status === "active") {
      const salesRes = await query("SELECT * FROM auction_sales WHERE session_id=$1", [req.params.sessionId])
      for (const sale of salesRes.rows) {
        await query("UPDATE teams SET budget = budget + $1 WHERE id=$2", [sale.price, sale.team_id])
        // Restore player's team_id to their pre-auction team (stored in auction_pool.prev_team_id)
        await query(
          `UPDATE players SET team_id = ap.prev_team_id, auction_price = 0
           FROM auction_pool ap
           WHERE players.id = $1 AND ap.session_id = $2 AND ap.player_id = $1`,
          [sale.player_id, req.params.sessionId]
        )
      }
    }

    await query("DELETE FROM auction_sessions WHERE id=$1", [req.params.sessionId])
    res.json({ success: true })
    broadcastAuctionUpdate(getFullAuctionState)
  } catch (err) { next(err) }
})

// POST /api/auction/enter — marks that the admin has actually entered the
// live auction (clicked "Enter Auction"), as opposed to the raw 'active'
// status which flips true the moment the pool is built, before anyone's
// necessarily started running it. This is what the public dashboard
// banner actually watches, so it doesn't show "live now" during that gap.
router.post("/enter", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { sessionId } = z.object({ sessionId: z.number().int() }).parse(req.body)
    await query("UPDATE auction_sessions SET has_entered=true, version = version + 1 WHERE id=$1", [sessionId])
    res.json({ success: true })
    broadcastAuctionUpdate(getFullAuctionState)
  } catch (err) { next(err) }
})

// POST /api/auction/leave — the counterpart to /enter: flips has_entered
// back off when the admin explicitly navigates away from the auction
// page, so the public dashboard banner disappears the moment nobody's
// actually managing it anymore, rather than staying "live" indefinitely
// just because someone entered it once.
router.post("/leave", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { sessionId } = z.object({ sessionId: z.number().int() }).parse(req.body)
    await query("UPDATE auction_sessions SET has_entered=false, version = version + 1 WHERE id=$1", [sessionId])
    res.json({ success: true })
    broadcastAuctionUpdate(getFullAuctionState)
  } catch (err) { next(err) }
})

// POST /api/auction/migrate-team-ids — ONE-TIME migration endpoint.
// Moves any players still sitting in next_team_id (from a completed auction
// run before the team_id-direct fix) into team_id immediately, then clears
// next_team_id. Safe to call more than once — subsequent calls are a no-op.
router.post("/migrate-team-ids", authenticate, adminOnly, async (req, res, next) => {
  try {
    const migrateRes = await query(
      `UPDATE players SET team_id = next_team_id WHERE next_team_id IS NOT NULL`
    )
    const clearRes = await query(`UPDATE players SET next_team_id = NULL`)
    res.json({
      success: true,
      playersUpdated: migrateRes.rowCount,
      message: `Migrated ${migrateRes.rowCount} player(s) from next_team_id → team_id.`,
    })
  } catch (err) { next(err) }
})

// POST /api/auction/bid/quick — the "+₹5" quick-bid button. Unlike /bid
// (which takes a specific target amount computed by the browser), this
// increments the price atomically on the server itself: "add ₹5 to
// whatever the real current price is, at the exact moment this request
// is processed." This makes it immune to network reordering — two rapid
// clicks sent in one order can still arrive at the server in a different
// order, and a client-computed target amount can end up too low by the
// time it's actually processed. An atomic server-side increment has no
// such problem, since each request just adds ₹5 to the true live price
// whenever it happens to run, regardless of arrival order.
router.post("/bid/quick", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { sessionId, teamId } = z.object({ sessionId: z.number().int(), teamId: z.number().int() }).parse(req.body)

    const result = await query(`
      UPDATE auction_sessions
      SET current_bid = current_bid + 5, current_bidder_team_id = $1, version = version + 1
      WHERE id = $2
        AND current_player_id IS NOT NULL
        AND (current_bid + 5) <= (SELECT budget FROM teams WHERE id = $1)
      RETURNING current_bid
    `, [teamId, sessionId])

    if (result.rows.length === 0) {
      return res.status(400).json({ error: "Can't bid — no player up, or this team can't afford ₹5 more right now." })
    }

    await query(
      "INSERT INTO auction_bid_log (session_id, player_id, team_id, amount) SELECT $1, current_player_id, $2, $3 FROM auction_sessions WHERE id=$1",
      [sessionId, teamId, result.rows[0].current_bid]
    )

    res.json({ success: true, currentBid: result.rows[0].current_bid })
    broadcastAuctionUpdate(getFullAuctionState)
  } catch (err) { next(err) }
})

// GET /api/auction/price-history/:playerId
// Returns historical auction sale prices for a player across past sessions.
router.get("/price-history/:playerId", async (req, res, next) => {
  try {
    const result = await query(`
      SELECT
        s.price,
        s.sold_at AS "soldAt",
        t.name    AS "teamName",
        sess.season_number AS "seasonNumber"
      FROM auction_sales s
      JOIN teams t              ON t.id   = s.team_id
      JOIN auction_sessions sess ON sess.id = s.session_id
      WHERE s.player_id = $1
      ORDER BY s.sold_at DESC
      LIMIT 5
    `, [req.params.playerId])
    res.json(result.rows)
  } catch (err) { next(err) }
})

// ── POST /api/auction/succession — link relegated team to new team ────────────
router.post("/succession", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { relegatedTeamId, newTeamId } = z.object({
      relegatedTeamId: z.number().int(),
      newTeamId:       z.number().int(),
    }).parse(req.body)

    // Set successor on relegated team, predecessor on new team
    await query("UPDATE teams SET successor_team_id=$1 WHERE id=$2",   [newTeamId,       relegatedTeamId])
    await query("UPDATE teams SET predecessor_team_id=$1 WHERE id=$2", [relegatedTeamId, newTeamId])

    res.json({ success: true })
  } catch (err) { next(err) }
})

// ── DELETE /api/auction/succession/:newTeamId — remove succession link ────────
router.delete("/succession/:newTeamId", authenticate, adminOnly, async (req, res, next) => {
  try {
    const newTeamId = parseInt(req.params.newTeamId)
    const predRes = await query("SELECT predecessor_team_id FROM teams WHERE id=$1", [newTeamId])
    const relegatedTeamId = predRes.rows[0]?.predecessor_team_id
    if (relegatedTeamId) {
      await query("UPDATE teams SET successor_team_id=NULL WHERE id=$1",   [relegatedTeamId])
    }
    await query("UPDATE teams SET predecessor_team_id=NULL WHERE id=$1", [newTeamId])
    res.json({ success: true })
  } catch (err) { next(err) }
})

// ── GET /api/auction/succession — get all active succession links ─────────────
router.get("/succession", authenticate, adminOnly, async (req, res, next) => {
  try {
    const { rows } = await query(`
      SELECT
        t1.id AS relegated_id,   t1.name AS relegated_name,
        t2.id AS new_team_id,    t2.name AS new_team_name
      FROM teams t1
      JOIN teams t2 ON t2.id = t1.successor_team_id
      WHERE t1.successor_team_id IS NOT NULL
    `)
    res.json(rows)
  } catch (err) { next(err) }
})

export default router