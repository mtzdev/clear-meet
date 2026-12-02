import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { initTheme } from '@/lib/theme'
import '@/styles/globals.css'
import { FloatingBar } from './bar'
import { NoteEditor } from './note-editor'
import { SourcePickerWindow } from './source-picker-window'

// Uma página, três janelas: o main carrega `floating.html#bar`, `#note` e `#sources`.
initTheme({ colorScheme: false })

const root = document.getElementById('root')
if (!root) throw new Error('Elemento #root não encontrado')

function renderView() {
  switch (window.location.hash) {
    case '#note':
      return <NoteEditor />
    case '#sources':
      return <SourcePickerWindow />
    default:
      return <FloatingBar />
  }
}

createRoot(root).render(<StrictMode>{renderView()}</StrictMode>)
