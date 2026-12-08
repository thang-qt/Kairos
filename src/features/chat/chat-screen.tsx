import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useShortcut } from '@/lib/use-shortcut'

import { countConversationTokens, isSessionNotFound } from './utils'
import {
  clearHistoryMessages,
  fetchChatStatus,
  invalidateChatSessionQueries,
  isChatBackendUnavailable,
} from './chat-queries'
import {
  appShellUiQueryKey,
  getAppShellUiState,
  setAppShellUiState,
} from '@/app/layout/app-shell-ui'
import { ChatSidebar } from './components/chat-sidebar'
import { ChatHeader } from './components/chat-header'
import { ChatMessageList } from './components/chat-message-list'
import { ChatComposer } from './components/chat-composer'
import { ConversationShortcuts } from './components/conversation-shortcuts'
import { BackendStatusMessage } from './components/backend-status-message'
import { MessageStatus } from './components/message-status'
import { UserTurnDeleteDialog } from './components/user-turn-delete-dialog'
import { hasPendingGeneration, isRecentSession } from './pending-send'
import { useChatMeasurements } from './hooks/use-chat-measurements'
import { useChatHistory } from './hooks/use-chat-history'
import { useAppMobile } from '@/app/layout/use-app-mobile'
import { useChatSessions } from './hooks/use-chat-sessions'
import { useChatStream } from './hooks/use-chat-stream'
import { useChatRedirect } from './hooks/use-chat-redirect'
import { useChatRuns } from './hooks/use-chat-runs'
import { useChatRestoration } from './hooks/use-chat-restoration'
import { useChatMutations } from './hooks/use-chat-mutations'
import {
  beginFreshNewChat,
  displayConversationModelID,
  useConversationSettings,
} from './conversation-settings'
import { RIGHT_SIDEBAR_WIDTH, RightSidebar } from './components/right-sidebar'
import type { RightSidebarTab } from './components/right-sidebar'
import {
  ACTIVITY_SIDEBAR_WIDTH,
  ActivitySidebar,
} from './components/activity-sidebar'
import { useMcpToolLabels } from './hooks/use-mcp'
import { AppShell } from '@/components/app-shell'
import { GlobalShortcuts } from '@/components/global-shortcuts'
import { useConversationExport } from '@/features/chat/export/use-conversation-export'
import { useChatSettings } from '@/app/preferences/app-preferences'
import {
  appQueryKeys,
  updatePreferences,
  type ModelsPayload,
  useCapabilitiesQuery,
  useChatSettingsPreferencesQuery,
  useModelsQuery,
} from '@/lib/app-api'
import {
  useGenUIActionBridge,
  useGenUIStore,
} from '@/features/genui/genui-actions'
import { providerModelKey } from '@/lib/model-utils'
import type { MCPApproval } from '@/lib/mcp-api'

// The settings and activity panels share the right edge; only one is open.
// The activity panel shows the turn whose chip opened it, and only within
// the conversation it was opened from.
type RightPanel =
  | { kind: 'settings' }
  | { kind: 'activity'; key: string; conversationId: string }

const EMPTY_APPROVALS: Array<MCPApproval> = []

type ChatScreenProps = {
  activeFriendlyId: string
  isNewChat?: boolean
  onSessionResolved?: (payload: {
    sessionKey: string
    friendlyId: string
  }) => void
  forcedSessionKey?: string
  targetMessageId?: string
}

export function ChatScreen({
  activeFriendlyId,
  isNewChat = false,
  onSessionResolved,
  forcedSessionKey,
  targetMessageId,
}: ChatScreenProps) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [isRedirecting, setIsRedirecting] = useState(false)
  const [rightPanel, setRightPanel] = useState<RightPanel | null>(null)
  const rightSidebarOpen = rightPanel?.kind === 'settings'
  const activeActivityKey =
    rightPanel?.kind === 'activity' &&
    rightPanel.conversationId === activeFriendlyId
      ? rightPanel.key
      : null
  const activityOpen = activeActivityKey !== null
  const [throwawayMode, setThrowawayMode] = useState(false)
  const [rightSidebarTab, setRightSidebarTab] =
    useState<RightSidebarTab>('options')
  const { headerRef, composerRef, mainRef, pinGroupMinHeight, headerHeight } =
    useChatMeasurements()
  const [pinToTop, setPinToTop] = useState(() => hasPendingGeneration())
  const { settings } = useChatSettings()
  const modelsQuery = useModelsQuery()
  const chatSettingsQuery = useChatSettingsPreferencesQuery()
  const models = modelsQuery.data?.models ?? []
  const defaultModelId = modelsQuery.data?.preferences.defaultModelId
  const capabilitiesQuery = useCapabilitiesQuery()
  const genuiEnabled = capabilitiesQuery.data?.genui?.enabled ?? true
  useEffect(() => {
    useGenUIStore.getState().setEnabled(genuiEnabled)
  }, [genuiEnabled])
  const genuiPreferences = modelsQuery.data?.preferences
  const accountGenuiEnabled = genuiPreferences?.genuiConfigured
    ? genuiPreferences.genuiEnabled
    : undefined
  useEffect(() => {
    useGenUIStore.getState().setUserEnabled(accountGenuiEnabled)
    return () => useGenUIStore.getState().setUserEnabled(undefined)
  }, [accountGenuiEnabled])
  const shouldMigrateGenuiOptOut =
    genuiPreferences?.genuiConfigured === false &&
    settings.genuiEnabled === false
  useEffect(() => {
    if (!shouldMigrateGenuiOptOut) return
    // Preserve a previous device opt-out, but never supersede an account
    // choice another device made between the read and this migration.
    void updatePreferences({ genuiEnabled: false, genuiOnlyIfUnset: true })
      .then((preferences) => {
        queryClient.setQueryData<ModelsPayload>(appQueryKeys.models, (value) =>
          value ? { ...value, preferences } : value,
        )
      })
      .catch(() => {
        /* The local renderer still honors the existing opt-out. */
      })
  }, [queryClient, shouldMigrateGenuiOptOut])
  const { isMobile } = useAppMobile(queryClient)
  const {
    sessionsReady,
    sessions,
    activeSession,
    activeExists,
    activeSessionKey,
    hasActiveTitle,
    activeTitle,
    sessionsError,
    hasMoreSessions,
    loadingMoreSessions,
    sessionLoadError,
    loadMoreSessions,
  } = useChatSessions({ activeFriendlyId, isNewChat, forcedSessionKey })
  const {
    settings: conversationSettings,
    updateSettings: updateConversationSettings,
  } = useConversationSettings({
    conversationId: isNewChat ? 'new' : activeFriendlyId,
    session: activeSession,
    defaultSettings: chatSettingsQuery.data?.defaultSettings,
    modelOverrides: chatSettingsQuery.data?.modelOverrides,
    defaultModelId,
  })
  const resolvedConversationModel = displayConversationModelID(
    conversationSettings.model,
    models,
    defaultModelId,
  )
  const resolvedConversationModelDetails = models.find(
    function matchResolvedModel(model) {
      return (
        providerModelKey(model) === resolvedConversationModel ||
        model.id === resolvedConversationModel
      )
    },
  )
  const modelLabelById = useMemo(() => {
    const map = new Map<string, string>()
    for (const model of models) {
      const normalizedName = model.name?.trim()
      map.set(providerModelKey(model), normalizedName || model.id)
    }
    return map
  }, [models])
  const handleSelectConversationModel = useCallback(
    function handleSelectConversationModel(modelId: string) {
      updateConversationSettings({ model: modelId })
    },
    [updateConversationSettings],
  )
  const {
    historyQuery,
    displayMessages,
    historyError,
    resolvedSessionKey,
    activeCanonicalKey,
    sessionKeyForHistory,
  } = useChatHistory({
    activeFriendlyId,
    activeSessionKey,
    forcedSessionKey,
    isNewChat,
    isRedirecting,
    activeExists,
    sessionsReady,
    queryClient,
  })
  const mcpToolLabels = useMcpToolLabels()
  const pendingApprovals =
    historyQuery.data?.pendingMcpApprovals ?? EMPTY_APPROVALS
  const usedTokens =
    typeof activeSession?.totalTokens === 'number' &&
    activeSession.totalTokens > 0
      ? activeSession.totalTokens
      : countConversationTokens(displayMessages)

  const { exportConversation, exportError } = useConversationExport({
    currentFriendlyId: activeFriendlyId,
    currentSessionKey: sessionKeyForHistory,
    sessionTitle: activeTitle,
  })

  const uiQuery = useQuery({
    queryKey: appShellUiQueryKey,
    queryFn: function readUiState() {
      return getAppShellUiState(queryClient)
    },
    initialData: function initialUiState() {
      return getAppShellUiState(queryClient)
    },
    staleTime: Infinity,
  })
  const backendStatusQuery = useQuery({
    queryKey: ['chat-backend', 'status'],
    queryFn: fetchChatStatus,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: 'always',
  })
  const backendStatusMountRef = useRef(Date.now())
  const backendStatusError =
    backendStatusQuery.error instanceof Error
      ? backendStatusQuery.error.message
      : backendStatusQuery.data && !backendStatusQuery.data.ok
        ? backendStatusQuery.data.detail || 'Chat backend unavailable'
        : null
  const backendUnavailable = isChatBackendUnavailable(backendStatusQuery)
  const backendError =
    backendStatusError ?? sessionsError ?? historyError ?? exportError
  const handleBackendRefetch = useCallback(() => {
    void backendStatusQuery.refetch()
  }, [backendStatusQuery])
  const isSidebarCollapsed = uiQuery.data.isSidebarCollapsed
  const handleActiveSessionDelete = useCallback(() => {
    setIsRedirecting(true)
    navigate({ to: '/new', replace: true })
  }, [navigate])
  const stableContentStyle = useMemo<React.CSSProperties>(() => ({}), [])
  const missingSessionError =
    isSessionNotFound(historyError ?? '') ||
    isSessionNotFound(sessionsError ?? '')

  const shouldRedirectToNew =
    !isNewChat &&
    !forcedSessionKey &&
    !isRecentSession(activeFriendlyId) &&
    sessionsReady &&
    !activeExists &&
    (missingSessionError ||
      (!historyQuery.isFetching && !historyQuery.isSuccess))

  const { refetch: refetchHistoryQuery } = historyQuery
  const refreshHistory = useCallback(() => {
    void refetchHistoryQuery()
  }, [refetchHistoryQuery])

  const hideUi = shouldRedirectToNew || isRedirecting

  const {
    activeRunIds,
    adoptScope,
    beginGeneration,
    finishAllRuns,
    finishGeneration,
    finishRun,
    reconcileActiveRunIds,
    setWaitingForResponse,
    startRun,
    waitingForResponse,
  } = useChatRuns({ refreshHistory, scopeKey: activeCanonicalKey })

  const handleSessionCreated = useCallback(
    function handleSessionCreated(payload: {
      sessionKey: string
      friendlyId: string
    }) {
      adoptScope(payload.sessionKey)
      onSessionResolved?.(payload)
    },
    [adoptScope, onSessionResolved],
  )

  const {
    restoreScrollTop,
    composerDraft,
    handleScrollTopChange,
    handleRestoreScrollTopApplied,
    storeCloneScrollRestore,
    stashCloneComposerDraft,
  } = useChatRestoration({
    activeFriendlyId,
    isNewChat,
  })

  const {
    sending,
    creatingSession,
    streamError,
    setStreamError,
    deletingUserTurn,
    setDeletingUserTurn,
    hasAvailableModel,
    send,
    handleRetryLastMessage,
    clearRetryableNetworkSend,
    handleStopGeneration,
    handleCloneMessage,
    handleOpenDeleteUserTurn,
    handleSaveEditedUserTurn,
    handleConfirmDeleteUserTurn,
  } = useChatMutations({
    activeFriendlyId,
    isNewChat,
    forcedSessionKey,
    resolvedSessionKey,
    activeSessionKey,
    onSessionResolved: onSessionResolved ? handleSessionCreated : undefined,
    resolvedConversationModel,
    conversationSettings,
    beginGeneration,
    finishGeneration,
    startRun,
    refreshHistory,
    setPinToTop,
    storeCloneScrollRestore,
    stashCloneComposerDraft,
    displayMessages,
    activeRunIds,
    throwawayMode,
  })

  // Generated UI can ask follow-up questions through its own buttons.
  useEffect(() => {
    useGenUIActionBridge.getState().setSendFollowUp((text) => {
      send(text, { reset: () => {}, setValue: () => {} })
    })
    return () => useGenUIActionBridge.getState().setSendFollowUp(null)
  }, [send])

  useEffect(() => {
    setStreamError(null)
  }, [activeFriendlyId, forcedSessionKey, isNewChat, setStreamError])

  const startNewChat = useCallback(() => {
    setStreamError(null)
    setWaitingForResponse(false)
    setPinToTop(false)
    setThrowawayMode(false)
    beginFreshNewChat()
    clearHistoryMessages(queryClient, 'new', 'new')
    navigate({ to: '/new' })
    if (isMobile) {
      setAppShellUiState(queryClient, function collapse(state) {
        return { ...state, isSidebarCollapsed: true }
      })
    }
  }, [isMobile, navigate, queryClient, setStreamError, setWaitingForResponse])

  const handleToggleSidebarCollapse = useCallback(() => {
    setAppShellUiState(queryClient, function toggle(state) {
      return { ...state, isSidebarCollapsed: !state.isSidebarCollapsed }
    })
  }, [queryClient])

  const handleSelectSession = useCallback(() => {
    if (!isMobile) return
    setAppShellUiState(queryClient, function collapse(state) {
      return { ...state, isSidebarCollapsed: true }
    })
  }, [isMobile, queryClient])

  const handleToggleRightSidebar = useCallback(() => {
    setRightPanel((current) =>
      current?.kind === 'settings' ? null : { kind: 'settings' },
    )
  }, [])

  const handleOpenActivity = useCallback(
    function handleOpenActivity(activityKey: string) {
      setRightPanel((current) =>
        current?.kind === 'activity' &&
        current.key === activityKey &&
        current.conversationId === activeFriendlyId
          ? null
          : {
              kind: 'activity',
              key: activityKey,
              conversationId: activeFriendlyId,
            },
      )
    },
    [activeFriendlyId],
  )

  const handleCloseRightPanel = useCallback(() => {
    setRightPanel(null)
  }, [])

  const handleOpenSidebar = useCallback(() => {
    setAppShellUiState(queryClient, function open(state) {
      return { ...state, isSidebarCollapsed: false }
    })
  }, [queryClient])

  const historyLoading = historyQuery.isLoading || isRedirecting
  const showBackendNotice =
    Boolean(backendStatusError) &&
    backendStatusQuery.errorUpdatedAt > backendStatusMountRef.current
  const historyEmpty = !historyLoading && displayMessages.length === 0

  useShortcut(
    'throwaway',
    function toggleThrowaway(event) {
      event.preventDefault()
      setThrowawayMode(function toggle(current) {
        return !current
      })
    },
    isNewChat && displayMessages.length === 0,
  )
  useShortcut('conversationPanel', function togglePanel(event) {
    event.preventDefault()
    handleToggleRightSidebar()
  })

  const backendNotice = useMemo(() => {
    const lastTurn = displayMessages.at(-1)
    if (
      !throwawayMode &&
      lastTurn?.role === 'assistant' &&
      ['aborted', 'error', 'interrupted'].includes(lastTurn.status ?? '')
    ) {
      return (
        <MessageStatus
          title={
            lastTurn.status === 'aborted'
              ? 'Response cancelled'
              : 'Response interrupted or failed'
          }
          description={
            lastTurn.error || 'The saved partial response is shown above.'
          }
          actionLabel={
            lastTurn.canRetry === false
              ? undefined
              : 'Retry response (may repeat tools)'
          }
          onAction={
            lastTurn.canRetry === false ? undefined : handleRetryLastMessage
          }
        />
      )
    }
    if (streamError) {
      return (
        <MessageStatus
          title="Message failed"
          description={streamError}
          actionLabel="Retry"
          onAction={handleRetryLastMessage}
        />
      )
    }
    if (modelsQuery.isSuccess && models.length === 0 && !backendError) {
      return (
        <MessageStatus
          title="No chat model available"
          description="Add a provider in Settings before sending messages."
        />
      )
    }
    if (!showBackendNotice || !backendError) return null
    return (
      <BackendStatusMessage
        state="error"
        error={backendError}
        onRetry={handleBackendRefetch}
      />
    )
  }, [
    displayMessages,
    activeRunIds,
    throwawayMode,
    backendError,
    handleBackendRefetch,
    handleRetryLastMessage,
    models.length,
    modelsQuery.isSuccess,
    showBackendNotice,
    streamError,
  ])

  useChatStream({
    activeFriendlyId,
    isNewChat,
    isRedirecting,
    resolvedSessionKey,
    sessionKeyForHistory,
    queryClient,
    refreshHistory,
    onChatEvent(payload) {
      const payloadSessionKey =
        typeof payload.sessionKey === 'string' ? payload.sessionKey : ''
      if (
        payloadSessionKey &&
        resolvedSessionKey &&
        payloadSessionKey !== resolvedSessionKey &&
        payloadSessionKey !== sessionKeyForHistory
      ) {
        return
      }
      const runId = typeof payload.runId === 'string' ? payload.runId : ''
      const state = typeof payload.state === 'string' ? payload.state : ''
      const streamErrorMessage =
        typeof payload.error === 'string' ? payload.error.trim() : ''
      if (state === 'reconcile' && Array.isArray(payload.activeRunIds)) {
        reconcileActiveRunIds(payload.activeRunIds)
      }
      if (runId && state === 'delta') {
        startRun(runId)
      }
      if (
        runId &&
        (state === 'final' || state === 'error' || state === 'aborted')
      ) {
        finishRun(runId)
      }
      if (
        !runId &&
        (state === 'final' || state === 'error' || state === 'aborted')
      ) {
        finishAllRuns()
      }
      if (state === 'final' || state === 'error' || state === 'aborted') {
        clearRetryableNetworkSend()
        void invalidateChatSessionQueries(queryClient)
      }
      if (state === 'error') {
        setStreamError(streamErrorMessage || 'The model request failed.')
        return
      }
      if (state === 'final') {
        setStreamError(null)
      }
    },
  })

  useChatRedirect({
    activeFriendlyId,
    isNewChat,
    isRedirecting,
    shouldRedirectToNew,
    sessionsReady,
    sessionKeyForHistory,
    queryClient,
    setIsRedirecting,
  })

  const sidebar = (
    <ChatSidebar
      sessions={sessions}
      hasMoreSessions={hasMoreSessions}
      loadingMoreSessions={loadingMoreSessions}
      sessionLoadError={sessionLoadError}
      onLoadMoreSessions={loadMoreSessions}
      activeFriendlyId={activeFriendlyId}
      creatingSession={creatingSession}
      onCreateSession={startNewChat}
      onToggleCollapse={handleToggleSidebarCollapse}
      onSelectSession={handleSelectSession}
      onActiveSessionDelete={handleActiveSessionDelete}
    />
  )

  return (
    <AppShell
      isMobile={isMobile}
      isSidebarCollapsed={isSidebarCollapsed}
      onCloseSidebar={handleToggleSidebarCollapse}
      sidebar={sidebar}
      mainRef={mainRef}
      hideChrome={hideUi}
      rightPanelWidth={
        rightSidebarOpen
          ? RIGHT_SIDEBAR_WIDTH
          : activityOpen
            ? ACTIVITY_SIDEBAR_WIDTH
            : 0
      }
      header={
        <ChatHeader
          activeTitle={
            isNewChat
              ? throwawayMode
                ? 'Throwaway conversation'
                : 'New conversation'
              : activeTitle
          }
          showActiveTitle={isNewChat || hasActiveTitle}
          wrapperRef={headerRef}
          isSidebarCollapsed={isSidebarCollapsed}
          onOpenSidebar={handleOpenSidebar}
          usedTokens={usedTokens}
          maxTokens={
            activeSession?.contextTokens ??
            resolvedConversationModelDetails?.contextWindow
          }
          onToggleRightSidebar={handleToggleRightSidebar}
          rightSidebarOpen={rightSidebarOpen}
          models={models}
          selectedModelId={resolvedConversationModel}
          defaultModelId={defaultModelId}
          modelsLoading={modelsQuery.isLoading}
          canSelectModel={modelsQuery.data?.capabilities.canSelectModel}
          defaultModelLocked={modelsQuery.data?.capabilities.defaultModelLocked}
          onSelectModel={handleSelectConversationModel}
          showThrowawayControl={isNewChat}
          throwawayMode={throwawayMode}
          throwawayModeLocked={displayMessages.length > 0}
          onToggleThrowawayMode={() => setThrowawayMode((current) => !current)}
        />
      }
      rightSidebar={
        hideUi ? null : (
          <>
            <ActivitySidebar
              isOpen={activityOpen}
              isMobile={isMobile}
              messages={displayMessages}
              selectedKey={activeActivityKey ?? undefined}
              mcpToolLabels={mcpToolLabels}
              onClose={handleCloseRightPanel}
            />
            <RightSidebar
              isOpen={rightSidebarOpen}
              isMobile={isMobile}
              activeTab={rightSidebarTab}
              onTabChange={setRightSidebarTab}
              onClose={handleCloseRightPanel}
              onExport={exportConversation}
              exportDisabled={
                isNewChat || historyLoading || displayMessages.length === 0
              }
              sessions={sessions}
              activeSessionKey={activeSessionKey || resolvedSessionKey}
              models={models}
              selectedModelId={resolvedConversationModel}
              defaultModelId={defaultModelId}
              modelsLoading={modelsQuery.isLoading}
              canSelectModel={modelsQuery.data?.capabilities.canSelectModel}
              defaultModelLocked={
                modelsQuery.data?.capabilities.defaultModelLocked
              }
              modelSettings={conversationSettings}
              onModelSettingsChange={updateConversationSettings}
            />
          </>
        )
      }
    >
      {hideUi ? null : (
        <>
          <ChatMessageList
            messages={displayMessages}
            loading={historyLoading}
            empty={historyEmpty}
            notice={backendNotice}
            noticePosition="end"
            waitingForResponse={waitingForResponse}
            activeRunIds={activeRunIds}
            sessionKey={activeCanonicalKey}
            modelLabelById={modelLabelById}
            mcpToolLabels={mcpToolLabels}
            pinToTop={pinToTop}
            pinGroupMinHeight={pinGroupMinHeight}
            headerHeight={headerHeight}
            contentStyle={stableContentStyle}
            onClone={throwawayMode ? undefined : handleCloneMessage}
            onEditUserTurn={
              throwawayMode ? undefined : handleSaveEditedUserTurn
            }
            onDeleteUserTurn={
              throwawayMode ? undefined : handleOpenDeleteUserTurn
            }
            onScrollTopChange={handleScrollTopChange}
            restoreScrollTop={restoreScrollTop}
            restoreKey={activeFriendlyId}
            targetMessageId={targetMessageId}
            onRestoreScrollTopApplied={handleRestoreScrollTopApplied}
            showConversationNavigator={
              settings.showConversationNavigator &&
              !isMobile &&
              rightPanel === null
            }
            activeActivityKey={activeActivityKey}
            onOpenActivity={handleOpenActivity}
          />
          <ConversationShortcuts messages={displayMessages} />
          <ChatComposer
            onSubmit={send}
            onStop={handleStopGeneration}
            isLoading={sending}
            canStop={waitingForResponse && (!isNewChat || throwawayMode)}
            disabled={sending || !hasAvailableModel || backendUnavailable}
            wrapperRef={composerRef}
            draft={composerDraft}
            autoFocus={isNewChat}
            approvals={pendingApprovals}
          />
        </>
      )}

      <GlobalShortcuts onToggleSidebar={handleToggleSidebarCollapse} />
      <UserTurnDeleteDialog
        open={deletingUserTurn !== null}
        onOpenChange={function handleOpenChange(open) {
          if (!open) {
            setDeletingUserTurn(null)
          }
        }}
        messagePreview={deletingUserTurn?.currentText ?? ''}
        onConfirm={handleConfirmDeleteUserTurn}
        onCancel={function handleCancelDelete() {
          setDeletingUserTurn(null)
        }}
      />
    </AppShell>
  )
}
