import express from "express"
import compression from "compression"
import cors from "cors"
import dotenv from "dotenv"
import { createServer } from "http"
import { Server as SocketIOServer } from "socket.io"
dotenv.config()

import authRoutes     from "./routes/auth.js"
import teamRoutes     from "./routes/teams.js"
import playerRoutes   from "./routes/players.js"
import recordRoutes   from "./routes/records.js"
import fixtureRoutes  from "./routes/fixtures.js"
import tradeRoutes    from "./routes/trades.js"
import lineupRoutes   from "./routes/lineup.js"
import favoriteRoutes from "./routes/favorites.js"
import uclRoutes      from "./routes/ucl.js"
import weeklyRoutes      from "./routes/weekly.js"
import revolutionRoutes  from "./routes/revolution.js"
import scoutingRoutes    from "./routes/scouting.js"
import uclKnockoutRoutes from "./routes/uclKnockout.js"
import teamKnockoutRoutes from "./routes/teamKnockout.js"
import auctionRoutes     from "./routes/auction.js"
import auctionTargetRoutes from "./routes/auctionTargets.js"
import auctionIntelRoutes  from "./routes/auctionIntel.js"
import winrateRoutes       from "./routes/winrate.js"
import calendarRoutes      from "./routes/calendar.js"
import teamTrophyRoutes    from "./routes/teamTrophies.js"
import duoRoutes            from "./routes/duo.js"
import specialEditionRoutes from "./routes/specialEditions.js"
import uploadRoutes         from "./routes/upload.js"
import trendingRoutes      from "./routes/trending.js"
import powerRankingRoutes  from "./routes/powerRankings.js"
import seasonSummaryRoutes from "./routes/seasonSummaries.js"
import finalsSetsRoutes    from "./routes/finalsSets.js"
import { setSocketServer } from "./services/socket.js"
import { errorHandler } from "./middleware/errorHandler.js"
import { query } from "./db/pool.js"
import { recalcMarketValue } from "./services/marketValue.js"
import { authenticate, adminOnly } from "./middleware/auth.js"

const app  = express()
const PORT = process.env.PORT || 3001

// ── Middleware ────────────────────────────────────────────────────────────────
app.use(compression({
  level: 9,        // maximum gzip compression (default is 6)
  threshold: 512,  // compress responses > 512 bytes (default is 1kb)
}))
app.use(cors({
  origin:      process.env.CLIENT_URL || "http://localhost:5173",
  credentials: true,
}))
app.use(express.json({ limit: "10mb" }))
app.use(express.urlencoded({ limit: "10mb", extended: true }))

// Request logger (dev only)
if (process.env.NODE_ENV === "development") {
  app.use((req, _res, next) => {
    console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`)
    next()
  })
}

// ── Routes ────────────────────────────────────────────────────────────────────
app.use("/api/auth",     authRoutes)
app.use("/api/teams",    teamRoutes)
app.use("/api/players",  playerRoutes)
app.use("/api/records",  recordRoutes)
app.use("/api/fixtures", fixtureRoutes)
app.use("/api/trades",   tradeRoutes)
app.use("/api/lineups",  lineupRoutes)
app.use("/api/favorites", favoriteRoutes)
app.use("/api/ucl",    uclRoutes)
app.use("/api/weekly",       weeklyRoutes)
app.use("/api/revolution",   revolutionRoutes)
app.use("/api/scouting",     scoutingRoutes)
app.use("/api/ucl-knockout", uclKnockoutRoutes)
app.use("/api/team-knockout", teamKnockoutRoutes)
app.use("/api/auction",         auctionRoutes)
app.use("/api/auction-targets", auctionTargetRoutes)
app.use("/api/auction-intel",   auctionIntelRoutes)
app.use("/api/winrate",         winrateRoutes)
app.use("/api/calendar",        calendarRoutes)
app.use("/api/team-trophies",   teamTrophyRoutes)
app.use("/api/duo",              duoRoutes)
app.use("/api/special-editions", specialEditionRoutes)
app.use("/api/upload", uploadRoutes)
app.use("/api/trending",       trendingRoutes)
app.use("/api/power-rankings", powerRankingRoutes)
app.use("/api/season-summaries", seasonSummaryRoutes)
app.use("/api/finals-sets",     finalsSetsRoutes)

// GET /api/settings
app.get("/api/settings", async (_req, res) => {
  try {
    const result = await query("SELECT key, value FROM app_settings")
    const settings = Object.fromEntries(result.rows.map(r => [r.key, r.value]))
    res.json(settings)
  } catch (err) {
    res.json({ current_season: "1" })
  }
})

// PATCH /api/settings
app.patch("/api/settings", authenticate, adminOnly, async (req, res) => {
  try {
    const { key, value } = req.body
    await query(
      "INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2",
      [key, String(value)]
    )
    res.json({ key, value })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.post("/admin/recalc-mv", authenticate, adminOnly, async (req, res) => {
  try {
    const idsRes = await query(`
      SELECT DISTINCT id FROM (
        SELECT player_id AS id FROM match_records
        UNION
        SELECT opponent_id FROM match_records
      ) sub
    `)
    const ids = idsRes.rows.map(r => r.id)
    for (const id of ids) await recalcMarketValue(id)
    res.json({ success: true, updated: ids.length, message: `Recalculated MV for ${ids.length} players` })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// ── League Info ────────────────────────────────────────────────────────────────
// Ensure table exists (not in base migrate.js)
;(async () => {
  try {
    await query(`
      CREATE TABLE IF NOT EXISTS league_info (
        id         SERIAL PRIMARY KEY,
        title      TEXT NOT NULL,
        content    TEXT,
        sort_order INT DEFAULT 0,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `)
  } catch (e) { console.error("[league_info] migration:", e.message) }

// ── player_tournament_history ─────────────────────────────────────────────────
try {
  await query(`
    CREATE TABLE IF NOT EXISTS player_tournament_history (
      id              SERIAL PRIMARY KEY,
      player_id       INT  NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      tournament_type TEXT NOT NULL,
      category        TEXT NOT NULL,
      key             TEXT NOT NULL,
      count           INT  NOT NULL DEFAULT 0,
      UNIQUE(player_id, tournament_type, category, key)
    )
  `)
} catch (e) { console.error("[tournament_history] migration:", e.message) }

// ── Revolution tournament tables ──────────────────────────────────────────────
try {
  await query(`
    CREATE TABLE IF NOT EXISTS revolution_tournaments (
      id           SERIAL PRIMARY KEY,
      name         TEXT NOT NULL,
      status       TEXT NOT NULL DEFAULT 'setup',
      total_rounds INT,
      player_count INT,
      created_at   TIMESTAMPTZ DEFAULT NOW()
    )
  `)
  await query(`
    CREATE TABLE IF NOT EXISTS revolution_players (
      id            SERIAL PRIMARY KEY,
      tournament_id INT NOT NULL REFERENCES revolution_tournaments(id) ON DELETE CASCADE,
      player_id     INT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      seed          INT,
      UNIQUE(tournament_id, player_id)
    )
  `)
  await query(`
    CREATE TABLE IF NOT EXISTS revolution_matches (
      id               SERIAL PRIMARY KEY,
      tournament_id    INT NOT NULL REFERENCES revolution_tournaments(id) ON DELETE CASCADE,
      round            INT NOT NULL,
      match_order      INT NOT NULL,
      player1_id       INT REFERENCES players(id),
      player2_id       INT REFERENCES players(id),
      winner_id        INT REFERENCES players(id),
      status           TEXT NOT NULL DEFAULT 'pending',
      player1_score    INT,
      player2_score    INT,
      match_record_id  INT REFERENCES match_records(id),
      is_walkover      BOOLEAN DEFAULT FALSE
    )
  `)
  await query(`CREATE INDEX IF NOT EXISTS idx_rev_matches_tourn ON revolution_matches(tournament_id)`)
  await query(`CREATE INDEX IF NOT EXISTS idx_rev_players_tourn ON revolution_players(tournament_id)`)
} catch (e) { console.error("[revolution-tables] migration:", e.message) }

// ── Missing column migrations ─────────────────────────────────────────────────
try {
  await query(`ALTER TABLE revolution_matches ADD COLUMN IF NOT EXISTS is_walkover BOOLEAN DEFAULT FALSE`)
  await query(`ALTER TABLE revolution_matches ADD COLUMN IF NOT EXISTS match_order INT`)
  await query(`ALTER TABLE match_records ADD COLUMN IF NOT EXISTS is_walkover BOOLEAN DEFAULT FALSE`)
  await query(`ALTER TABLE teams ADD COLUMN IF NOT EXISTS championship_pts INT DEFAULT 0`)
  await query(`ALTER TABLE teams ADD COLUMN IF NOT EXISTS revolution_pts INT DEFAULT 0`)
  await query(`ALTER TABLE trade_requests ADD COLUMN IF NOT EXISTS rejection_reason TEXT`)
  await query(`ALTER TABLE trade_requests ADD COLUMN IF NOT EXISTS team_resolved_at TIMESTAMPTZ`)
  await query(`ALTER TABLE trade_requests ADD COLUMN IF NOT EXISTS team_reviewed_by INT REFERENCES users(id)`)
  await query(`ALTER TABLE auction_sessions ADD COLUMN IF NOT EXISTS thunder_to TEXT`)
  await query(`ALTER TABLE auction_sessions ADD COLUMN IF NOT EXISTS thunder_from TEXT`)
  await query(`ALTER TABLE auction_sessions ADD COLUMN IF NOT EXISTS is_thunder BOOLEAN DEFAULT FALSE`)
  await query(`ALTER TABLE auction_sessions ADD COLUMN IF NOT EXISTS reveal_total_index INT DEFAULT 0`)
  await query(`ALTER TABLE auction_sessions ADD COLUMN IF NOT EXISTS thunder_reveal_count INT DEFAULT 0`)
  await query(`ALTER TABLE auction_sessions ADD COLUMN IF NOT EXISTS last_thunder_reveal_index INT DEFAULT 0`)
  await query(`ALTER TABLE auction_sessions ADD COLUMN IF NOT EXISTS has_entered BOOLEAN DEFAULT FALSE`)
  await query(`ALTER TABLE ucl_fixtures ADD COLUMN IF NOT EXISTS is_walkover BOOLEAN DEFAULT FALSE`)
  await query(`ALTER TABLE weekly_tournament_matches ADD COLUMN IF NOT EXISTS match_order INT`)
  // auction_sessions
  await query(`ALTER TABLE auction_sessions ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ`)
  // auction_pool
  await query(`ALTER TABLE auction_pool ADD COLUMN IF NOT EXISTS round_seen INT DEFAULT 1`)
  await query(`ALTER TABLE auction_pool ADD COLUMN IF NOT EXISTS skipped_at TIMESTAMPTZ`)
  // auction_sales
  await query(`ALTER TABLE auction_sales ADD COLUMN IF NOT EXISTS price INT`)
  await query(`ALTER TABLE auction_sales ADD COLUMN IF NOT EXISTS round INT DEFAULT 1`)
  await query(`ALTER TABLE auction_sales ADD COLUMN IF NOT EXISTS rtm_used BOOLEAN DEFAULT FALSE`)
  await query(`ALTER TABLE auction_sales ADD COLUMN IF NOT EXISTS rtm_team_id INT`)
  await query(`ALTER TABLE auction_sales ADD COLUMN IF NOT EXISTS sold_at TIMESTAMPTZ DEFAULT NOW()`)
} catch (e) { console.error("[missing columns] migration:", e.message) }

// ── Status constraint fixes ───────────────────────────────────────────────────
try {
  await query(`ALTER TABLE revolution_tournaments DROP CONSTRAINT IF EXISTS revolution_tournaments_status_check`)
  await query(`ALTER TABLE revolution_tournaments ADD CONSTRAINT revolution_tournaments_status_check CHECK (status IN ('setup', 'draw', 'active', 'completed', 'cancelled'))`)
} catch (e) { console.error("[revolution-constraint] migration:", e.message) }

try {
  await query(`ALTER TABLE weekly_tournaments DROP CONSTRAINT IF EXISTS weekly_tournaments_status_check`)
  await query(`ALTER TABLE weekly_tournaments ADD CONSTRAINT weekly_tournaments_status_check CHECK (status IN ('setup', 'draw', 'active', 'completed', 'cancelled'))`)
} catch (e) { console.error("[weekly-constraint] migration:", e.message) }

try {
  await query(`ALTER TABLE revolution_matches DROP CONSTRAINT IF EXISTS revolution_matches_status_check`)
  await query(`ALTER TABLE revolution_matches ADD CONSTRAINT revolution_matches_status_check CHECK (status IN ('pending', 'active', 'completed', 'cancelled', 'walkover', 'bye'))`)
} catch (e) { console.error("[revolution-matches-constraint] migration:", e.message) }

try {
  await query(`ALTER TABLE weekly_tournament_matches DROP CONSTRAINT IF EXISTS weekly_tournament_matches_status_check`)
  await query(`ALTER TABLE weekly_tournament_matches ADD CONSTRAINT weekly_tournament_matches_status_check CHECK (status IN ('pending', 'active', 'completed', 'cancelled', 'walkover', 'bye'))`)
} catch (e) { console.error("[weekly-matches-constraint] migration:", e.message) }

// ── Season Summary tables ─────────────────────────────────────────────────────
try {
  await query(`
    CREATE TABLE IF NOT EXISTS season_player_summaries (
      id             SERIAL PRIMARY KEY,
      player_id      INT  NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      season_number  INT  NOT NULL,
      summary_text   TEXT NOT NULL,
      win_rate       NUMERIC(5,2) DEFAULT 0,
      generated_by   TEXT DEFAULT 'template',
      generated_at   TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE(player_id, season_number)
    )
  `)
  await query(`CREATE INDEX IF NOT EXISTS idx_sps_player ON season_player_summaries(player_id)`)
  await query(`CREATE INDEX IF NOT EXISTS idx_sps_season ON season_player_summaries(season_number)`)
  await query(`
    CREATE TABLE IF NOT EXISTS season_team_summaries (
      id             SERIAL PRIMARY KEY,
      team_id        INT  NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
      season_number  INT  NOT NULL,
      summary_text   TEXT NOT NULL,
      win_rate       NUMERIC(5,2) DEFAULT 0,
      generated_by   TEXT DEFAULT 'template',
      generated_at   TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE(team_id, season_number)
    )
  `)
  await query(`CREATE INDEX IF NOT EXISTS idx_sts_team   ON season_team_summaries(team_id)`)
  await query(`CREATE INDEX IF NOT EXISTS idx_sts_season ON season_team_summaries(season_number)`)
} catch (e) { console.error("[season-summaries] migration:", e.message) }

// ── New feature tables ────────────────────────────────────────────────────────
try {
  await query(`CREATE TABLE IF NOT EXISTS player_profile_views (
    id         SERIAL PRIMARY KEY,
    player_id  INT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    viewed_at  TIMESTAMPTZ DEFAULT NOW()
  )`)
  await query(`CREATE INDEX IF NOT EXISTS idx_profile_views_player ON player_profile_views(player_id)`)
  await query(`CREATE INDEX IF NOT EXISTS idx_profile_views_time   ON player_profile_views(viewed_at)`)
  await query(`CREATE TABLE IF NOT EXISTS weekly_power_rankings (
    id           SERIAL PRIMARY KEY,
    week_start   DATE NOT NULL,
    week_end     DATE NOT NULL,
    player_id    INT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    rank         INT NOT NULL,
    prev_rank    INT,
    points       INT NOT NULL DEFAULT 0,
    wins         INT NOT NULL DEFAULT 0,
    draws        INT NOT NULL DEFAULT 0,
    losses       INT NOT NULL DEFAULT 0,
    matches      INT NOT NULL DEFAULT 0,
    created_at   TIMESTAMPTZ DEFAULT NOW()
  )`)
  await query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_wpr_unique ON weekly_power_rankings(week_start, player_id)`)
} catch (e) { console.error("[new features] migration:", e.message) }
})()

app.get("/api/league-info", async (_req, res) => {
  try {
    const result = await query("SELECT * FROM league_info ORDER BY sort_order ASC, id ASC")
    res.json(result.rows)
  } catch (err) { res.status(500).json({ error: err.message }) }
})
app.post("/api/league-info", authenticate, adminOnly, async (req, res) => {
  try {
    const { title, content, sortOrder } = req.body
    const result = await query(
      "INSERT INTO league_info (title, content, sort_order) VALUES ($1,$2,$3) RETURNING *",
      [title, content, sortOrder ?? 0]
    )
    res.status(201).json(result.rows[0])
  } catch (err) { res.status(500).json({ error: err.message }) }
})
app.patch("/api/league-info/:id", authenticate, adminOnly, async (req, res) => {
  try {
    const { title, content, sortOrder } = req.body
    const result = await query(
      "UPDATE league_info SET title=$1, content=$2, sort_order=$3 WHERE id=$4 RETURNING *",
      [title, content, sortOrder ?? 0, req.params.id]
    )
    res.json(result.rows[0])
  } catch (err) { res.status(500).json({ error: err.message }) }
})
app.delete("/api/league-info/:id", authenticate, adminOnly, async (req, res) => {
  try {
    await query("DELETE FROM league_info WHERE id=$1", [req.params.id])
    res.json({ deleted: true })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.use((_req, res) => res.status(404).json({ error: "Route not found" }))
app.use(errorHandler)

const httpServer = createServer(app)
const io = new SocketIOServer(httpServer, {
  cors: {
    origin: process.env.CLIENT_URL || "http://localhost:5173",
    credentials: true,
  },
})
setSocketServer(io)
io.on("connection", (socket) => {
  if (process.env.NODE_ENV === "development") console.log(`[socket] client connected: ${socket.id}`)
})

httpServer.listen(PORT, () => {
  console.log(`\n🚀 Server running on port ${PORT}`)
  console.log(`   Env: ${process.env.NODE_ENV || "development"}`)
  console.log(`   DB:  ${process.env.DATABASE_URL ? "connected" : "⚠️  DATABASE_URL not set"}`)
  console.log(`   WebSocket: ready`)
})