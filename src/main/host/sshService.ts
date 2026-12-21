import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net, { type AddressInfo, type Socket } from 'node:net'
import { Client, type ConnectConfig, type SFTPWrapper } from 'ssh2'
import type {
  SshAuthKind,
  SshDirectoryEntry,
  SshDirectoryListing,
  SshExecResult,
  SshHostInput,
  SshHostSummary,
  SshImportResult,
  SshTerminalEvent,
  SshTerminalOpenInput,
  SshTestResult,
  SshTunnelInfo,
  SshTunnelInput,
} from '../../shared/types'
import { logDebug, logError, logInfo, logWarn } from './logger'

interface StoredAuth {
  kind: SshAuthKind
  keyPath?: string
  agentPath?: string
  passwordEnc?: string
  passphraseEnc?: string
}

interface StoredHost {
  alias: string
  host: string
  port: number
  user: string
  auth: StoredAuth
  description?: string
  updatedAt: number
}

interface HostFile {
  version: 1
  hosts: StoredHost[]
}

interface TerminalSession {
  alias: string
  stream: {
    write(data: string): boolean
    setWindow(rows: number, cols: number, height: number, width: number): void
    end(): void
    on(event: string, listener: (...args: any[]) => void): unknown
  }
  client: Client
}

export interface SecretCodec {
  encrypt(value: string): string
  decrypt(stored: string): string
}

interface TunnelRuntime {
  info: SshTunnelInfo
  server: net.Server
  sockets: Set<Socket>
}

function expandHome(value: string): string {
  const trimmed = value.trim()
  if (trimmed === '~') return os.homedir()
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) return path.join(os.homedir(), trimmed.slice(2))
  return trimmed
}

function quoteShell(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

export class SshService {
  private readonly file: string
  private hosts: StoredHost[]
  private readonly clients = new Map<string, Client>()
  private readonly connecting = new Map<string, Promise<Client>>()
  private readonly terminals = new Map<string, TerminalSession>()
  private readonly tunnels = new Map<string, TunnelRuntime>()

  constructor(
    private readonly dataDir: string,
    private readonly sendTerminalEvent: (event: SshTerminalEvent) => void,
    private readonly codec?: SecretCodec,
  ) {
    this.file = path.join(dataDir, 'ssh-hosts.json')
    this.hosts = this.load()
  }

  private load(): StoredHost[] {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8')) as HostFile
      if (!Array.isArray(parsed.hosts)) return []
      return parsed.hosts.filter(
        (host) =>
          host &&
          typeof host.alias === 'string' &&
          typeof host.host === 'string' &&
          typeof host.user === 'string' &&
          Number.isInteger(host.port) &&
          host.auth &&
          ['key', 'password', 'agent'].includes(host.auth.kind),
      )
    } catch (error) {
      if (fs.existsSync(this.file)) {
        logWarn('ssh', 'failed to read ssh host store', error, { file: this.file })
      } else {
        logDebug('ssh', 'ssh host store does not exist yet')
      }
      return []
    }
  }

  private save(): void {
    fs.mkdirSync(this.dataDir, { recursive: true })
    const body = JSON.stringify({ version: 1, hosts: this.hosts } satisfies HostFile, null, 2)
    const temporary = `${this.file}.tmp`
    fs.writeFileSync(temporary, body, { encoding: 'utf8', mode: 0o600 })
    fs.renameSync(temporary, this.file)
  }

  private encrypt(value: string): string {
    if (this.codec) return this.codec.encrypt(value)
    return `b64:${Buffer.from(value, 'utf8').toString('base64')}`
  }

  private decrypt(value: string | undefined): string | undefined {
    if (!value) return undefined
    try {
      if (value.startsWith('b64:')) return Buffer.from(value.slice(4), 'base64').toString('utf8')
      if (this.codec) return this.codec.decrypt(value)
    } catch (error) {
      logError('ssh', 'failed to decrypt stored SSH credential', error)
      throw new Error('无法解密 SSH 凭据；请重新编辑主机并填写凭据。')
    }
    return undefined
  }

  private summary(host: StoredHost): SshHostSummary {
    return {
      alias: host.alias,
      host: host.host,
      port: host.port,
      user: host.user,
      authKind: host.auth.kind,
      ...(host.auth.keyPath ? { keyPath: host.auth.keyPath } : {}),
      ...(host.auth.agentPath ? { agentPath: host.auth.agentPath } : {}),
      ...(host.description ? { description: host.description } : {}),
      hasPassword: Boolean(host.auth.passwordEnc),
      hasPassphrase: Boolean(host.auth.passphraseEnc),
      updatedAt: host.updatedAt,
    }
  }

  listHosts(): SshHostSummary[] {
    return this.hosts.map((host) => this.summary(host)).sort((a, b) => a.alias.localeCompare(b.alias))
  }

  private requireHost(alias: string): StoredHost {
    const host = this.hosts.find((candidate) => candidate.alias === alias)
    if (!host) throw new Error(`没有找到 SSH 主机「${alias}」。`)
    return host
  }

  saveHost(input: SshHostInput): SshHostSummary {
    const alias = input.alias?.trim()
    if (!alias || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(alias)) {
      throw new Error('主机别名只能包含字母、数字、点、下划线和连字符。')
    }
    const hostname = input.host?.trim()
    if (!hostname) throw new Error('请填写主机地址。')
    const user = input.user?.trim()
    if (!user) throw new Error('请填写用户名。')
    const port = Number(input.port)
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('端口必须是 1–65535 的整数。')
    const authKind = input.authKind
    if (!['key', 'password', 'agent'].includes(authKind)) throw new Error('不支持的认证方式。')
    const existing = this.hosts.find((candidate) => candidate.alias === alias)
    const auth: StoredAuth = { kind: authKind }
    if (authKind === 'key') {
      const keyPath = input.keyPath?.trim()
      if (!keyPath) throw new Error('请填写私钥文件路径。')
      if (!fs.existsSync(expandHome(keyPath))) throw new Error(`私钥文件不存在：${keyPath}`)
      auth.keyPath = keyPath
      const passphrase = input.passphrase?.trim() ? input.passphrase : undefined
      if (passphrase) auth.passphraseEnc = this.encrypt(passphrase)
      else if (existing?.auth.passphraseEnc) auth.passphraseEnc = existing.auth.passphraseEnc
    } else if (authKind === 'password') {
      if (input.password) auth.passwordEnc = this.encrypt(input.password)
      else if (existing?.auth.passwordEnc) auth.passwordEnc = existing.auth.passwordEnc
      else throw new Error('请填写密码。')
    } else {
      const agentPath = input.agentPath?.trim()
      if (agentPath) auth.agentPath = agentPath
    }
    const next: StoredHost = {
      alias,
      host: hostname,
      port,
      user,
      auth,
      ...(input.description?.trim() ? { description: input.description.trim() } : {}),
      updatedAt: Date.now(),
    }
    const index = this.hosts.findIndex((candidate) => candidate.alias === alias)
    if (index >= 0) this.hosts[index] = next
    else this.hosts.push(next)
    this.save()
    this.disconnectAlias(alias)
    logInfo('ssh', 'host saved', {
      alias,
      host: hostname,
      port,
      user,
      authKind,
      created: index < 0,
    })
    return this.summary(next)
  }

  deleteHost(alias: string): void {
    const index = this.hosts.findIndex((host) => host.alias === alias)
    if (index < 0) return
    this.disconnectAlias(alias)
    this.hosts.splice(index, 1)
    this.save()
    logInfo('ssh', 'host deleted', { alias })
  }

  private expandConfigFile(file: string, depth = 0): string[] {
    if (depth > 8) return []
    let text: string
    try {
      text = fs.readFileSync(file, 'utf8')
    } catch {
      return []
    }
    const result: string[] = []
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line || line.startsWith('#')) continue
      const match = /^(\S+)(?:\s*=\s*|\s+)(.*)$/.exec(line)
      if (!match) continue
      if (match[1].toLowerCase() !== 'include') continue
      for (const part of match[2].trim().split(/\s+/).filter(Boolean)) {
        let pattern = part.startsWith('~') ? path.join(os.homedir(), part.slice(1)) : part
        if (!path.isAbsolute(pattern)) pattern = path.join(path.dirname(file), pattern)
        let files: string[] = []
        try {
          files = /[*?[]/.test(pattern) ? (fs.globSync(pattern) as string[]) : [pattern]
        } catch {
          files = []
        }
        for (const included of files) result.push(...this.expandConfigFile(included, depth + 1))
      }
    }
    return result
  }

  importSshConfig(configPath = path.join(os.homedir(), '.ssh', 'config')): SshImportResult {
    let text = ''
    try {
      text = fs.readFileSync(configPath, 'utf8')
    } catch {
      return { imported: 0, skipped: ['未找到 ~/.ssh/config'] }
    }
    const skipped: string[] = []
    let imported = 0
    let block: { alias?: string; hostname?: string; user?: string; port?: number; identity?: string } | null = null
    const commit = () => {
      if (!block) return
      if (!block.alias) return
      if (this.hosts.some((host) => host.alias === block!.alias)) {
        skipped.push(`${block.alias}（已存在）`)
        return
      }
      if (!block.hostname) {
        skipped.push(`${block.alias}（缺少 HostName）`)
        return
      }
      const authKind: SshAuthKind = block.identity ? 'key' : 'agent'
      const next: StoredHost = {
        alias: block.alias,
        host: block.hostname,
        port: block.port ?? 22,
        user: block.user ?? os.userInfo().username,
        auth: block.identity ? { kind: 'key', keyPath: block.identity } : { kind: 'agent' },
        updatedAt: Date.now(),
      }
      this.hosts.push(next)
      imported += 1
    }
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line || line.startsWith('#')) continue
      const match = /^(\S+)(?:\s*=\s*|\s+)(.*)$/.exec(line)
      if (!match) continue
      const key = match[1].toLowerCase()
      const value = match[2].trim()
      if (key === 'host') {
        commit()
        const first = value.split(/\s+/)[0]?.replace(/^"|"$/g, '') ?? ''
        block = first && !/[*?!]/.test(first) ? { alias: first } : null
        if (!block) skipped.push(`${value || '(空)'}（通配符或无效别名）`)
        continue
      }
      if (key === 'match') {
        commit()
        block = null
        skipped.push(`Match ${value}`)
        continue
      }
      if (!block) continue
      if (key === 'hostname' && !block.hostname) block.hostname = value
      else if (key === 'user' && !block.user) block.user = value
      else if (key === 'port' && block.port === undefined) {
        const port = Number(value)
        if (Number.isInteger(port) && port > 0 && port <= 65535) block.port = port
      } else if (key === 'identityfile' && !block.identity) {
        block.identity = expandHome(value.replace(/^"|"$/g, ''))
      }
    }
    commit()
    this.save()
    logInfo('ssh', 'ssh config imported', { imported, skipped: skipped.length })
    return { imported, skipped }
  }

  private resolveAgentPath(explicit?: string): string | undefined {
    if (explicit?.trim()) return explicit.trim()
    if (process.env.SSH_AUTH_SOCK) return process.env.SSH_AUTH_SOCK
    if (process.platform === 'win32') return '\\\\.\\pipe\\openssh-ssh-agent'
    return undefined
  }

  private buildConfig(host: StoredHost): ConnectConfig {
    const config: ConnectConfig = {
      host: host.host,
      port: host.port,
      username: host.user,
      readyTimeout: 20_000,
      keepaliveInterval: 15_000,
      keepaliveCountMax: 3,
    }
    if (host.auth.kind === 'password') {
      const password = this.decrypt(host.auth.passwordEnc)
      if (!password) throw new Error(`主机「${host.alias}」缺少密码。`)
      config.password = password
      config.tryKeyboard = true
    } else if (host.auth.kind === 'agent') {
      const agent = this.resolveAgentPath(host.auth.agentPath)
      if (!agent) throw new Error('没有可用的 ssh-agent：请设置 SSH_AUTH_SOCK 或配置 agent 路径。')
      config.agent = agent
    } else {
      const keyPath = expandHome(host.auth.keyPath ?? '')
      if (!keyPath || !fs.existsSync(keyPath)) throw new Error(`私钥文件不存在：${host.auth.keyPath ?? '(未设置)'}`)
      config.privateKey = fs.readFileSync(keyPath, 'utf8')
      const passphrase = this.decrypt(host.auth.passphraseEnc)
      if (passphrase) config.passphrase = passphrase
    }
    return config
  }

  private connect(alias: string): Promise<Client> {
    const host = this.requireHost(alias)
    const existing = this.clients.get(alias)
    if (existing) return Promise.resolve(existing)
    const pending = this.connecting.get(alias)
    if (pending) return pending
    logInfo('ssh', 'connecting', { alias, host: host.host, port: host.port, user: host.user })
    const promise = new Promise<Client>((resolve, reject) => {
      const client = new Client()
      let settled = false
      const password = host.auth.kind === 'password' ? this.decrypt(host.auth.passwordEnc) : undefined
      if (password) {
        client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => {
          finish(prompts.map(() => password))
        })
      }
      client.on('ready', () => {
        settled = true
        this.clients.set(alias, client)
        logInfo('ssh', 'connected', { alias })
        resolve(client)
      })
      client.on('error', (error) => {
        const level = (error as { level?: unknown }).level
        const code = (error as { code?: unknown }).code
        const message = error instanceof Error ? error.message : String(error)
        const authFailure =
          level === 'client-authentication' || /authentication|auth method|permission denied/i.test(message)
        logWarn('ssh', authFailure ? 'SSH authentication failed' : 'connection error', error, {
          alias,
          level: typeof level === 'string' ? level : undefined,
          code: typeof code === 'string' ? code : undefined,
          authFailure,
        })
        if (!settled) {
          settled = true
          reject(error)
        }
        this.clients.delete(alias)
      })
      client.on('close', () => {
        if (this.clients.get(alias) === client) this.clients.delete(alias)
        logInfo('ssh', 'connection closed', { alias })
        for (const [id, terminal] of this.terminals) {
          if (terminal.client === client) {
            this.terminals.delete(id)
            this.sendTerminalEvent({ type: 'exit', sessionId: id, reason: 'SSH 连接已断开' })
          }
        }
        for (const [id, tunnel] of this.tunnels) {
          if (tunnel.info.hostAlias === alias) {
            logWarn('ssh', 'tunnel retired because the connection closed', { alias, tunnelId: id })
            this.tunnels.delete(id)
            tunnel.server.close()
            for (const socket of tunnel.sockets) socket.destroy()
          }
        }
      })
      try {
        const config = this.buildConfig(host)
        client.connect(config)
      } catch (error) {
        logWarn('ssh', 'failed to prepare SSH connection', error, { alias })
        settled = true
        reject(error)
      }
    }).finally(() => {
      this.connecting.delete(alias)
    })
    this.connecting.set(alias, promise)
    return promise
  }

  private disconnectAlias(alias: string): void {
    const client = this.clients.get(alias)
    if (client) client.end()
    this.clients.delete(alias)
  }

  async testHost(alias: string): Promise<SshTestResult> {
    try {
      this.requireHost(alias)
      const result = await this.exec(alias, 'printf "oh-my-cc-ssh-ok"', 12_000)
      if (result.error || result.code !== 0 || result.stdout.trim() !== 'oh-my-cc-ssh-ok') {
        const failure = result.error || result.stderr.trim() || 'SSH 命令执行失败'
        logWarn('ssh', 'connection test failed', { alias, message: failure.slice(0, 300) })
        return { ok: false, message: failure }
      }
      logInfo('ssh', 'connection test succeeded', { alias })
      return { ok: true, message: '连接成功' }
    } catch (error) {
      logWarn('ssh', 'connection test failed', error, { alias })
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  }

  async exec(alias: string, command: string, timeoutMs = 60_000): Promise<SshExecResult> {
    const startedAt = Date.now()
    const commandPreview = command.split(/\r?\n/)[0].slice(0, 140)
    logDebug('ssh', 'exec requested', { alias, command: commandPreview, timeoutMs })
    const base = { alias, code: null as number | null, stdout: '', stderr: '', durationMs: 0 }
    let client: Client
    try {
      client = await this.connect(alias)
    } catch (error) {
      logWarn('ssh', 'exec failed to connect', error, { alias, commandPreview })
      return { ...base, error: error instanceof Error ? error.message : String(error), durationMs: Date.now() - startedAt }
    }
    return new Promise<SshExecResult>((resolve) => {
      let settled = false
      let stdout = ''
      let stderr = ''
      const finish = (result: Partial<SshExecResult>) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        const final: SshExecResult = {
          ...base,
          ...result,
          stdout,
          stderr,
          durationMs: Date.now() - startedAt,
        }
        logInfo('ssh', 'exec finished', {
          alias,
          code: final.code,
          durationMs: final.durationMs,
          commandPreview,
          ...(final.error ? { error: final.error.slice(0, 300) } : {}),
        })
        resolve(final)
      }
      const timer = setTimeout(() => finish({ error: `命令执行超时（${Math.round(timeoutMs / 1000)}s）` }), timeoutMs)
      try {
        client.exec(command, (error, stream) => {
          if (error) {
            finish({ error: error.message })
            return
          }
          stream.on('data', (chunk: Buffer) => {
            if (stdout.length < 2_000_000) stdout += chunk.toString('utf8')
          })
          stream.stderr.on('data', (chunk: Buffer) => {
            if (stderr.length < 2_000_000) stderr += chunk.toString('utf8')
          })
          stream.on('error', (streamError: Error) => finish({ error: streamError.message }))
          stream.on('exit', (code: number | null) => finish({ code }))
          stream.on('close', (code?: number | null) => finish({ code: code ?? null }))
        })
      } catch (error) {
        finish({ error: error instanceof Error ? error.message : String(error) })
      }
    })
  }

  async clusterExec(aliases: string[], command: string, timeoutMs = 60_000): Promise<SshExecResult[]> {
    const unique = [...new Set(aliases.filter(Boolean))]
    const startedAt = Date.now()
    logInfo('ssh', 'cluster exec started', {
      hosts: unique.length,
      commandPreview: command.split(/\r?\n/)[0].slice(0, 140),
      timeoutMs,
    })
    const results: SshExecResult[] = new Array(unique.length)
    let cursor = 0
    const worker = async () => {
      while (cursor < unique.length) {
        const index = cursor
        cursor += 1
        results[index] = await this.exec(unique[index], command, timeoutMs)
      }
    }
    await Promise.all(Array.from({ length: Math.min(8, unique.length) }, () => worker()))
    logInfo('ssh', 'cluster exec finished', {
      hosts: unique.length,
      failed: results.filter((result) => result.error || result.code !== 0).length,
      durationMs: Date.now() - startedAt,
    })
    return results
  }

  private emitTerminal(event: SshTerminalEvent): void {
    this.sendTerminalEvent(event)
  }

  async openTerminal(input: SshTerminalOpenInput): Promise<void> {
    if (this.terminals.has(input.sessionId)) return
    logInfo('ssh', 'opening terminal', {
      alias: input.hostAlias,
      sessionId: input.sessionId.slice(0, 8),
      cols: input.cols,
      rows: input.rows,
    })
    const client = await this.connect(input.hostAlias)
    return new Promise<void>((resolve, reject) => {
      const cols = Math.max(20, Math.min(400, Math.floor(input.cols) || 100))
      const rows = Math.max(5, Math.min(200, Math.floor(input.rows) || 30))
      client.shell({ term: 'xterm-256color', cols, rows }, (error, stream) => {
        if (error) {
          logWarn('ssh', 'failed to open terminal', error, {
            alias: input.hostAlias,
            sessionId: input.sessionId.slice(0, 8),
          })
          reject(error)
          return
        }
        this.terminals.set(input.sessionId, { alias: input.hostAlias, stream, client })
        stream.on('data', (chunk: Buffer) => {
          this.emitTerminal({ type: 'data', sessionId: input.sessionId, data: chunk.toString('utf8') })
        })
        stream.stderr.on('data', (chunk: Buffer) => {
          this.emitTerminal({ type: 'data', sessionId: input.sessionId, data: chunk.toString('utf8') })
        })
        stream.on('close', (code?: number | null, signal?: string) => {
          if (this.terminals.get(input.sessionId)?.stream === stream) this.terminals.delete(input.sessionId)
          logInfo('ssh', 'terminal closed', {
            alias: input.hostAlias,
            sessionId: input.sessionId.slice(0, 8),
            code: code ?? null,
            signal: signal ?? null,
          })
          this.emitTerminal({
            type: 'exit',
            sessionId: input.sessionId,
            reason: signal ? `SSH 会话已结束（${signal}）` : `SSH 会话已结束（退出码 ${code ?? 0}）`,
          })
        })
        logInfo('ssh', 'terminal opened', { alias: input.hostAlias, sessionId: input.sessionId.slice(0, 8) })
        resolve()
      })
    })
  }

  writeTerminal(sessionId: string, data: string): void {
    this.terminals.get(sessionId)?.stream.write(data)
  }

  resizeTerminal(sessionId: string, cols: number, rows: number): void {
    const terminal = this.terminals.get(sessionId)
    if (!terminal) return
    try {
      terminal.stream.setWindow(
        Math.max(5, Math.min(200, Math.floor(rows) || 30)),
        Math.max(20, Math.min(400, Math.floor(cols) || 100)),
        0,
        0,
      )
    } catch (error) {
      // The channel may be closing.
      logDebug('ssh', 'failed to resize terminal', {
        sessionId: sessionId.slice(0, 8),
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  closeTerminal(sessionId: string): void {
    const terminal = this.terminals.get(sessionId)
    if (!terminal) return
    logInfo('ssh', 'closing terminal', { alias: terminal.alias, sessionId: sessionId.slice(0, 8) })
    this.terminals.delete(sessionId)
    try {
      terminal.stream.end()
    } catch {
      // Already closed.
    }
  }

  private async withSftp<T>(alias: string, run: (sftp: SFTPWrapper) => Promise<T>): Promise<T> {
    const client = await this.connect(alias)
    let sftp: SFTPWrapper
    try {
      sftp = await new Promise<SFTPWrapper>((resolve, reject) => {
        client.sftp((error, value) => (error ? reject(error) : resolve(value)))
      })
    } catch (error) {
      logWarn('ssh', 'failed to open SFTP session', error, { alias })
      throw error
    }
    try {
      return await run(sftp)
    } finally {
      try {
        sftp.end()
      } catch {
        // Already closed.
      }
    }
  }

  async listDirectory(alias: string, target?: string): Promise<SshDirectoryListing> {
    try {
      return await this.withSftp(alias, async (sftp) => {
      const home = await new Promise<string>((resolve, reject) => {
        sftp.realpath(target?.trim() || '.', (error, resolved) => (error ? reject(error) : resolve(resolved)))
      })
      const entries = await new Promise<SshDirectoryEntry[]>((resolve, reject) => {
        sftp.readdir(home, (error, list) => {
          if (error) {
            reject(error)
            return
          }
          resolve(
            list.map((entry) => {
              const attrs = entry.attrs as {
                mode?: number
                size?: number
                mtime?: number
                isDirectory?: () => boolean
                isFile?: () => boolean
                isSymbolicLink?: () => boolean
              }
              const kind: SshDirectoryEntry['kind'] =
                typeof attrs.isDirectory === 'function' && attrs.isDirectory()
                  ? 'directory'
                  : typeof attrs.isSymbolicLink === 'function' && attrs.isSymbolicLink()
                    ? 'symlink'
                    : typeof attrs.isFile === 'function' && attrs.isFile()
                      ? 'file'
                      : 'other'
              return {
                name: entry.filename,
                kind,
                ...(typeof attrs.size === 'number' ? { size: attrs.size } : {}),
                ...(typeof attrs.mtime === 'number' ? { modifiedAt: attrs.mtime * 1000 } : {}),
              }
            }),
          )
        })
      })
      entries.sort((left, right) => {
        const dirLeft = left.kind === 'directory' ? 0 : 1
        const dirRight = right.kind === 'directory' ? 0 : 1
        return dirLeft - dirRight || left.name.localeCompare(right.name)
      })
      logDebug('ssh', 'directory listed', { alias, path: home, entries: entries.length })
      return { path: home, entries }
      })
    } catch (error) {
      logWarn('ssh', 'failed to list remote directory', error, { alias, target: target ?? '.' })
      throw error
    }
  }

  async uploadFiles(alias: string, localPaths: string[], remoteDir: string): Promise<string[]> {
    const uploaded: string[] = []
    const startedAt = Date.now()
    try {
      await this.withSftp(alias, async (sftp) => {
        for (const localPath of localPaths) {
          if (!fs.existsSync(localPath) || !fs.statSync(localPath).isFile()) throw new Error(`本地文件不存在：${localPath}`)
          const remotePath = path.posix.join(remoteDir, path.basename(localPath)).replace(/\/+/g, '/')
          await new Promise<void>((resolve, reject) => {
            sftp.fastPut(localPath, remotePath, (error) => (error ? reject(error) : resolve()))
          })
          uploaded.push(remotePath)
        }
      })
    } catch (error) {
      logWarn('ssh', 'file upload failed', error, {
        alias,
        remoteDir,
        requested: localPaths.length,
        uploaded: uploaded.length,
        durationMs: Date.now() - startedAt,
      })
      throw error
    }
    logInfo('ssh', 'files uploaded', {
      alias,
      count: uploaded.length,
      remoteDir,
      durationMs: Date.now() - startedAt,
    })
    return uploaded
  }

  async downloadFile(alias: string, remotePath: string, localPath: string): Promise<void> {
    const startedAt = Date.now()
    fs.mkdirSync(path.dirname(localPath), { recursive: true })
    try {
      await this.withSftp(alias, (sftp) =>
        new Promise<void>((resolve, reject) => {
          sftp.fastGet(remotePath, localPath, (error) => (error ? reject(error) : resolve()))
        }),
      )
    } catch (error) {
      logWarn('ssh', 'file download failed', error, {
        alias,
        remotePath,
        localPath,
        durationMs: Date.now() - startedAt,
      })
      throw error
    }
    logInfo('ssh', 'file downloaded', { alias, remotePath, localPath, durationMs: Date.now() - startedAt })
  }

  listTunnels(): SshTunnelInfo[] {
    return [...this.tunnels.values()].map((tunnel) => tunnel.info)
  }

  async startTunnel(input: SshTunnelInput): Promise<SshTunnelInfo> {
    const hostAlias = input.hostAlias?.trim()
    if (!hostAlias) throw new Error('请选择 SSH 主机。')
    this.requireHost(hostAlias)
    const remoteHost = input.remoteHost?.trim()
    if (!remoteHost) throw new Error('请填写远程目标地址。')
    const remotePort = Number(input.remotePort)
    if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) throw new Error('远程端口必须是 1–65535。')
    const requestedLocalPort = input.localPort === undefined ? 0 : Number(input.localPort)
    if (!Number.isInteger(requestedLocalPort) || requestedLocalPort < 0 || requestedLocalPort > 65535) {
      throw new Error('本地端口必须是 0–65535（0 表示自动分配）。')
    }
    await this.connect(hostAlias)
    const sockets = new Set<Socket>()
    const server = net.createServer((socket) => {
      sockets.add(socket)
      const cleanup = () => {
        sockets.delete(socket)
        socket.destroy()
      }
      socket.on('close', () => sockets.delete(socket))
      socket.on('error', cleanup)
      this.connect(hostAlias)
        .then((client) => {
          client.forwardOut('127.0.0.1', socket.remotePort ?? 0, remoteHost, remotePort, (error, stream) => {
            if (error) {
              logWarn('ssh', 'tunnel forward failed', {
                alias: hostAlias,
                remoteHost,
                remotePort,
                error: error.message,
              })
              cleanup()
              return
            }
            socket.pipe(stream)
            stream.pipe(socket)
            stream.on('error', cleanup)
            stream.on('close', cleanup)
          })
        })
        .catch((error) => {
          logWarn('ssh', 'tunnel connection failed', error, { alias: hostAlias, remoteHost, remotePort })
          cleanup()
        })
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(requestedLocalPort, '127.0.0.1', () => resolve())
    }).catch((error) => {
      logWarn('ssh', 'failed to listen for tunnel (port conflict or permission)', error, {
        alias: hostAlias,
        requestedLocalPort,
      })
      server.close()
      throw new Error(`无法监听本地端口：${error instanceof Error ? error.message : String(error)}`)
    })
    const address = server.address() as AddressInfo
    const id = randomUUID()
    const info: SshTunnelInfo = {
      id,
      hostAlias,
      localHost: '127.0.0.1',
      localPort: address.port,
      remoteHost,
      remotePort,
      createdAt: Date.now(),
    }
    this.tunnels.set(id, { info, server, sockets })
    logInfo('ssh', 'tunnel started', {
      alias: hostAlias,
      tunnelId: id,
      localPort: address.port,
      remoteHost,
      remotePort,
    })
    return info
  }

  async stopTunnel(id: string): Promise<void> {
    const tunnel = this.tunnels.get(id)
    if (!tunnel) return
    logInfo('ssh', 'tunnel stopped', { tunnelId: id, alias: tunnel.info.hostAlias, localPort: tunnel.info.localPort })
    this.tunnels.delete(id)
    for (const socket of tunnel.sockets) socket.destroy()
    await new Promise<void>((resolve) => tunnel.server.close(() => resolve()))
  }

  dispose(): void {
    logInfo('ssh', 'disposing SSH service', {
      clients: this.clients.size,
      terminals: this.terminals.size,
      tunnels: this.tunnels.size,
    })
    for (const id of [...this.terminals.keys()]) this.closeTerminal(id)
    for (const tunnel of this.tunnels.values()) {
      for (const socket of tunnel.sockets) socket.destroy()
      tunnel.server.close()
    }
    this.tunnels.clear()
    for (const client of this.clients.values()) {
      try {
        client.end()
      } catch {
        // Ignore shutdown errors.
      }
    }
    this.clients.clear()
  }
}
