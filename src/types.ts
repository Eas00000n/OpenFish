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
  weather?: WeatherApi // round 4, src/weather/: ONE instance shared by all pets of the process (getWeather(hubHome))
  wardrobe?: WardrobeApi // round 4, src/weather/wardrobe.ts: this pet's clothes
  screens?: Partial<Record<'browser' | 'desktop', ScreenDriver>> // set by the desktop shell / src/computer/
  log(scope: string, msg: string, extra?: unknown): void // never log API keys
}

export interface ProviderProfile {
  id: string // unique profile id, e.g. 'default', 'stepfun-plan', 'custom-1'
  name: string // user-visible label
  providerId: string // preset id (deepseek, stepfun, stepfun-plan, openai, custom, ...)
  baseUrl: string
  apiKey: string
  headers?: Record<string, string> // optional custom HTTP headers (e.g. x-opencode-session)
}
export interface McpServerConfig {
  id: string
  name: string
  transport: 'stdio' | 'http'
  command?: string // stdio
  args?: string[] // stdio
  env?: Record<string, string> // stdio
  cwd?: string // stdio
  url?: string // http (Streamable HTTP)
  headers?: Record<string, string> // http
  enabled: boolean
}
export interface Config {
  // `id` is a key of PROVIDERS (src/core/providers.ts) or 'custom'. `keys` remembers one key per provider id; apiKey is the active one.
  // All keys are masked in every API answer.
  provider: {
    id: string; baseUrl: string; apiKey: string; model: string; utilityModel: string; vision: boolean; keys: Record<string, string>
    headers?: Record<string, string> // custom HTTP headers for active provider
    profiles?: ProviderProfile[] // multi-provider saved profiles
    activeProfile?: string // selected profile id for main chat (optional)
    utilityProfile?: string // selected profile id for background tasks (optional)
    embeddingProfile?: string // only this explicitly selected profile may receive memories
    embeddingModel?: string
    embeddingQueryPrefix?: string // literal query prefix, including spaces and line breaks
    embeddingPassagePrefix?: string // only this prefix affects stored vectors
    vectorWeight?: number // 0..1, BM25 gets the complementary weight
  }
  context: { maxTokens: number; reserveTokens: number; keepRecentTokens: number } // default 256_000 / 24_000 / 32_000
  human: { typingSpeed: number; debounceMs: number; proactive: 'off' | 'low' | 'normal' | 'high'; respectSleep: boolean
    thinking?: ThinkingLevel } // thinking for chat replies, default 'low'
  tools: { workspace: string; approval: 'ask' | 'auto'; disabled: string[]; searchProvider: string; searchKey: string; mcpServers?: McpServerConfig[] }
  ui: { fontScale: number; sound: boolean; notifications: boolean; theme: ThemeId; showThinking: boolean; language?: Lang | 'system' }
  computer: { enabled: boolean; desktop: boolean; maxMinutes: number; pace?: BrowsePace; selfStart?: boolean; allowAll?: boolean; browserSound?: boolean; browserHidden?: boolean } // her own browser window / also the real desktop / session limit (0 = unlimited) / browse speed + remark pace / may scroll Douyin by herself when idle / auto-allow browser actions (never payments/passwords) / browser audio on by default / keep her browser window hidden in the background (shown only when she needs you)
  server: { port: number; lan: boolean }
  onboarded: boolean
  lang?: Lang; langChosen?: boolean; petProvider?: PetProvider | null // round 3, per pet: the language she speaks (set at hatch from the UI language); her own provider/model/thinking instead of the shared one
}
export type BrowsePace = 'fast' | 'normal' | 'slow'
export interface PetProvider { id: string; model: string; thinking?: ThinkingLevel; profileId?: string } // the key stays the shared one of that provider or a named profile
export type ThinkingLevel = 'off' | 'low' | 'medium' | 'high'
export type ThemeId = 'system' | 'light' | 'dark' | 'navy' // default 'system' (light or dark)
export interface ProviderPreset {
  id: string; name: string; baseUrl: string; keyUrl: string; keyHint: string // keyUrl: where a person gets a key
  models: ModelInfo[] // fallback list; GET /api/models asks the provider itself when it can
  thinking: ThinkingLevel[] // levels this provider's API really supports
  needsKey: boolean // false for local ones such as Ollama
  defaultHeaders?: Record<string, string> // optional default extra headers (e.g. x-opencode-session: {{session}})
}
export interface ModelInfo { id: string; name?: string; contextTokens?: number; vision?: boolean; thinking?: ThinkingLevel[] }
export interface ConfigStore { get(): Config; patch(p: DeepPartial<Config>): Config }
export type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? (T[K] extends unknown[] ? T[K] : DeepPartial<T[K]>) : T[K] }
/** The embedding endpoint is a request precondition, never a second saved address. */
export type SettingsPatch = DeepPartial<Config> & { provider?: { embeddingBaseUrl?: string } }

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
  | { type: 'care'; care: CareEvent } // round 4: she was fed / given something / ate what was offered in chat; the room stage animates it
  | { type: 'wardrobe'; wardrobe: WardrobeState } // round 4: her clothes or the wardrobe settings changed (a 'status' follows too)
  | { type: 'weather'; weather: WeatherInfo } // round 4: new forecast or place. Weather is shared: emitted on the MAIN pet's bus only (wire petId 'main'); pages treat it as global
  | { type: 'channel'; channel: ChannelInfo } // chat apps: one channel of this pet changed (status, QR picture, pairing, owner, settings)
  | { type: 'stickers'; stickers: CustomSticker[] } // hub-wide custom sticker pack changed
export interface Bus { emit(e: AppEvent): void; on(fn: (e: AppEvent) => void): () => void }

export interface CustomSticker {
  id: string // 'cs_' + random hex
  label: string // short display name / meaning (1..20 chars)
  fileId: string // uploaded file id in files store
  url: string // '/files/<fileId>' (or hydrated dataUrl in mobile standalone)
  createdAt: number
}

// ---------- chat ----------
export interface ChatMessage {
  id: string; role: 'user' | 'pet'; text: string; images: ImageRef[]; sticker?: string // sticker id, e.g. 'hug'
  ts: number; turnId: string; proactive?: boolean; clientId?: string
  thinking?: string // her chain of thought for this turn, only on the first pet bubble of the turn; shown folded
  activityId?: string // a live remark made during an activity
  care?: CareRef // round 4: a user bubble that is food/a drink/a gift handed over from the chat (or a gift from the room); shown as a card, text is what the model reads
  via?: ChannelVia // chat apps: a user bubble that came from Telegram/QQ/WeChat (the page marks it). User bubbles only: her answers go back to where the user last wrote from
  replyTo?: string // id of the bubble this message replies to (1:1 chat quote-reply)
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
  trustSession?(id?: string): void // allow remaining non-sensitive browser actions in this activity session without asking again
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
export interface LlmUsage {
  prompt: number; completion: number; cacheHit: number; cacheMiss: number
  cacheKnown?: boolean // round 4 (G): false = the provider did not say what hit the cache (cacheHit 0, cacheMiss = prompt then mean nothing)
  reasoning?: number // round 4 (G): the thinking part of completion, when the provider reports it separately
}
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
  /** Present on search results only. Keep text intact for editing or exporting the parent. */
  chunk?: { memoryId: string; index: number; text: string; score: number }
}
export interface MemoryApi {
  /** Long-term memory as text for the frozen part of the context. Called once per segment; must be deterministic for the same DB. */
  snapshot(maxTokens: number): string
  /** Memories worth recalling for this message that are NOT already in the frozen snapshot/recalled in this segment. '' if none. */
  recall(query: string, segmentId: string, maxTokens: number, signal?: AbortSignal): Promise<string>
  /** Full-text search in everything ever said (raw archive, never deleted). */
  searchArchive(query: string, opts?: { limit?: number; before?: number; after?: number }): ArchiveHit[]
  /** Called after each finished turn; does extraction in the background, batched and debounced. */
  afterTurn(turnId: string): void
  /** Must finish extracting facts from everything up to this seq before the raw messages leave the context. */
  flush(uptoSeq: number): Promise<void>
  list(q?: string): MemoryItem[]
  search?(query: string): Promise<MemoryItem[]>
  refreshEmbeddings?(): void
  add(m: Partial<MemoryItem> & { text: string; kind: MemoryKind }): MemoryItem
  restore?(m: Partial<MemoryItem> & { text: string; kind: MemoryKind; slot?: string }, opts?: { emit?: boolean }): MemoryItem
  restoreSuperseded?(id: string): MemoryItem | null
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
export type ExplicitRoomStyle = 'dafeifish' | 'hakimi' | 'none'
export interface PetProfile { name: string; species: string; avatar: string; tagline: string; userName: string; bornAt: number; roomStyle?: ExplicitRoomStyle }
export type RoomStyle = 'auto' | ExplicitRoomStyle
export interface ImportOnboardingRequest {
  persona: string
  rawMemory?: string
  name?: string
  userName?: string
  lang?: Lang
  roomStyle?: RoomStyle
}
export interface ImportOnboardingResult {
  profile: PetProfile
  intro: string
  importedMemories: number
}
export interface PetBackupState {
  affection?: number
  closeness?: number
  fullness?: number
  energy?: number
  moodScore?: number
  lastUserTs?: number
  lastPetTs?: number
}
export interface OpenFishPetBackup {
  format: 'openfish-save-v1'
  exportedAt: number
  appVersion: string
  pet: {
    profile: PetProfile
    persona: string
    roomStyle?: ExplicitRoomStyle
    lang?: Lang
    knowledge?: KnowledgeLevel
    syncId?: string
    state?: PetBackupState
  }
  memories: Array<{
    kind: MemoryKind
    text: string
    importance: number
    slot?: string
    confidence?: number
    pinned?: boolean
    eventAt?: number
    createdAt?: number
    updatedAt?: number
  }>
  messages: Array<{
    role: 'user' | 'assistant'
    text: string
    ts: number
    sticker?: string
  }>
}
export interface BackupImportResult {
  petId: string
  profile: PetProfile
  importedMemories: number
  importedMessages: number
  duplicateMemories?: number
  skippedMemories?: number
  failedMemories?: number
  duplicateMessages?: number
  skippedMessages?: number
  syncId?: string
}

// ---------- update check ----------
export interface UpdateInfo {
  currentVersion: string
  latestVersion: string | null
  hasUpdate: boolean
  dismissed?: boolean
  status: 'up_to_date' | 'update_available' | 'offline' | 'error'
  releaseUrl: string
  releaseNotes?: string
  publishedAt?: string
  checkedAt: number
}

// ---------- social: moments & daily secret diary ----------
export interface MomentComment {
  id: string
  momentId: string
  authorId: string // 'user' | petId
  authorName?: string
  replyToId?: string
  text: string
  createdAt: number
}
export interface MomentPost {
  id: string
  petId: string
  petName?: string
  petAvatar?: string
  text: string
  mood?: string
  moodEmoji?: string
  weather?: string
  outfit?: string
  imageUrl?: string
  likes: string[]
  comments: MomentComment[]
  createdAt: number
}
export interface DiaryEntry {
  day: string // YYYY-MM-DD
  petId: string
  title: string
  mood?: string
  moodEmoji?: string
  weather?: string
  body: string
  highlights?: string[]
  createdAt: number
  updatedAt: number
}
export interface PetStatus {
  activity: string // machine id of the scene: 'sleep' | 'eat' | 'knit' | 'read' | 'game' | 'daydream' | 'chat' | 'work' | 'browse' | 'walk' ...
  text: string // what she is doing right now, in Chinese, e.g. 「抱着海苔发呆」
  mood: string; moodEmoji: string; energy: number; hunger: number; affection: number // 0..100. hunger = 100 - fullness (kept for old clients); affection is 亲近
  asleep: boolean; since: number; until?: number; busyWith?: string // busyWith: label of a running tool
  fullness?: number // round 4: 饱食 0..100, high = full. Same numbers as life.body(): the panel and the model never disagree
  outfit?: OutfitNow // round 4: what she wears today (the stage picks the art; sleep scenes always show pyjamas)
}
export interface LifeEvent { ts: number; text: string; activity: string }
export type KnowledgeLevel = 'kid' | 'normal' | 'ai' // 傻子（小孩） / 正常人（大学学历） / AI 助手（不设上限）
export interface LifeApi {
  questions(lang?: Lang): OnboardingQuestion[]
  /** Turns the answers into a pet; a hidden random seed makes every pet different. */
  hatch(answers: Record<string, unknown>): Promise<{ profile: PetProfile; intro: string }>
  /** Migrates an existing companion (persona + raw memory dump from another app like DeepSeek Harness) into OpenFish. */
  importOnboarding?(input: ImportOnboardingRequest): Promise<ImportOnboardingResult>
  profile(): PetProfile | null
  /** Persona text. Frozen: byte-identical until the pet is edited or a new segment starts. */
  persona(): string
  editPersona(text: string): void
  /** Renames her: profile, sheet and the name in the persona (user edits kept, read again at the next segment); her old name becomes a memory. Throws an Error with a UI message. */
  setName?(name: string): PetProfile
  setAvatar?(urlOrEmoji: string, opts?: { roomStyle?: ExplicitRoomStyle }): PetProfile // '/art/avatars/<id>.webp', '/files/<id>' or an emoji; throws an Error with a Chinese message
  setRoomStyle?(style: ExplicitRoomStyle): PetProfile
  /** Re-reads life_kv.sheet into memory (e.g. after restoring a backup) and emits fresh status. */
  reloadSheet?(): void
  /** Restores saved pet state (affection/closeness, mood, fullness, energy, timestamps) from a backup and emits fresh status. */
  restoreState?(state: PetBackupState): void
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
  // ----- round 4 (src/life/), all optional so stubs and old fakes still compile -----
  /** Her body right now: the one source for the room panel (via status()) and for the per-turn note. */
  body?(): Body
  /** The feed/gift menu for this pet: love, amounts and counts are per pet. */
  careMenu?(lang?: Lang): CareItem[] // names in that language (default: the interface's)
  /** Hand her something from the room panel or the chat composer. Never throws for "she won't eat it": that is an outcome. */
  care?(r: CareRequest): Promise<CareEvent>
  /** Pokes from the room picture (canned reactions are drawn by the page); remembered for her next note. */
  poke?(r: PokeReport): void
  sleep?(): SleepSettings
  /** Settings page and the set_bedtime tool (no approval card, either scope). Throws an Error with a UI message when a time is not HH:MM or the night is not 3 to 16 hours. */
  setSleep?(p: SleepPatch): SleepSettings
  start(): void // clocks and the proactive scheduler; calls app.agent.proactive()
  stop(): void
}

// ---------- agent ----------
export interface AgentApi {
  send(m: { text: string; images: string[]; clientId?: string; sticker?: string; care?: CareRef; via?: ChannelVia; replyTo?: string }): ChatMessage // returns at once; the reply comes over the bus. care: stored in bubbles.care (JSON), round 4; via: bubbles.via (JSON), chat apps; replyTo: quoted bubble id
  userTyping(active: boolean): void
  /** She speaks first. The instruction is a one-off note to the model, the result a normal pet message (or nothing if she says SKIP).
   *  While she is busy (a turn, messages waiting) nothing happens, unless wait: then she says it as soon as she is free (reminders). */
  proactive(instruction: string, o?: { wait?: boolean }): Promise<ChatMessage[]>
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
export type Lang = 'zh-CN' | 'zh-TW' | 'en' | 'ja'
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
  chatter: 'off' | 'low' | 'normal' | 'lively' // may they talk among themselves when the user is silent ('lively' = AI tea-party / spectator banter mode)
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
  spark?(id: string, topic?: string): Promise<void> // trigger pets to start/continue bantering with each other while user watches
  stop(id: string): void; userTyping(id: string, active: boolean): void; read(id: string): void
  /** Summary of rooms this pet belongs to + recent visible lines, for her 1:1 per-turn note ('' when none). */
  briefFor?(petId: string): string
  /** Rooms this pet currently belongs to (active: true) or previously stayed in (active: false). */
  roomsFor?(petId: string): Array<{ id: string; name: string; members: string[]; active: boolean; lastMessageAt?: number }>
  /** Room messages visible to this pet (strictly within her stay ranges joinedSeq..leftSeq). */
  historyFor?(petId: string, opts?: { room?: string; query?: string; limit?: number }): Array<{
    roomId: string; roomName: string; seq: number; ts: number; from: string; text: string; sticker?: string
  }>
  /** Display name of a room (even if deleted), used when formatting room-sourced memories. */
  roomName?(roomId: string): string | undefined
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
  weather?: WeatherApi // round 4: the shared weather service (same object as every app.weather)
  emit(e: HubEvent): void; on(fn: (e: WireEvent) => void): () => void
  log(scope: string, msg: string, extra?: unknown): void
}
/** A skill is a folder with SKILL.md (front matter: name, description), built in (src/skills/builtin/) or the user's (<home>/skills/). */
export interface SkillInfo { name: string; description: string; source: 'builtin' | 'user'; enabled: boolean; error?: string } // error: why a user skill can't be used (shown in settings), plain words
export interface SkillsApi { list(lang?: Lang): SkillInfo[]; // lang: descriptions and errors for the UI (default: her language)
  read(name: string, file?: string): string; setEnabled(name: string, on: boolean): void; index(): string }

// ---------- round 4: her body, feeding and gifts, pokes, weather and clothes, sleep times (SPEC4) ----------
/** 0..100 each. fullness = 饱食 (high = full), energy = 精力, closeness = 亲近 (= PetStatus.affection). */
export interface Body {
  energy: number; fullness: number; closeness: number
  /** Band ids from src/life/bands.ts (pure module, also imported by the web): the page shows t(BAND_LABEL[id]), the note her own words. */
  bands: { energy: BodyBand; fullness: BodyBand; closeness: BodyBand }
}
export type BodyBand = 'very_low' | 'low' | 'mid' | 'high' | 'very_high'

export type CareKind = 'food' | 'drink' | 'gift'
/** One button of the feed/gift menu, for one pet. name: in the page language when sent to the page. */
export interface CareItem {
  id: string // 'rice', 'monster', 'flower', ...; 'fav' = her favourite food when it is not on the menu
  kind: CareKind; name: string; emoji: string
  icon?: string // '/art/care/<id>.svg' when there is a sticker picture; else the page draws the emoji
  love: -1 | 0 | 1 | 2 // -1 she refuses it (flung back), 0 eats it without joy, 1 likes, 2 favourite
  fullness: number; energy: number // what one serving does to her (already scaled by love); gifts: 0
  count?: number // gifts: how many of this one the user has given her (shown as ×n)
}
/** POST /api/life/care. from 'room': her room panel (food: canned reaction only, no model call; gift: also a chat turn). from 'chat': the composer (always a chat turn). */
export interface CareRequest { kind: CareKind; item: string; from: 'room' | 'chat'; clientId?: string }
/** What a care bubble in the chat carries (ChatMessage.care). */
export interface CareRef {
  kind: CareKind; item: string; name: string; emoji: string; icon?: string
  outcome?: CareOutcome; delta?: { fullness?: number; energy?: number; closeness?: number } // what it did, kept with the bubble so every card keeps its result line
}
/** ate/drank: it counted; kept: a gift she keeps; full: too full (≥ 92); dislike: love -1, flung back; asleep: left beside her (food) or put by the pillow (gift, still counts); declined: a gift she won't take (alarm clock) or a bound/cap hit. */
export type CareOutcome = 'ate' | 'drank' | 'kept' | 'full' | 'dislike' | 'asleep' | 'declined'
export interface CareEvent {
  id: string; ts: number; kind: CareKind; item: string; name: string; emoji: string; icon?: string
  from: 'room' | 'chat' | 'model' // model: she ate/drank something offered in plain words (tool eat_or_drink)
  outcome: CareOutcome
  delta: { fullness?: number; energy?: number; closeness?: number } // what really changed (after caps)
  body: Body // after
  love?: CareItem['love']; many?: boolean // many: the 6th gift within 30 s (the site's 「拆不过来了」 lines)
  messageId?: string // the chat bubble this created, if any
}
/** POST /api/life/poke, batched by the page (at most every 2 s). part: from the zone grid of the art; 'off' = beside her; 'any' = no grid (other creatures). */
export interface PokeReport { pokes: { part: 'head' | 'body' | 'feet' | 'tail' | 'off' | 'any'; ts: number }[]; woke?: boolean; annoyed?: boolean } // woke: ≥6 pokes in 6 s while asleep; annoyed: ≥8 in 6 s awake

/** Per pet, in her life_kv 'sleep'. Times are local 'HH:MM', free to the minute: bed may be after midnight ('01:00') or in the morning for a day-sleeper ('09:00' to '17:00'); the only bound is a night of 3 to 16 hours. Missing = from the hatch answer (sheet). */
export interface SleepSettings {
  bed: string; wake: string; nap: boolean
  exact: boolean // true once the user (or set_bedtime 'always') set the times: no random ±minutes and no weekend lie-in any more
  tonight?: { day: string; bed?: string; wake?: string; by: 'chat' | 'user' } // one night only; day = the dayKey of the plan it changes
  source: 'hatch' | 'user' | 'chat'
}
export interface SleepPatch { bed?: string; wake?: string; nap?: boolean; scope?: 'always' | 'tonight'; by?: 'chat' | 'user'; clearTonight?: boolean; reset?: boolean } // default scope 'always', by 'user'; reset: back to the hatch answer (exact false)

/** Shared by all pets: <home>/weather.json. */
export interface Place {
  name: string; admin?: string; country?: string // as the geocoder gave it, in the language asked for
  lat: number; lon: number; tz?: string; source: 'search' | 'ip'
}
export type WeatherCond = 'clear' | 'cloudy' | 'fog' | 'drizzle' | 'rain' | 'snow' | 'storm'
export interface WeatherNow {
  at: number // when it was fetched
  tempC: number; feelsC: number; cond: WeatherCond; code: number; isDay: boolean // code: WMO weather code
  todayMaxC: number; todayMinC: number; todayFeelsMaxC: number; todayFeelsMinC: number; todayCond: WeatherCond
  source: 'open-meteo' | 'wttr'
}
/** GET /api/weather and the 'weather' hub event. now null: no place yet or never reached the service. */
export interface WeatherInfo { place: Place | null; now: WeatherNow | null; stale: boolean; error?: string } // stale: older than 3 h (offline); error: plain words for the settings page

/** The outfit catalog lives in src/weather/outfits.ts. name is a zh-CN key (t()/tFor() it). */
export interface Outfit {
  id: string; name: string; emoji: string
  for: 'whale' | 'hakimi' | 'any' // whale: the 大肥鱼 preset; hakimi: the 哈基米 preset (both have room art); any: every other creature (text + emoji only)
  minC?: number; maxC?: number // daily feels-like band that picks it when she follows the weather; none = wardrobe only
  art?: string // whale/hakimi: the outfit id of the room art to draw ('whalehood' uses 'snowcape')
  avatar?: string // whale/hakimi: '/art/avatars/<id>.webp' or '/art/hakimi/avatars/<id>.webp' to show while she wears it (if avatarFollows)
}
export interface OutfitNow {
  id: string; name: string; emoji: string // name in HER language (the model and her status speak it)
  art?: string; avatar?: string
  by: 'weather' | 'season' | 'pinned' | 'chat' | 'user' // season: no forecast (offline or no place): picked by month and hemisphere
  since: number; day: string // dayKey it was chosen for; 'weather'/'season'/'chat' choices end at her next day
}
export interface WardrobeState {
  mode: 'weather' | 'pinned'; pinned?: string
  current: OutfitNow
  choices: { id: string; name: string; emoji: string; art?: string; avatar?: string; band?: string }[] // what this pet can wear (whale: only outfits whose art exists); name in the page language; band e.g. '13–22°C'
  avatarFollows: boolean // whale only: her avatar changes with the outfit; turns itself off when the user picks another avatar
}
export interface WeatherApi {
  info(): WeatherInfo
  setPlace(p: Place | null): Promise<WeatherInfo> // null forgets the place; fetches at once
  search(q: string, lang: Lang): Promise<Place[]> // geocoding; [] when nothing or unreachable
  locate(): Promise<Place> // IP lookup, ONLY when the user pressed 「定位我」; throws an Error with a UI message
  refresh(force?: boolean): Promise<WeatherInfo> // cached 60 min; never throws (keeps the last good one, stale)
  stop(): void
}
export interface WardrobeApi {
  state(lang?: Lang): WardrobeState // choice names in that language (default: the interface's)
  current(): OutfitNow
  pin(id: string | null): WardrobeState // null = follow the weather again
  wear(id: string, by: 'chat' | 'user'): OutfitNow // today only; throws an Error with a UI message for an unknown id
  setAvatarFollows(on: boolean): WardrobeState
  /** One or two lines for her per-turn note in her language ('' when nothing new to say): weather + what she wears. */
  note(userText: string): string
}

// ---------- round 4, package G: token statistics (SPEC4 §9) ----------
/** Tokens over a day or a range. Input = hit + miss + unknown; unknown = input of calls whose provider did not say
 *  what hit the cache (never shown as "0 hit"). output includes reasoning (the thinking part, when reported). */
export interface TokenCounts { calls: number; hit: number; miss: number; unknown: number; output: number; reasoning: number }
export interface TokenDay extends TokenCounts { day: string } // 'YYYY-MM-DD', local day of the computer running OpenFish
/** What the tokens went to: chat (incl. proactive messages), group (group chats), memory, tidy (compaction), activity
 *  (Douyin, Bilibili, her browser), other (persona and the rest). */
export type TokenKind = 'chat' | 'group' | 'memory' | 'tidy' | 'activity' | 'other'
export interface TokenPetStats {
  petId: string; name: string; species: string
  avatar: string // as PetProfile.avatar ('' = unknown: the page shows her initial; a deleted pet's own uploaded picture is gone)
  deleted: boolean // sent away: her past use stays counted and visible
  total: TokenCounts
  days: TokenDay[] // only days with use, oldest first
  kinds: { kind: TokenKind; tokens: number }[] // input + output per kind, biggest first
}
/** GET /api/stats/tokens?days=1|7|30|0 (0 = everything). Hub-wide (no ?pet=). */
export interface TokenStats {
  from: string; to: string; today: string // inclusive local days of the range
  first: string // first day with any counted use ('' = nothing yet)
  countedFrom: string // the day the counter started; days before it come from the pets' own call records when there were any
  total: TokenCounts
  days: TokenDay[] // every day from..to, zero days included, oldest first
  pets: TokenPetStats[] // biggest first; pets without use in the range are included (zero) when they still exist
}

// ---------- chat apps: Telegram, QQ, WeChat (SPEC4 §10, src/channels/) ----------
export type ChannelKind = 'telegram' | 'qq' | 'wechat'
/** off: not set up or switched off; starting/connecting; login: waiting for a QR scan; ok; error: text says what to do; unavailable: cannot be offered (text says why) */
export type ChannelState = 'off' | 'starting' | 'connecting' | 'login' | 'ok' | 'error' | 'unavailable'
export interface ChannelQr { image: string; state: 'wait' | 'scanned' | 'expired' | 'done'; expiresAt?: number; askCode?: boolean } // image: data:image/…;base64,… or an https URL of the QR picture; askCode: the phone shows a few digits the user types into the page (POST /api/channels/:kind/login {code} -> adapter.submitLoginCode)
export interface ChannelVia { channel: ChannelKind; name?: string } // name: the platform user's display name
/** GET /api/channels?pet=&lang= → ChannelInfo[] (one per installed adapter, set up or not). Secrets are masked (maskKey) or ''. */
export interface ChannelInfo {
  kind: ChannelKind
  setup: import('./channels/types.ts').SetupForm // in the requested language
  configured: boolean // the required fields are filled
  enabled: boolean // the user's on/off switch (default on once configured)
  config: Record<string, string | boolean> // secrets masked like '123••••abcd'
  state: ChannelState; text: string // status in plain words (UI language)
  botName?: string // the bot's own name/handle once connected, e.g. '@fatfish_bot'
  qr?: ChannelQr | null
  owner?: { id: string; name: string; since: number } | null // the paired account
  pairing?: { code: string; expiresAt: number; link?: string } | null // shown while waiting; link: a deep link that sends the code (Telegram t.me/<bot>?start=<code>)
  proactive: boolean // she may write first there (proactive messages and reminders); default on
  allowGroups?: boolean // whether she may reply when @-mentioned in groups (QQ)
  groups: { id: string; title: string; at: number; enabled?: boolean }[] // groups the bot was added to
  rev?: number // grows with every change: an answer or event with a smaller rev is older than what the page shows
}
/** PUT /api/channels/:kind?pet= body. Secret fields: '' or a masked value = keep the stored one. */
export interface ChannelPatch { config?: Record<string, string | boolean>; enabled?: boolean; proactive?: boolean; allowGroups?: boolean; groupToggle?: { id: string; enabled: boolean } }
