import {
  formatAttachmentMarker,
  type AttachmentPayload,
  type OutgoingContentBlock,
  type UserAttachment,
} from '@shared/attachments'

/** Attachment held by the composer before it is sent. */
export interface PendingAttachment extends AttachmentPayload {
  /** Object URL used only for the pending image thumbnail. */
  previewUrl?: string
}

export const MAX_ATTACHMENTS = 10
export const MAX_TOTAL_ATTACHMENT_BYTES = 64 * 1024 * 1024
const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_PDF_BYTES = 32 * 1024 * 1024
const MAX_TEXT_BYTES = 256 * 1024

type ImageMediaType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'

const IMAGE_TYPES: Record<string, ImageMediaType> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
}

const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'mdx', 'json', 'jsonl', 'jsonc', 'csv', 'tsv', 'xml', 'yaml', 'yml', 'toml',
  'ini', 'cfg', 'conf', 'log', 'html', 'htm', 'css', 'scss', 'sass', 'less', 'js', 'jsx', 'mjs', 'cjs',
  'ts', 'tsx', 'mts', 'cts', 'py', 'pyi', 'rb', 'java', 'kt', 'kts', 'go', 'rs', 'c', 'h', 'cc', 'cpp',
  'cxx', 'hpp', 'hh', 'cs', 'php', 'sh', 'bash', 'zsh', 'fish', 'ps1', 'bat', 'cmd', 'sql', 'graphql',
  'gql', 'vue', 'svelte', 'astro', 'swift', 'dart', 'lua', 'r', 'scala', 'clj', 'ex', 'exs', 'erl', 'hs',
  'tex', 'rst', 'adoc', 'env', 'ini', 'gitignore', 'gitattributes', 'editorconfig', 'svg',
])

const TEXT_FILE_NAMES = new Set(['dockerfile', 'makefile', 'license', 'readme', 'changelog', 'authors'])

function extensionOf(name: string): string {
  const base = name.toLowerCase().split(/[\\/]/).pop() ?? name.toLowerCase()
  if (TEXT_FILE_NAMES.has(base) || base.startsWith('readme.') || base.startsWith('license.')) return ''
  const dot = base.lastIndexOf('.')
  return dot >= 0 ? base.slice(dot + 1) : ''
}

function looksLikeTextName(name: string): boolean {
  const base = name.toLowerCase().split(/[\\/]/).pop() ?? name.toLowerCase()
  if (TEXT_FILE_NAMES.has(base) || base.startsWith('readme.') || base.startsWith('license.')) return true
  return TEXT_EXTENSIONS.has(extensionOf(name))
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize))
  }
  return btoa(binary)
}

function formatSize(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

async function createImageThumbnail(file: File, mediaType: string, originalBase64: string): Promise<string> {
  try {
    const bitmap = await createImageBitmap(file)
    const maxSide = 320
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('canvas unavailable')
    context.drawImage(bitmap, 0, 0, width, height)
    bitmap.close()
    const thumbnail = canvas.toDataURL('image/webp', 0.82)
    if (thumbnail && thumbnail !== 'data:,') return thumbnail
    throw new Error('thumbnail encoding failed')
  } catch {
    // If Chromium cannot decode/resize it here, the original data URL still
    // works as a (larger) thumbnail so the message remains previewable.
    return `data:${mediaType};base64,${originalBase64}`
  }
}

export function formatAttachmentSize(size?: number): string {
  return size == null ? '' : formatSize(size)
}

function filePathFor(file: File): string {
  try {
    return window.ohMyCc.getPathForFile(file)
  } catch {
    return ''
  }
}

function makeId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return `attachment-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

/**
 * Convert a file chosen in the renderer into Agent SDK content blocks.
 *
 * - images: native image content blocks (up to 20 MB)
 * - PDFs: native document content blocks (up to 32 MB)
 * - UTF-8 text/code up to 256 KB: inline text with a filename marker
 * - anything else (or oversized text): a local-file reference the agent can
 *   inspect with its own tools, since the model API cannot accept arbitrary bytes
 */
export async function prepareFileAttachment(file: File): Promise<PendingAttachment> {
  const name = file.name || '未命名文件'
  const extension = extensionOf(name)
  const imageMediaType = IMAGE_TYPES[extension]
  if (imageMediaType) {
    if (file.size > MAX_IMAGE_BYTES) {
      throw new Error(`图片「${name}」超过 20 MB，暂不能作为附件发送。`)
    }
    const bytes = new Uint8Array(await file.arrayBuffer())
    const base64 = bytesToBase64(bytes)
    const thumbnail = await createImageThumbnail(file, imageMediaType, base64)
    const localPath = filePathFor(file)
    const info: UserAttachment = {
      id: makeId(),
      name,
      kind: 'image',
      mediaType: imageMediaType,
      size: file.size,
      previewDataUrl: thumbnail,
      ...(localPath ? { path: localPath } : {}),
    }
    const blocks: OutgoingContentBlock[] = [
      { type: 'text', text: formatAttachmentMarker(info) },
      {
        type: 'image',
        source: { type: 'base64', media_type: imageMediaType, data: base64 },
      },
    ]
    return { info, blocks, previewUrl: URL.createObjectURL(file) }
  }
  if (extension === 'pdf') {
    if (file.size > MAX_PDF_BYTES) {
      throw new Error(`PDF「${name}」超过 32 MB，暂不能作为附件发送。`)
    }
    const bytes = new Uint8Array(await file.arrayBuffer())
    const info: UserAttachment = {
      id: makeId(),
      name,
      kind: 'pdf',
      mediaType: 'application/pdf',
      size: file.size,
    }
    const blocks: OutgoingContentBlock[] = [
      { type: 'text', text: formatAttachmentMarker(info) },
      {
        type: 'document',
        source: { type: 'base64', media_type: 'application/pdf', data: bytesToBase64(bytes) },
        title: name,
      },
    ]
    return { info, blocks }
  }
  const textCandidate = looksLikeTextName(name) && file.size <= MAX_TEXT_BYTES
  if (textCandidate) {
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (!bytes.includes(0)) {
      let text: string | null = null
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      } catch {
        text = null
      }
      if (text != null) {
        const info: UserAttachment = {
          id: makeId(),
          name,
          kind: 'text',
          mediaType: 'text/plain',
          size: file.size,
        }
        const blocks: OutgoingContentBlock[] = [
          { type: 'text', text: formatAttachmentMarker(info, text) },
        ]
        return { info, blocks }
      }
    }
  }
  // Binary/unsupported or oversized text: hand the local path to the agent.
  const localPath = filePathFor(file)
  if (!localPath) {
    throw new Error(`无法获取「${name}」的本机路径，暂不能发送这个类型的文件。`)
  }
  const info: UserAttachment = {
    id: makeId(),
    name,
    kind: 'file',
    size: file.size,
  }
  const note =
    `这是一个位于本机的文件，无法直接内联到对话中。请使用可用的本地文件工具读取以下路径：${localPath}`
  const blocks: OutgoingContentBlock[] = [
    { type: 'text', text: formatAttachmentMarker({ ...info, path: localPath }, note) },
  ]
  return { info, blocks }
}

export function releaseAttachmentPreview(attachment: PendingAttachment): void {
  if (attachment.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(attachment.previewUrl)
}

export function toAttachmentPayload(attachment: PendingAttachment): AttachmentPayload {
  return { info: attachment.info, blocks: attachment.blocks }
}
