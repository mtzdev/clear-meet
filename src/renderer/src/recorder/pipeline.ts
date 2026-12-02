import { computeFit, FrameRateLimiter, type Size } from '@shared/capture'

export interface VideoPipeline {
  /** Trilha do canvas (tamanho fixo) que vai ao `MediaRecorder` — nunca a trilha da captura. */
  track: MediaStreamTrack
  /** Tamanho da fonte no último quadro (informativo). */
  sourceSize(): Size
  /**
   * Referências que precisam ficar vivas enquanto a gravação dura: se o canvas ou o stream dele
   * forem coletados pelo garbage collector, a captura do canvas para de emitir quadros
   * (o gravador de vídeo "morre" em silêncio, de forma intermitente).
   */
  readonly keepAlive: readonly unknown[]
  /**
   * Passa a ler quadros de outra fonte, sem mexer no canvas nem na trilha de saída: o gravador
   * não percebe a troca. A fonte anterior deixa de ser lida (quem a abriu é quem a para).
   */
  replaceSource(source: MediaStreamTrack): Promise<void>
  /** Encerra a leitura dos quadros e espera o laço terminar. */
  stop(): Promise<void>
}

interface SourceLoop {
  reader: ReadableStreamDefaultReader<VideoFrame>
  done: Promise<void>
}

/**
 * Pipeline de vídeo: a captura nunca vai direto ao gravador, porque redimensionar
 * a janela gravada corrompe o MP4. Cada quadro da fonte é lido por `MediaStreamTrackProcessor`,
 * desenhado num canvas de tamanho fixo — encaixado com letterbox, sem ampliar — e emitido por
 * `captureStream(0)` + `requestFrame()`: um quadro de saída por quadro de entrada, sem
 * `requestAnimationFrame` (que não roda com a janela oculta).
 *
 * O Windows Graphics Capture só entrega quadros quando o conteúdo muda: com a tela parada a
 * fonte fica segundos em silêncio. Para o codificador seguir recebendo quadros regulares (MP4
 * sem lacunas, bytes saindo do gravador, watchdog confiável), um timer repete o conteúdo atual
 * do canvas a `fps` quando a fonte não entrega nada. A repetição não segura nenhum
 * `VideoFrame` da captura (isso esgotaria o pool de buffers do WGC): redesenha o próprio canvas.
 */
export function startVideoPipeline(options: {
  source: MediaStreamTrack
  canvas: Size
  fps: number
  /** Chamado a cada quadro entregue ao gravador (`requestFrame`), inclusive as repetições. */
  onFed: () => void
  onError: (message: string) => void
}): VideoPipeline {
  const { source, canvas: size, fps } = options
  const element = document.createElement('canvas')
  element.width = size.width
  element.height = size.height
  const context = element.getContext('2d', { alpha: false })
  if (!context) throw new Error('Canvas 2D indisponível')
  context.fillStyle = '#000'
  context.fillRect(0, 0, size.width, size.height)

  const output = element.captureStream(0)
  const track = output.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack | undefined
  if (!track) throw new Error('O canvas não gerou trilha de vídeo')

  let fitKey = ''
  let lastSource: Size = { width: 0, height: 0 }
  let reportedError = false
  let lastSourceAt = performance.now()
  let stopped = false
  const intervalMs = 1000 / fps

  const startLoop = (from: MediaStreamTrack): SourceLoop => {
    const reader = new MediaStreamTrackProcessor({ track: from }).readable.getReader()
    // Cada fonte tem a sua base de tempo: o limitador não pode atravessar uma troca.
    const limiter = new FrameRateLimiter(fps)
    const done = (async () => {
      for (;;) {
        let result: ReadableStreamReadResult<VideoFrame>
        try {
          result = await reader.read()
        } catch {
          break
        }
        if (result.done) break
        const frame = result.value
        try {
          lastSourceAt = performance.now()
          // Teto de fps: descarta o excesso se a fonte entregar mais que o pedido.
          if (!limiter.accept(frame.timestamp)) continue

          lastSource = { width: frame.displayWidth, height: frame.displayHeight }
          const fit = computeFit(lastSource, size)
          const key = `${fit.width}x${fit.height}@${fit.x},${fit.y}`
          if (key !== fitKey) {
            // O encaixe mudou (janela redimensionada, outra fonte): limpa as faixas pretas antes de desenhar.
            context.fillStyle = '#000'
            context.fillRect(0, 0, size.width, size.height)
            fitKey = key
          }
          context.drawImage(frame, fit.x, fit.y, fit.width, fit.height)
          track.requestFrame()
          options.onFed()
        } catch (error) {
          if (!reportedError) {
            reportedError = true
            options.onError(`Erro ao desenhar um quadro: ${String(error)}`)
          }
        } finally {
          frame.close()
        }
      }
    })()
    return { reader, done }
  }
  let current = startLoop(source)

  // Repete o último conteúdo enquanto a fonte está calada (tela/janela parada). Com a fonte
  // ativa nunca entra: só depois de 1,5 intervalo sem quadro dela, o que absorve o jitter.
  const repeatTimer = window.setInterval(() => {
    if (performance.now() - lastSourceAt < intervalMs * 1.5) return
    try {
      // `requestFrame()` num canvas inalterado pode não gerar quadro; redesenhar o canvas
      // sobre si mesmo o marca como modificado sem alterar nenhum pixel.
      context.drawImage(element, 0, 0)
      track.requestFrame()
      options.onFed()
    } catch (error) {
      if (!reportedError) {
        reportedError = true
        options.onError(`Erro ao repetir o último quadro: ${String(error)}`)
      }
    }
  }, intervalMs)

  return {
    track,
    get keepAlive() {
      return [element, context, output, current.reader]
    },
    sourceSize: () => lastSource,
    async replaceSource(next) {
      if (stopped) throw new Error('A captura de vídeo já foi encerrada')
      const previous = current
      // O laço antigo termina antes de o novo começar: nenhum quadro da fonte velha é desenhado
      // depois do primeiro da nova. O timer de repetição segue alimentando o gravador no intervalo.
      await previous.reader.cancel().catch(() => undefined)
      await previous.done
      if (stopped) throw new Error('A captura de vídeo foi encerrada durante a troca')
      fitKey = ''
      current = startLoop(next)
    },
    async stop() {
      stopped = true
      window.clearInterval(repeatTimer)
      await current.reader.cancel().catch(() => undefined)
      await current.done
      track.stop()
    }
  }
}

/**
 * Tamanho real da fonte, lido do primeiro quadro entregue (`getSettings()` da captura pode
 * devolver o máximo pedido em vez do tamanho da janela). `null` se nenhum quadro chegar a tempo
 * (janela minimizada desde o início, por exemplo).
 */
export async function peekSourceSize(
  track: MediaStreamTrack,
  timeoutMs = 3000
): Promise<Size | null> {
  const reader = new MediaStreamTrackProcessor({ track }).readable.getReader()
  let timer: number | undefined
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = window.setTimeout(() => resolve(null), timeoutMs)
    })
    const result = await Promise.race([reader.read(), timeout])
    if (result === null || result.done) return null
    const size = { width: result.value.displayWidth, height: result.value.displayHeight }
    result.value.close()
    return size
  } catch {
    return null
  } finally {
    window.clearTimeout(timer)
    await reader.cancel().catch(() => undefined)
  }
}
