import type { Rect } from './floating'
import type { RecordingState } from './recording'

/**
 * Contorno em volta da tela ou janela gravada: decisões puras (o que mostrar, onde e com que
 * cor). Tudo em DIP, exceto o retângulo de `WindowFrame`, que vem do Windows em pixels físicos.
 */

/** Espessura do contorno, desenhado por dentro dos limites da janela do contorno. */
export const OUTLINE_WIDTH = 2

/** Tom do aviso de gravação com ~55% de opacidade; âmbar (o mesmo do aviso) quando pausada. */
export const OUTLINE_COLORS = {
  recording: 'rgba(225, 29, 72, 0.55)',
  paused: 'rgba(180, 83, 9, 0.55)'
} as const

export function outlineColor(paused: boolean): string {
  return paused ? OUTLINE_COLORS.paused : OUTLINE_COLORS.recording
}

export interface OutlineTarget {
  kind: 'screen' | 'window'
  sourceId: string
  paused: boolean
}

/** O que contornar neste estado da gravação; `null` = nada (sem gravação, finalizando ou só áudio). */
export function outlineTarget(state: RecordingState): OutlineTarget | null {
  if (state.phase !== 'recording' && state.phase !== 'paused') return null
  const { source, sourceId } = state.meeting
  if (source.kind === 'none' || sourceId === null) return null
  return { kind: source.kind, sourceId, paused: state.phase === 'paused' }
}

export function sameTarget(a: OutlineTarget | null, b: OutlineTarget | null): boolean {
  if (!a || !b) return a === b
  return a.kind === b.kind && a.sourceId === b.sourceId
}

export function sameRect(a: Rect | null, b: Rect | null): boolean {
  if (!a || !b) return a === b
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

/** Como o Windows descreve uma janela gravada, com o retângulo em pixels físicos. */
export interface WindowFrame {
  rect: Rect
  minimized: boolean
  /** Visível de fato: não oculta nem escondida pelo Windows (outra área de trabalho virtual). */
  visible: boolean
}

/**
 * Retângulo da janela a contornar, ou `null` se não há o que mostrar: janela que sumiu, que não
 * dá para consultar, minimizada, invisível ou sem área.
 */
export function visibleWindowRect(frame: WindowFrame | 'gone' | null): Rect | null {
  if (frame === null || frame === 'gone') return null
  if (frame.minimized || !frame.visible) return null
  if (frame.rect.width <= 0 || frame.rect.height <= 0) return null
  return frame.rect
}

export interface DisplayEntry {
  id: string
  bounds: Rect
}

/**
 * Monitor de uma Fonte do tipo tela. O `desktopCapturer` informa o `display_id` (o `id` do
 * monitor); sem ele, o número do id da Fonte (`screen:N:0`) é tentado como `id` e depois como
 * posição na lista. Com um só monitor não há dúvida. `null` = não deu para saber (sem contorno
 * é melhor que contornar o monitor errado).
 */
export function pickDisplayBounds(
  displays: readonly DisplayEntry[],
  displayId: string | null,
  sourceId: string
): Rect | null {
  if (displays.length === 1) return displays[0]?.bounds ?? null
  if (displayId) {
    const byId = displays.find((display) => display.id === displayId)
    if (byId) return byId.bounds
  }
  const number = /^screen:(\d+):\d+$/.exec(sourceId)?.[1]
  if (number === undefined) return null
  const byNumber = displays.find((display) => display.id === number)
  if (byNumber) return byNumber.bounds
  return displays[Number(number)]?.bounds ?? null
}
