// The wire contract of the agent engine (staticRelay, `strelay serve`): the types of the staticrelay package itself
// (a devDependency, the same version the build bundles as the engine), so a change of contract there shows here as a
// type error. Types only: nothing of the package may reach the renderer's bundle.
import type { ItemRecord } from 'staticrelay/protocol'
export type { AdapterCapabilities, AgentCommand, AgentDefinition, AgentModel, AgentRecord, AgentStatus, ApprovalDecision, Command, CommandsRecord, ConversationRecord, DeliveryMode, EngineEvent, ErrorCode, FailureKind, ItemRecord, McpServer, MessageKind, MessageRecord, RequestRecord, ServerFrame, Snapshot, TaskRecord, ToolDetail, TurnRecord, UsageWindow, UserAnswers, UserQuestion } from 'staticrelay/protocol'
// This one has no name of its own in staticrelay/protocol; taken from the record that carries it.
export type AgentEvent = ItemRecord['event']
// The engine's PROTOCOL_VERSION this client speaks: sent in `auth`, so an engine of another one refuses clearly.
export const PROTOCOL = 1
