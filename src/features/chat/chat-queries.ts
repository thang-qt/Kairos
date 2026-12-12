import { applyConversationCommand } from './conversation-event-reducer'
import type { ConversationCommandAck } from '@/lib/chat-backend'
import { getMessageTimestamp, normalizeSessions } from './utils'
import type { QueryClient } from '@tanstack/react-query'
import type { ConversationTurn, HistoryResponse, SessionMeta } from './types'
import type { ChatStatus, SessionSearchResult } from '@/lib/chat-backend'
import { getChatBackend } from '@/lib/chat-backend'
import { mapSessionCache } from './session-cache'
import type {
  SessionPage,
  SessionSearchSort,
} from '@/lib/chat-backend/contracts'

export const chatQueryKeys = {
  sessions: ['chat', 'sessions', 'paged'] as const,
  history: function history(friendlyId: string, sessionKey: string) {
    return ['chat', 'history', friendlyId, sessionKey] as const
  },
  sessionSearch: ['chat', 'session-search'] as const,
  sessionSearchResults: function sessionSearchResults(
    query: string,
    sort: SessionSearchSort,
  ) {
    return ['chat', 'session-search', query, sort] as const
  },
} as const

export function sessionListQueryOptions() {
  return {
    queryKey: chatQueryKeys.sessions,
    initialPageParam: null as string | null,
    queryFn: async function fetchSessionPage({
      pageParam,
      signal,
    }: {
      pageParam: string | null
      signal: AbortSignal
    }): Promise<SessionPage> {
      const backend = getChatBackend()
      if (!backend.listConversationPage)
        return {
          sessions: normalizeSessions(await backend.listConversations()),
          nextCursor: null,
        }
      const page = await backend.listConversationPage(pageParam, signal)
      return {
        sessions: normalizeSessions(page.sessions),
        nextCursor: page.nextCursor,
      }
    },
    getNextPageParam: function nextCursor(page: SessionPage) {
      return page.nextCursor ?? undefined
    },
  }
}

export async function fetchSessionSearch(
  query: string,
  sort: SessionSearchSort,
  signal?: AbortSignal,
): Promise<Array<SessionSearchResult>> {
  await waitForSessionSearchDebounce(signal)
  return getChatBackend().searchConversations(query, signal, sort)
}

function waitForSessionSearchDebounce(signal?: AbortSignal): Promise<void> {
  return new Promise(function waitForDebounce(resolve, reject) {
    const timeout = window.setTimeout(function resolveDebounce() {
      signal?.removeEventListener('abort', abort)
      resolve()
    }, 250)

    function abort() {
      window.clearTimeout(timeout)
      reject(new DOMException('Search request was cancelled', 'AbortError'))
    }

    if (signal?.aborted) {
      abort()
      return
    }
    signal?.addEventListener('abort', abort, { once: true })
  })
}

export function invalidateChatSessionQueries(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: chatQueryKeys.sessions }),
    queryClient.invalidateQueries({ queryKey: chatQueryKeys.sessionSearch }),
  ])
}

export async function fetchSessions(): Promise<Array<SessionMeta>> {
  const backend = getChatBackend()
  const sessions = await backend.listConversations()
  return normalizeSessions(sessions)
}

export async function fetchHistory(payload: {
  sessionKey: string
  friendlyId: string
}): Promise<HistoryResponse> {
  const backend = getChatBackend()
  return backend.getConversationHistory(payload)
}

export async function fetchChatStatus(): Promise<ChatStatus> {
  const backend = getChatBackend()
  return backend.getStatus()
}

export function isChatBackendUnavailable(status: {
  isError: boolean
  data?: ChatStatus
}) {
  return status.isError || status.data?.ok === false
}

export function updateHistoryMessages(
  queryClient: QueryClient,
  friendlyId: string,
  sessionKey: string,
  updater: (messages: Array<ConversationTurn>) => Array<ConversationTurn>,
) {
  const queryKey = chatQueryKeys.history(friendlyId, sessionKey)
  queryClient.setQueryData(queryKey, function update(data: unknown) {
    const current = data as HistoryResponse | undefined
    const messages = Array.isArray(current?.messages) ? current.messages : []
    const nextMessages = updater(messages)
    return {
      ...current,
      sessionKey: current?.sessionKey ?? sessionKey,
      sessionId: current?.sessionId,
      messages: nextMessages,
    }
  })
}

export function appendHistoryMessage(
  queryClient: QueryClient,
  friendlyId: string,
  sessionKey: string,
  message: ConversationTurn,
) {
  updateHistoryMessages(
    queryClient,
    friendlyId,
    sessionKey,
    function append(messages) {
      return [...messages, message]
    },
  )
}

export function updateHistoryMessageByClientId(
  queryClient: QueryClient,
  friendlyId: string,
  sessionKey: string,
  clientId: string,
  updater: (message: ConversationTurn) => ConversationTurn,
) {
  const optimisticId = `opt-${clientId}`
  updateHistoryMessages(
    queryClient,
    friendlyId,
    sessionKey,
    function update(messages) {
      return messages.map((message) => {
        if (
          message.clientId === clientId ||
          message.__optimisticId === clientId ||
          message.__optimisticId === optimisticId
        ) {
          return updater(message)
        }
        return message
      })
    },
  )
}

export function removeHistoryMessageByClientId(
  queryClient: QueryClient,
  friendlyId: string,
  sessionKey: string,
  clientId: string,
  optimisticId?: string,
) {
  updateHistoryMessages(
    queryClient,
    friendlyId,
    sessionKey,
    function remove(messages) {
      return messages.filter((message) => {
        if (message.clientId === clientId) return false
        if (message.__optimisticId === clientId) return false
        if (optimisticId && message.__optimisticId === optimisticId)
          return false
        return true
      })
    },
  )
}

export function clearHistoryMessages(
  queryClient: QueryClient,
  friendlyId: string,
  sessionKey: string,
) {
  const queryKey = chatQueryKeys.history(friendlyId, sessionKey)
  queryClient.setQueryData(queryKey, {
    sessionKey,
    messages: [],
  })
}

export function moveHistoryMessages(
  queryClient: QueryClient,
  fromFriendlyId: string,
  fromSessionKey: string,
  toFriendlyId: string,
  toSessionKey: string,
  preserveSource = false,
) {
  const fromKey = chatQueryKeys.history(fromFriendlyId, fromSessionKey)
  const toKey = chatQueryKeys.history(toFriendlyId, toSessionKey)
  const fromData = queryClient.getQueryData<HistoryResponse>(fromKey)
  if (!fromData) return
  const messages = Array.isArray(fromData.messages) ? fromData.messages : []
  queryClient.setQueryData(toKey, {
    sessionKey: toSessionKey,
    sessionId: fromData.sessionId,
    messages,
  })
  if (!preserveSource)
    queryClient.removeQueries({ queryKey: fromKey, exact: true })
}

export function updateSessionLastMessage(
  queryClient: QueryClient,
  sessionKey: string,
  friendlyId: string,
  message: ConversationTurn,
) {
  const messageUpdatedAt = getMessageTimestamp(message)
  queryClient.setQueryData(
    chatQueryKeys.sessions,
    function update(currentSessions: unknown) {
      return mapSessionCache(currentSessions, function transform(sessions) {
        const matchedIndex = sessions.findIndex((session) => {
          return session.key === sessionKey || session.friendlyId === friendlyId
        })
        const nextSessions = sessions.map((session, index) => {
          if (index !== matchedIndex) {
            return session
          }
          return mergeSessionMessage(session, message, messageUpdatedAt)
        })

        if (matchedIndex < 0) {
          nextSessions.unshift(
            mergeSessionMessage(
              {
                key: sessionKey,
                friendlyId,
              },
              message,
              messageUpdatedAt,
            ),
          )
        }

        return sortSessionsByUpdatedAt(nextSessions)
      })
    },
  )
}

export function upsertSessionSummary(
  queryClient: QueryClient,
  session: SessionMeta,
) {
  queryClient.setQueryData(
    chatQueryKeys.sessions,
    function update(currentSessions: unknown) {
      return mapSessionCache(currentSessions, function transform(sessions) {
        const matchedIndex = sessions.findIndex((currentSession) => {
          return (
            currentSession.key === session.key ||
            currentSession.friendlyId === session.friendlyId
          )
        })
        if (matchedIndex < 0) {
          return sortSessionsByUpdatedAt([session, ...sessions])
        }

        const nextSessions = [...sessions]
        nextSessions[matchedIndex] = {
          ...nextSessions[matchedIndex],
          ...session,
        }
        return sortSessionsByUpdatedAt(nextSessions)
      })
    },
  )
  queryClient.setQueryData<SessionMeta>(
    ['chat', 'session-summary', session.friendlyId],
    function updateSummary(previous) {
      return { ...previous, ...session }
    },
  )
}

function mergeSessionMessage(
  session: SessionMeta,
  message: ConversationTurn,
  messageUpdatedAt: number,
): SessionMeta {
  const totalTokens = extractUsageTotalTokens(message)
  return {
    ...session,
    lastMessage: message,
    totalTokens:
      typeof totalTokens === 'number' ? totalTokens : session.totalTokens,
    updatedAt:
      typeof session.updatedAt === 'number' &&
      Number.isFinite(session.updatedAt) &&
      session.updatedAt > messageUpdatedAt
        ? session.updatedAt
        : messageUpdatedAt,
  }
}

function extractUsageTotalTokens(
  message: ConversationTurn,
): number | undefined {
  const details = message.details
  if (!details || typeof details !== 'object') {
    return undefined
  }

  const usage =
    'usage' in details && details.usage && typeof details.usage === 'object'
      ? details.usage
      : details
  const totalTokens = 'totalTokens' in usage ? usage.totalTokens : undefined

  return typeof totalTokens === 'number' && Number.isFinite(totalTokens)
    ? totalTokens
    : undefined
}

function sortSessionsByUpdatedAt(
  sessions: Array<SessionMeta>,
): Array<SessionMeta> {
  return [...sessions].sort((a, b) => {
    const aPinned = a.isPinned === true
    const bPinned = b.isPinned === true
    if (aPinned !== bPinned) {
      return aPinned ? -1 : 1
    }
    const aUpdatedAt =
      typeof a.updatedAt === 'number' && Number.isFinite(a.updatedAt)
        ? a.updatedAt
        : 0
    const bUpdatedAt =
      typeof b.updatedAt === 'number' && Number.isFinite(b.updatedAt)
        ? b.updatedAt
        : 0
    return bUpdatedAt - aUpdatedAt
  })
}

export function removeSessionFromCache(
  queryClient: QueryClient,
  sessionKey: string,
  friendlyId: string,
) {
  queryClient.setQueryData(
    chatQueryKeys.sessions,
    function update(messages: unknown) {
      return mapSessionCache(messages, function remove(sessions) {
        return sessions.filter(function keep(session) {
          return session.key !== sessionKey && session.friendlyId !== friendlyId
        })
      })
    },
  )

  queryClient.removeQueries({
    queryKey: ['chat', 'session-summary', friendlyId],
    exact: true,
  })
  queryClient.removeQueries({
    queryKey: ['chat', 'history', friendlyId],
    exact: false,
  })
  if (sessionKey && sessionKey !== friendlyId) {
    queryClient.removeQueries({
      queryKey: ['chat', 'history', sessionKey],
      exact: false,
    })
  }
}

export function acceptConversationCommand(
  queryClient: QueryClient,
  friendlyId: string,
  sessionKey: string,
  ack: ConversationCommandAck,
) {
  const key = chatQueryKeys.history(friendlyId, sessionKey)
  queryClient.setQueryData<HistoryResponse>(
    key,
    function acknowledge(previous) {
      if ((ack.revision ?? -1) < (previous?.revision ?? -1)) return previous
      return {
        ...previous,
        sessionKey,
        revision: ack.revision ?? previous?.revision,
        messages: applyConversationCommand(previous?.messages ?? [], ack),
      }
    },
  )
}
