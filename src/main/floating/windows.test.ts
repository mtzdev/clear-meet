import { beforeEach, describe, expect, it, vi } from 'vitest'

const created: { options: Record<string, unknown>; window: FakeWindow }[] = []

class FakeWindow {
  calls: string[] = []
  destroyed = false
  bounds = { x: 0, y: 0, width: 100, height: 100 }
  webContents = {
    setWindowOpenHandler: vi.fn(),
    on: vi.fn(),
    once: vi.fn(),
    isLoading: () => false,
    executeJavaScript: vi.fn(() => Promise.resolve())
  }

  constructor(options: Record<string, unknown>) {
    created.push({ options, window: this })
  }

  setContentProtection(value: boolean): void {
    this.calls.push(`protection:${String(value)}`)
  }
  setIgnoreMouseEvents(value: boolean): void {
    this.calls.push(`clickthrough:${String(value)}`)
  }
  setAlwaysOnTop(value: boolean, level?: string): void {
    this.calls.push(`top:${String(value)}:${level ?? ''}`)
  }
  loadURL(): Promise<void> {
    return Promise.resolve()
  }
  setBounds(rect: typeof this.bounds): void {
    this.bounds = rect
    this.calls.push('setBounds')
  }
  getBounds(): typeof this.bounds {
    return this.bounds
  }
  showInactive(): void {
    this.calls.push('showInactive')
  }
  hide(): void {
    this.calls.push('hide')
  }
  destroy(): void {
    this.destroyed = true
  }
  isDestroyed(): boolean {
    return this.destroyed
  }
}

vi.mock('electron', () => ({
  BrowserWindow: FakeWindow,
  screen: {}
}))

const { createOutlineWindow } = await import('./windows')

beforeEach(() => {
  created.length = 0
})

describe('createOutlineWindow', () => {
  it('nasce escondida da captura, atravessável pelo mouse e sem foco', () => {
    createOutlineWindow({ devUrl: null, dirname: 'C:\\app\\out\\main' }, 'rgba(0, 0, 0, 0.5)')
    const { options, window } = created[0] ?? { options: {}, window: new FakeWindow({}) }
    expect(window.calls).toContain('protection:true')
    expect(window.calls).toContain('clickthrough:true')
    expect(options).toMatchObject({
      frame: false,
      transparent: true,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false
    })
    // Abaixo da barra, que usa o nível mais alto.
    expect(window.calls).toContain('top:true:floating')
    expect(window.calls).not.toContain('top:true:screen-saver')
  })

  it('mostra sem ativar, reaplica o tamanho se ele saiu errado e só repinta quando a cor muda', () => {
    const outline = createOutlineWindow({ devUrl: null, dirname: '' }, 'azul')
    const { window } = created[0] ?? { options: {}, window: new FakeWindow({}) }
    outline.show()
    expect(window.calls).toContain('showInactive')

    outline.setBounds({ x: 10, y: 20, width: 300, height: 200 })
    expect(window.calls.filter((call) => call === 'setBounds')).toHaveLength(1)

    // O Windows aplicou outro tamanho (escalas diferentes): tenta de novo.
    window.setBounds = function (rect) {
      window.calls.push('setBounds')
      window.bounds = { ...rect, width: rect.width + 5 }
    }
    outline.setBounds({ x: 10, y: 20, width: 400, height: 200 })
    expect(window.calls.filter((call) => call === 'setBounds')).toHaveLength(3)

    outline.setColor('azul')
    expect(window.webContents.executeJavaScript).not.toHaveBeenCalled()
    outline.setColor('verde')
    expect(window.webContents.executeJavaScript).toHaveBeenCalledOnce()

    outline.close()
    expect(window.destroyed).toBe(true)
    outline.show()
  })
})
