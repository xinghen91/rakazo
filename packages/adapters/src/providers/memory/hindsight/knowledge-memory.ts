import type {
  AdapterContext,
  ComputerFile,
  DurableMemoryScope,
  SemanticMemoryResponse,
  SemanticMemoryResult,
} from "@rakazo/adapter-kit";

export interface KnowledgeAccess {
  authorized: boolean;
  connectionIdentity: string;
}

export interface KnowledgeDocumentRequest extends KnowledgeAccess {
  scopeId: string;
  documentId: string;
}

export type IndexDocumentRequest = KnowledgeDocumentRequest &
  ({ text: string; filename?: string; file?: never } | { file: ComputerFile; text?: never });

export interface DocumentIndexReceipt {
  documentId: string;
  operationId?: string;
  unchanged: boolean;
}

export interface DocumentIndexRequest extends KnowledgeDocumentRequest {
  operationId?: string;
}

export type IndexOperationStatus =
  | "pending"
  | "processing"
  | "completed"
  | "failed"
  | "cancelled"
  | "not_found";

export interface DocumentIndexStatus {
  documentId: string;
  status: "pending" | "processing" | "ready" | "failed" | "not_found";
  operationStatus?: IndexOperationStatus;
  ready: boolean;
}

export interface KnowledgePassage {
  documentId: string;
  index: number;
  mediaType: string;
  text?: string;
  page?: number;
  startMs?: number;
  endMs?: number;
}

export interface KnowledgeDocument {
  documentId: string;
  filename?: string;
  status: Exclude<DocumentIndexStatus["status"], "not_found">;
  passages: KnowledgePassage[];
}

export interface SearchPassagesRequest extends KnowledgeAccess {
  scopeId: string;
  documentIds: readonly string[];
  query: string;
  limit: number;
}

export interface PassageHit extends KnowledgePassage {
  publicEvidence: false;
}

export interface DocumentRemoval {
  documentId: string;
  operationStatus?: IndexOperationStatus;
  indexRemoved: boolean;
  storageRemovalVerified: false;
}

export interface AuthorizedMemorySource {
  documentId: string;
  chunkId: string;
  sourceVersion: string;
}

export interface RecallWithEvidenceRequest extends KnowledgeAccess {
  botId: string;
  scope: DurableMemoryScope;
  query: string;
  limit: number;
  authorizedSources?: readonly AuthorizedMemorySource[];
}

export interface MemoryEvidenceSource {
  factId: string;
  documentId?: string;
  chunkId?: string;
  sourceVersion?: string;
}

export interface MemoryEvidence extends SemanticMemoryResult {
  type?: string;
  documentId?: string;
  chunkId?: string;
  sourceFactIds: string[];
  proofCount?: number;
  sourceFactsTruncated?: boolean;
  sources: MemoryEvidenceSource[];
  evidenceComplete: boolean;
  publicEvidence: boolean;
}

export interface ExtractPreviewRequest extends KnowledgeAccess {
  botId: string;
  content: string;
}

export interface MemoryPreviewFact {
  text: string;
  type: string;
  chunkIndex?: number;
  publicEvidence: false;
}

type Capability<Request, Result> = (
  request: Request,
  context: AdapterContext,
) => Promise<SemanticMemoryResponse<Result>>;

export interface KnowledgeMemoryProvider {
  readonly connectionIdentity?: string;
  indexDocument?: Capability<IndexDocumentRequest, DocumentIndexReceipt>;
  readIndexStatus?: Capability<DocumentIndexRequest, DocumentIndexStatus>;
  readDocument?: Capability<KnowledgeDocumentRequest, KnowledgeDocument | null>;
  searchPassages?: Capability<SearchPassagesRequest, PassageHit[]>;
  removeDocument?: Capability<DocumentIndexRequest, DocumentRemoval>;
  recallWithEvidence?: Capability<RecallWithEvidenceRequest, MemoryEvidence[]>;
  extractPreview?: Capability<ExtractPreviewRequest, MemoryPreviewFact[]>;
}
