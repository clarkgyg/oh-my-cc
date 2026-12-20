export type AttachmentKind = 'image' | 'pdf' | 'text' | 'file'

/** Metadata for an attachment shown in the UI. */
export interface UserAttachment {
  id: string
  name: string
  kind: AttachmentKind
  size?: number
  mediaType?: string
  /** Small data-URL thumbnail kept for sent-image history in the app cache. */
  previewDataUrl?: string
  /** Original local image path; used to open the full-resolution preview. */
  path?: string
}

/**
 * One attachment ready to be handed to the Agent SDK. `blocks` are Anthropic
 * message content blocks: a marker text block carrying the original filename
 * followed by an image/document block for the formats the model API accepts.
 */
export interface AttachmentPayload {
  info: UserAttachment
  blocks: OutgoingContentBlock[]
}

export type OutgoingContentBlock =
  | { type: 'text'; text: string }
  | {
      type: 'image'
      source: { type: 'base64'; media_type: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'; data: string }
    }
  | {
      type: 'document'
      source: { type: 'base64'; media_type: 'application/pdf'; data: string }
      title?: string
    }

const TAG = 'oh-my-cc-attachment'
const OPEN_PREFIX = `<${TAG} `
const CLOSE = `</${TAG}>`

const ATTRIBUTE_ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '"': '&quot;',
  '<': '&lt;',
  '>': '&gt;',
  '\n': '&#10;',
  '\r': '&#13;',
}

function escapeAttribute(value: string): string {
  return value.replace(/[&"<>\n\r]/g, (character) => ATTRIBUTE_ENTITIES[character] ?? character)
}

function decodeAttribute(value: string): string {
  return value.replace(/&(amp|quot|lt|gt|#10|#13);/g, (_match, entity: string) => {
    switch (entity) {
      case 'amp':
        return '&'
      case 'quot':
        return '"'
      case 'lt':
        return '<'
      case 'gt':
        return '>'
      case '#10':
        return '\n'
      default:
        return '\r'
    }
  })
}

/** Build the text block that names an attachment in the prompt and transcript. */
export function formatAttachmentMarker(
  meta: UserAttachment & { path?: string },
  body?: string,
): string {
  const attributes = [
    `id="${escapeAttribute(meta.id)}"`,
    `name="${escapeAttribute(meta.name)}"`,
    `kind="${escapeAttribute(meta.kind)}"`,
  ]
  if (meta.mediaType) attributes.push(`mediaType="${escapeAttribute(meta.mediaType)}"`)
  if (meta.size != null) attributes.push(`size="${meta.size}"`)
  if (meta.path) attributes.push(`path="${escapeAttribute(meta.path)}"`)
  const opening = `${OPEN_PREFIX}${attributes.join(' ')}>`
  return body === undefined ? `${opening}${CLOSE}` : `${opening}\n${body}\n${CLOSE}`
}

export interface ParsedAttachmentBlock {
  attachment: UserAttachment
  path?: string
  body?: string
}

/** Recognize an attachment marker block when rebuilding history from Claude's transcript. */
export function parseAttachmentBlock(text: string): ParsedAttachmentBlock | null {
  if (!text.startsWith(OPEN_PREFIX)) return null
  const closing = text.lastIndexOf(CLOSE)
  if (closing < OPEN_PREFIX.length) return null
  const inner = text.slice(OPEN_PREFIX.length, closing)
  const headerEnd = inner.indexOf('>')
  if (headerEnd < 0) return null
  const attributeText = inner.slice(0, headerEnd)
  let body = inner.slice(headerEnd + 1)
  if (body.startsWith('\n')) body = body.slice(1)
  if (body.endsWith('\n')) body = body.slice(0, -1)
  const attributes: Record<string, string> = {}
  const pattern = /([A-Za-z][A-Za-z0-9_-]*)="([^"]*)"/g
  for (let match = pattern.exec(attributeText); match; match = pattern.exec(attributeText)) {
    attributes[match[1]] = decodeAttribute(match[2])
  }
  const name = attributes.name
  const kind = attributes.kind
  if (!name || (kind !== 'image' && kind !== 'pdf' && kind !== 'text' && kind !== 'file')) return null
  const size = attributes.size && /^\d+$/.test(attributes.size) ? Number(attributes.size) : undefined
  const attachment: UserAttachment = {
    id: attributes.id || `attachment-${name}`,
    name,
    kind,
    ...(size != null ? { size } : {}),
    ...(attributes.mediaType ? { mediaType: attributes.mediaType } : {}),
    ...(attributes.path ? { path: attributes.path } : {}),
  }
  return {
    attachment,
    ...(attributes.path ? { path: attributes.path } : {}),
    ...(body ? { body } : {}),
  }
}

export function attachmentMetadata(payload: AttachmentPayload): UserAttachment {
  const { id, name, kind, size, mediaType, previewDataUrl, path } = payload.info
  return {
    id,
    name,
    kind,
    ...(size != null ? { size } : {}),
    ...(mediaType ? { mediaType } : {}),
    ...(previewDataUrl ? { previewDataUrl } : {}),
    ...(path ? { path } : {}),
  }
}
