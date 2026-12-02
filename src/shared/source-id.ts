/**
 * HWND de uma Fonte de captura do tipo janela. O id do `desktopCapturer` é
 * `window:<HWND>:<n>` (no Windows o primeiro número é o HWND, em decimal). `null` se o id
 * não tem essa forma (tela, formato desconhecido).
 */
export function parseWindowHandle(sourceId: string): number | null {
  const match = /^window:(\d+):\d+$/.exec(sourceId)
  if (!match?.[1]) return null
  const hwnd = Number(match[1])
  return Number.isSafeInteger(hwnd) && hwnd > 0 ? hwnd : null
}

/** Mesma Fonte? Janelas casam pelo HWND, porque o sufixo do id varia entre as consultas. */
export function sameSourceId(a: string, b: string): boolean {
  if (a === b) return true
  const hwnd = parseWindowHandle(a)
  return hwnd !== null && hwnd === parseWindowHandle(b)
}
