// Contract between modules. Change it only by adding; tell the other modules' owners when you do.
import type { DatabaseSync } from 'node:sqlite'

// ---------- shared context ----------
export interface App {
  home: string // data dir, default ~/.openfish (env OPENFISH_HOME)
  db: DatabaseSync // one shared handle; every module creates its own tables in its create*()
  config: ConfigStore
  bus: Bus
  llm: Llm
  memory: MemoryApi
  life: LifeApi
  tools: ToolRegistry
  agent: AgentApi
  log(scope: string, msg: string, extra?: unknown): void // never log API keys
}

export interface Config {
  provider: { baseUrl: string; apiKey: string; model: string; utilityModel: string; vision: boolean }
  context: { maxTokens: number; reserveTokens: number; keepRecentTokens: number } // default 256_000 / 24_000 / 32_000
  human: { typingSpeed: number; debounceMs: number; proactive: 'off' | 'low' | 'normal' | 'high'; respectSleep: boolean
    thinking?: 'off' | 'low' } // thinking for chat replies, default 'low' (reasoning_effort low): fewer made-up details
  tools: { workspace: string; approval: 'ask' | 'auto'; disabled: string[]; searchProvider: string; searchKey: string }
  ui: { fontScale: number; sound: boolean; notifications: boolean }
  server: { port: number; lan: boolean }
  onboarded: boolean
}
export interface ConfigStore { get(): Config; patch(p: DeepPartial<Config>): Config }
export type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? (T[K] extends unknown[] ? T[K] : DeepPartial<T[K]>) : T[K] }

// ---------- events (server -> browser over SSE, also used between modules) ----------
export type AppEvent =
  | { type: 'message'; message: ChatMessage } // a finished bubble, from either side
  | { type: 'typing'; active: boolean } // the pet is typing
  | { type: 'tool'; run: ToolRun } // sent on start and again on end
  | { type: 'approval'; approval: Approval }
  | { type: 'approval_done'; id: string; decision: 'allow' | 'deny' }
  | { type: 'status'; status: PetStatus }
  | { type: 'context'; context: ContextStats }
  | { type: 'compaction'; phase: 'start' | 'done' | 'error'; detail?: string }
  | { type: 'memory'; op: 'add' | 'update' | 'remove'; memory: MemoryItem }
  | { type: 'error'; message: string } // plain Chinese, fit to show
export interface Bus { emit(e: AppEvent): void; on(fn: (e: AppEvent) => void): () => void }

// ---------- chat ----------
export interface ChatMessage {
  id: string; role: 'user' | 'pet'; text: string; images: ImageRef[]; sticker?: string // sticker id, e.g. 'hug'
  ts: number; turnId: string; proactive?: boolean; clientId?: string
}
export interface ImageRef { id: string; url: string; width?: number; height?: number } // url: /files/<id>
export interface ToolRun {
  id: string; turnId: string; name: string; label: string // label: short Chinese, e.g. 「搜网页：明天天气」
  args: unknown; state: 'running' | 'ok' | 'error' | 'denied'; summary?: string; startedAt: number; endedAt?: number
}
export interface Approval { id: string; turnId: string; tool: string; title: string; detail: string; risk: 'write' | 'command' | 'outside' | 'public' }

// ---------- LLM (OpenAI-compatible; DeepSeek by default) ----------
export type LlmPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }
export interface LlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'; content: string | LlmPart[] | null
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[]
  tool_call_id?: string; reasoning_content?: string
}
export interface LlmUsage { prompt: number; completion: number; cacheHit: number; cacheMiss: number }
export interface LlmRequest {
  messages: LlmMessage[]; tools?: LlmToolDef[]; model?: string; maxTokens?: number; json?: boolean
  thinking?: 'off' | 'low' | 'high'; signal?: AbortSignal; purpose: string // purpose: for the usage table, e.g. 'chat', 'memory.extract'
}
export interface LlmResult { message: LlmMessage; usage: LlmUsage; finish: string }
export interface LlmToolDef { type: 'function'; function: { name: string; description: string; parameters: object } }
export interface Llm {
  chat(r: LlmRequest): Promise<LlmResult> // retries transient errors itself
  countTokens(m: LlmMessage[] | string): number // local estimate, calibrated with real usage
}

// ---------- tools ----------
export interface Tool {
  name: string; description: string; parameters: object // JSON schema. All three must be constant strings: they sit in the cached prefix
  label(args: any): string
  approval?(args: any, app: App): Omit<Approval, 'id' | 'turnId' | 'tool'> | null // null: no need to ask
  run(args: any, c: ToolContext): Promise<ToolResult>
}
export interface ToolContext { app: App; turnId: string; signal: AbortSignal }
export interface ToolResult { text: string; images?: string[]; summary?: string; isError?: boolean } // images: ids from saveFile
export interface ToolRegistry {
  register(t: Tool): void
  defs(): LlmToolDef[] // sorted by name, byte-stable
  get(name: string): Tool | undefined
  start?(): void // reminders; called once app.agent exists
  stop?(): void
}

// ---------- memory ----------
export type MemoryKind = 'profile' | 'preference' | 'event' | 'relationship' | 'promise' | 'self' | 'skill'
export interface MemoryItem {
  id: string; kind: MemoryKind; text: string; importance: number // 1..10
  confidence: number; createdAt: number; updatedAt: number; eventAt?: number; lastUsedAt?: number
  pinned: boolean; source: string[] // ids of the raw messages it came from
  supersededBy?: string
}
export interface MemoryApi {
  /** Long-term memory as text for the frozen part of the context. Called once per segment; must be deterministic for the same DB. */
  snapshot(maxTokens: number): string
  /** Memories worth recalling for this message that are NOT already in the frozen snapshot/recalled in this segment. '' if none. */
  recall(query: string, segmentId: string, maxTokens: number): Promise<string>
  /** Full-text search in everything ever said (raw archive, never deleted). */
  searchArchive(query: string, opts?: { limit?: number; before?: number; after?: number }): ArchiveHit[]
  /** Called after each finished turn; does extraction in the background, batched and debounced. */
  afterTurn(turnId: string): void
  /** Must finish extracting facts from everything up to this seq before the raw messages leave the context. */
  flush(uptoSeq: number): Promise<void>
  list(q?: string): MemoryItem[]
  add(m: Partial<MemoryItem> & { text: string; kind: MemoryKind }): MemoryItem
  update(id: string, p: Partial<MemoryItem>): MemoryItem
  remove(id: string): void // really forgets: also from the next snapshot and the search index
}
export interface ArchiveHit { seq: number; ts: number; role: string; text: string; context: string }

// ---------- life: persona, mood, day, proactive messages ----------
export interface OnboardingQuestion {
  id: string; title: string; hint?: string; type: 'text' | 'single' | 'multi' | 'slider' | 'time'
  options?: { value: string; label: string; emoji?: string; desc?: string }[]
  min?: number; max?: number; labels?: string[]; placeholder?: string; optional?: boolean; default?: unknown
}
export interface PetProfile { name: string; species: string; avatar: string; tagline: string; userName: string; bornAt: number }
export interface PetStatus {
  activity: string // machine id of the scene: 'sleep' | 'eat' | 'knit' | 'read' | 'game' | 'daydream' | 'chat' | 'work' | 'browse' | 'walk' ...
  text: string // what she is doing right now, in Chinese, e.g. 「抱着海苔发呆」
  mood: string; moodEmoji: string; energy: number; hunger: number; affection: number // 0..100
  asleep: boolean; since: number; until?: number; busyWith?: string // busyWith: label of a running tool
}
export interface LifeEvent { ts: number; text: string; activity: string }
export interface LifeApi {
  questions(): OnboardingQuestion[]
  /** Turns the answers into a pet; a hidden random seed makes every pet different. */
  hatch(answers: Record<string, unknown>): Promise<{ profile: PetProfile; intro: string }>
  profile(): PetProfile | null
  /** Persona text. Frozen: byte-identical until the pet is edited or a new segment starts. */
  persona(): string
  editPersona(text: string): void
  status(): PetStatus
  today(): LifeEvent[]
  /** Short volatile note (time, what she's doing, mood, gap since last talk) glued to the END of the newest user message. */
  nowNote(): string
  /** Splits a raw model reply into bubbles, sticker, mood delta; strips AI-isms. */
  shapeReply(raw: string): { bubbles: { text: string; sticker?: string; delayMs: number }[]; moodDelta: number }
  onUserMessage(text: string): void
  start(): void // clocks and the proactive scheduler; calls app.agent.proactive()
  stop(): void
}

// ---------- agent ----------
export interface AgentApi {
  send(m: { text: string; images: string[]; clientId?: string }): ChatMessage // returns at once; the reply comes over the bus
  userTyping(active: boolean): void
  /** She speaks first. The instruction is a one-off note to the model, the result a normal pet message (or nothing if she says SKIP). */
  proactive(instruction: string): Promise<ChatMessage[]>
  stop(): void
  decide(approvalId: string, decision: 'allow' | 'deny'): void
  pendingApprovals(): Approval[]
  compact(): Promise<void>
  context(): ContextStats
}
export interface ContextStats {
  max: number; used: number; segment: number
  parts: { persona: number; tools: number; misc: number; messages: number; reserve: number }
  cacheHitRate: number // 0..1, over the last 20 chat calls
  tokensTotal: number; compactions: number
}
