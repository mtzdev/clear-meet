import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clockStart } from '@shared/clock'
import type { Rect } from '@shared/floating'
import { OUTLINE_COLORS, type WindowFrame } from '@shared/outline'
import type { ActiveMeeting, RecordingState } from '@shared/recording'
import { OutlineController, WINDOW_POLL_MS, type OutlineDeps } from './outline'

const windowMeeting: ActiveMeeting = {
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
const screenMeeting: ActiveMeeting = {
  ...windowMeeting,
  source: { kind: 'screen', name: 'Tela 1' },
  sourceId: 'screen:1:0'
}

const state = (
  meeting: ActiveMeeting,
  phase: 'recording' | 'paused' = 'recording'
): RecordingState => ({ phase, meeting, clock: clockStart(0), warnings: [] })

const monitor: Rect = { x: 0, y: 0, width: 1920, height: 1080 }

function createHarness() {
  const calls: string[] = []
  const bounds: Rect[] = []
  const colors: string[] = []
  const created = { count: 0, closed: 0 }
  const frame: { value: WindowFrame | 'gone' | null } = {
    value: { rect: { x: 100, y: 50, width: 800, height: 600 }, minimized: false, visible: true }
  }
  const display: { value: Rect | null } = { value: monitor }
  const displayCalls: string[] = []
  const frameCalls: string[] = []

  const deps: OutlineDeps = {
    createOutline: () => {
      created.count++
      return {
        setBounds: (rect) => {
          bounds.push(rect)
          calls.push('bounds')
        },
        setColor: (color) => colors.push(color),
        show: () => calls.push('show'),
        hide: () => calls.push('hide'),
        close: () => {
          created.closed++
          calls.push('close')
        }
      }
    },
    displayBounds: (sourceId) => {
      displayCalls.push(sourceId)
      return Promise.resolve(display.value)
    },
    windowFrame: (sourceId) => {
      frameCalls.push(sourceId)
      return frame.value
    },
    // Escala 1,25: o retângulo físico vira DIP menor.
    toDip: (rect) => ({
      x: rect.x / 1.25,
      y: rect.y / 1.25,
      width: rect.width / 1.25,
      height: rect.height / 1.25
    })
  }
  const controller = new OutlineController(deps)
  return { controller, calls, bounds, colors, created, frame, display, displayCalls, frameCalls }
}

const settle = (): Promise<void> => Promise.resolve().then(() => Promise.resolve())

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('OutlineController: tela', () => {
  it('cria ao gravar com Vídeo e mostra no monitor da Fonte', async () => {
    const h = createHarness()
    h.controller.onRecordingState(state(screenMeeting))
    await settle()
    expect(h.created.count).toBe(1)
    expect(h.displayCalls).toEqual(['screen:1:0'])
    expect(h.bounds).toEqual([monitor])
    expect(h.calls).toEqual(['bounds', 'show'])
    expect(h.colors).toEqual([OUTLINE_COLORS.recording])
    // Tela não faz polling de janela.
    await vi.advanceTimersByTimeAsync(WINDOW_POLL_MS * 5)
    expect(h.frameCalls).toEqual([])
  })

  it('estados repetidos da mesma Fonte não refazem nada; pausar só troca a cor', async () => {
    const h = createHarness()
    h.controller.onRecordingState(state(screenMeeting))
    await settle()
    h.controller.onRecordingState(state(screenMeeting))
    h.controller.onRecordingState(state(screenMeeting, 'paused'))
    await settle()
    expect(h.created.count).toBe(1)
    expect(h.displayCalls).toHaveLength(1)
    expect(h.bounds).toHaveLength(1)
    expect(h.colors.at(-1)).toBe(OUTLINE_COLORS.paused)
    h.controller.onRecordingState(state(screenMeeting, 'recording'))
    expect(h.colors.at(-1)).toBe(OUTLINE_COLORS.recording)
  })

  it('monitor que mudou: reposiciona; monitor desconhecido: esconde', async () => {
    const h = createHarness()
    h.controller.onRecordingState(state(screenMeeting))
    await settle()
    const bigger = { ...monitor, width: 2560 }
    h.display.value = bigger
    h.controller.displaysChanged()
    await settle()
    expect(h.bounds.at(-1)).toEqual(bigger)

    h.display.value = null
    h.controller.displaysChanged()
    await settle()
    expect(h.calls.at(-1)).toBe('hide')
  })

  it('só áudio: nenhum contorno', async () => {
    const h = createHarness()
    h.controller.onRecordingState(
      state({ ...windowMeeting, source: { kind: 'none', name: null }, sourceId: null })
    )
    await settle()
    expect(h.created.count).toBe(0)
  })

  it('uma resposta atrasada de uma Fonte antiga não vale depois da troca', async () => {
    const h = createHarness()
    let release: (rect: Rect | null) => void = () => undefined
    const deps: OutlineDeps = {
      createOutline: () => ({
        setBounds: (rect) => h.bounds.push(rect),
        setColor: () => undefined,
        show: () => undefined,
        hide: () => undefined,
        close: () => undefined
      }),
      displayBounds: (sourceId) =>
        sourceId === 'screen:1:0'
          ? new Promise((resolve) => (release = resolve))
          : Promise.resolve({ ...monitor, x: 5000 }),
      windowFrame: () => null,
      toDip: (rect) => rect
    }
    const controller = new OutlineController(deps)
    controller.onRecordingState(state(screenMeeting))
    controller.onRecordingState(state({ ...screenMeeting, sourceId: 'screen:2:0' }))
    await settle()
    release(monitor)
    await settle()
    expect(h.bounds).toEqual([{ ...monitor, x: 5000 }])
  })
})

describe('OutlineController: janela', () => {
  it('mostra no retângulo da janela em DIP e acompanha quando ela se move', async () => {
    const h = createHarness()
    h.controller.onRecordingState(state(windowMeeting))
    expect(h.bounds).toEqual([{ x: 80, y: 40, width: 640, height: 480 }])
    expect(h.calls).toEqual(['bounds', 'show'])

    h.frame.value = {
      rect: { x: 200, y: 50, width: 800, height: 600 },
      minimized: false,
      visible: true
    }
    await vi.advanceTimersByTimeAsync(WINDOW_POLL_MS)
    expect(h.bounds.at(-1)).toEqual({ x: 160, y: 40, width: 640, height: 480 })
    expect(h.bounds).toHaveLength(2)
  })

  it('não mexe na janela do contorno se o retângulo não mudou', async () => {
    const h = createHarness()
    h.controller.onRecordingState(state(windowMeeting))
    await vi.advanceTimersByTimeAsync(WINDOW_POLL_MS * 10)
    expect(h.bounds).toHaveLength(1)
    expect(h.calls).toEqual(['bounds', 'show'])
    expect(h.frameCalls.length).toBeGreaterThan(5)
  })

  it('minimizada ou fechada esconde; ao voltar, reaparece sem refazer o retângulo igual', async () => {
    const h = createHarness()
    h.controller.onRecordingState(state(windowMeeting))
    const normal = h.frame.value

    h.frame.value = { rect: { x: 0, y: 0, width: 160, height: 28 }, minimized: true, visible: true }
    await vi.advanceTimersByTimeAsync(WINDOW_POLL_MS)
    expect(h.calls.at(-1)).toBe('hide')

    h.frame.value = 'gone'
    await vi.advanceTimersByTimeAsync(WINDOW_POLL_MS)
    expect(h.calls.filter((call) => call === 'hide')).toHaveLength(1)

    h.frame.value = normal
    await vi.advanceTimersByTimeAsync(WINDOW_POLL_MS)
    expect(h.calls.at(-1)).toBe('show')
    expect(h.bounds).toHaveLength(1)
  })

  it('janela invisível (outra área de trabalho) também esconde', async () => {
    const h = createHarness()
    h.controller.onRecordingState(state(windowMeeting))
    h.frame.value = {
      rect: { x: 1, y: 1, width: 10, height: 10 },
      minimized: false,
      visible: false
    }
    await vi.advanceTimersByTimeAsync(WINDOW_POLL_MS)
    expect(h.calls.at(-1)).toBe('hide')
  })

  it('troca de Fonte: esconde, muda de alvo e passa a seguir a nova janela', async () => {
    const h = createHarness()
    h.controller.onRecordingState(state(windowMeeting))
    h.controller.onRecordingState(state({ ...windowMeeting, sourceId: 'window:9:0' }))
    expect(h.created.count).toBe(1)
    await vi.advanceTimersByTimeAsync(WINDOW_POLL_MS)
    expect(h.frameCalls.at(-1)).toBe('window:9:0')
    h.frameCalls.length = 0
    await vi.advanceTimersByTimeAsync(WINDOW_POLL_MS * 3)
    expect(new Set(h.frameCalls)).toEqual(new Set(['window:9:0']))

    // Janela -> tela: o polling para.
    h.controller.onRecordingState(state(screenMeeting))
    await settle()
    h.frameCalls.length = 0
    await vi.advanceTimersByTimeAsync(WINDOW_POLL_MS * 5)
    expect(h.frameCalls).toEqual([])
    expect(h.bounds.at(-1)).toEqual(monitor)
  })

  it('pausada, segue acompanhando a janela, em âmbar', async () => {
    const h = createHarness()
    h.controller.onRecordingState(state(windowMeeting, 'paused'))
    expect(h.colors.at(-1)).toBe(OUTLINE_COLORS.paused)
    h.frameCalls.length = 0
    await vi.advanceTimersByTimeAsync(WINDOW_POLL_MS * 2)
    expect(h.frameCalls.length).toBeGreaterThan(0)
  })

  it('erro ao ler a janela não derruba o contorno: fica escondido e segue tentando', async () => {
    const log: string[] = []
    const controller = new OutlineController({
      createOutline: () => ({
        setBounds: () => undefined,
        setColor: () => undefined,
        show: () => undefined,
        hide: () => log.push('hide'),
        close: () => undefined
      }),
      displayBounds: () => Promise.resolve(null),
      windowFrame: () => {
        throw new Error('falhou')
      },
      toDip: (rect) => rect,
      log: (message) => log.push(message)
    })
    controller.onRecordingState(state(windowMeeting))
    await vi.advanceTimersByTimeAsync(WINDOW_POLL_MS * 2)
    expect(log.some((line) => line.includes('falhou'))).toBe(true)
    expect(log.filter((line) => line.includes('falhou')).length).toBeGreaterThan(1)
    expect(log).not.toContain('hide')
  })
})

describe('OutlineController: fim da gravação', () => {
  it.each([
    ['finalizando', { phase: 'finalizing', meeting: windowMeeting, clock: clockStart(0) }],
    ['ocioso', { phase: 'idle', finished: null }]
  ] as const)('%s: fecha a janela e para o polling', async (_name, next) => {
    const h = createHarness()
    h.controller.onRecordingState(state(windowMeeting))
    h.controller.onRecordingState(next)
    expect(h.created.closed).toBe(1)
    h.frameCalls.length = 0
    await vi.advanceTimersByTimeAsync(WINDOW_POLL_MS * 5)
    expect(h.frameCalls).toEqual([])

    // Uma nova gravação abre outra janela.
    h.controller.onRecordingState(state(screenMeeting))
    await settle()
    expect(h.created.count).toBe(2)
  })

  it('se a janela do contorno não abre, a gravação segue sem contorno', () => {
    const log: string[] = []
    const controller = new OutlineController({
      createOutline: () => {
        throw new Error('sem janela')
      },
      displayBounds: () => Promise.resolve(monitor),
      windowFrame: () => null,
      toDip: (rect) => rect,
      log: (message) => log.push(message)
    })
    expect(() => controller.onRecordingState(state(windowMeeting))).not.toThrow()
    expect(log.some((line) => line.includes('sem janela'))).toBe(true)
  })
})
