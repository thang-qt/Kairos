import { memo, useCallback, useLayoutEffect, useRef, useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowUp02Icon } from '@hugeicons/core-free-icons'
import type { ClipboardEvent, Ref } from 'react'

import type { AttachmentFile } from '@/features/chat/components/composer/attachment-button'
import {
  PromptInput,
  PromptInputAction,
  PromptInputTextarea,
} from '@/components/prompt-kit/prompt-input'
import { Button } from '@/components/ui/button'
import {
  AttachmentButton,
  prepareImageAttachment,
} from '@/features/chat/components/composer/attachment-button'
import { AttachmentPreviewList } from '@/features/chat/components/composer/attachment-preview'
import { cn } from '@/lib/utils'
import { shortcutTooltip } from '@/lib/shortcuts'
import {
  editLastMessageFromComposer,
  useComposerShortcuts,
} from './composer-shortcuts'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { MCPApproval } from '@/lib/mcp-api'
import { MCPApprovalDock } from './mcp-approval-dock'

type ChatComposerProps = {
  onSubmit: (value: string, helpers: ChatComposerHelpers) => void
  onStop?: () => void
  isLoading: boolean
  canStop?: boolean
  disabled: boolean
  wrapperRef?: Ref<HTMLDivElement>
  draft?: ChatComposerDraft | null
  autoFocus?: boolean
  // Remote tool calls waiting for the user. While any are pending the
  // approval replaces the prompt; the typed draft is kept underneath.
  approvals?: Array<MCPApproval>
}

type ChatComposerHelpers = {
  reset: () => void
  setValue: (value: string) => void
  attachments?: Array<AttachmentFile>
}

type ChatComposerDraft = {
  key: string
  value: string
}

function ChatComposerComponent({
  onSubmit,
  onStop,
  isLoading,
  canStop = false,
  disabled,
  wrapperRef,
  draft,
  autoFocus,
  approvals,
}: ChatComposerProps) {
  const awaitingApproval = Boolean(approvals && approvals.length > 0)
  const [attachments, setAttachments] = useState<Array<AttachmentFile>>([])
  const [attachmentGeneration, setAttachmentGeneration] = useState(0)
  const attachmentGenerationRef = useRef(0)
  const [pendingPastes, setPendingPastes] = useState(0)
  const pasteControllerRef = useRef<AbortController | null>(null)
  const promptRef = useRef<HTMLTextAreaElement | null>(null)
  useComposerShortcuts(promptRef, canStop, onStop)
  const valueRef = useRef('')
  const setValueRef = useRef<((value: string) => void) | null>(null)
  const focusPrompt = useCallback(() => {
    if (typeof window === 'undefined') return
    window.requestAnimationFrame(() => {
      promptRef.current?.focus()
    })
  }, [])
  const reset = useCallback(() => {
    pasteControllerRef.current?.abort()
    pasteControllerRef.current = null
    setPendingPastes(0)
    attachmentGenerationRef.current += 1
    setAttachmentGeneration(attachmentGenerationRef.current)
    if (setValueRef.current) {
      setValueRef.current('')
    }
    setAttachments((prev) => {
      prev.forEach((attachment) => {
        if (attachment.preview) {
          URL.revokeObjectURL(attachment.preview)
        }
      })
      return []
    })
    focusPrompt()
  }, [focusPrompt])
  function isCurrentAttachmentGeneration(generation: number): boolean {
    return generation === attachmentGenerationRef.current
  }
  const handleFileSelect = useCallback((file: AttachmentFile) => {
    setAttachments((prev) => [...prev, file])
  }, [])
  useLayoutEffect(function cancelPasteOnUnmount() {
    return () => pasteControllerRef.current?.abort()
  }, [])

  async function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    if (disabled || awaitingApproval || event.defaultPrevented) return
    const images = Array.from(event.clipboardData.files).filter((file) =>
      file.type.startsWith('image/'),
    )
    if (images.length === 0) return

    if (!event.clipboardData.getData('text/plain')) event.preventDefault()
    const controller = (pasteControllerRef.current ??= new AbortController())
    setPendingPastes((count) => count + 1)
    try {
      for (const image of images) {
        if (controller.signal.aborted) break
        await prepareImageAttachment(image, controller.signal, handleFileSelect)
      }
    } finally {
      if (!controller.signal.aborted) setPendingPastes((count) => count - 1)
    }
  }
  const handleRemoveAttachment = useCallback((id: string) => {
    setAttachments((prev) => {
      const removed = prev.find((attachment) => attachment.id === id)
      if (removed?.preview) {
        URL.revokeObjectURL(removed.preview)
      }
      return prev.filter((attachment) => attachment.id !== id)
    })
  }, [])
  const setComposerValue = useCallback(
    (nextValue: string) => {
      if (setValueRef.current) {
        setValueRef.current(nextValue)
      }
      focusPrompt()
    },
    [focusPrompt],
  )

  useLayoutEffect(() => {
    if (!draft) return
    setComposerValue(draft.value)
  }, [draft, setComposerValue])

  useLayoutEffect(
    function handleAutoFocus() {
      if (autoFocus) {
        focusPrompt()
      }
    },
    [autoFocus, focusPrompt],
  )

  const handleSubmit = useCallback(() => {
    if (disabled || canStop || pendingPastes > 0) return
    const body = valueRef.current.trim()
    // Allow submit if there's text OR valid attachments
    const validAttachments = attachments.filter((a) => !a.error && a.base64)
    if (body.length === 0 && validAttachments.length === 0) return
    onSubmit(body, {
      reset,
      setValue: setComposerValue,
      attachments: validAttachments,
    })
    focusPrompt()
  }, [
    attachments,
    canStop,
    disabled,
    focusPrompt,
    onSubmit,
    pendingPastes,
    reset,
    setComposerValue,
  ])
  const submitDisabled = disabled || pendingPastes > 0

  return (
    <div
      className="pointer-events-none absolute inset-x-0 bottom-0 z-10"
      ref={wrapperRef}
    >
      {/* Messages fade out behind the lower half of the composer so nothing
          reads crisply in the gap beneath it. */}
      <div
        aria-hidden
        className="absolute inset-x-0 bottom-0 top-1/3 bg-linear-to-t from-surface from-50% to-transparent"
      />
      <div className="relative mx-auto w-full max-w-full px-5 pb-3 sm:max-w-[768px] sm:min-w-[400px]">
        {awaitingApproval && approvals ? (
          <MCPApprovalDock approvals={approvals} />
        ) : null}
        <TooltipProvider>
          <PromptInput
            valueRef={valueRef}
            setValueRef={setValueRef}
            onSubmit={handleSubmit}
            isLoading={isLoading}
            disabled={disabled}
            hidden={awaitingApproval}
            className="pointer-events-auto flex-col gap-0 bg-surface/70 py-0 backdrop-blur-xl backdrop-saturate-150"
          >
            {attachments.length > 0 && (
              <AttachmentPreviewList
                attachments={attachments}
                onRemove={handleRemoveAttachment}
                className="pt-2"
              />
            )}
            <div className="flex items-end gap-1 px-2 py-[9px]">
              <PromptInputAction
                tooltip="Attach image"
                render={(triggerProps) => (
                  <AttachmentButton
                    key={attachmentGeneration}
                    onFileSelect={handleFileSelect}
                    selectionGeneration={attachmentGeneration}
                    isSelectionCurrent={isCurrentAttachmentGeneration}
                    disabled={disabled}
                    buttonProps={{
                      ...triggerProps,
                      className: cn(
                        'rounded-full shrink-0',
                        triggerProps.className,
                      ),
                    }}
                  />
                )}
              />
              <PromptInputTextarea
                placeholder="Type a message…"
                inputRef={promptRef}
                onKeyDown={editLastMessageFromComposer}
                onPaste={handlePaste}
                className="pl-2 pr-1 flex-1"
              />
              {canStop && onStop ? (
                <PromptInputAction
                  tooltip={shortcutTooltip('Stop response', 'stopResponse')}
                  render={(triggerProps) => (
                    <Button
                      {...triggerProps}
                      onClick={(event) => {
                        triggerProps.onClick?.(event)
                        onStop()
                      }}
                      size="sm"
                      variant="outline"
                      className={cn(
                        'rounded-full shrink-0 px-3',
                        triggerProps.className,
                      )}
                      aria-label="Stop response"
                    >
                      Stop
                    </Button>
                  )}
                />
              ) : (
                <PromptInputAction
                  tooltip={shortcutTooltip('Send message', 'sendMessage')}
                  render={(triggerProps) => (
                    <Button
                      {...triggerProps}
                      onClick={(event) => {
                        triggerProps.onClick?.(event)
                        handleSubmit()
                      }}
                      disabled={submitDisabled || triggerProps.disabled}
                      size="icon-sm"
                      variant="default"
                      className={cn(
                        'rounded-full shrink-0',
                        triggerProps.className,
                      )}
                      aria-label="Send message"
                    >
                      <HugeiconsIcon
                        icon={ArrowUp02Icon}
                        size={20}
                        strokeWidth={1.5}
                      />
                    </Button>
                  )}
                />
              )}
            </div>
          </PromptInput>
        </TooltipProvider>
      </div>
    </div>
  )
}

const MemoizedChatComposer = memo(ChatComposerComponent)

export { MemoizedChatComposer as ChatComposer }
export type { ChatComposerDraft, ChatComposerHelpers }
