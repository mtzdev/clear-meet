import { describe, expect, it } from 'vitest'
import { clockStart } from '@shared/clock'
import type { ActiveMeeting, RecordingState } from '@shared/recording'
import {
  OUTLINE_COLORS,
  outlineColor,
  outlineTarget,
  pickDisplayBounds,
  sameRect,
  sameTarget,
  visibleWindowRect,
  type WindowFrame
} from './outline'

const meeting: ActiveMeeting = {
  meetingId: 'm1',
  folder: 'C:\\m\\a',
  name: 'Reunião',
  source: { kind: 'window', name: 'Meet' },
  sourceId: 'window:7:0',
  quality: '1080p',
  hasMic: true,
  hasSystemAudio: true,
  videoSize: { width: 1920, height: 1080 }
}

const phase = (
  value: 'recording' | 'paused',
  patch: Partial<ActiveMeeting> = {}
): RecordingState => ({
  phase: value,
  meeting: { ...meeting, ...patch },
  clock: clockStart(0),
  warnings: []
})

describe('outlineTarget', () => {
  it('gravando ou pausado com Vídeo: contorna a Fonte atual', () => {
    expect(outlineTarget(phase('recording'))).toEqual({
      kind: 'window',
      sourceId: 'window:7:0',
      paused: false
    })
    expect(outlineTarget(phase('paused'))).toMatchObject({ paused: true })
    expect(
      outlineTarget(
        phase('recording', { source: { kind: 'screen', name: 'Tela 1' }, sourceId: 'screen:1:0' })
      )
    ).toMatchObject({ kind: 'screen', sourceId: 'screen:1:0' })
  })

  it('só áudio, sem gravação e finalizando: nada', () => {
    expect(
      outlineTarget(phase('recording', { source: { kind: 'none', name: null }, sourceId: null }))
    ).toBeNull()
    expect(outlineTarget({ phase: 'idle', finished: null })).toBeNull()
    expect(outlineTarget({ phase: 'starting' })).toBeNull()
    expect(outlineTarget({ phase: 'finalizing', meeting, clock: clockStart(0) })).toBeNull()
  })

  it('a troca de Fonte muda o alvo; pausar não', () => {
    const a = outlineTarget(phase('recording'))
    const paused = outlineTarget(phase('paused'))
    const other = outlineTarget(phase('recording', { sourceId: 'window:8:0' }))
    expect(sameTarget(a, paused)).toBe(true)
    expect(sameTarget(a, other)).toBe(false)
    expect(sameTarget(null, null)).toBe(true)
    expect(sameTarget(a, null)).toBe(false)
  })
})

describe('cor', () => {
  it('rosa de gravação e âmbar quando pausada, ambos translúcidos', () => {
    expect(outlineColor(false)).toBe(OUTLINE_COLORS.recording)
    expect(outlineColor(true)).toBe(OUTLINE_COLORS.paused)
    expect(OUTLINE_COLORS.recording).toContain('0.55')
    expect(OUTLINE_COLORS.recording).not.toBe(OUTLINE_COLORS.paused)
  })
})

describe('visibleWindowRect', () => {
  const frame = (patch: Partial<WindowFrame> = {}): WindowFrame => ({
    rect: { x: 10, y: 20, width: 800, height: 600 },
    minimized: false,
    visible: true,
    ...patch
  })

  it('janela normal devolve o retângulo', () => {
    expect(visibleWindowRect(frame())).toEqual({ x: 10, y: 20, width: 800, height: 600 })
  })

  it('minimizada, oculta, sem área, fechada ou sem consulta: sem contorno', () => {
    expect(visibleWindowRect(frame({ minimized: true }))).toBeNull()
    expect(visibleWindowRect(frame({ visible: false }))).toBeNull()
    expect(visibleWindowRect(frame({ rect: { x: 0, y: 0, width: 0, height: 300 } }))).toBeNull()
    expect(visibleWindowRect('gone')).toBeNull()
    expect(visibleWindowRect(null)).toBeNull()
  })
})

describe('pickDisplayBounds', () => {
  const a = { id: '100', bounds: { x: 0, y: 0, width: 1920, height: 1080 } }
  const b = { id: '200', bounds: { x: 1920, y: 0, width: 2560, height: 1440 } }

  it('casa pelo id do monitor informado pelo desktopCapturer', () => {
    expect(pickDisplayBounds([a, b], '200', 'screen:0:0')).toEqual(b.bounds)
  })

  it('sem display_id, tenta o número da Fonte como id e depois como posição', () => {
    expect(pickDisplayBounds([a, b], null, 'screen:200:0')).toEqual(b.bounds)
    expect(pickDisplayBounds([a, b], null, 'screen:1:0')).toEqual(b.bounds)
  })

  it('com um só monitor não há dúvida; na dúvida, sem contorno', () => {
    expect(pickDisplayBounds([a], null, 'screen:9:0')).toEqual(a.bounds)
    expect(pickDisplayBounds([a, b], null, 'screen:9:0')).toBeNull()
    expect(pickDisplayBounds([a, b], null, 'janela')).toBeNull()
    expect(pickDisplayBounds([], '100', 'screen:0:0')).toBeNull()
  })
})

describe('sameRect', () => {
  it('compara os quatro lados', () => {
    const r = { x: 1, y: 2, width: 3, height: 4 }
    expect(sameRect(r, { ...r })).toBe(true)
    expect(sameRect(r, { ...r, width: 5 })).toBe(false)
    expect(sameRect(r, null)).toBe(false)
    expect(sameRect(null, null)).toBe(true)
  })
})
