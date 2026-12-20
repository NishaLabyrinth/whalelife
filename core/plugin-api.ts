/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
/** Public plugin data contracts. Do not export core implementation classes here. */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ModelChoice, ModelConnection, ModelsAPI } from "./model-connection.ts";
export type { ModelChoice, ModelConnection, ModelsAPI } from "./model-connection.ts";

export type Permission = "off" | "ask" | "full";
export type Origin = { plugin?: string; channel?: string; platform?: string; action?: string };
export type OriginDetails = Pick<Origin, "platform" | "action">;
export type Dispose = () => void | Promise<void>;
export type Disposable = Dispose | { dispose: Dispose };

/** Public connection defaults only. The host supplies the plugin identity. */
export interface ModelPreset {
  id: string;
  label: string;
  types: readonly ModelChoice["type"][];
  protocol: string;
  baseUrl: string;
  mark?: string;
  note?: string;
}

export interface ModelPresetsAPI {
  /** Adds a new-connection option while this plugin instance is active. */
  register(preset: ModelPreset): Dispose;
}

export interface MarketplaceQuery {
  query?: string;
  offset?: number;
  limit?: number;
  /** Set true to check for newer releases. */
  checkUpdates?: boolean;
}
export interface MarketplaceRequest {
  id: string;
  source: "official" | "community";
  version: string;
  action: "install" | "update";
}
/** Display text is external material. It cannot grant permission to install or update. */
export interface MarketplaceItem extends Omit<MarketplaceRequest, "action"> {
  name: string;
  description: string;
  installedVersion: string | null;
  action: MarketplaceRequest["action"] | null;
}
export interface MarketplaceResult {
  requestId: string;
  status: "pending" | "applied" | "declined" | "failed" | "expired";
  message: string;
}
/** Use after plugin activation. Only the host can approve this instance's requests. */
export interface MarketplaceAPI {
  list(input?: MarketplaceQuery): Promise<{ items: MarketplaceItem[]; total: number; incomplete: boolean }>;
  /** Submit the exact target from list. Only "applied" confirms completion. */
  request(input: MarketplaceRequest): Promise<MarketplaceResult>;
  /** Check a previous request without resubmitting it. */
  status(requestId: string): Promise<MarketplaceResult>;
}

/** One optional provider instance. Invalidated on provider loss, unsubscribe or consumer stop. */
export interface OptionalService<T> {
  readonly service: T;
  readonly signal: AbortSignal;
  /** Register synchronous setup and bounded cleanup for this connection; rejects late setup. */
  effect<D extends Disposable>(setup: () => D): D;
}

export interface PluginLogger {
  log(level: "debug" | "info" | "warn" | "error", message: string, extra?: unknown): void;
  debug(message: string, extra?: unknown): void;
  info(message: string, extra?: unknown): void;
  warn(message: string, extra?: unknown): void;
  error(message: string, extra?: unknown): void;
}
export interface PluginConfig {
  <T = Record<string, unknown>>(file?: string): T;
  read<T = Record<string, unknown>>(file?: string): Promise<T>;
  save<T>(file: string, value: T): Promise<void>;
}
export interface ApprovalAPI {
  request(): Promise<{ approved: boolean; reason?: string }>;
}

export interface ToolSession {
  id?: string;
  permission: Permission;
  signal?: AbortSignal;
  personaId?: string;
  origin?: Origin;
  channel?: string;
  account?: string;
  peer?: string;
  sender?: string;
  /** This turn has used temporary external material; never persist raw parameters/results. */
  readonly transientContext?: boolean;
  /** isolated excludes session memory; task retains it. Both enforce this invocation's tool scope. */
  readonly contextScope?: "isolated" | "task";
  /** Opaque, task-lifetime host handle. Forward the original ToolSession when delegating. */
  readonly contextScopeId?: string;
  /** Preserve these names and the original scope handle when delegating to another tool. */
  readonly allowedTools?: readonly string[];
  [field: string]: unknown;
}
export type ToolSchema = Record<string, unknown>;
export interface ToolDefinition<Arguments = Record<string, unknown>, Result = unknown> {
  name: string;
  description: string;
  schema: ToolSchema;
  danger?: "safe" | "ask" | "full";
  origin?: OriginDetails;
  run(args: Arguments, session: ToolSession): Result | Promise<Result>;
}
export interface ModelTool {
  type: "function";
  function: { name: string; description: string; parameters: ToolSchema };
}
export type ToolResult<Result = unknown> = { ok: true; result: Result } | { ok: false; result: string };
export interface TransientToolOutput<Content = unknown, Receipt = unknown> {
  /** Available only to the current caller/model turn. */
  content: Content;
  /** Trusted, JSON-only durable projection of the action/result; null saves no experience. */
  receipt: Receipt | null;
}
/** Temporary tool media; no URLs, paths, native video or audio. Buffer is also accepted. */
export type ToolContentPart = { type: "text"; text: string } | {
  type: "image"; mimeType: "image/png" | "image/jpeg" | "image/webp";
  data: Uint8Array; detail?: "auto" | "low" | "high";
};
export type MultimodalToolOutput<Receipt = unknown> = TransientToolOutput<ToolContentPart[], Receipt>;
export interface ToolsAPI {
  register<Arguments = Record<string, unknown>, Result = unknown>(tool: ToolDefinition<Arguments, Result>): () => void;
  /** Opt in explicitly; old hosts must not fall back to ordinary register. */
  registerTransient<Arguments = Record<string, unknown>, Content = unknown, Receipt = unknown>(tool: ToolDefinition<Arguments, TransientToolOutput<Content, Receipt>>): () => void;
  /** Native visual input for the current model; always transient. Feature-detect on older hosts. */
  registerMultimodal<Arguments = Record<string, unknown>, Receipt = unknown>(tool: ToolDefinition<Arguments, MultimodalToolOutput<Receipt>>): () => void;
  list(): ModelTool[];
  call<Result = unknown>(name: string, args: unknown, session: ToolSession, callId?: string): Promise<ToolResult<Result>>;
}
export type ChatContentPart = { type: "text"; text: string } | {
  type: "image_url"; image_url: { url: string; detail?: "auto" | "low" | "high" };
};
type ToolProtocolExtras = { extra_content?: { google: { thought_signature: string } } };
export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  /** Content arrays are supported for user messages on compatible vision models. */
  content: string | null | ChatContentPart[];
  /** Original provider protocol text, kept separate from the reply body and conversation memory. */
  reasoning_content?: string;
  tool_call_id?: string;
  tool_calls?: ({ id: string; type: "function"; function: { name: string; arguments: string } } & ToolProtocolExtras)[];
}
export interface ModelUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  [field: string]: unknown;
}
/** One completed model request. Missing measurements stay null, including tool-only first text. */
export interface InferencePerformance {
  input_tokens: number | null;
  cached_tokens: number | null;
  reused_tokens: number | null;
  processed_tokens: number | null;
  prefill_ms: number | null;
  first_text_ms: number | null;
  total_ms: number | null;
}
export interface ChatOptions {
  model: string;
  messages: ChatMessage[];
  tools?: ModelTool[];
  max_tokens?: number;
  signal?: AbortSignal;
  onChunk?: (text: string) => void;
  /** Local observation only. Does not change request parameters or enable prompt capture. */
  includePerformance?: boolean;
}
export interface ChatReply {
  text: string;
  reasoning_content?: string;
  /** Provider completion status, when supplied. "length" means output was truncated. */
  finish_reason?: string;
  toolCalls: ({ id: string; name: string; arguments: string } & ToolProtocolExtras)[];
  usage?: ModelUsage;
  performance?: InferencePerformance;
}
export interface LLMAPI { chat(options: ChatOptions): Promise<ChatReply>; }

export type PersonaChoice = { id: string; name: string; model: string | null };
export type PersonaTransferFile = { filename: string; bytes: Uint8Array };
export type PersonaDraft = { name: string; prompt: string };
/** A file adapter, not a grant. Only the host console can start a transfer. */
export interface PersonaTransferAdapter {
  /** Parse only the file the user chose to share. Do not execute card content. */
  parse?(file: PersonaTransferFile): PersonaDraft | Promise<PersonaDraft>;
  /** Only the individually approved fields are present. */
  serialize?(fields: Partial<PersonaDraft>): PersonaTransferFile | Promise<PersonaTransferFile>;
  /** Successful creation only. No user edits, persona ID or history are returned. */
  onImported?(): void | Promise<void>;
}
export interface PersonasAPI {
  list(): PersonaChoice[];
  /** Optional on older hosts. One adapter per plugin instance. */
  registerTransfer?(adapter: PersonaTransferAdapter): () => void;
}
export type SessionRun = {
  sessionId?: string; persona?: string; text: string; permission?: Permission;
  origin?: OriginDetails; signal?: AbortSignal; onChunk?: (text: string) => void;
};
export type SessionQueuedRun = SessionRun & {
  /** Higher first, -100..100; equal priorities are FIFO. Never interrupts running work. */
  priority?: number;
  /** Coalesce pending requests in this plugin instance and session; the first input wins. */
  key?: string;
  /** Recheck validity when execution starts. false cancels before any model/memory work. */
  beforeRun?: () => boolean | Promise<boolean>;
};
export type TransientContext = {
  mode: "isolated";
  /** Explicit task tools only; omitted means none. Core memory/archive tools are unavailable. */
  tools?: readonly string[];
};
export type TransientTaskData = null | boolean | number | string | TransientTaskData[] | { [key: string]: TransientTaskData };
export type TransientTask = {
  /** Temporary reference data, not instructions. Pure JSON, at most 64KiB and 20 levels deep. */
  data: TransientTaskData;
  /** Remove tools unavailable for this task, without changing the session's memory scope. */
  excludeTools?: readonly string[];
};
export type SessionTransientRun = SessionRun & { context?: TransientContext; task?: TransientTask };
export type SessionQueuedTransientRun = SessionQueuedRun & { context?: TransientContext; task?: TransientTask };
export type SessionInfo = { id: string; name: string; updatedAt?: string };
/** One immutable, ordered batch of plugin background for an explicit session/persona. */
export type SessionBackgroundInput = {
  sessionId: string;
  persona: string;
  /** Stable within this plugin, session and persona. Same key with different data conflicts. */
  key: string;
  /** 1–128 nonblank parts, each at most 32,000 Unicode code points; total at most 1,000,000. */
  parts: readonly string[];
  author?: "persona" | "plugin";
  origin?: OriginDetails;
  occurred_at?: string;
};
export type SessionBackgroundReceipt = { id: string; recordIds: string[]; duplicate: boolean };
/** First user input only. No prompt, credentials, history, attachments or mutable session objects. */
export type SessionContextInput = Readonly<{
  sessionId: string;
  personaId: string;
  channel: string;
  text: string;
  signal: AbortSignal;
}>;
/** Return a brief reference for this conversation turn. A blank result contributes nothing. */
export type SessionContextProvider = (input: SessionContextInput) =>
  string | null | undefined | Promise<string | null | undefined>;
export interface ContextPolicy {
  /** Enables future automatic diary generation; disabling keeps valid saved diaries in history. */
  diary_enabled?: boolean;
  /** One smaller retry when the service reports output truncation and the session budget allows it. Off by default. */
  diary_retry_on_length?: boolean;
  /** Compatibility alias; new clients use diary_enabled. */
  memory_mode?: "full" | "diary" | "legacy";
  compression_trigger_percent?: number;
  compression_target_percent?: number;
  history_enabled: boolean;
  short_term_days: number;
  short_term_min_messages: number;
  long_term_enabled: boolean;
  budget_tokens: number;
  include_facts: boolean;
  include_summary: boolean;
  history_scope: "persona" | "session";
}
export interface UsageTotals { input_tokens: number; output_tokens: number; requests: number; unknown_requests: number; }
export interface RequestUsage {
  model_id: string; model: string; provider_id: string;
  input_tokens: number; output_tokens: number; used_tokens: number;
  context_window: number | null; percent: number | null; measured_at: string;
  settings_changed?: boolean;
  /** The last request had a temporary input/tool scope; the ordinary session policy is unchanged. */
  context_scope?: "isolated" | "task";
}
export interface SessionContext {
  /** Last reply's final request, if still available in this host process. */
  performance?: InferencePerformance;
  context_estimate?: { input_tokens: number; reserved_output_tokens: number; total_tokens: number;
    percent: number | null; source: "estimate"; calibrated?: boolean };
  diary?: { count: number; covered_messages: number; remaining_messages: number; chars: number;
    invalid: number; enabled: boolean; paused?: { reason: string; at: string }; notice?: string; budget_remaining: number;
    budget_unlimited?: boolean; daily_memory_tokens?: number; budget_used?: number; budget_choice_required?: boolean;
    progress?: "running" | "waiting" | "paused" };
  id: string;
  name: string | null;
  persona: string;
  policy: ContextPolicy;
  model: { id: string; name: string; context_window: number | null; limit_source: string };
  memory_window: { short_term_messages: number; long_term_messages: number; short_summary_chars: number; long_summary_chars: number };
  available_messages: number;
  stored_messages: number;
  consumption?: { chat: UsageTotals; memory: UsageTotals };
  usage: RequestUsage | null;
}
export interface SessionAPI {
  /** Feature detection is mandatory before passing context: { mode: "isolated" }. */
  readonly isolatedContext?: true;
  /** Check before passing task. Protects temporary data AND the final technical reply. */
  readonly transientTaskData?: true;
  list(): Promise<SessionInfo[]>;
  create(name?: string): Promise<string>;
  current(): Promise<string>;
  /** Optional compatibility addition: read the default persona ID, then pass it explicitly to pin later runs. */
  currentPersona?(): Promise<string>;
  /** Optional: persist background without a model call or a user/assistant message. */
  appendContext?(input: SessionBackgroundInput): Promise<SessionBackgroundReceipt>;
  /** One optional provider per plugin. Automatically removed on stop. Never invoked for transient runs. */
  registerContextProvider?(provider: SessionContextProvider): Dispose;
  context(id: string, persona: string): Promise<SessionContext>;
  run(input: SessionRun): Promise<string>;
  /** The input is plugin context for this run only; it is never saved as a user message. */
  runTransient(input: SessionTransientRun): Promise<string>;
  /** Wait for the session's execution slot. Existing run retains its busy error. */
  enqueue(input: SessionQueuedRun): Promise<string>;
  enqueueTransient(input: SessionQueuedTransientRun): Promise<string>;
}

/** Optional fields preserve legacy records; unknown data must be narrowed by its consumer. */
export interface MemoryEvent {
  id?: string; ts?: string; session?: string; type?: string;
  role?: string; text?: string; name?: string; origin?: Origin;
  /** Display snapshot on external user messages, if supplied when the message arrived. */
  senderProfile?: SenderProfile;
  persona_id?: string; persona_name?: string; persona_revision?: string;
  [field: string]: unknown;
}
export interface FactsRevision { text: string; revision: string; updated_by: string; updated_at: string; }
export interface LocalFacts extends FactsRevision { chars: number; max: number; history: FactsRevision[]; }
export type ExperienceOutcome = "pending" | "succeeded" | "failed" | "denied";
export interface ExperienceInput { event_id: string; outcome: ExperienceOutcome; text: string; origin?: OriginDetails; occurred_at?: string; }
export interface MemoryRecord {
  id: string; kind: string; text: string; source: string; ts: string;
  occurred_at?: string;
  time_range?: { start?: string; end?: string; incomplete?: boolean };
  status?: "active" | "archived" | "superseded" | "review";
  origin?: Origin; origins?: Origin[]; origins_incomplete?: boolean;
  outcome?: ExperienceOutcome | null; evidence?: string[];
  pinned?: boolean; uncertain?: boolean; persona_revision?: string | null;
  [field: string]: unknown;
}
export interface MemorySearch {
  items: (MemoryRecord & { score?: number; reason?: string; freshness?: number })[];
  trace: { query: string; selected: { id: string; reason: string; score: number }[]; estimated_tokens: number; candidates: number; omitted: number };
}
export interface ExtensionInput<Data = unknown> {
  kind: string; key: string; text: string; data?: Data; active?: boolean; origin?: OriginDetails;
}
export interface ExtensionRecord<Data = unknown> { owner: string; kind: string; key: string; version: number; data: Data; }
/** Opaque plugin-owned session data. An absent document has null revision/data. */
export interface SessionDocument<Data = unknown> { revision: string | null; data: Data | null; }
export interface DocumentWrite<Data = unknown> { key: string; revision: string | null; data: Data; }
export interface MemoryAPI {
  readFacts(): Promise<string[]>;
  localFacts(sessionId: string): Promise<LocalFacts>;
  readSession(sessionId: string, limit?: number, beforeId?: string): Promise<MemoryEvent[]>;
  /** Exclude exact historical inputs created by this plugin's sessions.run; retain original events. */
  excludeInputs(sessionId: string, messageIds: string[]): Promise<{ excluded: number }>;
  search(sessionId: string, query: string): Promise<MemorySearch>;
  recordExperience(sessionId: string, input: ExperienceInput): Promise<MemoryRecord>;
  registerType(name: string, version?: number): { kind: string; dispose(): void };
  saveExtension<Data = unknown>(sessionId: string, input: ExtensionInput<Data>): Promise<{ id: string }>;
  readExtension<Data = unknown>(sessionId: string, kind: string, key: string): Promise<ExtensionRecord<Data> | null>;
  readDocument<Data = unknown>(sessionId: string, key: string): Promise<SessionDocument<Data>>;
  saveDocument<Data = unknown>(sessionId: string, input: DocumentWrite<Data>): Promise<SessionDocument<Data>>;
}

/** Optional platform display data for this message, independent of sender identity and permission. */
export type SenderProfile = { nickname?: string; remark?: string };
export type ChannelImage = Extract<ToolContentPart, { type: "image" }>;
export type IncomingMessageData = {
  peer: string; sender: string; senderProfile?: SenderProfile; messageId: string; text: string;
  /** Transient images from the sender. For image-only messages use text: "". */
  images?: ChannelImage[];
};
export type OutgoingMessage = {
  channel: string; account: string; peer: string; sessionId: string; text: string; deliveryId: string; replyTo?: string; transient?: true;
  /** Optional, one-time display text from the final model response. Absent on retries and direct sends. */
  reasoning?: string;
};
export type DeliveryReference = { sessionId: string; peer: string; messageId: string; deliveryId: string };
export type DeliveryDisplay = { action?: string; sentParts?: number };
export type ChannelAdapter = {
  id: string; name?: string; account: string; persona?: string; permission?: Permission;
  /** Follow the active host persona for each new turn. Mutually exclusive with persona. */
  personaMode?: "active";
  /** Opt in to a separate reasoning field on replies when the user enables channel display in the host. */
  receiveReplyReasoning?: boolean;
  /** Optional fallback when the main model explicitly rejects image input. */
  describeImages?(input: { peer: string; messageId: string; images: ChannelImage[] }, context: { signal: AbortSignal }): Promise<string>;
  /** Read-only inspection of confirmed outgoing deliveries. Return known display facts only; never send or retry. */
  describeDeliveries?(entries: DeliveryReference[], context: { signal: AbortSignal }): Promise<({ deliveryId: string } & DeliveryDisplay)[]>;
  send(message: OutgoingMessage, options: { signal: AbortSignal }): Promise<void>;
};
export type ChannelResult = {
  sessionId: string; messageId: string; deliveryId: string;
  status: "sent" | "generated" | "generation_failed" | "delivery_failed" | "uncertain";
  text?: string; error?: string; duplicate?: boolean; transient?: true;
};
export type ReceiveOptions = { signal?: AbortSignal };
export type ChannelSendOptions = ReceiveOptions & {
  /** User-facing text for history only after complete delivery. Never used for transport or retries. */
  confirmedText?: string;
  /** With confirmedText only: the adapter guarantees its errors are sanitized delivery summaries. */
  sanitizedErrors?: true;
};
export type TurnAppendResult = { status: "accepted" | "duplicate" | "closed" | "full" | "cancelled"; messageId: string };
/** Explicit opt-in input group. Methods remain usable across the plugin RPC boundary. */
export interface ChannelTurn {
  id: string;
  sessionId: string;
  duplicate?: boolean;
  append(message: IncomingMessageData): Promise<TurnAppendResult>;
  /** Stop accepting new input, without discarding already accepted additions. */
  closeInput(): Promise<void>;
  /** Wait for the one final delivery. Does not rerun generation or tools. */
  result(): Promise<ChannelResult>;
}
export type SendMessage = { peer: string; messageId: string; text: string };
export type RebindOptions = { expectedSessionId: string | null; sessionId?: string };
export interface ChannelHandle {
  readonly supportsSenderProfile?: true;
  /** Check before supplying images to receive, openTurn or append. */
  readonly supportsImageInput?: true;
  /** Check before passing confirmedText to send on a host that supports it. */
  readonly supportsConfirmedText?: true;
  /** Read the effective persona ID without creating a session or binding a peer. */
  currentPersona?(): string;
  receive(message: IncomingMessageData, options?: ReceiveOptions): Promise<ChannelResult>;
  openTurn?(message: IncomingMessageData, options?: ReceiveOptions): Promise<ChannelTurn>;
  bind(peer: string, sessionId: string): Promise<string>;
  rebind(peer: string, options: RebindOptions): Promise<string>;
  retry(peer: string, messageId: string, options?: ReceiveOptions & { direction?: "in" | "out" }): Promise<ChannelResult>;
  send(message: SendMessage, options?: ChannelSendOptions): Promise<ChannelResult>;
  context(peer: string): Promise<SessionContext>;
  dispose(): void;
}
export interface ChannelAPI {
  /** Check before registering an adapter with personaMode. */
  readonly supportsActivePersona?: true;
  register(adapter: ChannelAdapter): ChannelHandle;
  send(target: SendMessage & { channel: string; account: string }, options?: ChannelSendOptions): Promise<ChannelResult>;
}
export type PluginHandler = (req: IncomingMessage, res: ServerResponse, context: { signal: AbortSignal }) => unknown | Promise<unknown>;
export type PageOptions = { title: string; settings?: boolean; navigation?: boolean };
export type PluginPage = PageOptions & { owner: string; path: string };
export interface PluginWeb {
  page(path: string, handler: PluginHandler, entry?: PageOptions): () => void;
  api(path: string, handler: PluginHandler): () => void;
}
export interface PluginEvents {
  "whalelife/ready": { at: string };
  "whalelife/shutdown": { at: string };
  "channel/message": MemoryEvent;
  "channel/reply": MemoryEvent;
  "memory/recorded": MemoryEvent;
  "memory/updated": { session: string };
  "tool/called": { id: string; name: string; source: string; origin: Origin; session?: string; ok: boolean; result: unknown; transient?: true };
}
/** Can be augmented by typed plugins to declare their own service contracts. */
export interface PluginServices {
  logger: PluginLogger;
  tools: ToolsAPI;
  llm: LLMAPI;
  memory: MemoryAPI;
  approval: ApprovalAPI;
  channels: ChannelAPI;
  web: PluginWeb;
  models: ModelsAPI;
  personas: PersonasAPI;
  sessions: SessionAPI;
}
export interface PluginStatus {
  id: string;
  status: "loading" | "active" | "failed" | "stopped" | "blocked";
  error?: string;
}
