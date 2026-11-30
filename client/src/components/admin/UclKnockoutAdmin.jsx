import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { Trophy, Trash2, ChevronRight, Zap, Check, X } from "lucide-react"
import {
  useUclKnockoutList,
  useCreateUclKnockout,
  useDeleteUclKnockout,
  useUclGroupStandings,
} from "../../lib/queries"
import { cn } from "../../lib/utils"

const STATUS_CONFIG = {
  draw:      { label: "Draw Ready", color: "text-amber-400",   bg: "bg-amber-400/15 border border-amber-400/30" },
  active:    { label: "Active",     color: "text-emerald-400", bg: "bg-emerald-400/15 border border-emerald-400/30" },
  completed: { label: "Completed",  color: "text-accent",      bg: "bg-accent/15 border border-accent/30" },
}

// Step 1 — pick players from each group
function PlayerSelectStep({ groups, selectedIds, onToggle }) {
  return (
    <div className="space-y-5">
      <div>
        <p className="text-sm font-semibold text-white mb-0.5">Select Qualifiers</p>
        <p className="text-xs text-slate-400">
          Choose the players who will advance to the knockout stage.
          Standings are shown for reference — select any player from any group.
        </p>
      </div>

      {groups.map(group => (
        <div key={group.groupId} className="space-y-1.5">
          <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
            Group {group.groupName}
          </p>
          <div className="rounded-xl border border-surface-border overflow-hidden">
            {group.players.map((player, idx) => {
              const selected = selectedIds.has(player.id)
              return (
                <button
                  key={player.id}
                  onClick={() => onToggle(player.id)}
                  className={cn(
                    "w-full flex items-center gap-3 px-4 py-3 text-left transition-colors",
                    idx > 0 && "border-t border-surface-border",
                    selected
                      ? "bg-accent/10"
                      : "hover:bg-pitch-800"
                  )}
                >
                  {/* Rank badge */}
                  <span className="w-5 h-5 rounded-full bg-pitch-900 border border-surface-border text-xs text-slate-500 flex items-center justify-center shrink-0">
                    {player.rank}
                  </span>

                  {/* Name */}
                  <span className={cn("flex-1 text-sm font-medium", selected ? "text-white" : "text-slate-300")}>
                    {player.name}
                  </span>

                  {/* Stats */}
                  <span className="text-xs text-slate-500 tabular-nums">
                    {player.points}pts&nbsp;&nbsp;GD{player.gd >= 0 ? "+" : ""}{player.gd}
                  </span>

                  {/* Tick */}
                  <div className={cn(
                    "w-5 h-5 rounded-full border flex items-center justify-center shrink-0 transition-colors",
                    selected
                      ? "bg-accent border-accent"
                      : "border-surface-border"
                  )}>
                    {selected && <Check className="w-3 h-3 text-white" />}
                  </div>
                </button>
              )
            })}
          </div>
        </div>
      ))}

      <p className="text-xs text-slate-500 text-center">
        {selectedIds.size} player{selectedIds.size !== 1 ? "s" : ""} selected
        {selectedIds.size > 0 && selectedIds.size < 2 && " — select at least 2"}
      </p>
    </div>
  )
}

// Step 2 — name + confirm
function ConfirmStep({ name, onChange, selectedCount, onBack, onGenerate, isPending }) {
  return (
    <div className="space-y-4">
      <div>
        <p className="text-sm font-semibold text-white mb-0.5">Confirm &amp; Generate</p>
        <p className="text-xs text-slate-400">
          {selectedCount} player{selectedCount !== 1 ? "s" : ""} selected.
          Groups A&amp;B, C&amp;D, E&amp;F, G&amp;H are paired — no same-group matchups in R32.
        </p>
      </div>
      <div>
        <label className="text-xs text-slate-500 block mb-1.5">Tournament Name</label>
        <input
          value={name}
          onChange={e => onChange(e.target.value)}
          onKeyDown={e => e.key === "Enter" && selectedCount >= 2 && name.trim() && onGenerate()}
          placeholder="e.g. UCL Knockout 2025"
          className="w-full bg-pitch-800 border border-surface-border rounded-lg px-3 py-2.5 text-sm text-white focus:outline-none focus:border-accent/40"
        />
      </div>
      <div className="flex gap-3">
        <button
          onClick={onBack}
          className="px-4 py-2 rounded-lg border border-surface-border text-slate-400 text-sm"
        >
          ← Back
        </button>
        <button
          onClick={onGenerate}
          disabled={!name.trim() || selectedCount < 2 || isPending}
          className="flex-1 px-4 py-2 rounded-lg bg-accent text-white text-sm font-semibold disabled:opacity-40"
        >
          {isPending ? "Generating…" : "Generate Draw →"}
        </button>
      </div>
    </div>
  )
}

export default function UclKnockoutAdmin() {
  const navigate = useNavigate()

  const { data: tournaments = [], isLoading }   = useUclKnockoutList()
  const { data: groupsData = [], isLoading: loadingGroups } = useUclGroupStandings()
  const createTournament = useCreateUclKnockout()
  const deleteTournament = useDeleteUclKnockout()

  const [showCreate, setShowCreate]       = useState(false)
  const [step, setStep]                   = useState(1)        // 1 = pick players, 2 = name + confirm
  const [selectedIds, setSelectedIds]     = useState(new Set())
  const [name, setName]                   = useState("")
  const [confirmDel, setConfirmDel]       = useState(null)

  function togglePlayer(id) {
    setSelectedIds(prev => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  }

  function openCreate() {
    setSelectedIds(new Set())
    setName("")
    setStep(1)
    setShowCreate(true)
  }

  function cancelCreate() {
    setShowCreate(false)
    setStep(1)
    setSelectedIds(new Set())
    setName("")
  }

  async function handleGenerate() {
    if (!name.trim() || selectedIds.size < 2) return
    await createTournament.mutateAsync({
      name:              name.trim(),
      selectedPlayerIds: [...selectedIds],
    })
    cancelCreate()
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Trophy className="w-4 h-4 text-accent" />
          <h2 className="text-sm font-semibold text-white">Solo Tour Knockout Stage</h2>
        </div>
        {!showCreate && (
          <button
            onClick={openCreate}
            className="flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-lg bg-accent text-white border border-accent/50 hover:bg-accent-dim transition-colors"
          >
            <Zap className="w-3.5 h-3.5" /> Generate Knockout
          </button>
        )}
      </div>

      {/* Create panel */}
      {showCreate && (
        <div className="card p-5 space-y-5">
          {/* Step header */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <span className={cn("px-2 py-0.5 rounded-full border", step === 1 ? "border-accent text-accent" : "border-surface-border text-slate-600")}>1 Select</span>
              <ChevronRight className="w-3 h-3" />
              <span className={cn("px-2 py-0.5 rounded-full border", step === 2 ? "border-accent text-accent" : "border-surface-border text-slate-600")}>2 Confirm</span>
            </div>
            <button onClick={cancelCreate} className="text-slate-500 hover:text-slate-300">
              <X className="w-4 h-4" />
            </button>
          </div>

          {loadingGroups ? (
            <p className="text-sm text-slate-500 text-center py-4">Loading group standings…</p>
          ) : step === 1 ? (
            <>
              <PlayerSelectStep
                groups={groupsData}
                selectedIds={selectedIds}
                onToggle={togglePlayer}
              />
              <button
                onClick={() => setStep(2)}
                disabled={selectedIds.size < 2}
                className="w-full px-4 py-2.5 rounded-lg bg-accent text-white text-sm font-semibold disabled:opacity-40"
              >
                Next: Name &amp; Confirm →
              </button>
            </>
          ) : (
            <ConfirmStep
              name={name}
              onChange={setName}
              selectedCount={selectedIds.size}
              onBack={() => setStep(1)}
              onGenerate={handleGenerate}
              isPending={createTournament.isPending}
            />
          )}
        </div>
      )}

      {/* Tournament list */}
      {isLoading ? (
        <p className="text-sm text-slate-500 text-center py-6">Loading…</p>
      ) : tournaments.length === 0 && !showCreate ? (
        <div className="card px-5 py-10 text-center">
          <Trophy className="w-8 h-8 text-slate-600 mx-auto mb-3" />
          <p className="text-slate-400 text-sm">No UCL Knockout tournament yet</p>
          <p className="text-slate-600 text-xs mt-1">Generate one after UCL group stage is complete</p>
        </div>
      ) : (
        <div className="space-y-3">
          {tournaments.map(t => {
            const cfg = STATUS_CONFIG[t.status] || STATUS_CONFIG.draw
            return (
              <div key={t.id} className="card flex items-center gap-4 px-5 py-4">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-white">{t.name}</p>
                  <div className="flex items-center gap-2 mt-1">
                    <span className={cn("text-xs font-semibold px-2 py-0.5 rounded-lg", cfg.bg, cfg.color)}>
                      {cfg.label}
                    </span>
                    <span className="text-xs text-slate-600">
                      {new Date(t.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {confirmDel === t.id ? (
                    <>
                      <button onClick={() => setConfirmDel(null)} className="text-xs px-3 py-1.5 rounded-lg border border-surface-border text-slate-400">Cancel</button>
                      <button
                        onClick={() => { deleteTournament.mutate(t.id); setConfirmDel(null) }}
                        className="text-xs px-3 py-1.5 rounded-lg bg-rose-500 text-white font-semibold"
                      >
                        Delete
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        onClick={() => setConfirmDel(t.id)}
                        className="w-7 h-7 rounded-lg hover:bg-rose-400/10 flex items-center justify-center text-slate-500 hover:text-rose-400"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                      {t.status === "draw" && (
                        <button
                          onClick={() => navigate(`/ucl-knockout/draw/${t.id}`)}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-400/15 text-amber-400 border border-amber-400/30 text-xs font-semibold"
                        >
                          View Draw <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {(t.status === "active" || t.status === "completed") && (
                        <button
                          onClick={() => navigate(`/ucl-knockout/bracket/${t.id}`)}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-accent/15 text-accent border border-accent/25 text-xs font-semibold"
                        >
                          View Bracket <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}