import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'

function reportRendererFailure(kind: 'error' | 'unhandledrejection', reason: unknown): void {
  try {
    const error = reason instanceof Error ? reason : undefined
    const message =
      error?.message ??
      (typeof reason === 'string' ? reason : reason === undefined ? 'Unknown renderer error' : String(reason))
    window.ohMyCc.reportRendererError(kind, message.slice(0, 1500), error?.stack?.slice(0, 3000))
  } catch {
    // Logging must never throw inside an error handler.
  }
}

window.addEventListener('error', (event) => {
  reportRendererFailure('error', event.error ?? event.message)
})
window.addEventListener('unhandledrejection', (event) => {
  reportRendererFailure('unhandledrejection', event.reason)
})

createRoot(document.getElementById('root') as HTMLElement).render(<App />)
