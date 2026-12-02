import type { Rect } from '@shared/floating'
import {
  outlineColor,
  outlineTarget,
  sameRect,
  sameTarget,
  visibleWindowRect,
  type OutlineTarget,
  type WindowFrame
} from '@shared/outline'
import type { RecordingState } from '@shared/recording'

/** A janela do contorno vista pelo controlador; a implementação real é um `BrowserWindow`. */
export interface OutlineHandle {
  /** Retângulo em DIP. */
  setBounds(rect: Rect): void
  setColor(color: string): void
  /** Mostra sem tirar o foco de ninguém. */
  show(): void
  hide(): void
  close(): void
}

export interface OutlineDeps {
  createOutline(): OutlineHandle
  /** Área do monitor (DIP, não a área útil) de uma Fonte do tipo tela; `null` se não achar. */
  displayBounds(sourceId: string): Promise<Rect | null>
  /** Retângulo da janela em pixels físicos e o estado dela. */
  windowFrame(sourceId: string): WindowFrame | 'gone' | null
  /** Pixels físicos do Windows para DIP. */
  toDip(rect: Rect): Rect
  log?(message: string): void
}

/** Intervalo com que a janela gravada é conferida: acompanha o arrastar sem pesar. */
export const WINDOW_POLL_MS = 200

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Contorno em volta da tela ou janela gravada: uma janela transparente que atravessa cliques e
 * fica fora da captura. Segue o estado da gravação (cria ao gravar com Vídeo, repinta ao pausar,
 * muda de lugar ao trocar a Fonte, some ao parar); numa janela gravada, acompanha o retângulo
 * dela e se esconde enquanto ela estiver minimizada, oculta ou fechada.
 */
export class OutlineController {
  private handle: OutlineHandle | null = null
  private target: OutlineTarget | null = null
  private shown = false
  private lastRect: Rect | null = null
  private poller: ReturnType<typeof setInterval> | null = null
  /** Invalida a resolução de monitor em andamento quando o alvo muda ou some. */
  private generation = 0

  constructor(private readonly deps: OutlineDeps) {}

  onRecordingState(state: RecordingState): void {
    const next = outlineTarget(state)
    if (next === null) {
      this.stop()
      return
    }
    const previous = this.target
    this.target = next
    if (!this.handle && !this.open()) return
    this.handle?.setColor(outlineColor(next.paused))
    if (!sameTarget(previous, next)) this.retarget(next)
  }

  /** Monitores mudaram (resolução, DPI, desconexão): refaz a geometria da tela gravada. */
  displaysChanged(): void {
    if (this.target?.kind === 'screen') this.retarget(this.target)
  }

  private open(): boolean {
    try {
      this.handle = this.deps.createOutline()
      return true
    } catch (error) {
      this.deps.log?.(`[outline] não foi possível abrir o contorno: ${messageOf(error)}`)
      this.target = null
      return false
    }
  }

  private retarget(target: OutlineTarget): void {
    this.generation++
    this.stopPolling()
    this.lastRect = null
    this.hideHandle()
    if (target.kind === 'screen') {
      void this.placeScreen(target, this.generation)
      return
    }
    this.pollWindow(target.sourceId)
    this.poller = setInterval(() => this.pollWindow(target.sourceId), WINDOW_POLL_MS)
    this.poller.unref()
  }

  private async placeScreen(target: OutlineTarget, generation: number): Promise<void> {
    let bounds: Rect | null = null
    try {
      bounds = await this.deps.displayBounds(target.sourceId)
    } catch (error) {
      this.deps.log?.(`[outline] não foi possível achar o monitor: ${messageOf(error)}`)
    }
    if (generation !== this.generation) return
    if (bounds) this.place(bounds)
    else this.hideHandle()
  }

  private pollWindow(sourceId: string): void {
    let rect: Rect | null = null
    try {
      const physical = visibleWindowRect(this.deps.windowFrame(sourceId))
      rect = physical ? this.deps.toDip(physical) : null
    } catch (error) {
      this.deps.log?.(`[outline] não foi possível ler a janela: ${messageOf(error)}`)
    }
    if (rect) this.place(rect)
    else this.hideHandle()
  }

  /** Só mexe na janela do contorno quando o retângulo mudou ou ela estava escondida. */
  private place(rect: Rect): void {
    const handle = this.handle
    if (!handle) return
    if (!sameRect(rect, this.lastRect)) {
      handle.setBounds(rect)
      this.lastRect = rect
    }
    if (!this.shown) {
      handle.show()
      this.shown = true
    }
  }

  private hideHandle(): void {
    if (!this.shown) return
    this.handle?.hide()
    this.shown = false
  }

  private stopPolling(): void {
    if (this.poller) clearInterval(this.poller)
    this.poller = null
  }

  private stop(): void {
    this.generation++
    this.stopPolling()
    this.target = null
    this.lastRect = null
    this.shown = false
    const handle = this.handle
    this.handle = null
    handle?.close()
  }
}
