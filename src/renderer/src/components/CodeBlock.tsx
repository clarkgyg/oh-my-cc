import { useEffect, useState } from 'react'
import { Check, Copy } from 'lucide-react'

const LANG_ALIASES: Record<string, string> = {
  ts: 'typescript',
  js: 'javascript',
  jsx: 'jsx',
  tsx: 'tsx',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  ps1: 'powershell',
  pwsh: 'powershell',
  py: 'python',
  md: 'markdown',
  yml: 'yaml',
  plaintext: 'text',
  txt: 'text',
}

function normalizeLanguage(language?: string): string {
  if (!language) return 'text'
  const lower = language.toLowerCase()
  return LANG_ALIASES[lower] ?? lower
}

export function CodeBlock({
  code,
  language,
  compact = false,
}: {
  code: string
  language?: string
  compact?: boolean
}) {
  const [html, setHtml] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const cleanCode = code.replace(/\n$/, '')
  const shownLanguage = language || 'text'

  useEffect(() => {
    let alive = true
    setHtml(null)
    const lang = normalizeLanguage(language)
    void import('shiki')
        .then(({ codeToHtml }) => codeToHtml(cleanCode, { lang, theme: 'github-light' }))
      .then((result) => {
        if (alive) setHtml(result)
      })
      .catch(() => {
        if (alive) setHtml(null)
      })
    return () => {
      alive = false
    }
  }, [cleanCode, language])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(cleanCode)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      // Clipboard can be unavailable in an unfocused window; no need to toast.
    }
  }

  return (
    <div className={`code-block ${compact ? 'is-compact' : ''}`}>
      <div className="code-head">
        <span>{shownLanguage}</span>
        <button type="button" className="icon-text-button" onClick={() => void copy()}>
          {copied ? <Check size={13} /> : <Copy size={13} />}
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      {html ? (
        <div className="code-html" dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <pre className="code-plain">
          <code>{cleanCode}</code>
        </pre>
      )}
    </div>
  )
}
