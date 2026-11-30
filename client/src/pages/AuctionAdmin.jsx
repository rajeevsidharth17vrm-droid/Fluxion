import { useState, useRef, useEffect } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "react-router-dom"
import { ArrowLeft, Gavel, Trophy, Sparkles } from "lucide-react"
import { usePlayers } from "../lib/queries"
import { useQuery } from "@tanstack/react-query"
import { teamsApi } from "../lib/api"
import {
  useAuctionCurrent, useStartAuction, useRetainPlayer, useRemoveRetention,
  useAddToPool, useRemoveFromPool, useBuildAuctionPool, useNextAuctionPlayer, usePlaceBid, useSellPlayer,
  useMarkUnsold, useAdvanceAuctionRound, useCompleteAuction,
  useSetBidder, useReduceBid, useExtraTime, useUndoLastSale, useDeleteAuctionSession, useUpdateAuctionTeamIds, useEnterAuction, useLeaveAuction,
} from "../lib/queries"
import { cn } from "../lib/utils"
import { findMostExpensiveSale } from "../lib/auctionNarrative"
import { useAuctionReveal } from "../hooks/useAuctionReveal"
import { useAuctionTimer } from "../hooks/useAuctionTimer"
import { useBumpOnChange } from "../hooks/useBumpOnChange"
import TeamPanel from "../components/auction/TeamPanel"
import PoolPanel from "../components/auction/AuctionPoolPanel"
import { useAuctionSocket, setOptimisticBidFloor } from "../hooks/useAuctionSocket"
import api from "../lib/api"

const CARD_COLORS = { silver: "border-slate-400 text-slate-300", gold: "border-gold text-gold", purple: "border-purple-400 text-purple-300" }

function CallBanner({ callBanner }) {
  if (!callBanner) return null
  const styles = {
    "SOLD!":    "bg-rose-500/20 border-rose-500/50 text-rose-300",
    "2ND CALL": "bg-orange-500/20 border-orange-500/50 text-orange-300",
    "1ST CALL": "bg-amber-500/20 border-amber-500/50 text-amber-300",
  }
  return (
    <div className={cn(
      "text-center font-extrabold text-2xl py-3 px-6 rounded-xl border mb-3 tracking-widest animate-pulse",
      styles[callBanner] || "bg-amber-500/20 border-amber-500/50 text-amber-300"
    )}>
      🔔 {callBanner}
    </div>
  )
}

// ── Succession Linker — relegated team → new team ────────────────────────────
function SuccessionLinker({ teams }) {
  const [relegatedId, setRelegatedId] = useState("")
  const [newTeamId,   setNewTeamId]   = useState("")
  const [links, setLinks]             = useState([])
  const [saving, setSaving]           = useState(false)

  useEffect(() => {
    api.get("/auction/succession").then(r => setLinks(r.data)).catch(() => {})
  }, [])

  async function handleLink() {
    if (!relegatedId || !newTeamId) return
    setSaving(true)
    try {
      await api.post("/auction/succession", {
        relegatedTeamId: Number(relegatedId),
        newTeamId:       Number(newTeamId),
      })
      const r = await api.get("/auction/succession")
      setLinks(r.data)
      setRelegatedId(""); setNewTeamId("")
    } finally { setSaving(false) }
  }

  async function handleRemove(newTid) {
    await api.delete(`/auction/succession/${newTid}`)
    setLinks(l => l.filter(x => x.new_team_id !== newTid))
  }

  return (
    <div className="mb-5 space-y-3">
      <p className="text-xs font-semibold text-slate-400 uppercase tracking-wide">Team Succession (Relegated → New)</p>

      {links.map(l => (
        <div key={l.new_team_id} className="flex items-center gap-2 bg-amber-400/10 border border-amber-400/20 rounded-lg px-3 py-2">
          <span className="text-xs text-amber-300 flex-1">
            <span className="font-semibold">{l.new_team_name}</span> inherits retention from<span className="line-through text-slate-500">{l.relegated_name}</span>
          </span>
          <button onClick={() => handleRemove(l.new_team_id)} className="text-slate-500 hover:text-rose-400 text-xs">✕</button>
        </div>
      ))}

      <div className="flex gap-2">
        <select value={relegatedId} onChange={e => setRelegatedId(e.target.value)}
          className="flex-1 bg-pitch-800 border border-surface-border rounded-lg px-2 py-1.5 text-xs text-white">
          <option value="">Relegated team…</option>
          {teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <span className="text-slate-500 text-xs self-center">→</span>
        <select value={newTeamId} onChange={e => setNewTeamId(e.target.value)}
          className="flex-1 bg-pitch-800 border border-surface-border rounded-lg px-2 py-1.5 text-xs text-white">
          <option value="">New team…</option>
          {teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <button onClick={handleLink} disabled={!relegatedId || !newTeamId || saving}
          className="px-3 py-1.5 rounded-lg bg-accent/20 text-accent border border-accent/30 text-xs font-semibold disabled:opacity-40">
          Link
        </button>
      </div>
    </div>
  )
}

// ── Screen 0: no session yet ────────────────────────────────────────────
function StartScreen() {
  const { data: teams = [] } = useQuery({ queryKey: ["teams-all"], queryFn: teamsApi.listAll })
  const startAuction = useStartAuction()

  // Budget is editable — don't read from teams[0].budget which is 0 after
  // a completed auction. Default to 1500 as a sensible starting point;
  // admin can change it here or via Admin → Teams → Common Auction Budget.
  const [budget, setBudget] = useState(1500)
  const [selectedTeams, setSelectedTeams] = useState([])

  // Pre-select all teams once they load
  useEffect(() => {
    if (teams.length > 0 && selectedTeams.length === 0) {
      setSelectedTeams(teams.map(t => t.id))
    }
  }, [teams])

  function toggleTeam(id) {
    setSelectedTeams(prev =>
      prev.includes(id) ? prev.filter(t => t !== id) : [...prev, id]
    )
  }

  function handleStart() {
    if (!budget || budget <= 0) return
    startAuction.mutate({ budget, teamIds: selectedTeams })
  }

  return (
    <div className="max-w-md mx-auto mt-10 card p-6">
      <div className="text-center mb-6">
        <Gavel className="w-8 h-8 text-accent mx-auto mb-3" />
        <h2 className="text-lg font-bold text-white mb-1">Start a new Player Auction</h2>
        <p className="text-sm text-slate-500">Select which teams participate in this auction.</p>
      </div>

      {/* Budget input — editable */}
      <div className="flex items-center gap-3 mb-5 bg-pitch-800 border border-surface-border rounded-xl px-4 py-3">
        <span className="text-slate-400 text-sm flex-shrink-0">Auction budget per team:</span>
        <div className="flex items-center gap-1 ml-auto">
          <span className="text-white font-bold text-lg">₹</span>
          <input
            type="number"
            min="1"
            value={budget}
            onChange={e => setBudget(Number(e.target.value))}
            className="w-24 bg-transparent text-white font-bold text-lg font-mono text-right focus:outline-none border-b border-slate-600 focus:border-accent"
          />
        </div>
      </div>

      {/* Team selection */}
      <div className="mb-5">
        <div className="flex items-center justify-between mb-3">
          <p className="text-sm font-semibold text-white">Participating Teams</p>
          <div className="flex gap-2">
            <button onClick={() => setSelectedTeams(teams.map(t => t.id))}
              className="text-xs text-accent hover:underline">All</button>
            <span className="text-slate-600 text-xs">·</span>
            <button onClick={() => setSelectedTeams([])}
              className="text-xs text-slate-500 hover:underline">None</button>
          </div>
        </div>
        <div className="space-y-1.5 max-h-64 overflow-y-auto">
          {teams.map(team => {
            const selected = selectedTeams.includes(team.id)
            return (
              <button key={team.id} onClick={() => toggleTeam(team.id)}
                className={cn(
                  "w-full flex items-center gap-3 px-3 py-2.5 rounded-xl border transition-colors text-left",
                  selected
                    ? "bg-accent/10 border-accent/40 text-white"
                    : "bg-pitch-800/40 border-surface-border text-slate-400 hover:text-white"
                )}>
                <div className={cn(
                  "w-4 h-4 rounded border-2 flex items-center justify-center flex-shrink-0 transition-colors",
                  selected ? "bg-accent border-accent" : "border-slate-600"
                )}>
                  {selected && <span className="text-white text-[10px] font-bold">✓</span>}
                </div>
                <span className="text-sm font-medium">{team.name}</span>
                {team.budget > 0 && (
                  <span className="ml-auto text-xs text-slate-500">₹{team.budget}</span>
                )}
              </button>
            )
          })}
        </div>
        <p className="text-xs text-slate-600 mt-2">
          {selectedTeams.length} of {teams.length} teams selected
        </p>
      </div>

      {/* Team Succession — link relegated teams to new teams */}
      <SuccessionLinker teams={teams} />

      <p className="text-xs text-slate-600 mb-4 text-center">To change the budget, go to Admin → Teams → Common Auction Budget.</p>
      <button onClick={handleStart}
        disabled={startAuction.isPending || selectedTeams.length === 0}
        className="w-full py-2.5 rounded-xl bg-accent text-white font-semibold disabled:opacity-50">
        {startAuction.isPending ? "Starting…" : `Start Auction (${selectedTeams.length} teams)`}
      </button>
      {startAuction.error && <p className="text-xs text-rose-400 mt-2">{startAuction.error.response?.data?.error}</p>}
    </div>
  )
}

const GRADE_TO_CARD = { S: "purple", A: "gold", B: "silver", C: "silver" }

// ── Screen 1: retention + add players to pool ────────────────────────────
function RetentionScreen({ session, teams, allPlayers, retentions = [], pool = [] }) {
  const retainPlayer = useRetainPlayer()
  const removeRetention = useRemoveRetention()
  const addToPool = useAddToPool()
  const removeFromPool = useRemoveFromPool()
  const buildPool = useBuildAuctionPool()
  const [picks, setPicks] = useState({}) // teamId -> { playerId, price }
  const [search, setSearch] = useState("")

  const retainedIds = new Set(retentions.map(r => r.playerId))
  const pooledIds = new Set(pool.map(p => p.playerId))
  const participatingTeamIds = new Set(teams.map(t => t.id))

  // Build the set of captain IDs directly from the teams data returned by
  // the server — this is always fresh and doesn't rely on the allPlayers
  // React Query cache which may be stale if a captain was assigned recently.
  const captainIds = new Set(
    teams.flatMap(t => (t.captains || []).map(c => c.id))
  )

  // A player is eligible if:
  // - Not retained, not already in pool, matches search
  // - AND either: not a captain of a participating team
  const isEligible = (p) => {
    if (retainedIds.has(p.id) || pooledIds.has(p.id)) return false
    if (!p.name.toLowerCase().includes(search.toLowerCase())) return false
    if (captainIds.has(p.id)) return false
    return true
  }
  const eligibleForPool = allPlayers.filter(isEligible)

  return (
    <div className="max-w-4xl mx-auto space-y-4">
      <div className="card p-4">
        <h2 className="text-base font-bold text-white mb-1">Auction Setup</h2>
        <p className="text-sm text-slate-500">Retain up to 2 players per team, then add whoever's actually going up for auction.</p>
      </div>

      {teams.map(team => {
        const teamRetentions = retentions.filter(r => r.teamId === team.id)
        const pick = picks[team.id] || {}
        return (
          <div key={team.id} className="card p-4">
            <p className="font-semibold text-white mb-2">{team.name} <span className="text-xs text-slate-500">({teamRetentions.length}/2 retained)</span></p>
            <div className="flex flex-wrap gap-2 mb-2">
              {teamRetentions.map(r => (
                <span key={r.id} className="flex items-center gap-2 text-xs bg-pitch-800 border border-surface-border rounded-lg px-2.5 py-1">
                  {r.playerName} — ₹{r.price}
                  <button onClick={() => removeRetention.mutate(r.id)} className="text-rose-400">✕</button>
                </span>
              ))}
            </div>
            {teamRetentions.length < 2 && (
              <div className="flex gap-2">
                <select value={pick.playerId || ""} onChange={e => {
                    const pid = e.target.value
                    setPicks(p => ({ ...p, [team.id]: { ...pick, playerId: pid, price: "" } }))
                  }}
                  className="flex-1 bg-pitch-800 border border-surface-border rounded-lg px-2 py-1.5 text-sm text-white">
                  <option value="">Select player…</option>
                  {allPlayers.filter(p =>
                    !retainedIds.has(p.id) && !pooledIds.has(p.id) &&
                    (p.teamId === team.id || (team.predecessorTeamId != null && p.teamId === team.predecessorTeamId))
                  ).map(p => (
                    <option key={p.id} value={p.id}>
                      {p.name}{p.teamId !== team.id ? " [Predecessor]" : ""}
                    </option>
                  ))}
                </select>
                <div className="flex flex-col items-center gap-1">
                  <span className="text-[10px] text-slate-500">Retention Price</span>
                  {(() => {
                    const selPlayer = allPlayers.find(p => String(p.id) === String(pick.playerId))
                    return (
                      <div className="flex items-center gap-1">
                        {selPlayer && (
                          <>
                            <button type="button"
                              onClick={() => setPicks(p => ({ ...p, [team.id]: { ...pick, price: selPlayer.baseValue || 0 } }))}
                              className="px-1.5 py-1 rounded bg-blue-900/40 border border-blue-500/30 text-[10px] text-blue-300 font-semibold whitespace-nowrap">
                              Base ₹{selPlayer.baseValue ?? 0}
                            </button>
                            <button type="button"
                              onClick={() => setPicks(p => ({ ...p, [team.id]: { ...pick, price: selPlayer.auctionPrice || 0 } }))}
                              className="px-1.5 py-1 rounded bg-green-900/40 border border-green-500/30 text-[10px] text-green-300 font-semibold whitespace-nowrap">
                              AP ₹{selPlayer.auctionPrice ?? 0}
                            </button>
                          </>
                        )}
                        <input type="number" value={pick.price || ""}
                          onChange={e => setPicks(p => ({ ...p, [team.id]: { ...pick, price: e.target.value } }))}
                          placeholder="₹"
                          className="w-20 bg-pitch-800 border border-accent/40 rounded-lg px-2 py-1 text-sm text-accent font-bold text-center" />
                      </div>
                    )
                  })()}
                </div>
                <button
                  onClick={() => {
                    if (!pick.playerId || !pick.price) return
                    retainPlayer.mutate({ sessionId: session.id, teamId: team.id, playerId: Number(pick.playerId), price: Number(pick.price) })
                    setPicks(p => ({ ...p, [team.id]: {} }))
                  }}
                  className="px-3 py-1.5 rounded-lg bg-accent/20 text-accent border border-accent/30 text-sm font-semibold">
                  Retain
                </button>
              </div>
            )}
          </div>
        )
      })}

      {/* Add players to the auction pool */}
      <div className="card p-4">
        <p className="text-sm font-semibold text-white mb-1">Add players to the auction</p>
        <p className="text-xs text-slate-500 mb-3">Card tier is set automatically from grade — S → Purple, A → Gold, B/C → Silver.</p>
        <input type="text" placeholder="Search players…" value={search} onChange={e => setSearch(e.target.value)}
          className="w-full bg-pitch-800 border border-surface-border rounded-lg px-3 py-2 text-sm text-white mb-3" />
        <div className="flex flex-wrap gap-2 max-h-56 overflow-y-auto">
          {eligibleForPool.map(p => (
            <button key={p.id} onClick={() => { addToPool.mutate({ sessionId: session.id, playerId: p.id }); setSearch("") }}
              className={cn("flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg border transition-colors",
                CARD_COLORS[GRADE_TO_CARD[p.grade] || "silver"], "border-current/30 hover:bg-white/5"
              )}>
              + {p.name} <span className="opacity-60">({p.grade || "—"})</span>
            </button>
          ))}
          {eligibleForPool.length === 0 && <p className="text-xs text-slate-600">No more eligible players{search && " matching that search"}.</p>}
        </div>
      </div>

      {/* Current pool */}
      <div className="card p-4">
        <p className="text-sm font-semibold text-white mb-3">In the pool ({pool.length})</p>
        <div className="flex flex-wrap gap-2 max-h-56 overflow-y-auto">
          {pool.map(p => (
            <span key={p.id} className={cn("flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-lg border", CARD_COLORS[p.cardType], "border-current/30")}>
              {p.name}
              <button onClick={() => removeFromPool.mutate(p.id)} className="text-rose-400">✕</button>
            </span>
          ))}
          {pool.length === 0 && <p className="text-xs text-slate-600">Nobody added yet.</p>}
        </div>
      </div>

      <button
        onClick={() => buildPool.mutate(session.id)}
        disabled={buildPool.isPending || pool.length === 0}
        className="w-full py-3 rounded-xl bg-accent text-white font-bold disabled:opacity-50">
        {buildPool.isPending ? "Starting…" : `Start Auction with ${pool.length} Player${pool.length === 1 ? "" : "s"}`}
      </button>
      {buildPool.error && <p className="text-xs text-rose-400 text-center">{buildPool.error.response?.data?.error}</p>}
    </div>
  )
}

// ── Wrapper that handles the "which teams are in this auction?" question
// for live sessions that may have a null team_ids (created before the fix).
// Shows a one-time team picker until the admin saves the selection,
// then passes only the selected teams down to LiveAuctionScreen.
function ActiveAuctionWrapper({ session, pool, sales, allTeams, retentions }) {
  const updateTeamIds = useUpdateAuctionTeamIds()
  const [confirmed, setConfirmed] = useState(!!session.teamIds)
  const [selected, setSelected] = useState(
    session.teamIds ?? allTeams.map(t => t.id)
  )

  function toggle(id) {
    setSelected(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])
  }

  function save() {
    updateTeamIds.mutate(
      { sessionId: session.id, teamIds: selected },
      { onSuccess: () => setConfirmed(true) }
    )
  }

  if (!confirmed) {
    return (
      <div className="max-w-md mx-auto mt-10 card p-6">
        <h2 className="text-base font-bold text-white mb-1">Which teams are in this auction?</h2>
        <p className="text-xs text-slate-500 mb-4">This wasn't saved when the auction started. Select the participating teams — non-participants will be hidden from the panels.</p>
        <div className="space-y-1.5 max-h-72 overflow-y-auto mb-4">
          {allTeams.map(t => {
            const isSelected = selected.includes(t.id)
            return (
              <button key={t.id} onClick={() => toggle(t.id)}
                className={"w-full flex items-center gap-3 px-3 py-2.5 rounded-xl border text-left transition-colors " +
                  (isSelected ? "bg-accent/10 border-accent/40 text-white" : "bg-pitch-800/40 border-surface-border text-slate-400 hover:text-white")}>
                <div className={"w-4 h-4 rounded border-2 flex items-center justify-center flex-shrink-0 " +
                  (isSelected ? "bg-accent border-accent" : "border-slate-600")}>
                  {isSelected && <span className="text-white text-[10px] font-bold">✓</span>}
                </div>
                <span className="text-sm font-medium flex-1">{t.name}</span>
                <span className="text-xs text-slate-500">₹{t.budget} left</span>
              </button>
            )
          })}
        </div>
        <div className="flex gap-2">
          <button onClick={() => setSelected(allTeams.map(t => t.id))} className="text-xs text-accent hover:underline">All</button>
          <span className="text-slate-600 text-xs">·</span>
          <button onClick={() => setSelected([])} className="text-xs text-slate-500 hover:underline">None</button>
          <span className="flex-1" />
          <span className="text-xs text-slate-500">{selected.length} selected</span>
        </div>
        <button onClick={save} disabled={updateTeamIds.isPending || selected.length === 0}
          className="mt-3 w-full py-2.5 rounded-xl bg-accent text-white font-semibold text-sm disabled:opacity-50">
          {updateTeamIds.isPending ? "Saving…" : `Confirm & Continue (${selected.length} teams)`}
        </button>
      </div>
    )
  }

  const participatingTeams = allTeams.filter(t => selected.includes(t.id))
  return (
    <LiveAuctionScreen
      session={session}
      pool={pool}
      sales={sales}
      teams={participatingTeams}
      retentions={retentions}
    />
  )
}

// ── Screen 2: live auction ────────────────────────────────────────────────
function LiveAuctionScreen({ session, pool = [], sales = [], teams = [], retentions = [] }) {
  const qc = useQueryClient()

  // Bid queue — decouples "how it feels" from "how it's processed". Every
  // click updates the screen INSTANTLY (a plain synchronous cache write,
  // zero network wait), so clicking never feels blocked or laggy. The
  // actual network requests are queued and sent to the server strictly
  // one at a time in the background — this is what guarantees correct
  // ordering and stops rapid clicks from racing each other and getting
  // rejected, without needing to disable the buttons at all.
  const bidQueueRef = useRef([])
  const isProcessingBidQueueRef = useRef(false)

  const processBidQueue = async () => {
    if (isProcessingBidQueueRef.current) return
    isProcessingBidQueueRef.current = true
    while (bidQueueRef.current.length > 0) {
      const next = bidQueueRef.current.shift()
      try {
        await placeBid.mutateAsync(next)
      } catch {
        // A queued bid can legitimately get rejected (e.g. a later queued
        // bid already raised the price past it) — that's expected and
        // fine, just move on to the next queued item. The real broadcast
        // will correct the display regardless.
      }
    }
    // Queue is empty — clear the floor so the next socket broadcast
    // can freely update the display to whatever the server confirmed.
    setOptimisticBidFloor(null)
    isProcessingBidQueueRef.current = false
  }

  const enqueueBid = (teamId, amount) => {
    const bidderTeam = teams.find(t => t.id === teamId)
    qc.setQueryData(["auction-current"], (prev) => {
      if (!prev?.session) return prev
      return {
        ...prev,
        session: {
          ...prev.session,
          currentBid: amount,
          currentBidderTeamId: teamId,
          currentBidderTeamName: bidderTeam?.name ?? prev.session.currentBidderTeamName,
        },
      }
    })
    // Raise the floor to this bid — socket handler won't show anything
    // lower than this while the queue is still being processed.
    setOptimisticBidFloor(amount)
    bidQueueRef.current.push({ sessionId: session.id, teamId, amount })
    processBidQueue()
  }

  const nextPlayer = useNextAuctionPlayer()
  const placeBid = usePlaceBid()
  const sellPlayer = useSellPlayer()
  const markUnsold = useMarkUnsold()
  const setBidder = useSetBidder()
  const reduceBid = useReduceBid()
  const extraTime = useExtraTime()
  const undoLastSale = useUndoLastSale()
  const [showBidderPicker, setShowBidderPicker] = useState(false)
  const advanceRound = useAdvanceAuctionRound()
  const completeAuction = useCompleteAuction()
  const [customBids, setCustomBids] = useState({}) // teamId -> string amount

  const { timeLeft, timerActive, waitingForBid, shake, goingText, callBanner } = useAuctionTimer(session)
  const bidBumping = useBumpOnChange(session.currentBid)

  const teamNameById = Object.fromEntries(teams.map(t => [t.id, t.name]))
  const pending = pool.filter(p => p.status === "pending")
  const currentPoolEntry = pool.find(p => p.playerId === session.currentPlayerId)
  const round1Remaining = pool.filter(p => p.roundSeen === 1 && p.status === "pending").length
  const round1Unsold = pool.filter(p => p.status === "unsold_r1").length

  const handleSellClick = () => {
    // Unified "End Bidding" — no bidder means nobody wants this player,
    // so mark unsold instead of trying to sell to no one.
    if (!session.currentBidderTeamId) {
      markUnsold.mutate(session.id)
      return
    }
    doSell({})
  }

  const doSell = (opts) => {
    sellPlayer.mutate({ sessionId: session.id, ...opts })
    setCustomBids({})
  }

  const leftTeams = teams.slice(0, Math.ceil(teams.length / 2))
  const rightTeams = teams.slice(Math.ceil(teams.length / 2))

  const totalRetained = retentions.length
  const poolTotal = pool.length
  const totalCaptains = teams.reduce((sum, t) => sum + (t.captains?.length || 0), 0)
  const slotsPerTeam = teams.length > 0 ? Math.round((poolTotal + totalRetained + totalCaptains) / teams.length) : 0

  return (
    <div className="auction-layout max-w-[100rem] mx-auto">
      <TeamPanel title="👤 Teams" teamList={leftTeams} sales={sales} retentions={retentions} budgetPerTeam={session.budgetPerTeam} slotsPerTeam={slotsPerTeam} />

      <div className={cn("space-y-4", shake && "auction-shake")}>
      <div className="flex items-center justify-between">
        <p className="text-sm text-slate-400">Round {session.round} · {pending.length} pending · {round1Unsold} unsold from R1</p>
        <div className="flex gap-2">
          {session.round === 1 && round1Remaining === 0 && round1Unsold > 0 && (
            <button onClick={() => advanceRound.mutate(session.id)} className="text-xs px-3 py-1.5 rounded-lg bg-accent/20 text-accent border border-accent/30">Advance to Round 2</button>
          )}
          {pending.length === 0 && round1Unsold === 0 && (
            <button onClick={() => completeAuction.mutate(session.id)} className="text-xs px-3 py-1.5 rounded-lg bg-emerald-500/20 text-emerald-400 border border-emerald-400/30">Complete Auction</button>
          )}
        </div>
      </div>

      {/* Current player card */}
      <div className={cn("card p-6", session.currentPlayerId && "auction-stage")}>
        {session.currentPlayerId ? (
          <>
            <div className="auction-focus">
              🔥 <strong>Bidding for:</strong> <span className="player-name auction-stage-name">{session.currentPlayerName}</span>
            </div>
            {session.currentPlayerPrevTeamId && (
              <p className="text-xs text-slate-500 text-center mb-3">Previously: {teamNameById[session.currentPlayerPrevTeamId]}</p>
            )}

            <div className="auction-stats">
              <div>💰 <strong>Current Bid:</strong> <span className={cn("auction-stage-bid", bidBumping && "bump")}>₹{session.currentBid}</span></div>
              <div>👑 <strong>Leading:</strong> {session.currentBidderTeamName || "None"}</div>
            </div>

            {waitingForBid && (
              <div className="auction-timer" style={{ color: "#94a3b8" }}>Waiting for first bid…</div>
            )}
            {timerActive && (
              <div className={cn("auction-timer", timeLeft <= 5 && "red")}>⏱ {timeLeft}s</div>
            )}
            <CallBanner callBanner={callBanner} />
            {goingText && <p className="text-center text-sm text-amber-400 font-semibold mb-3">{goingText}</p>}

            <div className="mt-2 mb-4">
              {teams.map(t => {
                const isLeading = session.currentBidderTeamId === t.id
                return (
                  <div key={t.id} className={cn("bid-row", isLeading && "bid-row-war")}>
                    <div className="bid-row-header">
                      <span className="bid-captain-name">{t.name} <span className="text-slate-500 text-xs font-normal">₹{t.budget}</span></span>
                    </div>
                    <div className="bid-row-controls">
                      {[1, 5, 10].map(raise => {
                        const freshBid = () => {
                          const live = qc.getQueryData(["auction-current"])
                          return (live?.session?.currentBid ?? session.currentBid) + raise
                        }
                        const previewBid = session.currentBid + raise
                        const canBid = t.budget >= previewBid
                        return (
                          <button key={raise} className="bid-plus" disabled={!canBid}
                            onClick={() => enqueueBid(t.id, freshBid())}>
                            ➕{raise}
                          </button>
                        )
                      })}
                      <input type="number" className="bid-input" placeholder={`Min ₹${session.currentBid + 1}`}
                        value={customBids[t.id] || ""}
                        onChange={e => setCustomBids(c => ({ ...c, [t.id]: e.target.value }))} />
                      <button className="bid-set"
                        onClick={() => {
                          const amt = Number(customBids[t.id])
                          if (amt) enqueueBid(t.id, amt)
                        }}>
                        Set Bid
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
            {placeBid.error && <p className="text-xs text-rose-400 text-center mb-2">{placeBid.error.response?.data?.error}</p>}

            <div className="flex flex-wrap gap-2 justify-center">
              <button onClick={handleSellClick} disabled={!session.currentPlayerId}
                className="px-5 py-2.5 rounded-full bg-rose-500 text-white font-bold text-sm disabled:opacity-40">
                ⛔ End Bidding
              </button>
              <button onClick={() => extraTime.mutate(session.id)}
                className="px-4 py-2 rounded-full border border-surface-border text-slate-300 text-sm">
                ⏳ Extra Time (+30s)
              </button>
              <button onClick={() => setShowBidderPicker(true)}
                className="px-4 py-2 rounded-full border border-surface-border text-slate-300 text-sm">
                ↔ Change Current Bidder
              </button>
              <button onClick={() => markUnsold.mutate(session.id)}
                className="px-4 py-2 rounded-full border border-surface-border text-slate-300 text-sm">
                ⏭ Skip Player
              </button>
              <button onClick={() => reduceBid.mutate(session.id)}
                className="px-4 py-2 rounded-full border border-surface-border text-slate-300 text-sm">
                ➖ Reduce Bid ₹5
              </button>
              <button onClick={() => undoLastSale.mutate(session.id)}
                className="px-4 py-2 rounded-full border border-surface-border text-slate-300 text-sm">
                ↺ Undo Last Sale
              </button>
            </div>

            {showBidderPicker && (
              <div className="mt-3 flex items-center justify-center gap-2">
                <select
                  onChange={e => {
                    if (e.target.value) setBidder.mutate({ sessionId: session.id, teamId: Number(e.target.value) })
                    setShowBidderPicker(false)
                  }}
                  className="bg-pitch-800 border border-surface-border rounded-lg px-3 py-1.5 text-sm text-white">
                  <option value="">Select the correct leading team…</option>
                  {teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
                <button onClick={() => setShowBidderPicker(false)} className="text-xs text-slate-500">Cancel</button>
              </div>
            )}
          </>
        ) : (
          <div className="text-center">
            <Sparkles className="w-6 h-6 text-slate-600 mx-auto mb-2" />
            <p className="text-sm text-slate-500 mb-4">{pending.length} players left in the pool</p>
            <button
              onClick={() => nextPlayer.mutate({ sessionId: session.id })}
              disabled={nextPlayer.isPending || pending.length === 0}
              className="px-6 py-3 rounded-xl bg-accent text-white font-bold text-base disabled:opacity-40">
              {nextPlayer.isPending ? "Drawing…" : "🎲 Start Auction"}
            </button>
            {nextPlayer.error && (
              <p className="text-xs text-rose-400 mt-3">
                {nextPlayer.error.response?.data?.error || nextPlayer.error.message || "Something went wrong."}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Recent sales */}
      <div className="card p-4">
        <p className="text-sm font-semibold text-white mb-2">Recent sales</p>
        <div className="space-y-1 max-h-56 overflow-y-auto">
          {sales.slice(0, 15).map(s => (
            <div key={s.id} className="flex items-center justify-between text-sm">
              <span className="text-slate-300">{s.playerName} → {s.teamName}</span>
              <span className="text-gold font-mono">₹{s.price}</span>
            </div>
          ))}
        </div>
      </div>

      <PoolPanel pool={pool} clickable />
      </div>

      <TeamPanel title="👤 Teams" teamList={rightTeams} sales={sales} retentions={retentions} budgetPerTeam={session.budgetPerTeam} slotsPerTeam={slotsPerTeam} />
    </div>
  )
}

// ── Screen 3: completed ────────────────────────────────────────────────
function CompletedScreen({ sales = [] }) {
  const biggest = findMostExpensiveSale(sales)
  return (
    <div className="max-w-md mx-auto mt-20 card p-6 text-center">
      <Trophy className="w-8 h-8 text-gold mx-auto mb-3" />
      <h2 className="text-lg font-bold text-white mb-2">Auction Complete</h2>
      <p className="text-sm text-slate-400">{sales.length} players sold</p>
      {biggest && <p className="text-sm text-gold mt-2">Biggest sale: {biggest.playerName} → {biggest.teamName} for ₹{biggest.price}</p>}
    </div>
  )
}

// ── Overview / landing screen — shown first, matching the UCL Knockout
// pattern: current status + an explicit "Enter Auction" button, rather
// than dropping straight into the live screens on every visit.
function AuctionOverview({ session, pool = [], teams = [], onEnter, enterError, entering }) {
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [editing, setEditing] = useState(false)
  const [selectedTeams, setSelectedTeams] = useState(null)
  const deleteSession = useDeleteAuctionSession()
  const updateTeamIds = useUpdateAuctionTeamIds()
  const isPreparing = session.status === "retention"
  const pending = pool.filter(p => p.status === "pending").length

  // Initialise selectedTeams from session once we know them
  const currentTeamIds = session.teamIds ?? teams.map(t => t.id)
  const activeSelected = selectedTeams ?? currentTeamIds

  function toggleTeam(id) {
    setSelectedTeams(prev => {
      const base = prev ?? currentTeamIds
      return base.includes(id) ? base.filter(x => x !== id) : [...base, id]
    })
  }

  function saveTeams() {
    updateTeamIds.mutate(
      { sessionId: session.id, teamIds: activeSelected },
      { onSuccess: () => { setEditing(false); setSelectedTeams(null) } }
    )
  }

  return (
    <div className="max-w-md mx-auto mt-20 card p-6 text-center">
      <Gavel className="w-8 h-8 text-accent mx-auto mb-3" />
      <h2 className="text-lg font-bold text-white mb-1">Season {session.seasonNumber} Auction</h2>
      {isPreparing ? (
        <p className="text-sm text-slate-400 mb-5">Preparing — {pool.length} players in the pool, not yet started</p>
      ) : (
        <p className="text-sm text-slate-400 mb-5">Live — Round {session.round}, {pending} players pending</p>
      )}

      {/* Team selection — visible when editing or when teamIds is null (not set yet) */}
      {(editing || !session.teamIds) && teams.length > 0 && (
        <div className="mb-4 text-left">
          <p className="text-xs text-slate-400 font-semibold uppercase tracking-wider mb-2">
            {editing ? "Edit Participating Teams" : "⚠️ Teams not set — select participating teams:"}
          </p>
          <div className="space-y-1 max-h-48 overflow-y-auto">
            {teams.map(t => (
              <button
                key={t.id}
                onClick={() => toggleTeam(t.id)}
                className={"w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm border transition-colors " +
                  (activeSelected.includes(t.id)
                    ? "bg-accent/15 border-accent/30 text-accent"
                    : "border-surface-border text-slate-400 hover:text-white")}
              >
                <span className={"w-4 h-4 rounded border flex items-center justify-center flex-shrink-0 " +
                  (activeSelected.includes(t.id) ? "bg-accent border-accent" : "border-slate-500")}>
                  {activeSelected.includes(t.id) && <span className="text-white text-[10px]">✓</span>}
                </span>
                {t.name}
              </button>
            ))}
          </div>
          <div className="flex gap-2 mt-2">
            <button onClick={saveTeams} disabled={updateTeamIds.isPending || activeSelected.length === 0}
              className="flex-1 py-1.5 rounded-lg bg-accent text-white text-xs font-semibold disabled:opacity-50">
              {updateTeamIds.isPending ? "Saving…" : `Save (${activeSelected.length} teams)`}
            </button>
            {editing && (
              <button onClick={() => { setEditing(false); setSelectedTeams(null) }}
                className="px-3 py-1.5 rounded-lg border border-surface-border text-slate-400 text-xs">
                Cancel
              </button>
            )}
          </div>
        </div>
      )}
      {!editing && session.teamIds && (
        <div className="mb-3 flex items-center justify-between text-xs text-slate-500">
          <span>{session.teamIds.length} teams participating</span>
          <button onClick={() => setEditing(true)} className="text-accent hover:underline">Edit</button>
        </div>
      )}

      <button onClick={onEnter} disabled={entering} className="w-full py-2.5 rounded-xl bg-accent text-white font-semibold mb-2 disabled:opacity-50">
        {entering ? "Entering…" : "▶ Enter Auction"}
      </button>
      {enterError && (
        <p className="text-xs text-rose-400 mb-2">
          {enterError.response?.data?.error || enterError.message || "Failed to enter — this didn't actually register on the server."}
        </p>
      )}

      {confirmDelete ? (
        <div className="mt-2 space-y-2">
          <p className="text-xs text-rose-400">
            {isPreparing
              ? "Delete this prepared auction? Nothing real has happened yet, so this is safe."
              : "⚠️ This is a LIVE auction. Deleting it will refund every team's spent budget and un-assign every player already sold, then wipe it completely. This cannot be undone."}
          </p>
          <div className="flex items-center justify-center gap-2">
            <button onClick={() => setConfirmDelete(false)} className="text-xs px-3 py-1.5 rounded border border-surface-border text-slate-400">Cancel</button>
            <button onClick={() => deleteSession.mutate(session.id)} disabled={deleteSession.isPending}
              className="text-xs px-3 py-1.5 rounded bg-rose-500 text-white font-semibold">
              {deleteSession.isPending ? "Deleting…" : isPreparing ? "Yes, Delete" : "Yes, Reverse & Delete Everything"}
            </button>
          </div>
        </div>
      ) : (
        <button onClick={() => setConfirmDelete(true)} className="text-xs text-slate-500 hover:text-rose-400 mt-1">
          Delete & Start Over
        </button>
      )}
    </div>
  )
}

export default function AuctionAdmin() {
  const navigate = useNavigate()
  const { data } = useAuctionCurrent()
  const { data: teams = [] } = useQuery({ queryKey: ["teams-all"], queryFn: teamsApi.listAll })
  const { data: allPlayers = [] } = usePlayers()
  const [entered, setEntered] = useState(false)
  const enterAuction = useEnterAuction()
  const leaveAuction = useLeaveAuction()
  useAuctionReveal(entered ? data : null, { showMilestoneBanners: false })
  useAuctionSocket()

  const hasInProgressSession = data?.session && data.session.status !== "completed"

  return (
    <div className="auction-page min-h-screen bg-pitch-900 p-4 md:p-6">
      <div className="flex items-center gap-3 mb-6">
        <button
          onClick={() => {
            if (data?.session?.id) leaveAuction.mutate(data.session.id)
            navigate("/admin")
          }}
          className="flex items-center gap-2 text-slate-400 hover:text-white text-sm">
          <ArrowLeft className="w-4 h-4" /> Admin
        </button>
        <Gavel className="w-5 h-5 text-accent" />
        <h1 className="text-lg font-extrabold text-white">Player Auction</h1>
      </div>

      {!hasInProgressSession && <StartScreen />}
      {hasInProgressSession && !entered && (
        <AuctionOverview
          session={data.session}
          pool={data.pool}
          teams={data.teams || teams}
          onEnter={() => enterAuction.mutate(data.session.id, { onSuccess: () => setEntered(true) })}
          enterError={enterAuction.error}
          entering={enterAuction.isPending}
        />
      )}
      {hasInProgressSession && entered && data.session.status === "retention" && (
        <RetentionScreen session={data.session} teams={data.teams || teams} allPlayers={allPlayers} retentions={data.retentions || []} pool={data.pool || []} />
      )}
      {hasInProgressSession && entered && data.session.status === "active" && (
        <ActiveAuctionWrapper session={data.session} pool={data.pool || []} sales={data.sales || []} allTeams={data.teams || []} retentions={data.retentions || []} />
      )}
    </div>
  )
}