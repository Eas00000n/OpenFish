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
  petId?: string // id within the hub, 'main' for the first pet
  hub?: Hub
  skills?: SkillsApi // src/skills/
  activity?: ActivityApi // src/activity/
  screens?: Partial<Record<'browser' | 'desktop', ScreenDriver>> // set by the desktop shell / src/computer/
  log(scope: string, msg: string, extra?: unknown): void // never log API keys
}

export interface Config {
  // `id` is a key of PROVIDERS (src/core/providers.ts) or 'custom'. `keys` remembers one key per provider id; apiKey is the active one.
  // All keys are masked in every API answer.
  provider: { id: string; baseUrl: string; apiKey: string; model: string; utilityModel: string; vision: boolean; keys: Record<string, string> }
  context: { maxTokens: number; reserveTokens: number; keepRecentTokens: number } // default 256_000 / 24_000 / 32_000
  human: { typingSpeed: number; debounceMs: number; proactive: 'off' | 'low' | 'normal' | 'high'; respectSleep: boolean
    thinking?: ThinkingLevel } // thinking for chat replies, default 'low'
  tools: { workspace: string; approval: 'ask' | 'auto'; disabled: string[]; searchProvider: string; searchKey: string }
  ui: { fontScale: number; sound: boolean; notifications: boolean; theme: ThemeId; showThinking: boolean; language?: Lang | 'system' }
  computer: { enabled: boolean; desktop: boolean; maxMinutes: number; selfStart?: boolean } // her own browser window / also the real desktop / session limit / may scroll Douyin by herself when idle (default false)
  server: { port: number; lan: boolean }
  onboarded: boolean
  lang?: Lang; langChosen?: boolean; petProvider?: PetProvider | null // round 3, per pet: the language she speaks (set at hatch from the UI language); her own provider/model/thinking instead of the shared one
}
export interface PetProvider { id: string; model: string; thinking?: ThinkingLevel } // the key stays the shared one of that provider
export type ThinkingLevel = 'off' | 'low' | 'medium' | 'high'
export type ThemeId = 'system' | 'light' | 'dark' | 'navy' // default 'system' (light or dark)
export interface ProviderPreset {
  id: string; name: string; baseUrl: string; keyUrl: string; keyHint: string // keyUrl: where a person gets a key
  models: ModelInfo[] // fallback list; GET /api/models asks the provider itself when it can
  thinking: ThinkingLevel[] // levels this provider's API really supports
  needsKey: boolean // false for local ones such as Ollama
}
export interface ModelInfo { id: string; name?: string; contextTokens?: number; vision?: boolean; thinking?: ThinkingLevel[] }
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
  | { type: 'activity'; activity: Activity } // something she does over time, e.g. scrolling Douyin
  | { type: 'compaction'; phase: 'start' | 'done' | 'error'; detail?: string }
  | { type: 'memory'; op: 'add' | 'update' | 'remove'; memory: MemoryItem }
  | { type: 'error'; message: string } // plain Chinese, fit to show
  | { type: 'settings'; patch: DeepPartial<Config> } // she changed a setting after the user agreed (never holds keys); the UI applies it at once, theme and font size on this device too
export interface Bus { emit(e: AppEvent): void; on(fn: (e: AppEvent) => void): () => void }

// ---------- chat ----------
export interface ChatMessage {
  id: string; role: 'user' | 'pet'; text: string; images: ImageRef[]; sticker?: string // sticker id, e.g. 'hug'
  ts: number; turnId: string; proactive?: boolean; clientId?: string
  thinking?: string // her chain of thought for this turn, only on the first pet bubble of the turn; shown folded
  activityId?: string // a live remark made during an activity
}
/** A longer computer-use session. It runs in its own small context; only her remarks and a short summary enter the main chat. */
export interface Activity {
  id: string; kind: 'douyin' | 'browse' | 'desktop'; title: string; goal: string
  state: 'starting' | 'running' | 'waiting_user' | 'paused' | 'done' | 'stopped' | 'error'
  note: string // what is happening right now, plain Chinese; for waiting_user: what the user must do (e.g. log in by QR code)
  frame?: string // url of the latest screenshot, changes with every frame
  remarks: number; startedAt: number; endedAt?: number; summary?: string
}
/** Hands and eyes. Implemented by the desktop shell (her own browser window) and by macOS/Windows for the real desktop. */
export interface ScreenDriver {
  kind: 'browser' | 'desktop'
  available(): Promise<{ ok: boolean; why?: string }> // why: plain Chinese incl. what to switch on
  open(url?: string): Promise<void> // browser: show her window at the url; desktop: no-op or open with the default app
  screenshot(): Promise<{ data: Buffer; mime: string; width: number; height: number }> // coordinates below are in these pixels
  act(a: ScreenAction): Promise<void>
  info(): Promise<{ title: string; url?: string; audio?: boolean }>
  close(): Promise<void>
  text?(): Promise<string> // optional: visible page text (title, captions, comments), read as material only
  at?(x: number, y: number): Promise<{ tag: string; text: string; label?: string; role?: string; href?: string; editable?: boolean } | null> // optional: what is under a point (nearest clickable ancestor), for the safety check
}
export type ScreenAction =
  | { type: 'click' | 'double_click' | 'right_click' | 'move'; x: number; y: number }
  | { type: 'drag'; x: number; y: number; toX: number; toY: number }
  | { type: 'scroll'; x: number; y: number; dx: number; dy: number }
  | { type: 'type'; text: string } | { type: 'key'; keys: string } // keys: e.g. 'ArrowDown', 'cmd+l'
  | { type: 'wait'; ms: number }
export interface ActivityApi {
  current(): Activity | null
  start(a: { kind: Activity['kind']; goal: string; url?: string }): Promise<Activity>
  stop(id?: string): Promise<void>; resume(id: string): Promise<void> // resume: after the user logged in
  onUserMessage(text: string): void // lets her react to what the user says meanwhile
  brief?(): string // short Chinese note for the main chat's volatile tail: what she is doing and seeing now; '' when idle
  recent?(limit?: number): Activity[]
  frame?(): { data: Buffer; mime: string } | null // latest screenshot of the running activity
  computerStatus?(): Promise<{ browser: { ok: boolean; why?: string }; desktop: { ok: boolean; why?: string; unsupported?: boolean } }>
}
export interface ImageRef { id: string; url: string; width?: number; height?: number } // url: /files/<id>
export interface ToolRun {
  id: string; turnId: string; name: string; label: string // label: short Chinese, e.g. 「搜网页：明天天气」
  args: unknown; state: 'running' | 'ok' | 'error' | 'denied'; summary?: string; startedAt: number; endedAt?: number
}
export interface Approval { id: string; turnId: string; tool: string; title: string; detail: string; risk: 'write' | 'command' | 'outside' | 'public' | 'settings' } // settings: she wants to change one of her own settings (asked every time)

// ---------- LLM (OpenAI-compatible; DeepSeek by default) ----------
export type LlmPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }
export interface LlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'; content: string | LlmPart[] | null
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[]
  tool_call_id?: string; reasoning_content?: string
  provider_state?: { by: string; data: unknown } // opaque state only its own provider/model may get back (signed thinking blocks etc.); dropped for others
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
  options?: { value: string; label: string; emoji?: string; desc?: string; excludes?: Record<string, string[]> }[] // excludes: {questionId: [values]} that can't go with this option; disable whichever is answered second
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
export type KnowledgeLevel = 'kid' | 'normal' | 'ai' // 傻子（小孩） / 正常人（大学学历） / AI 助手（不设上限）
export interface LifeApi {
  questions(): OnboardingQuestion[]
  /** Turns the answers into a pet; a hidden random seed makes every pet different. */
  hatch(answers: Record<string, unknown>): Promise<{ profile: PetProfile; intro: string }>
  profile(): PetProfile | null
  /** Persona text. Frozen: byte-identical until the pet is edited or a new segment starts. */
  persona(): string
  editPersona(text: string): void
  /** Renames her: profile, sheet and the name in the persona (user edits kept, read again at the next segment); her old name becomes a memory. Throws an Error with a UI message. */
  setName?(name: string): PetProfile
  setAvatar?(urlOrEmoji: string): PetProfile // '/art/avatars/<id>.webp', '/files/<id>' or an emoji; throws an Error with a Chinese message
  knowledge?(): KnowledgeLevel
  lang?(): Lang; setLang?(lang: Lang): string // the language she speaks (config.lang); setLang re-renders an unedited persona from the next segment on, keeps the user's own edits, returns a short note for the UI or ''
  setKnowledge?(level: KnowledgeLevel): string // rewrites the 「你懂多少」 block (and, for kid, 恋人 -> family); the user's own edits stay. Returns a short Chinese note for the UI or ''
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
  send(m: { text: string; images: string[]; clientId?: string; sticker?: string }): ChatMessage // returns at once; the reply comes over the bus
  userTyping(active: boolean): void
  /** She speaks first. The instruction is a one-off note to the model, the result a normal pet message (or nothing if she says SKIP). */
  proactive(instruction: string): Promise<ChatMessage[]>
  stop(): void
  decide(approvalId: string, decision: 'allow' | 'deny'): void
  pendingApprovals(): Approval[]
  compact(): Promise<void>
  context(): ContextStats
  /** A remark she makes by herself during an activity: shown as pet bubbles with activityId, kept in the main context, no model turn. images: file ids. */
  say?(text: string, o: { activityId: string; images?: string[] }): Promise<ChatMessage[]>
  /** An approval outside a chat turn (e.g. a like during an activity). */
  requestApproval?(a: Omit<Approval, 'id' | 'turnId'>, signal?: AbortSignal): Promise<'allow' | 'deny'>
}
export interface ContextStats {
  max: number; used: number; segment: number
  parts: { persona: number; tools: number; misc: number; messages: number; reserve: number }
  cacheHitRate: number // 0..1, over the last 20 chat calls
  tokensTotal: number; compactions: number
}

// ---------- round 3: several pets, group chats, skills, languages ----------
export type Lang = 'zh-CN' | 'zh-TW' | 'en'
/** Every pet is a full App of its own (own data dir, db, memory, life, agent). Config is split: see SPEC3. */
export interface PetSummary {
  id: string // 'main' = the first pet, whose data dir is the home itself; others live in <home>/pets/<id>/
  profile: PetProfile | null; status: PetStatus | null; onboarded: boolean; createdAt: number; order: number
  muted: boolean; unread: number; lastMessage?: { text: string; ts: number; role: 'user' | 'pet' }
  lang?: Lang; provider?: PetProvider | null; awake?: boolean; broken?: string // awake: loaded right now (sleeping pets cost nothing); broken: plain-text reason her data could not be opened
}
export interface PetsApi {
  list(): PetSummary[]; get(id: string): App | null; ids(): string[]
  create(): Promise<PetSummary> // an egg: not onboarded yet
  remove(id: string): Promise<void> // moves its folder to <home>/trash/; 'main' can be removed only if another pet exists
  patch(id: string, p: { muted?: boolean; order?: number }): PetSummary
}
export interface Room {
  id: string; name: string; members: string[]; createdAt: number; muted: boolean
  chatter: 'off' | 'low' | 'normal' // may they talk among themselves when the user is silent
  unread: number; lastMessage?: { text: string; ts: number; from: string }
}
/** from: 'user', 'system' (joined, left) or a pet id. */
export interface RoomMessage {
  id: string; roomId: string; from: string; text: string; images: ImageRef[]; sticker?: string; ts: number
  replyTo?: string; mentions?: string[]; thinking?: string; clientId?: string
}
export interface RoomsApi {
  list(): Room[]; get(id: string): Room | null
  create(a: { name?: string; members: string[] }): Room
  patch(id: string, p: { name?: string; members?: string[]; muted?: boolean; chatter?: Room['chatter'] }): Room
  remove(id: string): void
  messages(id: string, o: { before?: string; limit?: number }): RoomMessage[]
  /** Full-text search in one group chat (GET /api/rooms/:id/search?q=). */
  search(id: string, q: string, limit?: number): RoomMessage[]
  send(id: string, m: { text: string; images: string[]; clientId?: string; replyTo?: string; sticker?: string }): RoomMessage
  stop(id: string): void; userTyping(id: string, active: boolean): void; read(id: string): void
  shutdown(): Promise<void>
}
export type HubEvent =
  | { type: 'pets'; pets: PetSummary[] }
  | { type: 'rooms'; rooms: Room[] }
  | { type: 'room_message'; message: RoomMessage }
  | { type: 'room_typing'; roomId: string; petId: string; active: boolean }
/** What goes over GET /api/events: an AppEvent of one pet carries its petId. */
export type WireEvent = HubEvent | (AppEvent & { petId: string })
/** The whole program: shared config, all pets, all rooms. */
export interface Hub {
  home: string; config: ConfigStore; pets: PetsApi; rooms?: RoomsApi
  emit(e: HubEvent): void; on(fn: (e: WireEvent) => void): () => void
  log(scope: string, msg: string, extra?: unknown): void
}
/** A skill is a folder with SKILL.md (front matter: name, description), built in (src/skills/builtin/) or the user's (<home>/skills/). */
export interface SkillInfo { name: string; description: string; source: 'builtin' | 'user'; enabled: boolean; error?: string } // error: why a user skill can't be used (shown in settings), plain words
export interface SkillsApi { list(lang?: Lang): SkillInfo[]; // lang: descriptions and errors for the UI (default: her language)
  read(name: string, file?: string): string; setEnabled(name: string, on: boolean): void; index(): string }
