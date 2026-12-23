import { useQuery, useQueries, useMutation, useQueryClient } from "@tanstack/react-query"
import { teamsApi, playersApi, recordsApi, fixturesApi, tradesApi, lineupsApi, favoritesApi, settingsApi, leagueInfoApi, uclApi, weeklyApi, uclKnockoutApi, auctionApi, revolutionApi, scoutingApi, auctionTargetsApi, auctionIntelApi, winrateApi, specialEditionsApi, teamKnockoutApi } from "./api"

export const QK = {
  teams:    ["teams"],
  team:     (id)     => ["teams", String(id)],
  players:  (params) => ["players", params ?? {}],
  player:   (id)     => ["players", String(id)],
  records:  ["records"],
  fixtures: (params) => ["fixtures", params ?? {}],
  recent:   ["fixtures", "recent"],
  trades:   (params) => ["trades", params ?? {}],
}

export const useSettings = () =>
  useQuery({ queryKey: ["settings"], queryFn: settingsApi.get, staleTime: 60000 })

export const useUpdateSettings = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ key, value }) => settingsApi.update(key, value),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["settings"] }),
  })
}

export const useUclGroups = () =>
  useQuery({ queryKey: ["ucl-groups"], queryFn: uclApi.groups })

export const useUclAdminGroups = () =>
  useQuery({ queryKey: ["ucl-admin-groups"], queryFn: uclApi.adminGroups })

export const useWeeklyTournaments = () =>
  useQuery({ queryKey: ["weekly-tournaments"], queryFn: weeklyApi.list })

export const useWeeklyTournament = (id) =>
  useQuery({ queryKey: ["weekly-tournament", id], queryFn: () => weeklyApi.get(id), enabled: !!id })

export const useCreateWeeklyTournament = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (name) => weeklyApi.create(name),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["weekly-tournaments"] }),
  })
}

export const useSetWeeklyPlayers = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, playerIds }) => weeklyApi.setPlayers(id, playerIds),
    onSuccess: (_, { id }) => qc.invalidateQueries({ queryKey: ["weekly-tournament", id] }),
  })
}

export const useSaveWeeklyResult = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ matchId, player1Score, player2Score, tieWinnerId, isWalkover }) =>
      weeklyApi.saveResult(matchId, player1Score, player2Score, tieWinnerId, isWalkover),
    onSuccess: (_, { tournamentId }) => {
      qc.invalidateQueries({ queryKey: ["weekly-tournament"] })
      qc.invalidateQueries({ queryKey: ["players"] })
    },
  })
}

export const useDeleteWeeklyTournament = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id) => weeklyApi.deleteTournament(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["weekly-tournaments"] }),
  })
}

export const useUpdateMatchPlayers = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ matchId, ...body }) => weeklyApi.updateMatchPlayers(matchId, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["weekly-tournament"] }),
  })
}

export const useResetWeeklyTournament = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id) => weeklyApi.reset(id),
    onSuccess: (_, id) => {
      qc.invalidateQueries({ queryKey: ["weekly-tournaments"] })
      qc.invalidateQueries({ queryKey: ["weekly-tournament", String(id)] })
    },
  })
}

export const useUclUnassigned = () =>
  useQuery({ queryKey: ["ucl-unassigned"], queryFn: uclApi.unassigned })

export const useUclStandings = () =>
  useQuery({ queryKey: ["ucl-standings"], queryFn: uclApi.standings, staleTime: 1000 * 60 })

export const useUclFixtures = () =>
  useQuery({ queryKey: ["ucl-fixtures"], queryFn: uclApi.fixtures, staleTime: 1000 * 60 })

export const useUclFixturesPublic = (groupId) =>
  useQuery({
    queryKey: ["ucl-fixtures-public", groupId],
    queryFn: () => uclApi.fixturesPublic(groupId),
    enabled: !!groupId,
    staleTime: 1000 * 60,
  })

export const useUclTopScorers = (enabled = true) =>
  useQuery({ queryKey: ["ucl-top-scorers"], queryFn: uclApi.topScorers, enabled, staleTime: 1000 * 60 * 2 })

export const useWeeklyCurrent = () =>
  useQuery({ queryKey: ["weekly-current"], queryFn: weeklyApi.current })

export const useUclKnockoutCurrent = () =>
  useQuery({ queryKey: ["ucl-knockout-current"], queryFn: uclKnockoutApi.current, staleTime: 0 })

export const useWeeklyTopScorers = (enabled = true) =>
  useQuery({ queryKey: ["weekly-top-scorers"], queryFn: weeklyApi.topScorers, enabled, staleTime: 1000 * 60 * 2 })

export const useRevolutionCurrent = () =>
  useQuery({ queryKey: ["revolution-current"], queryFn: revolutionApi.current })

export const useRevolutionTopScorers = () =>
  useQuery({ queryKey: ["revolution-top-scorers"], queryFn: revolutionApi.topScorers })

export const useRevolutionTournaments = () =>
  useQuery({ queryKey: ["revolution-tournaments"], queryFn: revolutionApi.list })

export const useRevolutionTournament = (id) =>
  useQuery({ queryKey: ["revolution-tournament", id], queryFn: () => revolutionApi.get(id), enabled: !!id })

export const useCreateRevolutionTournament = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (name) => revolutionApi.create(name),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["revolution-tournaments"] }),
  })
}

export const useSetRevolutionPlayers = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, playerIds }) => revolutionApi.setPlayers(id, playerIds),
    onSuccess: (_, { id }) => qc.invalidateQueries({ queryKey: ["revolution-tournament", id] }),
  })
}

export const useSaveRevolutionResult = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ matchId, player1Score, player2Score, tieWinnerId, isWalkover }) =>
      revolutionApi.saveResult(matchId, player1Score, player2Score, tieWinnerId, isWalkover),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["revolution-tournament"] })
      qc.invalidateQueries({ queryKey: ["revolution-current"] })
      qc.invalidateQueries({ queryKey: ["revolution-top-scorers"] })
    },
  })
}

export const useDeleteRevolutionTournament = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id) => revolutionApi.deleteTournament(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["revolution-tournaments"] }),
  })
}

export const useResetRevolutionTournament = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id) => revolutionApi.reset(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["revolution-tournaments"] })
      qc.invalidateQueries({ queryKey: ["revolution-tournament"] })
    },
  })
}

export const useUpdateRevolutionMatchPlayers = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ matchId, ...body }) => revolutionApi.updateMatchPlayers(matchId, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["revolution-tournament"] }),
  })
}

export const useCreateUclGroup = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (name) => uclApi.createGroup(name),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["ucl-groups"] }),
  })
}

export const useGenerateUclGroups = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (playerIds) => uclApi.generate(playerIds),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["ucl-groups"] })
      qc.invalidateQueries({ queryKey: ["ucl-admin-groups"] })
      qc.invalidateQueries({ queryKey: ["ucl-unassigned"] })
      qc.invalidateQueries({ queryKey: ["ucl-standings"] })
    },
  })
}

export const useResetGroupFixtures = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id) => uclApi.resetGroupFixtures(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["ucl-standings"] }),
  })
}
export const useRenameUclGroup = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, name }) => uclApi.renameGroup(id, name),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["ucl-groups"] }),
  })
}
export const useDeleteUclGroup = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id) => uclApi.deleteGroup(id),
    onSuccess: () => {
      qc.refetchQueries({ queryKey: ["ucl-groups"] })
      qc.refetchQueries({ queryKey: ["ucl-admin-groups"] })
      qc.refetchQueries({ queryKey: ["ucl-unassigned"] })
      qc.refetchQueries({ queryKey: ["ucl-standings"] })
      qc.refetchQueries({ queryKey: ["ucl-fixtures"] })
      qc.refetchQueries({ queryKey: ["ucl-top-scorers"] })
    },
  })
}
export const useAssignUclPlayer = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ groupId, playerId }) => uclApi.assignPlayer(groupId, playerId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["ucl-groups"] })
      qc.invalidateQueries({ queryKey: ["ucl-unassigned"] })
    },
  })
}
export const useUnassignUclPlayer = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (playerId) => uclApi.unassignPlayer(playerId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["ucl-groups"] })
      qc.invalidateQueries({ queryKey: ["ucl-unassigned"] })
      qc.invalidateQueries({ queryKey: ["ucl-standings"] })
    },
  })
}

export const useReplaceUclPlayer = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ playerId, replacementId }) =>
      uclApi.replacePlayer(playerId, replacementId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["ucl-groups"] })
      qc.invalidateQueries({ queryKey: ["ucl-unassigned"] })
      qc.invalidateQueries({ queryKey: ["ucl-standings"] })
      qc.invalidateQueries({ queryKey: ["ucl-fixtures"] })
    },
  })
}

export const useLeagueInfo = () =>
  useQuery({ queryKey: ["league-info"], queryFn: leagueInfoApi.list })

export const useCreateLeagueInfo = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: leagueInfoApi.create,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["league-info"] }),
  })
}
export const useUpdateLeagueInfo = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }) => leagueInfoApi.update(id, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["league-info"] }),
  })
}
export const useDeleteLeagueInfo = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id) => leagueInfoApi.delete(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["league-info"] }),
  })
}

export const useSeasonMatchRecords = (season) =>
  useQuery({
    queryKey: ["records", "season", season],
    queryFn:  () => recordsApi.bySeason(season),
    enabled:  !!season,
  })

export const useTeams = () =>
  useQuery({ queryKey: QK.teams, queryFn: teamsApi.list, staleTime: 1000 * 60 * 2 })

export const useAllTeams = () =>
  useQuery({ queryKey: ["all-teams"], queryFn: teamsApi.listAll, staleTime: 1000 * 60 * 5 })

export const useTopScorers = () =>
  useQuery({ queryKey: ["top-scorers"], queryFn: teamsApi.topScorers })

export const useTeamLeaguePlayoffs = () =>
  useQuery({ queryKey: ["team-league-playoffs"], queryFn: teamsApi.playoffsCurrent, staleTime: 1000 * 60 })

export const useGenerateLeaguePlayoffs = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: teamsApi.playoffsGenerate,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["team-league-playoffs"] }),
  })
}

export const useResetLeaguePlayoffs = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: teamsApi.playoffsReset,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["team-league-playoffs"] }),
  })
}

export const useLeaguePlayoffResult = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, team1Score, team2Score }) => teamsApi.playoffsResult(id, { team1Score, team2Score }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["team-league-playoffs"] }),
  })
}

export const useTossLeaguePlayoffMatch = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (matchId) => teamsApi.playoffsToss(matchId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["team-league-playoffs"] }),
  })
}

export const useTossChoiceLeaguePlayoffMatch = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ matchId, homeChoice }) => teamsApi.playoffsTossChoice(matchId, homeChoice),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["team-league-playoffs"] })
      qc.invalidateQueries({ queryKey: ["fixtures"] })
    },
  })
}

export const useForceLeaguePlayoffWinner = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ matchId, winnerId }) => teamsApi.playoffsForceWinner(matchId, winnerId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["team-league-playoffs"] }),
  })
}

export const useLeaguePlayoffTiebreaker = (matchId) =>
  useQuery({
    queryKey: ["league-playoff-tiebreaker", matchId],
    queryFn: () => teamsApi.playoffsTiebreakerGet(matchId),
    enabled: !!matchId,
  })

export const useSetupLeaguePlayoffTiebreaker = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ matchId, format, team1Players, team2Players }) =>
      teamsApi.playoffsTiebreakerSetup(matchId, format, team1Players, team2Players),
    onSuccess: (_, { matchId }) => {
      qc.invalidateQueries({ queryKey: ["league-playoff-tiebreaker", matchId] })
    },
  })
}

export const useSubmitLeaguePlayoffTiebreakerResults = () => {
  const qc = useQueryClient()
  return useMutation({
    // m4 and m5 are optional (omitted for 3v3 tiebreakers)
    mutationFn: ({ matchId, m1, m2, m3, m4, m5 }) =>
      teamsApi.playoffsTiebreakerResults(matchId, m1, m2, m3, m4, m5),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["team-league-playoffs"] })
      qc.invalidateQueries({ queryKey: ["league-playoff-tiebreaker"] })
    },
  })
}

export const useBestLeaguePerformer = (teamId) =>
  useQuery({
    queryKey: ["best-league-performer", teamId],
    queryFn: () => teamsApi.bestLeaguePerformer(teamId),
    enabled: !!teamId,
  })

export const useHallOfFame = () =>
  useQuery({ queryKey: ["hall-of-fame"], queryFn: teamsApi.hallOfFame })

export const useSeasonRecords = () =>
  useQuery({ queryKey: ["season-records"], queryFn: teamsApi.seasonRecords })

export const useChampionship = () =>
  useQuery({ queryKey: ["championship"], queryFn: teamsApi.championship, staleTime: 60000 })

export const useCreateSeasonRecord = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body) => teamsApi.createSeasonRecord(body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["season-records"] }),
  })
}

export const useUpdateSeasonRecord = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }) => teamsApi.updateSeasonRecord(id, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["season-records"] }),
  })
}

export const useDeleteSeasonRecord = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id) => teamsApi.deleteSeasonRecord(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["season-records"] }),
  })
}

export const useTeam = (id) =>
  useQuery({
    queryKey: QK.team(id), queryFn: () => teamsApi.get(id), enabled: !!id,
    // The admin can change the purse or squad at any time
    staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: true, refetchInterval: 30_000,
  })

export const usePlayers = (params) =>
  useQuery({ queryKey: QK.players(params), queryFn: () => playersApi.list(params), staleTime: 1000 * 60 * 2, enabled: !params?.teamId || !!params.teamId })

export const useMyPlayers = (teamId) =>
  useQuery({
    queryKey: QK.players({ teamId }),
    queryFn:  () => playersApi.list({ teamId }),
    enabled:  !!teamId,
  })

export const usePlayer = (id) =>
  useQuery({ queryKey: QK.player(id), queryFn: () => playersApi.get(id), enabled: !!id })

export const usePlayerSeasonSummary = (id) =>
  useQuery({ queryKey: ["player-season-summary", id], queryFn: () => playersApi.seasonSummary(id), enabled: !!id })

export const useAuctionTargets = (teamId) =>
  useQuery({ queryKey: ["auction-targets", teamId], queryFn: () => auctionTargetsApi.list(teamId), enabled: !!teamId })

export const usePlayerTargetInterest = (playerId) =>
  useQuery({
    queryKey: ["player-target-interest", playerId],
    queryFn:  () => auctionTargetsApi.playerInterest(playerId),
    enabled:  !!playerId,
    staleTime: 30000,
  })

export const useAddAuctionTarget = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body) => auctionTargetsApi.add(body),
    onSuccess: (_, { teamId }) => qc.invalidateQueries({ queryKey: ["auction-targets", teamId] }),
  })
}

export const useUpdateAuctionTarget = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }) => auctionTargetsApi.update(id, body),
    onSuccess: (_, vars) => qc.invalidateQueries({ queryKey: ["auction-targets", vars.teamId] }),
  })
}

export const useRemoveAuctionTarget = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id }) => auctionTargetsApi.remove(id),
    onSuccess: (_, vars) => qc.invalidateQueries({ queryKey: ["auction-targets", vars.teamId] }),
  })
}

export const useReorderAuctionTargets = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ orderedIds }) => auctionTargetsApi.reorder(orderedIds),
    onSuccess: (_, vars) => qc.invalidateQueries({ queryKey: ["auction-targets", vars.teamId] }),
  })
}

export const usePlayerGradeMatrix  = (playerId) =>
  useQuery({ queryKey: ["grade-matrix", playerId],  queryFn: () => auctionIntelApi.gradeMatrix(playerId),  enabled: !!playerId })

export const usePlayerNemesis = (playerId) =>
  useQuery({ queryKey: ["nemesis", playerId], queryFn: () => auctionIntelApi.nemesis(playerId), enabled: !!playerId })

export const useH2HVsSquad = (playerId, myTeamId) =>
  useQuery({ queryKey: ["h2h-vs-squad", playerId, myTeamId], queryFn: () => auctionIntelApi.h2hVsSquad(playerId, myTeamId), enabled: !!playerId && !!myTeamId })

export const useAuctionHistory = () =>
  useQuery({ queryKey: ["auction-history"], queryFn: () => auctionIntelApi.auctionHistory() })

export const useMVTrajectory = (playerId) =>
  useQuery({ queryKey: ["mv-trajectory", playerId], queryFn: () => auctionIntelApi.mvTrajectory(playerId), enabled: !!playerId })

export const useWinRateRanking = (type, season) =>
  useQuery({ queryKey: ["winrate-ranking", type, season], queryFn: () => winrateApi.list(type, season), staleTime: 1000 * 60 * 5 })

export const useWinRateSeasons = () =>
  useQuery({ queryKey: ["winrate-seasons"], queryFn: () => winrateApi.seasons(), staleTime: 1000 * 60 * 10 })

export const useTrophyHistory = () =>
  useQuery({ queryKey: ["trophy-history"], queryFn: () => teamsApi.trophyHistory(), staleTime: 1000 * 60 * 5 })

export const useTrophyHistoryYear = (year) =>
  useQuery({ queryKey: ["trophy-history", year], queryFn: () => teamsApi.trophyHistoryYear(year), enabled: !!year, staleTime: 1000 * 60 * 5 })

export const useTrophyYears = () =>
  useQuery({ queryKey: ["trophy-years"], queryFn: () => teamsApi.trophyYears(), staleTime: 1000 * 60 * 5 })

export const useUpdatePlayer = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }) => playersApi.update(id, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["players"] })
    },
  })
}

export const useSetPlayerAvatar = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }) => playersApi.setAvatar(id, body),
    onSuccess: (_data, { id }) => {
      qc.invalidateQueries({ queryKey: QK.player(id) })
      qc.invalidateQueries({ queryKey: ["players"] })
    },
  })
}

export const useRecords = () =>
  useQuery({ queryKey: QK.records, queryFn: recordsApi.list })

export const useLogRecord = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: recordsApi.create,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: QK.records })
      qc.invalidateQueries({ queryKey: ["players"] })
    },
  })
}

export const useLogTeamRecord = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: recordsApi.createTeam,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["players"] })
      qc.invalidateQueries({ queryKey: QK.records })
      qc.invalidateQueries({ queryKey: ["fixture-records"] })
      qc.invalidateQueries({ queryKey: QK.teams })
      qc.invalidateQueries({ queryKey: ["fixtures"] })
    },
  })
}

export const useFixtureRecords = (fixtureId) =>
  useQuery({
    queryKey: ["fixture-records", fixtureId],
    queryFn:  () => recordsApi.byFixture(fixtureId),
    enabled:  !!fixtureId,
    refetchInterval: 30000, // poll every 30s so both teams see each other's updates
  })

// Fetch records for multiple fixture IDs and merge them (used by MVP rankings)
export const useAllFixtureRecords = (fixtureIds = []) => {
  const results = useQueries({
    queries: fixtureIds.map(id => ({
      queryKey: ["fixture-records", id],
      queryFn:  () => recordsApi.byFixture(id),
      staleTime: 60000,
    })),
  })
  const data = results.flatMap(r => r.data ?? [])
  return { data }
}

export const useEditTeamRecord = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }) => recordsApi.updateTeam(id, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["fixture-records"] })
      qc.invalidateQueries({ queryKey: ["players"] })
      qc.invalidateQueries({ queryKey: QK.records })
      qc.invalidateQueries({ queryKey: QK.teams })
      qc.invalidateQueries({ queryKey: ["fixtures"] })
    },
  })
}

export const useDeleteTeamRecord = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id) => recordsApi.deleteTeam(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["fixture-records"] })
      qc.invalidateQueries({ queryKey: ["players"] })
      qc.invalidateQueries({ queryKey: QK.records })
      qc.invalidateQueries({ queryKey: QK.teams })
      qc.invalidateQueries({ queryKey: ["fixtures"] })
    },
  })
}

export const useEditRecord = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }) => recordsApi.update(id, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: QK.records })
      qc.invalidateQueries({ queryKey: ["players"] })
    },
  })
}

export const useDeleteRecord = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: recordsApi.delete,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: QK.records })
      qc.invalidateQueries({ queryKey: ["players"] })
    },
  })
}

export const useFixtures = (params) =>
  useQuery({ queryKey: QK.fixtures(params), queryFn: () => fixturesApi.list(params), staleTime: 1000 * 60 * 2 })

export const useRecentFixtures = () =>
  useQuery({ queryKey: QK.recent, queryFn: fixturesApi.recent })

export const useCreateFixture = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: fixturesApi.create,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["fixtures"] }),
  })
}

export const useGenerateSeasonFixtures = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: fixturesApi.generateSeason,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["fixtures"] }),
  })
}

export const useLeagueFormatPublic = () =>
  useQuery({ queryKey: ["league-format-public"], queryFn: () => fixturesApi.getFormatPublic() })

export const useUpdateFixture = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }) => fixturesApi.update(id, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["fixtures"] }),
  })
}

export const useUpdateRoundDate = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ round, date }) => fixturesApi.updateRoundDate(round, date),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["fixtures"] }),
  })
}

export const useDeleteFixture = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id) => fixturesApi.delete(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["fixtures"] }),
  })
}

export const useSaveFixtureResult = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, homeScore, awayScore, homeGoals, awayGoals }) =>
      fixturesApi.saveResult(id, homeScore, awayScore, homeGoals, awayGoals),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["fixtures"] })
      qc.invalidateQueries({ queryKey: QK.teams })
    },
  })
}

export const useCloseFixture = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id) => fixturesApi.close(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["fixtures"] })
      qc.invalidateQueries({ queryKey: QK.teams })
    },
  })
}

export const useReopenFixture = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id) => fixturesApi.reopen(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["fixtures"] })
      qc.invalidateQueries({ queryKey: QK.teams })
      qc.invalidateQueries({ queryKey: ["group-standings"] })
    },
  })
}

export const useTrades = (params) =>
  useQuery({ queryKey: QK.trades(params), queryFn: () => tradesApi.list(params) })

export const useRequestTrade = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body) => tradesApi.request(body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["trades"] }),
  })
}

export const useTeamReviewTrade = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, action, reason }) => tradesApi.teamReview(id, action, reason),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["trades"] }),
  })
}

export const useReviewTrade = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, action }) => tradesApi.review(id, action),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["trades"] })
      qc.invalidateQueries({ queryKey: ["players"] })
      qc.invalidateQueries({ queryKey: QK.teams })
    },
  })
}

export const useCancelTrade = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: tradesApi.cancel,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["trades"] }),
  })
}

export const useCreateTeam = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: teamsApi.create,
    onSuccess: () => qc.invalidateQueries({ queryKey: QK.teams }),
  })
}

export const useCreatePlayer = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: playersApi.create,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["players"] })
      qc.invalidateQueries({ queryKey: QK.teams })
    },
  })
}

export const useDeletePlayer = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id) => playersApi.delete(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["players"] })
      qc.invalidateQueries({ queryKey: QK.teams })
    },
  })
}

export const useUnassignPlayer = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id) => playersApi.unassign(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["players"] })
      qc.invalidateQueries({ queryKey: QK.teams })
    },
  })
}

export const useDeleteTeam = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id) => teamsApi.delete(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: QK.teams })
      qc.invalidateQueries({ queryKey: ["players"] })
    },
  })
}

export const useUpdateTeam = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }) => teamsApi.update(id, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: QK.teams }),
  })
}

export const useUpdateTeamSettings = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }) => teamsApi.updateSettings(id, body),
    onSuccess: (data, variables) => {
      qc.invalidateQueries({ queryKey: QK.teams })
      qc.invalidateQueries({ queryKey: QK.team(variables.id) })
    },
  })
}

export const useChangeTeamPassword = () => {
  return useMutation({
    mutationFn: ({ id, newPassword }) => teamsApi.changePassword(id, newPassword),
  })
}

// ── Lineup hooks ──────────────────────────────────────────────────────────────

export const useLineup = (fixtureId) =>
  useQuery({
    queryKey: ["lineup", fixtureId],
    queryFn:  () => lineupsApi.get(fixtureId),
    enabled:  !!fixtureId,
  })

export const useSaveLineup = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ fixtureId, matchups }) => lineupsApi.save(fixtureId, matchups),
    onSuccess: (_, { fixtureId }) => qc.invalidateQueries({ queryKey: ["lineup", fixtureId] }),
  })
}

export const useClearLineup = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (fixtureId) => lineupsApi.delete(fixtureId),
    onSuccess: (_, fixtureId) => qc.invalidateQueries({ queryKey: ["lineup", fixtureId] }),
  })
}

export const useH2H = (p1Id, p2Id) =>
  useQuery({
    queryKey: ["h2h", p1Id, p2Id],
    queryFn:  () => lineupsApi.h2h(p1Id, p2Id),
    enabled:  !!p1Id && !!p2Id,
  })

// ── Favorites hooks ───────────────────────────────────────────────────────────

export const useFavorites = () =>
  useQuery({ queryKey: ["favorites"], queryFn: favoritesApi.list })

export const useToggleFavorite = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ playerId, isFavorited }) =>
      isFavorited ? favoritesApi.remove(playerId) : favoritesApi.add(playerId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["favorites"] }),
  })
}
// UCL Knockout hooks
export const useUclKnockoutList = () =>
  useQuery({ queryKey: ["ucl-knockout-list"], queryFn: uclKnockoutApi.list })

export const useUclKnockout = (id) =>
  useQuery({ queryKey: ["ucl-knockout", id], queryFn: () => uclKnockoutApi.get(id), enabled: !!id })

export const useUclGroupStandings = () =>
  useQuery({ queryKey: ["ucl-group-standings-all"], queryFn: uclKnockoutApi.groupStandings })

export const useCreateUclKnockout = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ name, selectedPlayerIds }) => uclKnockoutApi.create(name, selectedPlayerIds),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["ucl-knockout-list"] }),
  })
}

export const useSaveUclKnockoutResult = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ matchId, player1Score, player2Score, tieWinnerId, isWalkover }) =>
      uclKnockoutApi.saveResult(matchId, player1Score, player2Score, tieWinnerId, isWalkover),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["ucl-knockout"] }),
  })
}

export const useUpdateUclKnockoutMatchPlayers = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ matchId, ...body }) => uclKnockoutApi.updateMatchPlayers(matchId, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["ucl-knockout"] }),
  })
}

export const useResetUclKnockout = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id) => uclKnockoutApi.reset(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["ucl-knockout-list"] }),
  })
}

export const useStartUclKnockout = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id) => uclKnockoutApi.start(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["ucl-knockout-list"] })
      qc.invalidateQueries({ queryKey: ["ucl-knockout"] })
      qc.invalidateQueries({ queryKey: ["ucl-knockout-current"] })
    },
  })
}

export const useDeleteUclKnockout = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id) => uclKnockoutApi.deleteTournament(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["ucl-knockout-list"] }),
  })
}

// ── Player Auction ──────────────────────────────────────────────────────
// Polled every 1.5s for live updates — both admin and the public live view
// use this same hook, so they always agree on what's actually happening.
// The 1.5s poll here is now just a fallback safety net in case a client's
// WebSocket connection silently drops — the actual real-time sync happens
// via useAuctionSocket, which pushes updates instantly instead of waiting
// on this interval.
export const useAuctionCurrent = () =>
  useQuery({ queryKey: ["auction-current"], queryFn: auctionApi.current, refetchInterval: 20000 })

function useAuctionMutation(fn) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: fn,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["auction-current"] }),
  })
}

export const useStartAuction    = () => useAuctionMutation(({ budget, teamIds }) => auctionApi.start(budget, teamIds))
export const useRetainPlayer    = () => useAuctionMutation(({ sessionId, teamId, playerId, price }) => auctionApi.retain(sessionId, teamId, playerId, price))
export const useRemoveRetention = () => useAuctionMutation((id) => auctionApi.removeRetention(id))
export const useAddToPool       = () => useAuctionMutation(({ sessionId, playerId }) => auctionApi.addToPool(sessionId, playerId))
export const useRemoveFromPool  = () => useAuctionMutation((id) => auctionApi.removeFromPool(id))
export const useBuildAuctionPool = () => useAuctionMutation((sessionId) => auctionApi.buildPool(sessionId))
export const useNextAuctionPlayer = () => useAuctionMutation(({ sessionId, playerId }) => auctionApi.nextPlayer(sessionId, playerId))

// Bidding needs to feel instant — clicking "+₹5" or "Set Bid" updates the
// screen immediately (optimistic), before the server even responds, since
// waiting for a full round-trip + refetch on every single bid is exactly
// what "feels slow" compared to the original standalone app (which had no
// network calls at all). Only reconciles/rolls back if the server actually
// disagrees (e.g., someone else's bid landed first).
// Deliberately a PLAIN mutation with zero side effects of its own — no
// optimistic update, no onSuccess refetch. AuctionAdmin's bid queue owns
// the instant-feedback responsibility entirely (one optimistic write per
// click, immediately), and the WebSocket broadcast is what delivers the
// authoritative confirmed state afterward. If this used the shared
// useAuctionMutation helper, its built-in onSuccess refetch would fire
// once per queued bid — exactly the redundant-network-traffic problem
// already fixed once today, just reintroduced through the queue instead.
export const usePlaceBid = () =>
  useMutation({
    mutationFn: ({ sessionId, teamId, amount }) => auctionApi.bid(sessionId, teamId, amount),
  })

// Quick-bid ("+₹5" button) — the amount itself is decided atomically on
// the server (see routes/auction.js), immune to network-reordering races
// that a client-computed target amount is vulnerable to. The optimistic
// update here mirrors that same relative logic (just "+5 to whatever's
// currently shown"), so it can never drift out of sync with the eventual
// authoritative value the way computing an absolute target could.
export const useQuickBid = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ sessionId, teamId }) => auctionApi.quickBid(sessionId, teamId),
    onMutate: async ({ teamId }) => {
      await qc.cancelQueries({ queryKey: ["auction-current"] })
      const previous = qc.getQueryData(["auction-current"])
      if (previous?.session) {
        const bidderTeam = previous.teams?.find(t => t.id === teamId)
        qc.setQueryData(["auction-current"], {
          ...previous,
          session: {
            ...previous.session,
            currentBid: previous.session.currentBid + 5,
            currentBidderTeamId: teamId,
            currentBidderTeamName: bidderTeam?.name ?? previous.session.currentBidderTeamName,
          },
        })
      }
      return { previous }
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) qc.setQueryData(["auction-current"], context.previous)
    },
  })
}

export const useSellPlayer      = () => useAuctionMutation(({ sessionId, ...opts }) => auctionApi.sell(sessionId, opts))
export const useMarkUnsold      = () => useAuctionMutation((sessionId) => auctionApi.markUnsold(sessionId))
export const useAdvanceAuctionRound = () => useAuctionMutation((sessionId) => auctionApi.advanceRound(sessionId))
export const useCompleteAuction = () => useAuctionMutation((sessionId) => auctionApi.complete(sessionId))
export const useSetBidder    = () => useAuctionMutation(({ sessionId, teamId }) => auctionApi.setBidder(sessionId, teamId))
export const useReduceBid    = () => useAuctionMutation((sessionId) => auctionApi.reduceBid(sessionId))
export const useExtraTime    = () => useAuctionMutation((sessionId) => auctionApi.extraTime(sessionId))
export const useUndoLastSale = () => useAuctionMutation((sessionId) => auctionApi.undoLastSale(sessionId))
export const useDeleteAuctionSession = () => useAuctionMutation((sessionId) => auctionApi.deleteSession(sessionId))
export const useUpdateAuctionTeamIds = () => useAuctionMutation(({ sessionId, teamIds }) => auctionApi.updateTeamIds(sessionId, teamIds))
export const useEnterAuction = () => useAuctionMutation((sessionId) => auctionApi.enter(sessionId))
export const useLeaveAuction = () => useAuctionMutation((sessionId) => auctionApi.leave(sessionId))
// ── Player comparison & performance zones ────────────────────────────────
export const usePlayerCompareStats    = (id) =>
  useQuery({ queryKey: ["player-compare-stats", String(id)], queryFn: () => playersApi.compareStats(id), enabled: !!id })

export const usePlayerPerformanceZones = (id, season = "current") =>
  useQuery({ queryKey: ["player-performance-zones", String(id), season], queryFn: () => playersApi.performanceZones(id, season), enabled: !!id })

export const usePlayerPercentiles = (id) =>
  useQuery({ queryKey: ["player-percentiles", String(id)], queryFn: () => playersApi.percentiles(id), enabled: !!id })
export const useScoutingReport = (myTeamId, oppTeamId) =>
  useQuery({
    queryKey: ["scouting-report", myTeamId, oppTeamId],
    queryFn: () => scoutingApi.getReport(myTeamId, oppTeamId),
    enabled: !!myTeamId && !!oppTeamId,
  })
// ── Special Editions ─────────────────────────────────────────────────────────

export const useSpecialEditions = () =>
  useQuery({ queryKey: ["special-editions"], queryFn: specialEditionsApi.list, staleTime: 1000 * 60 * 5 })

export const useCreateSpecialEdition = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body) => specialEditionsApi.create(body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["special-editions"] }),
  })
}

export const useUpdateSpecialEdition = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }) => specialEditionsApi.update(id, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["special-editions"] }),
  })
}

export const useDeleteSpecialEdition = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id) => specialEditionsApi.delete(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["special-editions"] }),
  })
}


// ── Team Knockout ─────────────────────────────────────────────────────────────
export const useTeamKnockoutCurrent = () =>
  useQuery({ queryKey: ["team-knockout-current"], queryFn: teamKnockoutApi.current })

export const useGenerateTeamKnockout = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => teamKnockoutApi.generate(),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["team-knockout-current"] }),
  })
}

export const useSaveTeamKnockoutLeg = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ matchId, leg, team1Score, team2Score }) =>
      teamKnockoutApi.saveLeg(matchId, leg, team1Score, team2Score),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["team-knockout-current"] })
      qc.invalidateQueries({ queryKey: ["players"] })
    },
  })
}

export const useDeleteTeamKnockout = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => teamKnockoutApi.deleteCurrent(),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["team-knockout-current"] })
      qc.invalidateQueries({ queryKey: ["fixtures"] })
    },
  })
}

export const useTossKnockoutMatch = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (matchId) => teamKnockoutApi.toss(matchId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["team-knockout-current"] }),
  })
}

export const useTossChoiceKnockoutMatch = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ matchId, homeChoice }) => teamKnockoutApi.tossChoice(matchId, homeChoice),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["team-knockout-current"] })
      qc.invalidateQueries({ queryKey: ["fixtures"] })
    },
  })
}

export const useForceKnockoutWinner = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ matchId, winnerId }) => teamKnockoutApi.forceWinner(matchId, winnerId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["team-knockout-current"] })
      qc.invalidateQueries({ queryKey: ["fixtures"] })
    },
  })
}