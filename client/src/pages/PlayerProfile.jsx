import { useState } from "react"
import { useParams, useNavigate, useSearchParams } from "react-router-dom"
import { ArrowLeft, Trophy, ImageIcon, Crown, UserRound, Pencil } from "lucide-react"
import Layout from "../components/layout/Layout"
import Loading from "../components/common/Loading"
import AvatarPicker from "../components/player/AvatarPicker"
import ImageUpload from "../components/admin/ImageUpload"
import { usePlayer, usePlayerPerformanceZones } from "../lib/queries"
import { useQueryClient } from "@tanstack/react-query"
import { useTeamColor, readableTeamColor } from "../lib/teamColor"
import { getAvatarById } from "../lib/avatars"
import { cn } from "../lib/utils"
import { useCachedImage } from "../hooks/useCachedImage"
import ballondorTrophy    from "../../images/ballondor.png"
import teamLeagueTrophy   from "../../images/Team League.png"
import weeklyTrophy       from "../../images/Weekly.png"
import uclTrophy          from "../../images/ucl.png"
import goldenBootTrophy   from "../../images/Golden Boot.png"
import teamLeagueGBTrophy from "../../images/team league_gb.png"
import uclGBTrophy        from "../../images/ucl_gb.png"
import revolutionTrophy   from "../../images/revolution.png"
import europaTrophy       from "../../images/europa.png"
import duoTrophy          from "../../images/duo.png"
import duoBootTrophy      from "../../images/duoboot.png"
import championshipTrophy  from "../../images/championship.png"
import weekBestTrophy      from "../../images/weektrophy.png"

const FormDot = ({ result }) => {
  const cls = { W: "bg-emerald-500", D: "bg-amber-400", L: "bg-rose-500" }
  return (
    <div className="flex flex-col items-center gap-1">
      <span className={cn("w-4 h-4 rounded-full", cls[result] || "bg-slate-600")} />
      <span className={cn(
        "text-xs font-bold",
        result === "W" ? "text-emerald-400" : result === "D" ? "text-amber-400" : "text-rose-400"
      )}>{result}</span>
    </div>
  )
}


function PlayerSquadCard({ player, canUpload }) {
  const qc = useQueryClient()
  const cachedImage = useCachedImage(player.imageUrl)

  return (
    <div className="card overflow-hidden">
      <div className="flex items-center gap-2 px-5 py-4 border-b border-surface-border">
        <ImageIcon className="w-4 h-4 text-accent" />
        <h2 className="text-base font-semibold text-white">Player squad</h2>
      </div>

      <div className="p-5">
        {player.imageUrl ? (
          cachedImage ? (
            <img
              src={cachedImage}
              alt={player.name}
              className="w-full aspect-[20/9] object-cover rounded-xl border border-surface-border"
            />
          ) : (
            <div className="w-full aspect-[20/9] rounded-xl border border-surface-border bg-pitch-800 animate-pulse" />
          )
        ) : (
          <div className={cn(
            "w-full aspect-[20/9] rounded-xl border-2 border-dashed border-surface-border flex flex-col items-center justify-center gap-2",
            player.grade === "S" ? "bg-gold/10" : "bg-pitch-800"
          )}>
            <div className={cn(
              "w-16 h-16 rounded-2xl flex items-center justify-center text-2xl font-extrabold",
              player.grade === "S"
                ? "bg-gold/20 text-gold border-2 border-gold/40"
                : "bg-accent/20 text-accent border-2 border-accent/30"
            )}>
              {player.name?.split(" ").map(n => n[0]).join("")}
            </div>
            <p className="text-xs text-slate-500 mt-2">No squad image uploaded</p>
          </div>
        )}

        <div className="mt-4">
          <p className="text-sm font-semibold text-white">{player.name}</p>
          {player.alias && <p className="text-xs text-slate-500">"{player.alias}"</p>}
        </div>

        {/* Upload section — visible to admin or the player's own team */}
        {canUpload && (
          <div className="mt-4 pt-4 border-t border-surface-border flex flex-col items-center">
            <ImageUpload
              player={{ id: player.id, imageUrl: player.imageUrl || null }}
              onSuccess={() => {
                qc.invalidateQueries({ queryKey: ["players", String(player.id)] })
                qc.invalidateQueries({ queryKey: ["players"] })
              }}
            />
          </div>
        )}
      </div>
    </div>
  )
}

import HeadToHead from "../components/player/HeadToHead"
import SeasonSummary from "../components/player/SeasonSummary"
import TournamentHistory from "../components/player/TournamentHistory"
import FormHeatmap from "../components/player/FormHeatmap"

// Record a profile view once per browser per player per 7 days
function recordProfileView(playerId) {
  try {
    const key      = `pv_${playerId}`
    const stored   = localStorage.getItem(key)
    const sevenDays = 7 * 24 * 60 * 60 * 1000
    if (stored && Date.now() - parseInt(stored) < sevenDays) return
    // Not viewed recently — record it
    import("../lib/api").then(({ default: api }) => {
      api.post(`/trending/view/${playerId}`).catch(() => {})
    })
    localStorage.setItem(key, String(Date.now()))
  } catch {}
}
import PerformanceZones from "../components/dashboard/PerformanceZones"
import PercentileDashboard from "../components/player/PercentileDashboard"
import AISeasonSummary from "../components/player/AISeasonSummary"
import { useAuthStore } from "../store/authStore"

function TrophyCase({ player }) {
  const trophies = [
    { image: ballondorTrophy,    label: "Ballon d'Or",             count: player.trophy1Count ?? 0 },
    { image: teamLeagueTrophy,   label: "Auction Tour",             count: player.trophy2Count ?? 0 },
    { image: uclTrophy,          label: "Solo Tour",                     count: player.trophy4Count ?? 0 },
    { image: weeklyTrophy,       label: "Weekend Tour",                  count: player.trophy3Count ?? 0 },
    { image: revolutionTrophy,   label: "Quick Tour",              count: player.trophy8Count  ?? 0 },
    { image: europaTrophy,        label: "Europa",                  count: player.trophy9Count  ?? 0 },
    { image: duoTrophy,           label: "Duo Tournament",          count: player.trophy10Count ?? 0 },
    { image: goldenBootTrophy,    label: "Weekly Golden Boot",      count: player.trophy5Count  ?? 0 },
    { image: teamLeagueGBTrophy,  label: "League Golden Boot",      count: player.trophy6Count  ?? 0 },
    { image: uclGBTrophy,         label: "UCL Golden Boot",         count: player.trophy7Count  ?? 0 },
    { image: duoBootTrophy,        label: "Duo Golden Boot",         count: player.trophy11Count ?? 0 },
    // Championship trophy hidden
    { image: weekBestTrophy,       label: "Week Best Player",         count: player.trophy13Count ?? 0 },
  ]
  const total = trophies.reduce((a, t) => a + t.count, 0)
  return (
    <div className="card overflow-hidden">
      <div className="flex items-center justify-between px-5 py-4 border-b border-surface-border">
        <div className="flex items-center gap-2">
          <Trophy className="w-4 h-4 text-gold" />
          <h2 className="text-base font-semibold text-white">Trophies</h2>
        </div>
        {total > 0 && <span className="text-xs font-bold text-gold bg-gold/10 border border-gold/25 px-2.5 py-1 rounded-full">{total} total</span>}
      </div>
      <div className="p-5 grid grid-cols-2 sm:grid-cols-4 gap-4">
        {trophies.map((t, i) => (
          <div key={i} className={cn("flex items-center gap-3 rounded-xl p-4 border transition-all", t.count > 0 ? "bg-pitch-800 border-surface-border" : "bg-pitch-900/30 border-surface-border/30 opacity-40")}>
            <img src={t.image} alt={t.label} className="w-10 h-10 object-contain flex-shrink-0" />
            <div>
              <p className={cn("text-2xl font-extrabold font-mono", t.count > 0 ? "text-white" : "text-slate-600")}>{t.count}</p>
              <p className="text-xs text-slate-500">{t.label}</p>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

export default function PlayerProfile() {
  const { id }   = useParams()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const showAuctionDelta = ["team", "admin"].includes(searchParams.get("ctx"))
  const authUser = useAuthStore(s => s.user)
  const isAdmin  = authUser?.role === "admin"
  const { data: player, isLoading, isError } = usePlayer(id)
  const teamColor = useTeamColor(player?.teamLogo)
  const teamTextColor = readableTeamColor(teamColor)
  const presetAvatar = getAvatarById(player?.avatarId)

  // Cache Supabase URLs locally — preset (bundled) images are non-https so
  // useCachedImage returns them as-is immediately with no async work.
  const rawAvatarThumb = player?.avatarUrl   || presetAvatar?.thumb || null
  const rawAvatarBg    = player?.avatarBgUrl || presetAvatar?.bg    || null
  const avatarThumb    = useCachedImage(rawAvatarThumb)
  const avatarBg       = useCachedImage(rawAvatarBg)

  const [pickerOpen, setPickerOpen] = useState(false)

  if (isLoading) return <Layout><Loading /></Layout>
  if (isError || !player) return <Layout><div className="text-center py-20 text-slate-400">Player not found.</div></Layout>

  // Record view — once per browser per 7 days
  recordProfileView(player.id)
  if (isError || !player) return (
    <Layout>
      <div className="flex flex-col items-center justify-center h-64 gap-3">
        <p className="text-slate-400">Player not found.</p>
        <button onClick={() => navigate(-1)} className="text-accent text-sm hover:underline">
          Go back
        </button>
      </div>
    </Layout>
  )

  const delta = player.isCaptain ? 0 : player.marketValue - player.auctionPrice

  const allHistory = player.matchHistory || []

  return (
    <Layout backgroundImage={avatarBg}>
      <button
        onClick={() => navigate(-1)}
        className="flex items-center gap-2 text-slate-400 hover:text-white text-sm font-medium mb-5 transition-colors"
      >
        <ArrowLeft className="w-4 h-4" /> Back
      </button>

      {/* ── Hero ── */}
      <div className="relative rounded-2xl overflow-hidden border border-surface-border mb-6">
        {/* Mobile only — full-page bg is hidden below sm, so the hero gets
            its own boxed-in copy of the character image instead */}
        {avatarBg && (
          <div className="sm:hidden">
            <div
              className="absolute inset-0 bg-cover bg-top"
              style={{ backgroundImage: `url(${avatarBg})` }}
            />
            <div className="absolute inset-0 bg-pitch-900/70" />
          </div>
        )}
        <div className="absolute inset-0 bg-gradient-to-br from-pitch-800 via-pitch-800 to-pitch-700"
          style={avatarBg ? { opacity: 0.45 } : undefined}
        />
        <div className={cn("absolute inset-0",
          player.grade === "S"
            ? "bg-[radial-gradient(ellipse_at_top_right,rgba(245,158,11,0.12),transparent_60%)]"
            : "bg-[radial-gradient(ellipse_at_top_right,rgba(16,185,129,0.10),transparent_60%)]"
        )} />

        <div className="relative px-6 py-8 sm:px-10">
          <div className="flex flex-col sm:flex-row sm:items-center gap-6">
            <div className="flex items-start gap-4">
              <button
                onClick={() => setPickerOpen(true)}
                className="group relative w-16 h-16 sm:w-20 sm:h-20 rounded-2xl flex-shrink-0 overflow-hidden border border-surface-border bg-pitch-800 flex items-center justify-center"
                title="Choose avatar"
              >
                {avatarThumb ? (
                  <img src={avatarThumb} alt={player.name} className="w-full h-full object-cover" />
                ) : (
                  <UserRound className="w-7 h-7 text-slate-600" />
                )}
                <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                  <Pencil className="w-5 h-5 text-white" />
                </div>
              </button>
              <div>
              <div className="flex items-center gap-2">
                <h1 className="text-2xl font-extrabold text-white mb-1">{player.name}</h1>
                {player.isCaptain && <Crown className="w-5 h-5 text-gold flex-shrink-0" />}
              </div>
              {player.alias && (
                <p className="text-slate-400 text-sm mb-1">"{player.alias}"</p>
              )}
              {player.team && (
                <span
                  className={cn(
                    "inline-flex items-center gap-1.5 text-xs font-bold tracking-wide rounded-lg px-3 py-1.5 mt-1 border",
                    !teamColor && "text-accent bg-accent/10 border-accent/25"
                  )}
                  style={teamColor ? {
                    color: teamTextColor,
                    background: `linear-gradient(90deg, rgba(${teamColor.css},0.16), rgba(${teamColor.css},0.05))`,
                    borderColor: `rgba(${teamColor.css},0.4)`,
                    boxShadow: `0 0 14px rgba(${teamColor.css},0.15)`,
                  } : undefined}
                >
                  {player.team}
                </span>
              )}
            </div>
            </div>

            {player.form?.length > 0 && (
              <div className="sm:ml-auto">
                <p className="text-xs text-slate-500 uppercase tracking-widest mb-2 font-semibold">
                  Recent form
                </p>
                <div className="flex items-end gap-3">
                  {player.form.map((r, i) => <FormDot key={i} result={r} />)}
                </div>
              </div>
            )}
          </div>

          <div className="grid grid-cols-3 gap-3 mt-6">
            {[
              {
                label: "Auction price",
                value: player.isCaptain ? "CAP" : player.auctionPrice,
                cls: player.isCaptain ? "text-gold" : undefined,
              },
              {
                label: "Market value",
                value: player.marketValue,
                cls: player.grade === "S" ? "text-gold" : "text-accent",
              },
              { label: "BDR points", value: player.bdrPoints?.toLocaleString() ?? "—" },
            ].map(({ label, value, cls }) => (
              <div key={label} className="bg-pitch-800/60 border border-surface-border rounded-xl px-5 py-3 text-center">
                <p className="text-xs text-slate-500 mb-1">{label}</p>
                <p className={cn("text-xl font-extrabold font-mono", cls || "text-white")}>{value}</p>
              </div>
            ))}
          </div>



          {showAuctionDelta && !player.isCaptain && (
            <div className="flex items-center gap-3 mt-4">
              <span className={cn(
                "text-sm font-semibold font-mono px-3 py-1 rounded-lg border",
                delta > 0  ? "text-emerald-400 bg-emerald-400/10 border-emerald-400/25"
                : delta < 0 ? "text-rose-400 bg-rose-400/10 border-rose-400/25"
                : "text-slate-400 bg-surface-border border-surface-border"
              )}>
                {delta > 0 ? "+" : ""}{delta} from auction
              </span>
            </div>
          )}
          {player.isCaptain && (
            <div className="flex items-center gap-2 mt-4">
              <span className="text-sm font-semibold font-mono px-3 py-1 rounded-lg border text-gold bg-gold/10 border-gold/25 flex items-center gap-1.5">
                <Crown className="w-3.5 h-3.5" /> Team captain
              </span>
            </div>
          )}
        </div>
      </div>

      {/* ── Main grid ── */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">

        {/* Left — Match history + Head-to-head */}
        <div className="xl:col-span-2 space-y-6">
          <div className="card overflow-hidden">
            <div className="px-5 py-4 border-b border-surface-border">
              <h2 className="text-base font-semibold text-white">Match history</h2>
              {allHistory.length > 5 && (
                <p className="text-xs text-slate-500 mt-0.5">
                  Showing last 5 of {allHistory.length} matches
                </p>
              )}
            </div>

            {!allHistory.length ? (
              <div className="px-5 py-12 text-center text-slate-500 text-sm">
                No matches logged yet.
              </div>
            ) : (
              <div className="divide-y divide-surface-border/50">
                {allHistory.slice(0, 5).map(m => (
                  <div key={m.id}
                    className="flex items-center gap-4 px-5 py-3.5 hover:bg-surface-hover transition-colors">
                    <span className="text-xs text-slate-600 w-14 flex-shrink-0">
                      {m.date
                        ? new Date(m.date).toLocaleDateString("en-GB", { day: "numeric", month: "short" })
                        : "—"}
                    </span>
                    <div className="flex-1 min-w-0 flex items-center gap-2">
                      <span className="text-sm text-slate-300 truncate">vs {m.opponentName}</span>
                      {m.isWalkover ? (
                        <span className="text-xs font-bold text-orange-400 bg-orange-400/10 border border-orange-400/25 px-1.5 py-0.5 rounded flex-shrink-0">
                          WO
                        </span>
                      ) : m.playerScore !== null && m.playerScore !== undefined ? (
                        <span className="text-xs font-mono font-bold text-white px-1.5 py-0.5 rounded bg-pitch-800 border border-surface-border flex-shrink-0">
                          {m.playerScore}-{m.opponentScore}
                        </span>
                      ) : null}
                      {m.matchType && m.matchType !== "league" && (
                        <span className="text-xs text-slate-500 capitalize hidden sm:inline">
                          · {m.matchType.toUpperCase()}
                        </span>
                      )}
                    </div>
                    <span className={cn(
                      "text-xs font-bold px-2 py-0.5 rounded border flex-shrink-0",
                      m.isWalkoverGiven
                        ? "bg-orange-400/10 text-orange-400 border-orange-400/25"
                        : m.result === "win"  ? "bg-emerald-400/10 text-emerald-400 border-emerald-400/25"
                        : m.result === "draw" ? "bg-amber-400/10 text-amber-400 border-amber-400/25"
                        : "bg-rose-400/10 text-rose-400 border-rose-400/25"
                    )}>
                      {m.isWalkoverGiven ? "WO" : m.result.toUpperCase()}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <HeadToHead matchHistory={allHistory} />
        </div>

        {/* Right — Player squad, Season summary */}
        <div className="space-y-6">

          <PlayerSquadCard
            player={player}
            canUpload={true}
          />

          {/* Season summary */}
          <SeasonSummary player={player} />

          {/* Tournament history */}
          <TournamentHistory playerId={player.id} />

        </div>
      </div>

      {/* ── Match Activity — full width above percentile ── */}
      <div className="mt-6">
        <FormHeatmap playerId={player.id} seasonNumber={player.seasonNumber} />
      </div>

      {/* ── Percentile Rankings ── */}
      <div className="mt-6">
        <PercentileDashboard playerId={player.id} />
      </div>

      {/* ── AI Season Summary ── */}
      <div className="mt-6">
        <AISeasonSummary player={player} />
      </div>

      {/* ── Season Performance graph ── */}
      <div className="mt-6">
        <PerformanceZones playerId={player.id} />
      </div>

      {/* ── Trophies (full width row) ── */}
      <div className="mt-6">
        <TrophyCase player={player} />
      </div>

      {pickerOpen && (
        <AvatarPicker
          player={player}
          onClose={() => setPickerOpen(false)}
        />
      )}
    </Layout>
  )
}