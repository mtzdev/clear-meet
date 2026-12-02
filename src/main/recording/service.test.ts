import { access, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clockElapsedMs } from '@shared/clock'
import { MEETING_FILE, MEETING_FILES } from '@shared/meeting'
import type {
  RecorderCommand,
  RecorderCommandName,
  RecorderResults,
  RecorderStarted
} from '@shared/recorder'
import {
  type AudioLevels,
  type CaptureSourceRef,
  DISK_ABORT_BYTES,
  DISK_CRITICAL_BYTES,
  DISK_LOW_BYTES,
  type RecordingState,
  type StartRecordingRequest
} from '@shared/recording'
import { DEFAULT_SETTINGS } from '@shared/settings'
import type { WindowState } from '../capture/window-state'
import { readMeeting } from '../meetings/repository'
import { createFakeMedia, FAKE_TOOLS } from './fake-media'
import { RecordingService, type RecorderSession, type RecorderSink } from './service'

const T0 = Date.UTC(2026, 9, 10, 17, 0, 0)
const GB = 1024 ** 3

const windowRequest: StartRecordingRequest = {
  source: { kind: 'window', id: 'window:1:0', name: 'Reunião semanal - Meet' },
  mic: { deviceId: 'default', label: 'Microfone' },
  systemAudio: true,
  quality: '1080p'
}

const started = (patch: Partial<RecorderStarted> = {}): RecorderStarted => ({
  startedAt: T0 + 50,
  video: {
    width: 1920,
    height: 1080,
    fps: 15,
    mimeType: 'video/mp4;codecs=avc1,opus',
    bitsPerSecond: 4_000_000,
    sourceWidth: 1280,
    sourceHeight: 720
  },
  audioMimeType: 'audio/webm;codecs=opus',
  hasMic: true,
  hasSystemAudio: true,
  micProblem: null,
  ...patch
})

interface Harness {
  service: RecordingService
  dir: string
  sink: () => RecorderSink
  commands: RecorderCommand[]
  restored: number[]
  selections: { source: CaptureSourceRef | null; systemAudio: boolean | undefined }[]
  states: RecordingState[]
  levels: AudioLevels[]
  now: { value: number }
  free: { value: number | null }
  windowState: { value: WindowState; calls: number[] }
  setStart(result: RecorderStarted | Error): void
  setSwitch(result: Error | null): void
  setTools(available: boolean): void
  setSourceAvailable(available: boolean): void
  destroyed: () => number
}

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'clearmeet-service-'))
})
afterEach(async () => {
  vi.useRealTimers()
  await rm(root, { recursive: true, force: true })
})

function createHarness(): Harness {
  const commands: RecorderCommand[] = []
  const selections: Harness['selections'] = []
  const restored: number[] = []
  const states: RecordingState[] = []
  const levels: AudioLevels[] = []
  const now = { value: T0 }
  const free: { value: number | null } = { value: 100 * GB }
  const windowState: Harness['windowState'] = { value: 'normal', calls: [] }
  let startResult: RecorderStarted | Error = started()
  let switchResult: Error | null = null
  let tools = true
  let sourceAvailable = true
  let sink: RecorderSink | null = null
  let destroyed = 0
  const fake = createFakeMedia({ durationSec: 61.5 })

  const session: RecorderSession = {
    send: <C extends RecorderCommandName>(command: Extract<RecorderCommand, { name: C }>) => {
      commands.push(command)
      switch (command.name) {
        case 'start':
          return (
            startResult instanceof Error
              ? Promise.reject(startResult)
              : Promise.resolve(startResult)
          ) as Promise<RecorderResults[C]>
        case 'pause':
        case 'resume':
          return Promise.resolve({ at: now.value }) as Promise<RecorderResults[C]>
        case 'switch-source':
          return (switchResult ? Promise.reject(switchResult) : Promise.resolve(null)) as Promise<
            RecorderResults[C]
          >
        default:
          return Promise.resolve(null) as Promise<RecorderResults[C]>
      }
    },
    destroy: () => {
      destroyed++
    }
  }

  const service = new RecordingService({
    config: () => ({ settings: DEFAULT_SETTINGS, meetingsDir: root }),
    getTools: () => Promise.resolve(tools ? FAKE_TOOLS : null),
    createRecorder: (newSink) => {
      sink = newSink
      return Promise.resolve(session)
    },
    selectSource: (source, systemAudio) => {
      selections.push({ source, systemAudio })
      return Promise.resolve(source === null || sourceAvailable)
    },
    emit: (event, payload) => {
      if (event === 'recording:state') states.push(payload as RecordingState)
      else levels.push(payload as AudioLevels)
    },
    freeBytes: () => Promise.resolve(free.value),
    keepAwake: () => () => undefined,
    restoreWindow: (hwnd) => {
      restored.push(hwnd)
      return Promise.resolve()
    },
    windowState: (hwnd) => {
      windowState.calls.push(hwnd)
      return windowState.value
    },
    now: () => now.value,
    run: fake.run
  })

  return {
    service,
    dir: root,
    sink: () => {
      if (!sink) throw new Error('gravador ainda não criado')
      return sink
    },
    commands,
    restored,
    selections,
    states,
    levels,
    now,
    free,
    windowState,
    setStart: (result) => (startResult = result),
    setSwitch: (result) => (switchResult = result),
    setTools: (available) => (tools = available),
    setSourceAvailable: (available) => (sourceAvailable = available),
    destroyed: () => destroyed
  }
}

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false
  )

describe('RecordingService: gravação completa', () => {
  it('cria a pasta, grava os pedaços, pausa/retoma e finaliza com Vídeo e Áudio da reunião', async () => {
    const h = createHarness()
    h.now.value = T0
    expect(await h.service.start(windowRequest)).toEqual({ ok: true, value: null })

    const state = h.service.getState()
    expect(state.phase).toBe('recording')
    if (state.phase !== 'recording') return
    expect(state.meeting.name).toBe('Reunião semanal - Meet')
    expect(state.meeting.videoSize).toEqual({ width: 1920, height: 1080 })
    expect(state.warnings).toEqual([])
    // Pasta: AAAA-MM-DD HHMM - Nome (hora local do relógio injetado).
    expect(state.meeting.folder.startsWith(join(root, '20'))).toBe(true)
    expect(state.meeting.folder.endsWith(' - Reunião semanal - Meet')).toBe(true)

    const start = h.commands[0]
    expect(start).toMatchObject({
      name: 'start',
      params: { hasVideo: true, preset: '1080p', compaction: true }
    })

    // Instante zero = início do gravador de áudio.
    expect(state.clock.startedAt).toBe(T0 + 50)

    // Pedaços chegando vão para o disco.
    await h.sink().chunk('video', new Uint8Array([1, 2, 3]).buffer)
    await h.sink().chunk('audio', new Uint8Array([4, 5]).buffer)
    const folder = state.meeting.folder
    expect((await readFile(join(folder, MEETING_FILES.videoPart))).length).toBe(3)
    expect((await readFile(join(folder, MEETING_FILES.audioPart))).length).toBe(2)

    // meeting.json já existe, com status "recording".
    const during = await readMeeting(folder)
    expect(during.ok && during.value).toMatchObject({
      status: 'recording',
      endedAt: null,
      video: { width: 1920, height: 1080 },
      inputs: { mic: true, systemAudio: true }
    })

    // Pausa de 10 s no meio: 20 s gravados antes + 5 s depois = 25 s.
    h.now.value = T0 + 50 + 20_000
    expect(await h.service.pause()).toEqual({ ok: true, value: null })
    const paused = h.service.getState()
    expect(paused.phase).toBe('paused')
    h.now.value += 10_000
    expect(await h.service.resume()).toEqual({ ok: true, value: null })
    h.now.value += 5_000
    const resumed = h.service.getState()
    if (resumed.phase !== 'recording') throw new Error('deveria estar gravando')
    expect(clockElapsedMs(resumed.clock, h.now.value)).toBe(25_000)

    const stopped = await h.service.stop()
    expect(stopped.ok).toBe(true)
    if (!stopped.ok) return
    expect(stopped.value).toMatchObject({
      name: 'Reunião semanal - Meet',
      status: 'ready',
      hasVideo: true,
      reason: 'user',
      durationMs: 61_500, // medido pelo ffprobe (falso), não pelo relógio
      issue: null
    })

    // Fim: pedaços viraram os arquivos finais, meeting.json pronto, estado ocioso com o resultado.
    expect((await readdir(folder)).sort()).toEqual(['audio.opus', 'meeting.json', 'video.mp4'])
    const finalMeeting = await readMeeting(folder)
    expect(finalMeeting.ok && finalMeeting.value).toMatchObject({
      status: 'ready',
      durationMs: 61_500
    })
    expect(finalMeeting.ok && finalMeeting.value.endedAt).toBe(new Date(h.now.value).toISOString())
    expect(h.service.getState()).toMatchObject({
      phase: 'idle',
      finished: { meetingId: stopped.value.meetingId }
    })
    expect(h.destroyed()).toBe(1)
    expect(h.commands.map((command) => command.name)).toEqual(['start', 'pause', 'resume', 'stop'])

    // A UI confirma e o resultado some do estado.
    await h.service.acknowledge()
    expect(h.service.getState()).toEqual({ phase: 'idle', finished: null })
  })

  it('o tempo gravado durante uma pausa não conta, mesmo se parar pausado', async () => {
    const h = createHarness()
    await h.service.start(windowRequest)
    h.now.value = T0 + 50 + 8_000
    await h.service.pause()
    h.now.value += 60_000
    const result = await h.service.stop()
    expect(result.ok).toBe(true)
    const state = h.states.find((candidate) => candidate.phase === 'finalizing')
    expect(state && 'clock' in state && clockElapsedMs(state.clock, h.now.value)).toBe(8_000)
  })

  it('só áudio: sem arquivo de vídeo e o nome sugerido é a data e hora', async () => {
    const h = createHarness()
    h.setStart(started({ video: null }))
    const result = await h.service.start({
      source: { kind: 'none' },
      mic: null,
      systemAudio: true,
      quality: '1080p'
    })
    expect(result.ok).toBe(true)
    expect(h.commands[0]).toMatchObject({ params: { hasVideo: false, mic: null } })

    const state = h.service.getState()
    if (state.phase !== 'recording') throw new Error('deveria estar gravando')
    expect(state.meeting.name).toMatch(/^Reunião de \d{2}\/\d{2} \d{2}:\d{2}$/)
    expect(await exists(join(state.meeting.folder, MEETING_FILES.videoPart))).toBe(false)
    // Pedaço de vídeo (que não deveria vir) é ignorado sem erro.
    await h.sink().chunk('video', new Uint8Array([1]).buffer)

    const stopped = await h.service.stop()
    expect(stopped.ok && stopped.value.hasVideo).toBe(false)
  })
})

describe('RecordingService: entradas de áudio', () => {
  it('sem áudio do sistema: não pede o loopback e o meeting.json registra systemAudio: false', async () => {
    const h = createHarness()
    h.setStart(started({ hasSystemAudio: false }))
    expect(await h.service.start({ ...windowRequest, systemAudio: false })).toEqual({
      ok: true,
      value: null
    })
    expect(h.selections[0]).toMatchObject({ systemAudio: false })
    expect(h.commands[0]).toMatchObject({ params: { hasVideo: true, systemAudio: false } })
    const state = h.service.getState()
    if (state.phase !== 'recording') throw new Error('deveria estar gravando')
    expect(state.meeting.hasSystemAudio).toBe(false)
    const saved = await readMeeting(state.meeting.folder)
    expect(saved.ok && saved.value.inputs).toEqual({ mic: true, systemAudio: false })
  })

  it('só áudio sem nenhuma entrada de áudio é recusado, sem criar pasta', async () => {
    const h = createHarness()
    const result = await h.service.start({
      source: { kind: 'none' },
      mic: null,
      systemAudio: false,
      quality: '1080p'
    })
    expect(!result.ok && result.error.code).toBe('invalid-request')
    expect(h.commands).toEqual([])
    expect(await readdir(root)).toEqual([])
  })

  it('só áudio com o microfone e sem áudio do sistema é aceito', async () => {
    const h = createHarness()
    h.setStart(started({ video: null, hasSystemAudio: false }))
    const result = await h.service.start({
      source: { kind: 'none' },
      mic: windowRequest.mic,
      systemAudio: false,
      quality: '1080p'
    })
    expect(result.ok).toBe(true)
  })

  it('com vídeo, a Reunião pode ficar sem nenhuma entrada de áudio', async () => {
    const h = createHarness()
    h.setStart(started({ hasMic: false, hasSystemAudio: false }))
    const result = await h.service.start({ ...windowRequest, mic: null, systemAudio: false })
    expect(result.ok).toBe(true)
    const state = h.service.getState()
    if (state.phase !== 'recording') throw new Error('deveria estar gravando')
    const saved = await readMeeting(state.meeting.folder)
    expect(saved.ok && saved.value.inputs).toEqual({ mic: false, systemAudio: false })
  })

  it('janela escolhida: pede a restauração (se estiver minimizada) antes de capturar; tela e só áudio não', async () => {
    const h = createHarness()
    await h.service.start(windowRequest)
    expect(h.restored).toEqual([1])
    const other = createHarness()
    await other.service.start({ ...windowRequest, source: { kind: 'none' } })
    expect(other.restored).toEqual([])
  })

  it('pedido sem o campo systemAudio é recusado', async () => {
    const h = createHarness()
    const bad = await h.service.start({ ...windowRequest, systemAudio: undefined as never })
    expect(!bad.ok && bad.error.code).toBe('invalid-request')
  })
})

describe('RecordingService: falhas ao iniciar', () => {
  it('não inicia duas vezes', async () => {
    const h = createHarness()
    await h.service.start(windowRequest)
    const second = await h.service.start(windowRequest)
    expect(!second.ok && second.error.code).toBe('busy')
    expect(h.service.getState().phase).toBe('recording')
  })

  it('pedido malformado vindo da UI é recusado', async () => {
    const h = createHarness()
    const bad = await h.service.start({
      source: { kind: 'window', id: '', name: 'x' },
      mic: null,
      systemAudio: true,
      quality: '1080p'
    })
    expect(!bad.ok && bad.error.code).toBe('invalid-request')
    const badQuality = await h.service.start({
      source: { kind: 'none' },
      mic: null,
      systemAudio: true,
      quality: '9k' as never
    })
    expect(!badQuality.ok && badQuality.error.code).toBe('invalid-request')
    expect(h.service.getState().phase).toBe('idle')
  })

  it('fonte que sumiu: erro claro e nenhuma pasta criada', async () => {
    const h = createHarness()
    h.setSourceAvailable(false)
    const result = await h.service.start(windowRequest)
    expect(!result.ok && result.error.code).toBe('source-unavailable')
    expect(await readdir(root)).toEqual([])
    expect(h.service.getState()).toEqual({ phase: 'idle', finished: null })
  })

  it('pouco espaço no disco: recusa antes de criar a pasta', async () => {
    const h = createHarness()
    h.free.value = DISK_CRITICAL_BYTES - 1
    const result = await h.service.start(windowRequest)
    expect(!result.ok && result.error.code).toBe('no-disk-space')
    expect(await readdir(root)).toEqual([])
  })

  it('espaço baixo mas suficiente: inicia normalmente', async () => {
    const h = createHarness()
    h.free.value = DISK_LOW_BYTES - 1
    expect((await h.service.start(windowRequest)).ok).toBe(true)
  })

  it('o gravador falha ao iniciar: devolve o erro, fecha tudo e apaga a pasta vazia', async () => {
    const h = createHarness()
    h.setStart(new Error('Não foi possível capturar a tela: permissão negada.'))
    const result = await h.service.start(windowRequest)
    expect(!result.ok && result.error).toEqual({
      code: 'recorder-failed',
      message: 'Não foi possível capturar a tela: permissão negada.'
    })
    expect(await readdir(root)).toEqual([])
    expect(h.destroyed()).toBe(1)
    expect(h.service.getState()).toEqual({ phase: 'idle', finished: null })
    // Dá para tentar de novo.
    h.setStart(started())
    expect((await h.service.start(windowRequest)).ok).toBe(true)
  })

  it('microfone pedido mas indisponível: grava só o sistema e avisa', async () => {
    const h = createHarness()
    h.setStart(started({ hasMic: false, micProblem: 'permissão negada' }))
    await h.service.start(windowRequest)
    const state = h.service.getState()
    expect(state.phase === 'recording' && state.warnings).toEqual(['mic-unavailable'])
    expect(state.phase === 'recording' && state.meeting.hasMic).toBe(false)
  })
})

describe('RecordingService: durante a gravação', () => {
  it('janela minimizada: o aviso aparece e some quando ela é restaurada', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const h = createHarness()
    await h.service.start(windowRequest)
    await vi.advanceTimersByTimeAsync(3000)
    expect(h.service.getState()).toMatchObject({ warnings: [] })
    // O HWND vem do id da Fonte de captura ("window:1:0").
    expect(new Set(h.windowState.calls)).toEqual(new Set([1]))

    h.windowState.value = 'minimized'
    await vi.advanceTimersByTimeAsync(1000)
    expect(h.service.getState()).toMatchObject({ warnings: ['window-minimized'] })
    h.windowState.value = 'normal'
    await vi.advanceTimersByTimeAsync(1000)
    expect(h.service.getState()).toMatchObject({ warnings: [] })
  })

  it('janela que não existe mais não é acusada como minimizada', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const h = createHarness()
    await h.service.start(windowRequest)
    h.windowState.value = 'gone'
    await vi.advanceTimersByTimeAsync(3000)
    expect(h.service.getState()).toMatchObject({ warnings: [] })
  })

  it('tela inteira não consulta o estado de nenhuma janela', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const h = createHarness()
    await h.service.start({
      ...windowRequest,
      source: { kind: 'screen', id: 'screen:0:0', name: 'Tela 1' }
    })
    await vi.advanceTimersByTimeAsync(3000)
    expect(h.windowState.calls).toEqual([])
  })

  it('pausada, a janela minimizada não gera aviso; ao retomar, volta a ser verificada', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const h = createHarness()
    await h.service.start(windowRequest)
    h.windowState.value = 'minimized'
    await h.service.pause()
    await vi.advanceTimersByTimeAsync(3000)
    expect(h.service.getState()).toMatchObject({ phase: 'paused', warnings: [] })
    await h.service.resume()
    await vi.advanceTimersByTimeAsync(1000)
    expect(h.service.getState()).toMatchObject({
      phase: 'recording',
      warnings: ['window-minimized']
    })
  })

  it('codificador de vídeo travado: avisa, registra no meeting.json e o áudio segue', async () => {
    const h = createHarness()
    await h.service.start(windowRequest)
    const state = h.service.getState()
    if (state.phase !== 'recording') throw new Error('deveria estar gravando')
    h.now.value = T0 + 50 + 42_000
    h.sink().event({ type: 'video-stalled', stalled: true })
    expect(h.service.getState()).toMatchObject({
      phase: 'recording',
      warnings: ['video-encoder-stalled']
    })
    await vi.waitFor(async () => {
      const saved = await readMeeting(state.meeting.folder)
      expect(saved.ok && saved.value.issues).toEqual([
        { code: 'video-encoder-stalled', atMs: 42_000 }
      ])
    })
    h.sink().event({ type: 'video-stalled', stalled: false })
    expect(h.service.getState()).toMatchObject({ warnings: [] })
    // O registro da ocorrência permanece depois de parar.
    const stopped = await h.service.stop()
    expect(stopped.ok).toBe(true)
    const final = await readMeeting(state.meeting.folder)
    expect(final.ok && final.value.issues).toHaveLength(1)
  })

  it('pausar também desfaz o aviso de janela minimizada', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const h = createHarness()
    await h.service.start(windowRequest)
    h.windowState.value = 'minimized'
    await vi.advanceTimersByTimeAsync(1000)
    expect(h.service.getState()).toMatchObject({ warnings: ['window-minimized'] })
    await h.service.pause()
    expect(h.service.getState()).toMatchObject({ phase: 'paused', warnings: [] })
  })

  it('a fonte de vídeo terminou (janela fechada): encerra a gravação com o resultado', async () => {
    const h = createHarness()
    await h.service.start(windowRequest)
    h.sink().event({ type: 'source-ended' })
    await vi.waitFor(() => expect(h.service.getState().phase).toBe('idle'))
    const state = h.service.getState()
    expect(state).toMatchObject({ finished: { reason: 'source-ended', status: 'ready' } })
  })

  it('os níveis de áudio são repassados à UI', async () => {
    const h = createHarness()
    await h.service.start(windowRequest)
    h.sink().event({ type: 'levels', mic: 0.4, system: 0.1 })
    expect(h.levels).toEqual([{ mic: 0.4, system: 0.1 }])
  })

  it('pausar/retomar/parar sem gravação dão erro claro', async () => {
    const h = createHarness()
    for (const result of [
      await h.service.pause(),
      await h.service.resume(),
      await h.service.stop()
    ]) {
      expect(!result.ok && result.error.code).toBe('not-recording')
    }
  })

  it('retomar só funciona se estiver pausada', async () => {
    const h = createHarness()
    await h.service.start(windowRequest)
    const result = await h.service.resume()
    expect(!result.ok && result.error.code).toBe('not-recording')
  })

  it('a janela de gravação morre no meio: finaliza com o que já foi gravado', async () => {
    const h = createHarness()
    await h.service.start(windowRequest)
    await h.sink().chunk('audio', new Uint8Array([1, 2, 3]).buffer)
    h.sink().crashed('crashed')
    await vi.waitFor(() => expect(h.service.getState().phase).toBe('idle'))
    expect(h.service.getState()).toMatchObject({
      finished: { reason: 'recorder-crashed', status: 'ready' }
    })
  })

  it('parar duas vezes seguidas devolve o mesmo resultado', async () => {
    const h = createHarness()
    await h.service.start(windowRequest)
    const [a, b] = await Promise.all([h.service.stop(), h.service.stop()])
    expect(a).toEqual(b)
    expect(h.commands.filter((command) => command.name === 'stop')).toHaveLength(1)
  })
})

describe('RecordingService: monitor de disco', () => {
  it('avisa quando o espaço fica baixo e encerra com segurança perto de acabar', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const h = createHarness()
    await h.service.start(windowRequest)

    h.free.value = DISK_LOW_BYTES - 1
    await vi.advanceTimersByTimeAsync(30_000)
    expect(h.service.getState()).toMatchObject({ warnings: ['low-disk'] })

    h.free.value = 50 * GB
    await vi.advanceTimersByTimeAsync(30_000)
    expect(h.service.getState()).toMatchObject({ warnings: [] })

    h.free.value = DISK_ABORT_BYTES - 1
    await vi.advanceTimersByTimeAsync(30_000)
    await vi.waitFor(() => expect(h.service.getState().phase).toBe('idle'))
    expect(h.service.getState()).toMatchObject({ finished: { reason: 'low-disk' } })
  })
})

describe('RecordingService: pós-processamento que não pôde concluir', () => {
  it('sem FFmpeg: a Reunião fica "unprocessed" com os pedaços preservados para a recuperação', async () => {
    const h = createHarness()
    h.setTools(false)
    await h.service.start(windowRequest)
    const state = h.service.getState()
    if (state.phase !== 'recording') throw new Error('deveria estar gravando')
    await h.sink().chunk('video', new Uint8Array([1, 2, 3]).buffer)
    await h.sink().chunk('audio', new Uint8Array([4, 5, 6]).buffer)

    const result = await h.service.stop()
    expect(result.ok && result.value).toMatchObject({ status: 'unprocessed' })
    expect(result.ok && result.value.issue).toContain('FFmpeg indisponível')

    const folder = state.meeting.folder
    expect((await readdir(folder)).sort()).toEqual(
      [MEETING_FILES.audioPart, MEETING_FILE, MEETING_FILES.videoPart].sort()
    )
    const saved = await readMeeting(folder)
    expect(saved.ok && saved.value.status).toBe('unprocessed')
  })
})

describe('RecordingService: Anotações ao vivo', () => {
  async function recording(h: Harness): Promise<string> {
    await h.service.start(windowRequest)
    const state = h.service.getState()
    if (state.phase !== 'recording') throw new Error('deveria estar gravando')
    return state.meeting.folder
  }

  it('grava a Anotação no meeting.json na hora (sobrevive a um crash) e mantém a ordem por Instante', async () => {
    const h = createHarness()
    const folder = await recording(h)

    h.now.value = T0 + 90_000
    const first = await h.service.addNote('  Prazo da entrega\r\nsexta  ', 80_000)
    expect(first.ok && first.value).toMatchObject({
      offsetMs: 80_000,
      text: 'Prazo da entrega\nsexta',
      createdAt: new Date(T0 + 90_000).toISOString()
    })
    const second = await h.service.addNote('Antes', 12_345.6)
    expect(second.ok && second.value.offsetMs).toBe(12_346)

    // Sem parar a gravação (como num crash): já está em disco, com o status "recording".
    const saved = await readMeeting(folder)
    expect(saved.ok && saved.value.status).toBe('recording')
    expect(saved.ok && saved.value.notes.map((note) => note.text)).toEqual([
      'Antes',
      'Prazo da entrega\nsexta'
    ])
    const ids = saved.ok ? saved.value.notes.map((note) => note.id) : []
    expect(new Set(ids).size).toBe(2)
  })

  it('as Anotações continuam no meeting.json depois de parar e finalizar', async () => {
    const h = createHarness()
    const folder = await recording(h)
    await h.service.addNote('uma', 1000)
    await h.service.addNote('duas', 2000)

    const stopped = await h.service.stop()
    expect(stopped.ok).toBe(true)
    const final = await readMeeting(folder)
    expect(final.ok && final.value.status).toBe('ready')
    expect(final.ok && final.value.notes.map((note) => note.text)).toEqual(['uma', 'duas'])
  })

  it('funciona pausado; texto vazio e Instante inválido são recusados', async () => {
    const h = createHarness()
    await recording(h)
    await h.service.pause()
    expect((await h.service.addNote('na pausa', 5000)).ok).toBe(true)

    expect(await h.service.addNote('   ', 0)).toMatchObject({
      ok: false,
      error: { code: 'invalid-request' }
    })
    expect(await h.service.addNote('x', Number.NaN)).toMatchObject({
      ok: false,
      error: { code: 'invalid-request' }
    })
    expect(await h.service.addNote('x', -10)).toMatchObject({ ok: true, value: { offsetMs: 0 } })
  })

  it('sem gravação ou depois do pedido de parada, recusa', async () => {
    const h = createHarness()
    expect(await h.service.addNote('x', 0)).toMatchObject({
      ok: false,
      error: { code: 'not-recording' }
    })
    await recording(h)
    const stopping = h.service.stop()
    expect(await h.service.addNote('tarde', 0)).toMatchObject({
      ok: false,
      error: { code: 'not-recording' }
    })
    await stopping
    expect(await h.service.addNote('depois', 0)).toMatchObject({
      ok: false,
      error: { code: 'not-recording' }
    })
  })

  it('uma Anotação em andamento na hora de parar não é perdida nem sobrescrita pelo estado final', async () => {
    const h = createHarness()
    const folder = await recording(h)
    const pending = h.service.addNote('quase', 3000)
    const stopped = await h.service.stop()
    expect((await pending).ok).toBe(true)
    expect(stopped.ok).toBe(true)
    const final = await readMeeting(folder)
    expect(final.ok && final.value.status).toBe('ready')
    expect(final.ok && final.value.notes.map((note) => note.text)).toEqual(['quase'])
  })

  it('a Ocorrência do vídeo e as Anotações convivem no mesmo arquivo', async () => {
    const h = createHarness()
    const folder = await recording(h)
    h.sink().event({ type: 'video-stalled', stalled: true })
    await h.service.addNote('nota', 1000)
    const saved = await readMeeting(folder)
    expect(saved.ok && saved.value.issues).toHaveLength(1)
    expect(saved.ok && saved.value.notes).toHaveLength(1)
  })
})

describe('RecordingService: troca da Fonte durante a gravação', () => {
  const otherWindow: CaptureSourceRef = { kind: 'window', id: 'window:2:0', name: 'Planilha' }
  const otherScreen: CaptureSourceRef = { kind: 'screen', id: 'screen:1:0', name: 'Tela 1' }

  it('troca: escolhe a Fonte sem áudio do sistema, manda o comando, limpa a escolha e atualiza a Fonte ativa', async () => {
    const h = createHarness()
    await h.service.start(windowRequest)
    h.selections.length = 0

    expect(await h.service.switchSource(otherWindow)).toEqual({ ok: true, value: null })
    expect(h.selections).toEqual([
      { source: otherWindow, systemAudio: false },
      { source: null, systemAudio: undefined }
    ])
    expect(h.commands.at(-1)).toEqual({ name: 'switch-source' })
    expect(h.restored).toEqual([1, 2])

    const state = h.service.getState()
    if (state.phase !== 'recording') throw new Error('deveria estar gravando')
    expect(state.meeting.source).toEqual({ kind: 'window', name: 'Planilha' })
    expect(state.meeting.sourceId).toBe('window:2:0')
    // O nome da Reunião e o meeting.json seguem com a Fonte inicial.
    expect(state.meeting.name).toBe('Reunião semanal - Meet')
    const saved = await readMeeting(state.meeting.folder)
    expect(saved.ok && saved.value.source).toEqual({
      kind: 'window',
      name: 'Reunião semanal - Meet'
    })
  })

  it('tela: não restaura janela', async () => {
    const h = createHarness()
    await h.service.start(windowRequest)
    expect((await h.service.switchSource(otherScreen)).ok).toBe(true)
    expect(h.restored).toEqual([1])
  })

  it('falha do gravador: a gravação segue com a Fonte antiga e a escolha é limpa', async () => {
    const h = createHarness()
    await h.service.start(windowRequest)
    h.selections.length = 0
    h.setSwitch(new Error('Não foi possível capturar a tela: permissão negada.'))

    const result = await h.service.switchSource(otherWindow)
    expect(!result.ok && result.error.code).toBe('recorder-failed')
    expect(!result.ok && result.error.message).toContain('permissão negada')
    expect(h.selections.at(-1)).toEqual({ source: null, systemAudio: undefined })

    expect(h.service.getState()).toMatchObject({
      phase: 'recording',
      meeting: {
        source: { kind: 'window', name: 'Reunião semanal - Meet' },
        sourceId: 'window:1:0'
      }
    })
    // Dá para tentar de novo.
    h.setSwitch(null)
    expect((await h.service.switchSource(otherWindow)).ok).toBe(true)
  })

  it('Fonte que sumiu: recusa sem tocar no gravador', async () => {
    const h = createHarness()
    await h.service.start(windowRequest)
    h.setSourceAvailable(false)
    const result = await h.service.switchSource(otherWindow)
    expect(!result.ok && result.error.code).toBe('source-unavailable')
    expect(h.commands.some((command) => command.name === 'switch-source')).toBe(false)
  })

  it('recusa a mesma Fonte (janelas casam pelo HWND), pedido malformado e sem gravação', async () => {
    const h = createHarness()
    expect(await h.service.switchSource(otherWindow)).toMatchObject({
      ok: false,
      error: { code: 'not-recording' }
    })
    await h.service.start(windowRequest)
    for (const same of [
      windowRequest.source,
      { kind: 'window', id: 'window:1:7', name: 'Outro título' } as const
    ]) {
      expect(await h.service.switchSource(same)).toMatchObject({
        ok: false,
        error: { code: 'invalid-request' }
      })
    }
    expect(await h.service.switchSource({ kind: 'none' })).toMatchObject({
      ok: false,
      error: { code: 'invalid-request' }
    })
    expect(await h.service.switchSource({ kind: 'window', id: '', name: 'x' })).toMatchObject({
      ok: false,
      error: { code: 'invalid-request' }
    })
    expect(h.commands.some((command) => command.name === 'switch-source')).toBe(false)
  })

  it('gravação só de áudio não tem troca', async () => {
    const h = createHarness()
    h.setStart(started({ video: null }))
    await h.service.start({
      source: { kind: 'none' },
      mic: windowRequest.mic,
      systemAudio: true,
      quality: '1080p'
    })
    expect(await h.service.switchSource(otherWindow)).toMatchObject({
      ok: false,
      error: { code: 'invalid-request' }
    })
    expect(h.commands.some((command) => command.name === 'switch-source')).toBe(false)
  })

  it('pausada, permite a troca e continua pausada', async () => {
    const h = createHarness()
    await h.service.start(windowRequest)
    await h.service.pause()
    expect((await h.service.switchSource(otherWindow)).ok).toBe(true)
    expect(h.service.getState()).toMatchObject({
      phase: 'paused',
      meeting: { sourceId: 'window:2:0' }
    })
  })

  it('depois do pedido de parada, recusa', async () => {
    const h = createHarness()
    await h.service.start(windowRequest)
    const stopping = h.service.stop()
    expect(await h.service.switchSource(otherWindow)).toMatchObject({
      ok: false,
      error: { code: 'not-recording' }
    })
    await stopping
  })

  it('o aviso de janela minimizada acompanha a nova Fonte', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const h = createHarness()
    await h.service.start(windowRequest)
    h.windowState.value = 'minimized'
    await vi.advanceTimersByTimeAsync(1000)
    expect(h.service.getState()).toMatchObject({ warnings: ['window-minimized'] })

    // Para uma tela: o aviso da janela antiga some e ninguém consulta mais o HWND 1.
    expect((await h.service.switchSource(otherScreen)).ok).toBe(true)
    expect(h.service.getState()).toMatchObject({ warnings: [] })
    h.windowState.calls.length = 0
    await vi.advanceTimersByTimeAsync(3000)
    expect(h.windowState.calls).toEqual([])

    // Para outra janela: a consulta passa a olhar o HWND novo.
    expect((await h.service.switchSource(otherWindow)).ok).toBe(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(new Set(h.windowState.calls)).toEqual(new Set([2]))
    expect(h.service.getState()).toMatchObject({ warnings: ['window-minimized'] })
  })
})
