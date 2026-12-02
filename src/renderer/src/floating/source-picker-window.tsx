import { RefreshCw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { SourceGroups } from '@/components/record/source-picker'
import { Button } from '@/components/ui/button'
import { useCaptureSources, useRecordingState } from '@/lib/recording'
import { AUDIO_ONLY, isSameSource } from '@/lib/source-selection'
import { cn } from '@/lib/utils'
import type { CaptureSourceRef } from '@shared/recording'

/**
 * Lista de telas e janelas para trocar a Fonte com a gravação em curso. Clicar numa Fonte
 * diferente da atual troca e fecha; Esc fecha sem trocar; perder o foco para outro app também
 * (sem tirar o foco de onde o usuário foi).
 */
export function SourcePickerWindow() {
  const state = useRecordingState()
  const meeting = state.phase === 'recording' || state.phase === 'paused' ? state.meeting : null
  const current: CaptureSourceRef =
    meeting && meeting.sourceId !== null && meeting.source.kind !== 'none'
      ? { kind: meeting.source.kind, id: meeting.sourceId, name: meeting.source.name ?? '' }
      : AUDIO_ONLY
  // A lista só é consultada depois da primeira abertura: criada oculta, a janela não gasta nada.
  const [opened, setOpened] = useState(false)
  const { sources, loading, error, refresh } = useCaptureSources(opened)
  const [switching, setSwitching] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const switchingRef = useRef(false)
  const hasFocused = useRef(false)

  const close = (restoreFocus: boolean): void => {
    void window.api.invoke('floating:closeSourcePicker', { restoreFocus })
  }

  // A janela é reaproveitada: a cada abertura (ela ganha o foco), o erro anterior some.
  useEffect(() => {
    const onFocus = (): void => {
      hasFocused.current = true
      setOpened(true)
      setProblem(null)
    }
    const onBlur = (): void => {
      if (hasFocused.current && !switchingRef.current) close(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      close(true)
    }
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  const choose = async (source: CaptureSourceRef) => {
    if (switchingRef.current) return
    if (isSameSource(source, current)) {
      close(true)
      return
    }
    switchingRef.current = true
    setSwitching(true)
    setProblem(null)
    try {
      const result = await window.api.invoke('recording:switchSource', source)
      if (result.ok) close(true)
      else setProblem(result.error.message)
    } catch (caught) {
      setProblem(caught instanceof Error ? caught.message : String(caught))
    } finally {
      switchingRef.current = false
      setSwitching(false)
    }
  }

  return (
    <div className="h-full w-full p-1.5">
      <div
        role="dialog"
        aria-label="Trocar a tela ou janela gravada"
        className="bg-card text-card-foreground border-border flex h-full flex-col gap-3 rounded-2xl border p-3 shadow-lg"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold tracking-tight">Trocar o que está sendo gravado</h2>
          <Button
            variant="ghost"
            size="sm"
            onClick={refresh}
            disabled={switching || loading}
            aria-label="Atualizar a lista"
          >
            <RefreshCw className={cn(loading && 'animate-spin')} aria-hidden />
            Atualizar
          </Button>
        </div>

        <div
          role="radiogroup"
          aria-label="Telas e janelas"
          className="-mr-1 min-h-0 flex-1 space-y-4 overflow-y-auto pr-1"
        >
          <SourceGroups
            sources={sources}
            loading={loading}
            selected={current}
            disabled={switching}
            onSelect={(source) => void choose(source)}
          />
        </div>

        <p
          className={cn('text-xs', problem || error ? 'text-destructive' : 'text-muted-foreground')}
          role={problem ? 'alert' : undefined}
        >
          {problem ??
            (error
              ? `Não foi possível listar as telas: ${error}`
              : switching
                ? 'Trocando…'
                : 'O áudio e o arquivo continuam como estão. Esc cancela.')}
        </p>
      </div>
    </div>
  )
}
