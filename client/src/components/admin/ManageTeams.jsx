import { useState, useEffect, useRef } from "react"
import { Pencil, Trash2, Check, X, AlertTriangle, ChevronDown, ChevronRight, Users, KeyRound, Camera, Loader2 } from "lucide-react"
import { useDeleteTeam, useUpdateTeam, useUnassignPlayer, useChangeTeamPassword } from "../../lib/queries"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { teamsApi } from "../../lib/api"
import PlayerAvatar from "../common/PlayerAvatar"
import GradeBadge from "../common/GradeBadge"
import { TeamAvatar } from "../common/TeamLogo"
import { cn } from "../../lib/utils"
import { uploadTeamLogo } from "../../lib/supabase"

function RosterPlayerRow({ player }) {
  const [confirmDel, setConfirmDel] = useState(false)
  const unassignPlayer             = useUnassignPlayer()

  const handleUnassign = () => {
    unassignPlayer.mutate(player.id, {
      onSuccess: () => setConfirmDel(false),
      onError:   (err) => alert(err.response?.data?.error || "Failed to remove from team"),
    })
  }

  if (confirmDel) {
    return (
      <div className="flex items-center gap-3 px-4 py-2.5 bg-rose-400/5 rounded-lg">
        <p className="text-xs text-rose-400 flex-1">
          Remove <span className="font-semibold">{player.name}</span> from this team? They'll stay in the player list.
        </p>
        <button onClick={() => setConfirmDel(false)}
          className="text-xs px-2.5 py-1 rounded-lg border border-surface-border text-slate-400 hover:text-white">
          Cancel
        </button>
        <button onClick={handleUnassign} disabled={unassignPlayer.isPending}
          className="text-xs px-2.5 py-1 rounded-lg bg-rose-500 text-white font-semibold disabled:opacity-50">
          {unassignPlayer.isPending ? "Removing…" : "Yes, remove"}
        </button>
      </div>
    )
  }

  return (
    <div className="flex items-center gap-3 px-4 py-2.5 hover:bg-surface-hover rounded-lg transition-colors group">
      <PlayerAvatar player={player} size="sm" />
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium text-white truncate">{player.name}</p>
        {player.alias && <p className="text-xs text-slate-500">"{player.alias}"</p>}
      </div>
      <GradeBadge grade={player.grade} />
      <span className="text-xs font-mono text-slate-400 w-12 text-right">{player.marketValue}</span>
      <button
        onClick={() => setConfirmDel(true)}
        className="w-7 h-7 rounded-lg hover:bg-rose-400/10 flex items-center justify-center text-slate-500 hover:text-rose-400 transition-colors opacity-0 group-hover:opacity-100 flex-shrink-0"
        title="Remove player"
      >
        <Trash2 className="w-3.5 h-3.5" />
      </button>
    </div>
  )
}

function TeamRow({ team, players }) {
  const qc                              = useQueryClient()
  const [editing, setEditing]           = useState(false)
  const [name, setName]                 = useState(team.name)
  const [budget, setBudget]             = useState(team.budget ?? 1000)
  const [confirmDel, setConfirmDel]     = useState(false)
  const [expanded, setExpanded]         = useState(false)
  const [changingPwd, setChangingPwd]   = useState(false)
  const [newPassword, setNewPassword]   = useState("")
  const [pwdError, setPwdError]         = useState("")
  const [pwdSuccess, setPwdSuccess]     = useState(false)
  const [logoPreview, setLogoPreview]   = useState(null)   // local blob URL while editing
  const [logoFile, setLogoFile]         = useState(null)   // File to upload on save
  const logoInputRef                    = useRef(null)
  const updateTeam                      = useUpdateTeam()
  const deleteTeam                      = useDeleteTeam()
  const changePassword                  = useChangeTeamPassword()

  // Upload logo + save name/budget in one shot
  const saveWithLogo = useMutation({
    mutationFn: async ({ id, name, budget, file }) => {
      let logoUrl = undefined
      if (file) {
        logoUrl = await uploadTeamLogo(id, file)
        // Persist logo via /settings endpoint (admin-accessible)
        await teamsApi.updateSettings(id, { logoUrl })
      }
      // Always save name + budget via main patch
      return teamsApi.update(id, { name, budget })
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["teams"] })
      qc.invalidateQueries({ queryKey: ["teams-all"] })
      setEditing(false)
      setLogoFile(null)
      setLogoPreview(null)
    },
    onError: (err) => alert(err?.response?.data?.error || err?.message || "Update failed"),
  })

  // Sync budget state when team data is refreshed (e.g. after bulk budget update)
  useEffect(() => { setBudget(team.budget ?? 1000) }, [team.budget])

  const roster = players.filter(p => p.teamId === team.id)

  function handleLogoChange(e) {
    const file = e.target.files?.[0]
    if (!file) return
    setLogoFile(file)
    setLogoPreview(URL.createObjectURL(file))
  }

  const handleSave = () => {
    if (!name.trim()) return
    // Send the budget only if it was edited, so renaming never overwrites the purse
    const newBudget = Number(budget) === Number(team.budget ?? 1000) ? undefined : Number(budget)
    saveWithLogo.mutate({ id: team.id, name, budget: newBudget, file: logoFile })
  }

  function cancelEdit() {
    setEditing(false)
    setName(team.name)
    if (logoPreview) URL.revokeObjectURL(logoPreview)
    setLogoPreview(null)
    setLogoFile(null)
  }

  const handleDelete = () => {
    deleteTeam.mutate(team.id, {
      onSuccess: () => setConfirmDel(false),
      onError: (err) => alert(err.response?.data?.error || "Delete failed"),
    })
  }

  const handlePasswordSave = () => {
    setPwdError("")
    if (newPassword.length < 6) {
      setPwdError("Password must be at least 6 characters")
      return
    }
    changePassword.mutate({ id: team.id, newPassword }, {
      onSuccess: () => {
        setPwdSuccess(true)
        setNewPassword("")
        setTimeout(() => {
          setPwdSuccess(false)
          setChangingPwd(false)
        }, 2000)
      },
      onError: (err) => setPwdError(err.response?.data?.error || "Failed to change password"),
    })
  }

  const cancelPassword = () => {
    setChangingPwd(false)
    setNewPassword("")
    setPwdError("")
    setPwdSuccess(false)
  }

  return (
    <div className="border-b border-surface-border/60 last:border-b-0">
      <div className={cn(
        "flex items-center gap-3 px-5 py-3.5 transition-colors",
        confirmDel ? "bg-rose-400/5" : "hover:bg-surface-hover"
      )}>
        {/* Expand toggle */}
        <button
          onClick={() => setExpanded(e => !e)}
          className="w-6 h-6 rounded-lg flex items-center justify-center text-slate-500 hover:text-white transition-colors flex-shrink-0"
        >
          {expanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
        </button>

        {/* Avatar — clickable to change logo when editing */}
        <div className="relative flex-shrink-0">
          <TeamAvatar
            logoUrl={logoPreview ?? team.logoUrl}
            name={team.name}
            size="w-8 h-8"
            textSize="text-sm"
            className="rounded-lg"
            fallbackClassName="bg-surface-border text-slate-400 rounded-lg"
          />
          {editing && (
            <>
              <button
                type="button"
                onClick={() => logoInputRef.current?.click()}
                title="Change team logo"
                className="absolute -bottom-1 -right-1 w-5 h-5 rounded-full bg-accent flex items-center justify-center shadow-lg border border-pitch-900 hover:bg-accent/80 transition-colors"
              >
                <Camera className="w-2.5 h-2.5 text-white" />
              </button>
              <input
                ref={logoInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={handleLogoChange}
              />
            </>
          )}
        </div>

        {/* Name */}
        <div className="flex-1 min-w-0">
          {editing ? (
            <div className="flex items-center gap-2">
              <input value={name} onChange={e => setName(e.target.value)}
                onKeyDown={e => e.key === "Enter" && handleSave()}
                className="bg-pitch-800 border border-surface-border rounded-lg px-2.5 py-1 text-sm text-white focus:outline-none focus:border-accent/40 w-full max-w-xs" />
              <input type="number" value={budget} onChange={e => setBudget(e.target.value)}
                onKeyDown={e => e.key === "Enter" && handleSave()}
                placeholder="Budget"
                className="bg-pitch-800 border border-surface-border rounded-lg px-2.5 py-1 text-sm text-emerald-400 font-mono focus:outline-none focus:border-accent/40 w-24" />
            </div>
          ) : (
            <p className="text-sm font-medium text-white truncate">{team.name}</p>
          )}
          <p className="text-xs text-slate-500 mt-0.5 flex items-center gap-1.5">
            <Users className="w-3 h-3" /> {roster.length} player{roster.length !== 1 ? "s" : ""} · {team.points} pts
            <span className="text-emerald-400/80 font-mono ml-1">· Purse: {team.purse ?? team.budget ?? 1000} <span className="text-slate-600">(budget {team.budget ?? 1000})</span></span>
          </p>
        </div>

        {/* Confirm delete warning */}
        {confirmDel && (
          <div className="flex items-center gap-2 text-xs text-rose-400">
            <AlertTriangle className="w-3.5 h-3.5" />
            <span>Delete team + all players?</span>
          </div>
        )}

        {/* Actions */}
        <div className="flex items-center gap-2 flex-shrink-0">
          {editing ? (
            <>
              <button onClick={cancelEdit}
                className="w-7 h-7 rounded-lg border border-surface-border flex items-center justify-center text-slate-400 hover:text-white transition-colors">
                <X className="w-3.5 h-3.5" />
              </button>
              <button onClick={handleSave} disabled={saveWithLogo.isPending}
                className="w-7 h-7 rounded-lg bg-accent flex items-center justify-center text-white transition-colors disabled:opacity-60">
                {saveWithLogo.isPending
                  ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  : <Check className="w-3.5 h-3.5" />}
              </button>
            </>
          ) : confirmDel ? (
            <>
              <button onClick={() => setConfirmDel(false)}
                className="text-xs px-2.5 py-1 rounded-lg border border-surface-border text-slate-400 hover:text-white transition-colors">
                Cancel
              </button>
              <button onClick={handleDelete} disabled={deleteTeam.isPending}
                className="text-xs px-2.5 py-1 rounded-lg bg-rose-500 text-white font-semibold transition-colors disabled:opacity-50">
                {deleteTeam.isPending ? "Deleting…" : "Yes, delete"}
              </button>
            </>
          ) : (
            <>
              <button onClick={() => { setChangingPwd(e => !e); setEditing(false) }}
                className={cn(
                  "w-7 h-7 rounded-lg flex items-center justify-center transition-colors",
                  changingPwd
                    ? "bg-amber-400/15 text-amber-400"
                    : "hover:bg-surface text-slate-400 hover:text-amber-400"
                )}
                title="Change password">
                <KeyRound className="w-3.5 h-3.5" />
              </button>
              <button onClick={() => { setEditing(true); setChangingPwd(false); setLogoPreview(null); setLogoFile(null) }}
                className="w-7 h-7 rounded-lg hover:bg-surface flex items-center justify-center text-slate-400 hover:text-white transition-colors"
                title="Edit name">
                <Pencil className="w-3.5 h-3.5" />
              </button>
              <button onClick={() => setConfirmDel(true)}
                className="w-7 h-7 rounded-lg hover:bg-rose-400/10 flex items-center justify-center text-slate-400 hover:text-rose-400 transition-colors"
                title="Delete team">
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Change password panel */}
      {changingPwd && (
        <div className="px-5 pb-4 pl-14">
          <div className="bg-amber-400/5 border border-amber-400/20 rounded-xl p-4">
            <p className="text-xs font-semibold text-amber-400 mb-3 flex items-center gap-1.5">
              <KeyRound className="w-3.5 h-3.5" />
              Reset password for <span className="text-white">{team.name}</span> owner account
            </p>

            {pwdSuccess ? (
              <div className="flex items-center gap-2 text-emerald-400 text-sm font-semibold">
                <Check className="w-4 h-4" />
                Password changed successfully
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <input
                  type="password"
                  value={newPassword}
                  onChange={e => { setNewPassword(e.target.value); setPwdError("") }}
                  onKeyDown={e => e.key === "Enter" && handlePasswordSave()}
                  placeholder="New password (min 6 chars)"
                  className="flex-1 bg-pitch-800 border border-surface-border rounded-lg px-3 py-2 text-sm text-white placeholder-slate-600 focus:outline-none focus:border-amber-400/40 transition-colors"
                />
                <button
                  onClick={handlePasswordSave}
                  disabled={changePassword.isPending}
                  className="px-3 py-2 rounded-lg bg-amber-400 hover:bg-amber-300 text-pitch-900 text-sm font-semibold transition-colors disabled:opacity-50 flex-shrink-0"
                >
                  {changePassword.isPending ? "Saving…" : "Save"}
                </button>
                <button
                  onClick={cancelPassword}
                  className="w-8 h-8 rounded-lg border border-surface-border flex items-center justify-center text-slate-400 hover:text-white transition-colors flex-shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {pwdError && (
              <p className="text-xs text-rose-400 mt-2">{pwdError}</p>
            )}
          </div>
        </div>
      )}

      {/* Expanded roster */}
      {expanded && (
        <div className="px-5 pb-3 pl-14">
          {roster.length === 0 ? (
            <p className="text-xs text-slate-500 py-2">No players on this team yet.</p>
          ) : (
            <div className="space-y-0.5 bg-pitch-900/40 rounded-xl p-1.5 border border-surface-border">
              {roster.map(p => <RosterPlayerRow key={p.id} player={p} />)}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export default function ManageTeams({ players = [] }) {
  const { data: teams = [], isLoading } = useQuery({ queryKey: ["teams-all"], queryFn: teamsApi.listAll, refetchOnMount: "always" })

  if (isLoading) return <div className="text-slate-500 text-sm py-4">Loading teams…</div>

  return (
    <div className="card overflow-hidden">
      <div className="px-5 py-4 border-b border-surface-border">
        <h3 className="text-sm font-semibold text-white">Existing teams</h3>
        <p className="text-xs text-slate-500 mt-0.5">
          Click a team to expand its roster · pencil to rename · key to reset password · trash to delete
        </p>
      </div>
      {teams.length === 0 ? (
        <div className="px-5 py-10 text-center text-slate-500 text-sm">No teams yet — create one below.</div>
      ) : (
        <div>
          {teams.map(t => <TeamRow key={t.id} team={t} players={players} />)}
        </div>
      )}
    </div>
  )
}