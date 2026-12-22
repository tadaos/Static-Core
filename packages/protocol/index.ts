import { z } from 'zod'
import type { AutoResumeCancelResult, AutoResumeDetailCode, AutoResumeProgress, AutoResumeReason, AutoResumeSnapshot } from './auto-resume'
import type { DeliveryCaptureInput, DeliveryCaptureResult, DeliveryCaptureSaveInput, DeliveryCaptureSaveResult } from './delivery-capture'
import type { DeliveryQueueSnapshot, ResolveDelivery, ResolveDeliveryResult } from './delivery'
import type { PortalAttachResult, PortalBounds, PortalHistoryInput, PortalNavigateInput, PortalNode, PortalProgress } from './portal'
import type { ActionGrantEdit, ActionGrantView, ComponentPresetResult, ComponentActionsView, ComponentActResult, ComponentBinding, ComponentCardSummary, ComponentSwitchResult,ComponentChanged, ComponentExposedView, ComponentHandshake, ComponentMessagesSeen, ComponentMissing, ComponentConfigChanged, ComponentSecretsState, StudioPreviewExposed, ComponentSettingValues, ComponentSettingsState, ComponentThemeInput, StudioEncoding, StudioFileContent, StudioFileInfo, StudioImportPreview, StudioPreviewDraftResult, StudioPreviewLogEvent } from './components'
import type { HookDiagnostics } from './hook-diagnostics'
import type { FileDropInput, FileOpenInput, FileProposal, FileProposalInput, FileRef, FileReserveViewInput, FileSavedCopyInput, FileState, FileViewBinding, FileViewCommandInput, FileViewNotification, FileViewReservation } from './file'
import type { FileAgentRequestEntry, FileAgentRequestPreview, FileAgentRequestPreviewInput, FileAgentRequestRef, FileAgentRequestState, FileAgentTarget, FileAskAgentInput, FileComment,
  FileCommentCreateInput, FileCommentDeleteInput, FileCommentsSnapshot, FileProcessing } from './file'
import { FileNodeData } from './file'
import type { Conversation, ConversationPatch, ConversationsChanged } from './conversations'
export * from './invocations'
export * from './delivery'
export * from './auto-resume'
export * from './delivery-capture'
export * from './hook-diagnostics'
export * from './card-names'
export * from './portal'
export * from './file'
export * from './grid'
import { GridSchema } from './grid'
export const PROTOCOL_VERSION = 1
export const NoteChanged = z.object({
  workspaceId: z.string().uuid(), nodeId: z.string().uuid(), content: z.string().max(65536), revision: z.number().int().positive()
}).strict()
export type NoteChanged = z.infer<typeof NoteChanged>
// 5.62: a note card main added (`stcore note create`, with its edge to the caller) or removed (`stcore note delete`).
// A card main added or removed (a note `stcore note create/delete`, a Terminal `stcore terminal create`), with its edges.
export type CanvasCardChanged = { workspaceId: string } & ({ added: { node: CanvasNode; edges: Layout['edges'] } } | { removed: string })
// The type's name before plano-migracao T (main's store still uses it).
export type NoteCardChanged = CanvasCardChanged
export const NodeSchema = z.object({
  id: z.string().uuid(), type: z.string().min(1).max(64), schemaVersion: z.literal(1),
  position: z.object({ x: z.number().finite(), y: z.number().finite() }),
  // The area drawn when the card was created (A1a), in flow units; absent on cards from before it (CSS size).
  width: z.number().finite().min(1).max(20000).optional(), height: z.number().finite().min(1).max(20000).optional(),
  data: z.object({ title: z.string().max(200), content: z.string().max(65536).optional(), revision: z.number().int().nonnegative().optional(), sessionId: z.string().uuid().optional() }).passthrough()
})
export const FileNodeSchema = NodeSchema.extend({ type: z.literal('file'), data: FileNodeData })
export type FileNode = z.infer<typeof FileNodeSchema>
// Grid mode (B1, plano §4.6): the workspace's view, saved with its layout (absent = the canvas). The grid itself is
// Layout.grid (plano-modo-grade G1: a tree of cells, ./grid), next to the canvas positions, which it never changes.
// Legacy, read only by migrate: view.split and each card's data.grid (GridDataSchema).
export const GridSplitSchema = z.enum(['2x2', '3x3', '1+2', '2+1'])
export const LayoutViewSchema = z.object({ mode: z.enum(['canvas', 'grid']), split: GridSplitSchema.optional() })
// out: taken off the grid by the user; slot stays its preferred place.
export const GridDataSchema = z.object({ slot: z.number().int().nonnegative().max(8), out: z.literal(true).optional() })
// An edge is the whole permission (5.34): two connected cards interact freely, in both directions. It carries no
// capability selection any more; a `data` left by earlier versions is ignored.
// A named group of cards (contrato 6.9): only a frame drawn around them. Never a node, so never a card, a target or a
// permission; the renderer's own, main only keeps it.
export const CardGroupSchema = z.object({ id: z.string().uuid(), title: z.string().min(1).max(200), color: z.enum(['blue', 'green', 'yellow', 'red', 'purple']).optional(), nodeIds: z.array(z.string().uuid()).max(100) })
export type CardGroup = z.infer<typeof CardGroupSchema>
export const LayoutSchema = z.object({ nodes: z.array(NodeSchema).max(100), edges: z.array(z.object({ id: z.string().max(200), source: z.string().uuid(), target: z.string().uuid(), data: z.record(z.string(), z.unknown()).optional() })).max(500), view: LayoutViewSchema.optional(), grid: GridSchema.optional(), groups: z.array(CardGroupSchema).max(100).optional() })
export type GridSplit = z.infer<typeof GridSplitSchema>
export type LayoutView = z.infer<typeof LayoutViewSchema>
// Terminal card options and presets (contract §6.1 §1-2). preset/startup/cwd/autoResume belong to main: only
// card:configure changes them, a layout save never does.
export const PresetIdSchema = z.string().regex(/^[a-z0-9-]{1,32}$/)
export const StartupSchema = z.string().max(512).regex(/^[^\p{Cc}\p{Cf}]*$/u)
export const ConversationIdSchema = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/)
export const CardAgentSchema = z.object({ provider: PresetIdSchema, providerId: ConversationIdSchema, cwd: z.string().min(1).max(1024) })
export const TerminalOptionsSchema = z.object({
  // 80 code points, as card-names counts (an emoji is one); the UTF-16 bound only guards the parse.
  title: z.string().min(1).max(320).refine(title => [...title].length <= 80, 'Use até 80 caracteres no nome.'),
  preset: PresetIdSchema,
  startup: StartupSchema,
  cwd: z.string().max(1024).optional(),
  autoResume: z.boolean()
})
export const TerminalDataSchema = TerminalOptionsSchema.extend({
  program: z.literal('pwsh'),
  sessionId: z.string().uuid().optional(),
  agent: CardAgentSchema.optional(),
  grid: GridDataSchema.optional()
}).passthrough()
export type TerminalOptions = z.infer<typeof TerminalOptionsSchema>
export type TerminalData = z.infer<typeof TerminalDataSchema>
export const PresetSchema = z.object({
  id: PresetIdSchema,
  label: z.string().min(1).max(40),
  defaultName: z.string().min(1).max(80),
  startup: StartupSchema,
  binary: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/).nullable(),
  delivery: z.enum(['tui', 'none']),
  resume: z.object({ kind: z.enum(['flag', 'subcommand', 'none']), template: z.string().max(64).nullable(), last: z.string().max(64).nullable() }),
  hooks: z.boolean(),
  detector: z.enum(['claude', 'codex', 'opencode', 'antigravity']).nullable()
})
export const PresetsFileSchema = z.object({ version: z.literal(1), presets: z.array(z.unknown()).max(32) })
export type Preset = z.infer<typeof PresetSchema>
export type CanvasNode = z.infer<typeof NodeSchema>
export type Layout = z.infer<typeof LayoutSchema>
// closed (A4): kept with its data, off the sidebar (the "Fechados" list) and the boot; its terminals ended.
export type Workspace = { id: string; name: string; cwd: string; closed: boolean; layout: Layout }
export const WorkspaceNameSchema = z.string().trim().min(1).max(80).regex(/^[^\p{Cc}\p{Cf}]*$/u)
export type RoleInfo = { name: string; source: 'global' | 'project'; path: string; hash: string }
// What the program in a terminal declares about itself by OSC 7501 (D73, 5.69): Claude Code and Codex report it in band.
// Known only; the delivery still decides by the screen. at: epoch ms of the report; message: its decoded msg, if any.
export type ProgramStatus = { state: 'idle' | 'working' | 'blocked' | 'done' | 'error'; kind?: 'permission' | 'question' | 'auth'; app?: string; message?: string; at: number }
export type Snapshot = { sessionId: string; data: string; seq: number; cols: number; rows: number; exited: boolean; reported?: ProgramStatus | null }
export type QueueRequest = { id: string; origin: string; target: string; deliveryState: 'queued' | 'injected_unconfirmed' | 'submitted'; outcome: 'pending' | 'replied' | 'unknown' | 'failed' | 'cancelled'; reason: string | null; createdAt: number; result: string | null; lateResult: string | null; candidate: string | null; operatorResolvedAt?: number | null }
// The card's current agent (L4.4 F3): the invocation typed in its shell, or a legacy agent card itself (invocationId =
// its session id). starting until the agent started and its SessionStart confirmed it; active does not mean delivery.
// An agent that ended is no longer the card's: the snapshot then has agent null.
export type QueueAgent = { invocationId: string; generation: number; provider: 'claude' | 'codex'; state: 'starting' | 'active'; version: string | null }
// agent null: no agent in the card (an idle shell, its normal state), with no requests and delivery off.
export type QueueSnapshot = { agent: QueueAgent | null; paused: boolean; requests: QueueRequest[]; delivery: { enabled: boolean; reason: string | null; hooks?: HookDiagnostics; awaitingChoice?: boolean } }
// The card's startup command typed with Enter (§6.1 §4); submitted false/unknown carries why, shown on the card.
// no_autorun: STCORE_NO_AUTORUN=1, the command was typed without Enter. opt_out: typed without Enter on purpose (a card
// with autoResume off, restored at boot, §6.5 §3). cancelled: the boot item was cancelled or ran out of time;
// config_changed: the card's options changed (card:configure) while it was being launched; neither writes after it.
export type StartupResult =
  | { prefilled: true; submitted: true; seq: number }
  | { prefilled: true; submitted: false; reason: 'no_autorun' | 'opt_out' | 'human_typed' | 'changed' | 'prompt_changed' | 'generation_changed' | 'exited' | 'reserve_failed' | 'cancelled' | 'config_changed' }
  | { prefilled: true; submitted: 'unknown'; reason: 'write_failed' }
  | { prefilled: false; submitted: false; reason: 'empty' | 'busy' | 'timeout' | 'exited' | 'rejected' | 'human_typed' | 'cancelled' | 'config_changed' }
// How Continuar composed its line (§6.1 §3); indeterminate ran the startup alone, for `reason` (closed codes, §6.5 §5).
export type ResumeInfo = { resume: 'exact' | 'none' | 'indeterminate'; reason?: AutoResumeReason; detailCode?: AutoResumeDetailCode }
// Result of "Reabrir"/"Continuar conversa": the new session and the card's startup (Continuar: with the resume) run
// in it. The card keeps its edges, which stay in effect for whoever runs in it.
export type ReopenResult = { session: { id: string; generation: number; version?: string | null; role?: RoleInfo }; program: 'pwsh' | 'claude' | 'codex'; startup: StartupResult; resume?: ResumeInfo }
export type CardArea = { x: number; y: number; width: number; height: number }
// An installed component for the menu (§6.4): error when its package was refused (invalid manifest, duplicate id).
// origin (C1): a user copy's factory id (manifest v1.4), never on a factory package.
export type ComponentListing = { id: string; name: string; icon: string; error?: string; factory?: boolean; origin?: string }
// A component card's permissions (§6.4, B2 part 2). The proof is what the dialog froze when it opened: main grants only
// while the card's live instance still has exactly this identity. grants: each capability the manifest asks for (http one
// per origin, 'http:<origin>') with its persisted decision for this component, manifest and project (undecided: none
// saved).
export type ComponentProof = { componentId: string; manifestHash: string; instance: string; generation: number }
export type ComponentGrant = { capability: string; decision: 'allowed' | 'denied' | 'undecided' }
// The studio preview session's grants (§6.4 §12), for its live instance.
export type StudioPreviewStatus = { instance: string; workspaceId: string; componentId: string; name: string; grants: ComponentGrant[] }
export type UsageProviderSetting = { id: string; name: string; enabled: boolean }
export type ComponentStatus = { proof: ComponentProof; name: string; grants: ComponentGrant[] }
export const CardAreaSchema = z.object({ x: z.number().finite(), y: z.number().finite(), width: z.number().finite().min(1).max(20000), height: z.number().finite().min(1).max(20000) })
export type TerminalEvent = { sessionId: string; seq: number; data: string } | { sessionId: string; exited: true; exitCode: number } | { sessionId: string; reported: ProgramStatus | null }
export * from './note-link'
export * from './note-image'
// A notice an agent sent the user (`stcore notify`), for the inbox; node: the agent's card, null when it has none;
// conversation: the one that sent it, from an agent of the engine (contrato 6.10).
export type InboxNotice = { workspace: string; node: string | null; conversation?: string; text: string; at: number }
export type LinkActivity = { workspace: string; from: string; to: string }

// An MCP server as the agent engine takes one for an agent (staticrelay's McpServer, in the shapes main gives).
export type EngineMcpServer = { type: 'stdio'; command: string; args?: string[]; env?: Record<string, string> } | { type: 'http'; url: string; headers?: Record<string, string> }
export interface DesktopApi {
  loadNoteImage(url: string): Promise<import('./note-image').NoteImageResult>
  openNoteLink(url: string): Promise<import('./note-link').NoteLinkResult>
  // Every workspace, closed ones included. createWorkspace: the folder's project, opened again if it was closed.
  workspaces(): Promise<Workspace[]>
  createWorkspace(): Promise<Workspace | null>
  // A4: name and cwd (the workspace's modal), a folder picked for it, Fechar (its terminals end, nothing is deleted),
  // reopening a closed one, Remover (closed only, confirmed by its name), and the live terminals by workspace.
  updateWorkspace(workspace: string, input: { name: string; cwd: string }): Promise<Workspace>
  pickWorkspaceFolder(workspace: string): Promise<string | null>
  closeWorkspace(workspace: string): Promise<void>
  reopenWorkspace(workspace: string): Promise<Workspace>
  removeWorkspace(workspace: string, typedName: string): Promise<void>
  liveTerminals(): Promise<Record<string, number>>
  onLiveTerminals(callback: (live: Record<string, number>) => void): () => void
  // titles: the nodes whose saved title differs from the one sent (a saved node keeps its own; a new one is made unique).
  // The Recursos panel: one reading of every card's processes; and why a card must stay loaded now (null: it can be
  // unloaded; idle: the app asks, not the person).
  // Worktrees (contrato 6.8): of the repository of `cwd` (a card's folder), else of the workspace's.
  worktreeInspect(workspace: string, cwd?: string): Promise<import('./worktrees').WorktreeInfo | null>
  worktreeCreate(workspace: string, input: { name: string; base?: string; cwd?: string }): Promise<import('./worktrees').WorktreeCreated>
  worktrees(workspace: string): Promise<import('./worktrees').WorktreeEntry[]>
  worktreeRemove(workspace: string, path: string): Promise<{ leftover: boolean }>
  resources(): Promise<import('./resources').ResourceSample>
  cardUnloadBlock(workspace: string, node: string, idle: boolean): Promise<string | null>
  // Every card unloaded now, sent on each change; onCardLoad: an agent connected to these is using them.
  cardsUnloaded(nodeIds: string[]): Promise<void>
  onCardLoad(callback: (nodeIds: string[]) => void): () => void
  saveLayout(id: string, layout: Layout): Promise<{ titles: Record<string, string>; grid?: Layout['grid']; gridAccepted?: boolean }>
  saveNote(workspace: string, id: string, content: string, revision: number): Promise<{ revision: number }>
  onNoteChanged(callback: (change: NoteChanged) => void): () => void
  onCanvasCard(callback: (change: CanvasCardChanged) => void): () => void
  snapshot(id: string): Promise<Snapshot>
  input(id: string, data: string): Promise<void>
  // Types `text` at the shell's idle prompt without Enter (L4.4); false when the shell was busy, the user typed or it ended.
  prefill(id: string, text: string): Promise<boolean>
  resize(id: string, cols: number, rows: number): Promise<void>
  stop(id: string): Promise<void>
  reopen(workspace: string, node: string, resume: boolean): Promise<ReopenResult>
  // Presets resolved by main from <userData>/presets.json (§6.1 §2); warning when the file or an entry was discarded.
  presets(): Promise<{ presets: Preset[]; warning?: string }>
  // While the user types a startup command: the secret warning (never blocks), or why the command is refused.
  checkStartup(startup: string): Promise<{ warning: string | null; error?: string }>
  // The only way to change a Terminal card's preset, startup, cwd and autoResume (and its title from the modal).
  configureCard(workspace: string, node: string, options: TerminalOptions): Promise<{ warning: string | null }>
  // Any card's name (plano-nomes-unicos): main cleans it and refuses one another card has; returns the saved name.
  renameCard(workspace: string, node: string, title: string): Promise<{ title: string }>
  // A drawn Terminal (A1c): main launches the shell in the card's cwd, saves the node and runs its startup.
  // naming: 'exact' (default) refuses a name another card has; 'auto' numbers it. title: the name main saved.
  createTerminal(workspace: string, options: TerminalOptions & { naming?: 'auto' | 'exact' }, area: CardArea): Promise<{ nodeId: string; sessionId: string; title: string; startup: StartupResult }>
  // The card's Fila by its stable node (6.2 §5), with no agent too while an uncertain request blocks it. Pause, cancel
  // (queued only) and trust go by card (its PTY's session id) and name the agent the user saw (agent.binding.agentId);
  // another one in the card by then refuses them with agent_changed.
  queue(workspace: string, node: string): Promise<DeliveryQueueSnapshot>
  pauseQueue(card: string, expectedAgentId: string, paused: boolean): Promise<void>
  cancelRequest(card: string, expectedAgentId: string, requestId: string): Promise<void>
  // The three actions on an unknown request (6.2 §6): mark_delivered, resend (to the agent the user confirmed), cancel.
  resolveDelivery(input: ResolveDelivery): Promise<ResolveDeliveryResult>
  onTerminal(callback: (event: TerminalEvent) => void): () => void
  // The boot's auto-resume (§6.5 §5): the last state of each card of the workspace, its events (subscribe first, then
  // read the snapshot) and the cancel of a card's item (it waits for the item; a launched process stays).
  autoResumeState(workspace: string): Promise<z.infer<typeof AutoResumeSnapshot>>
  cancelAutoResume(workspace: string, node: string): Promise<z.infer<typeof AutoResumeCancelResult>>
  onAutoResume(callback: (progress: AutoResumeProgress) => void): () => void
  // A Portal card (§6.3, B3.3a). create: the reservation its <webview> attaches with (src, partition, single-use token;
  // mount one at a time, the next after progress attached or destroyed); bounds: where it is and whether it is on
  // screen/active (revision grows per instance); navigate/history: the human's own navigation, under the same policy as
  // an agent's; state: the last progress (null before create); destroy: the card's guest goes. Events: progress, and
  // deactivate (Esc in the page gives the card up).
  // The agent engine of the agent cards (staticRelay): main starts it on the first call and answers with where its
  // local WebSocket server listens and the token it takes. Rejects with the reason when it cannot be started.
  engineConnect(): Promise<{ port: number; token: string }>
  onInboxNotice(callback: (notice: InboxNotice) => void): () => void
  // Whether the app gives system notifications (off by default), and setting it; both answer the value in effect.
  notificationsEnabled(): Promise<boolean>
  notificationsSet(enabled: boolean): Promise<boolean>
  // engineNotify: a system notification that an agent card's agent waits for the person (false when they are off or the
  // system has none); onEngineReveal: the person clicked one, with the agent's name in the engine.
  engineNotify(input: { agent: string; title: string; body: string }): Promise<boolean>
  onEngineReveal(callback: (agent: string) => void): () => void
  // engineAccess: per agent name in the engine, for every conversation of the open projects, the MCP server named
  // `stcore` to give that agent (mcpServers.stcore): its way to this app's notes, Portals, files, components and other
  // agents, limited by the edges of the card the conversation is on at each call, as a Terminal's stcore CLI is. The same
  // conversation gets the same definition on every call; an agent absent from the answer gets no server.
  engineAccess(): Promise<Record<string, EngineMcpServer>>
  // Conversations (contrato 6.10). conversations: of every project, closed ones too. Every other call answers with the
  // conversation as it is now (delete: as it was) and rejects with the reason; onConversations gives the whole list of a
  // project whenever one of its conversations changes, whoever changed it.
  conversations(): Promise<Conversation[]>
  onConversations(callback: (change: ConversationsChanged) => void): () => void
  conversationCreate(workspace: string, node: string, patch?: ConversationPatch): Promise<Conversation>
  conversationCurrent(id: string): Promise<Conversation>
  conversationRename(id: string, title: string): Promise<Conversation>
  conversationConfigure(id: string, patch: ConversationPatch): Promise<Conversation>
  // node null: off its card, to the project's history.
  conversationMove(id: string, node: string | null): Promise<Conversation>
  conversationOpen(id: string, area: CardArea): Promise<Conversation>
  conversationDelete(id: string): Promise<Conversation>
  portalCreate(workspace: string, node: string): Promise<z.infer<typeof PortalAttachResult>>
  portalBounds(input: PortalBounds): Promise<boolean>
  portalNavigate(input: z.infer<typeof PortalNavigateInput>): Promise<void>
  portalHistory(input: z.infer<typeof PortalHistoryInput>): Promise<void>
  portalState(workspace: string, node: string): Promise<PortalProgress | null>
  portalDestroy(workspace: string, node: string): Promise<void>
  // B3.3b, the human over an agent driving the page: Interromper (the node's queue cancelled; no binding needed) and
  // Retomar automação after DevTools closed (portal_debugger_detached).
  portalInterrupt(node: PortalNode): Promise<void>
  portalRecover(node: PortalNode): Promise<void>
  fileOpen(input: FileOpenInput): Promise<{ node: FileNode; state: FileState } | null>
  filePathForDrop(file: File): string | null
  fileOpenDropped(input: FileDropInput): Promise<{ node: FileNode; state: FileState }>
  fileState(ref: FileRef): Promise<FileState | null>
  onFileChanged(callback: (state: FileState) => void): () => void
  fileRefresh(ref: FileRef): Promise<FileState>
  fileLocate(ref: FileRef): Promise<FileState | null>
  fileOpenExternal(ref: FileRef): Promise<void>
  fileShowInFolder(ref: FileRef): Promise<void>
  fileRemove(ref: FileRef): Promise<void>
  fileReserveView(input: FileReserveViewInput): Promise<FileViewReservation>
  fileProposals(ref: FileRef): Promise<FileProposal[]>
  fileProposalSave(input: FileProposalInput): Promise<{ receipt: string; name: string } | null>
  fileProposalOpen(input: FileProposalInput): Promise<void>
  fileProposalDiscard(input: FileProposalInput): Promise<void>
  fileProposalFollowCopy(input: FileSavedCopyInput): Promise<FileState | null>
  fileComments(ref: FileRef): Promise<FileCommentsSnapshot>
  fileCommentCreate(input: FileCommentCreateInput): Promise<FileComment | FileProcessing>
  fileCommentDelete(input: FileCommentDeleteInput): Promise<void>
  onFileCommentsChanged(callback: (change: FileRef & { seq: number }) => void): () => void
  fileAgentTargets(ref: FileRef): Promise<FileAgentTarget[]>
  fileAgentRequestPreview(input: FileAgentRequestPreviewInput): Promise<FileAgentRequestPreview>
  fileAskAgent(input: FileAskAgentInput): Promise<FileAgentRequestState | FileProcessing>
  fileAgentRequests(input: FileRef): Promise<FileAgentRequestEntry[]>
  onFileAgentRequestChanged(callback: (change: FileRef) => void): () => void
  fileReleaseView(binding: FileViewBinding): Promise<void>
  fileViewCommand(input: FileViewCommandInput): Promise<void>
  onFileViewEvent(callback: (message: FileViewNotification) => void): () => void
  // Custom components (§6.4, B2): the installed packages (error: a package refused, listed but not offered), a card's
  // reserved instance (its iframe's src), the handshake's two steps through main (hello for the iframe's ready, then
  // its echo; main transfers the port to the preload), and the card's end. Events: a package that changed (files: the
  // card reloads; manifest: review first) and Esc inside a component (it gives the card up).
  componentsList(): Promise<ComponentListing[]>
  componentThemeSet(theme: ComponentThemeInput): Promise<void>
  componentReserve(workspace: string, node: string): Promise<{ binding: ComponentBinding; src: string; name: string }>
  componentHello(workspace: string, node: string, instance: string): Promise<z.infer<typeof ComponentHandshake>>
  componentEcho(workspace: string, node: string, message: z.infer<typeof ComponentHandshake>): Promise<void>
  componentDestroy(workspace: string, node: string): Promise<void>
  // C1 (acabamentos, decision 4): the card to its factory original or a user copy of it; main checks the relation,
  // ends the card's instance and saves the node. Errors: component_switch_denied, component_manifest_invalid,
  // component_document_changed, component_not_found.
  componentSwitch(workspaceId: string, nodeId: string, componentId: string): Promise<ComponentSwitchResult>
  onComponentChanged(callback: (event: z.infer<typeof ComponentChanged>) => void): () => void
  // T1: a (workspace, component)'s settings or secrets changed (any card or the studio); ids only.
  onComponentConfigChanged(callback: (change: ComponentConfigChanged) => void): () => void
  onComponentEscape(callback: (node: { workspaceId: string; nodeId: string }) => void): () => void
  // An instance ended outside the card's own flow (the component navigated itself, a protocol error): Desconectado.
  onComponentRevoked(callback: (event: { node: { workspaceId: string; nodeId: string }; instance: string }) => void): () => void
  // B2 part 2: the card's live instance's permissions; a decision (allowed or denied) or a revocation of one capability,
  // each against the dialog's frozen proof (component_document_changed once the instance changed).
  componentStatus(workspace: string, node: string, instance: string): Promise<ComponentStatus>
  // Uso das IAs (U3): whether this card instance is on screen as the host sees it (false: not its current instance);
  // the providers of the usage registry with the user's on/off preference, and setting one.
  componentVisible(workspace: string, node: string, instance: string, visible: boolean): Promise<boolean>
  usageProviders(): Promise<UsageProviderSetting[]>
  usageProviderSet(id: string, enabled: boolean): Promise<UsageProviderSetting[]>
  componentActionGrants(workspace: string, node: string, proof: ComponentProof): Promise<ActionGrantView>
  componentActionGrantsEdit(workspace: string, node: string, proof: ComponentProof, edit: ActionGrantEdit): Promise<ActionGrantView>
  // W3 (Trello v3 decision 7): the factory preset in one click (factory package of a live card only; error
  // component_permission_denied otherwise). Grants the capabilities for network, key, storage and open links and the
  // non destructive actions for the card and its agents; actions whose scope is not ready (board not chosen) are granted
  // once, the first time it is ready, with no new click. Changing the board later never reapplies.
  componentPresetApply(workspace: string, node: string, proof: ComponentProof): Promise<ComponentPresetResult>
  // W3 (decision 9): both the new key and a key it replaces hold a value (ComponentSecretsState.legacy): the user picks the
  // old one, whose value becomes the new key's; the old one is removed only after the new is written.
  componentSecretAdopt(workspace: string, componentId: string, key: string, from: string): Promise<ComponentSecretsState>
  componentAuthorize(workspace: string, node: string, proof: ComponentProof, capability: string, allowed: boolean): Promise<ComponentStatus>
  componentRevoke(workspace: string, node: string, proof: ComponentProof, capability: string): Promise<ComponentStatus>
  // A component's settings for a project (§6.4 §9), no proof: the declared fields and the saved values still valid for
  // the installed manifest. Set replaces the whole set (a key left out goes back to its default) and tells the live
  // instances. Errors: component_manifest_invalid, component_settings_invalid, component_settings_quota (4 KiB).
  componentSettingsGet(workspace: string, componentId: string): Promise<ComponentSettingsState>
  componentSettingsSet(workspace: string, componentId: string, values: ComponentSettingValues): Promise<ComponentSettingsState>
  // A component's secrets for a project (§6.4 §10), no proof, never a value back: the declared keys and whether each is
  // filled. Set (≤8 KiB, no control characters) and remove cancel the calls in flight carrying that key. Using a key
  // still needs the decision secret:<key> (componentAuthorize). Errors: component_manifest_invalid,
  // component_secret_invalid, component_credential_unavailable (no safeStorage).
  componentSecretsState(workspace: string, componentId: string): Promise<ComponentSecretsState>
  // T1: a secret in parts takes parts (the host joins them by the manifest's format); a simple one takes value.
  componentSecretSet(workspace: string, componentId: string, key: string, value: string | { parts: Record<string, string> }): Promise<ComponentSecretsState>
  // T1: the required settings and secrets of the installed manifest still without a value (keys and labels only).
  componentMissing(workspace: string, componentId: string): Promise<ComponentMissing>
  componentSecretRemove(workspace: string, componentId: string, key: string): Promise<ComponentSecretsState>
  // v1.2 §13, Exposto (plan decision 8): the card's view (instance null: nothing live); asking also watches that node,
  // and while watched main sends its new view at most twice a second; unwatch when the dialog closes.
  componentExposedGet(workspaceId: string, nodeId: string): Promise<ComponentExposedView>
  componentExposedUnwatch(): Promise<void>
  onComponentExposedChanged(callback: (view: ComponentExposedView) => void): () => void
  // A1 (acabamentos, decision 1): the canvas card indicator. Naming the active workspace (null: none) answers its full
  // summary; main then sends that workspace's whole summary at most twice a second, never another's.
  componentCardSummaryWatch(workspaceId: string | null): Promise<ComponentCardSummary | null>
  onComponentCardSummary(callback: (summary: ComponentCardSummary) => void): () => void
  // v2 V3 (§6.4 §22): the bands over component cards and the workspace's counter. Approve and deny name the digest the
  // band showed; main refuses another one.
  componentActionsList(workspaceId: string): Promise<ComponentActionsView>
  componentActionApprove(workspaceId: string, id: string, digest: string): Promise<ComponentActResult>
  componentActionDeny(workspaceId: string, id: string, digest: string): Promise<{ id: string, state: string }>
  onComponentActions(callback: (view: ComponentActionsView) => void): () => void
  // v1.3, Mensagens recebidas (plan decision 7): the open dialog watches its node for as long as it is open; main sends
  // the messages agents send to it (payload cut at 1 KiB) at most twice a second, never for another node and never
  // while nothing is watched; unwatch names the node, so a late one never ends another dialog's watch.
  componentMessagesWatch(workspaceId: string, nodeId: string): Promise<void>
  componentMessagesUnwatch(workspaceId: string, nodeId: string): Promise<void>
  onComponentMessagesSeen(callback: (seen: ComponentMessagesSeen) => void): () => void
  // The studio (§6.4 §11), main frame only, no proof. Files of the user's packages (factory ones list and read only):
  // flat names, component.json plus the extensions the host serves, ≤64 files, ≤2 MiB each, ≤16 MiB in all; text as
  // utf8, binaries as base64; writes are atomic; component.json is never created, renamed or deleted. Duplicate copies
  // a package (a factory one to edit it) to <id>-copy[-n]; create starts from the Olá template. Export gives the share
  // file (no settings, secrets or decisions); inspect validates one without installing; import installs it (replace
  // for an existing id), forgetting that id's decisions and credential profiles. Errors: component_forbidden (a name),
  // component_readonly, component_exists, component_not_found, component_limit_exceeded, component_import_invalid,
  // component_manifest_invalid, component_protocol_invalid.
  studioFilesList(componentId: string): Promise<StudioFileInfo[]>
  studioFileRead(componentId: string, name: string): Promise<StudioFileContent>
  studioFileWrite(componentId: string, name: string, encoding: StudioEncoding, data: string): Promise<StudioFileInfo>
  studioFileCreate(componentId: string, name: string, encoding?: StudioEncoding, data?: string): Promise<StudioFileInfo>
  studioFileRename(componentId: string, from: string, to: string): Promise<StudioFileInfo>
  studioFileDelete(componentId: string, name: string): Promise<void>
  studioDuplicate(componentId: string): Promise<{ id: string; replaced: boolean }>
  studioCreate(id: string, name: string): Promise<{ id: string; replaced: boolean }>
  studioExport(componentId: string): Promise<string>
  studioImportInspect(text: string): Promise<StudioImportPreview>
  studioImport(text: string, replace: boolean): Promise<{ id: string; replaced: boolean }>
  studioDelete(componentId: string): Promise<void>
  // Exportar/Importar with the native dialogs (T7): main writes the export where the user chose (suggested
  // <id>.stcore-component.json) and reads the picked import file (≤ STUDIO_IMPORT_BYTES); canceled: saved false / null.
  // Errors: the export's, component_limit_exceeded, component_file_failed (the file could not be read or written).
  studioExportSave(componentId: string): Promise<{ saved: boolean }>
  studioImportOpen(): Promise<{ name: string; text: string } | null>
  // The studio's preview (§6.4 §12), main frame only, no proof: one instance per window (a new reservation ends the
  // previous one), its iframe marked data-component-instance like a card's (the port goes the same way). Handshake by
  // hello/echo of that instance (the hello carries preview: true). Grants are the preview session's, memory only:
  // grant a capability the manifest asks for (secrets stay off without secret:<key>); status lists them. Destroy ends
  // the session (grants, storage). Events: a console line, the package's files changed (reserve again), an end outside
  // the studio's flow (project closed, navigation; a replaced or deleted component comes as changed/manifest), Esc.
  studioPreviewReserve(workspaceId: string, componentId: string): Promise<{ instance: string; src: string }>
  studioPreviewHello(instance: string): Promise<z.infer<typeof ComponentHandshake>>
  studioPreviewEcho(message: z.infer<typeof ComponentHandshake>): Promise<void>
  studioPreviewDestroy(): Promise<void>
  studioPreviewGrant(capability: string, allowed: boolean): Promise<StudioPreviewStatus>
  studioPreviewStatus(): Promise<StudioPreviewStatus>
  // v1.3 (plan decision 7): Enviar mensagem de teste, only to this window's live preview (instance), from the reserved
  // test sender; the same rules as an agent's message.
  studioPreviewMessage(instance: string, kind: 'text' | 'json', data: string): Promise<{ delivered: true, id: string }>
  // B1 (acabamentos, decisions 6 and 7): the whole draft (every dirty text buffer by flat name) over this window's
  // live preview (instance: the one the studio holds); the preview reloads with a new instance (load its src). Clear:
  // no draft, reloaded from disk. A replaced waiting call rejects with component_draft_superseded; at most 2/s.
  // An invalid draft manifest ends the running preview and blocks it (reserve refuses component_manifest_invalid)
  // until a valid draft, a clear, or resume (Ver última prévia válida: the last valid snapshot, or the disk).
  studioPreviewDraft(instance: string, files: Record<string, string>): Promise<StudioPreviewDraftResult>
  studioPreviewDraftClear(instance: string): Promise<StudioPreviewDraftResult>
  studioPreviewDraftResume(instance: string): Promise<StudioPreviewDraftResult>
  onStudioPreviewLog(callback: (line: StudioPreviewLogEvent) => void): () => void
  onStudioPreviewChanged(callback: (event: { instance: string; reason: 'files' | 'manifest' }) => void): () => void
  onStudioPreviewRevoked(callback: (event: { instance: string }) => void): () => void
  onStudioPreviewEscape(callback: (event: { instance: string }) => void): () => void
  // What this window's preview exposes (plan decision 9), at most twice a second; it stays in the studio.
  onStudioPreviewExposed(callback: (view: StudioPreviewExposed) => void): () => void
  onPortalProgress(callback: (progress: PortalProgress) => void): () => void
  onPortalDeactivate(callback: (node: PortalNode) => void): () => void
  onLinkActivity(listener: (event: LinkActivity) => void): () => void
  // Dev only (6.2): whether this run may collect a real delivery fixture (an unpackaged run with a writable checkout),
  // the sanitized capture of a card's agent screen, and its save once the user confirmed that preview.
  captureAvailable(): Promise<boolean>
  captureDelivery(input: z.infer<typeof DeliveryCaptureInput>): Promise<z.infer<typeof DeliveryCaptureResult>>
  saveDeliveryCapture(input: z.infer<typeof DeliveryCaptureSaveInput>): Promise<z.infer<typeof DeliveryCaptureSaveResult>>
  // Shutdown (L3.1): main waits for the returned promise (bounded) before closing the db.
  onFlush(callback: () => Promise<unknown>): () => void
}
