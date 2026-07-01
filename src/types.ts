import type { PathRule } from './analytics/url-template.ts';

export interface IndiConfig {
  apiKey?: string;
  teamId?: string;
  defaults?: IndiDefaults;
  sampleRate?: number;
  remoteEndpoint?: string;

  // --- Analytics (insights) configuration ---
  /** App-specific URL templating rules (e.g. for non-standard ID shapes). */
  pathRules?: PathRule[];
  /** Persist sessions across tab close (localStorage) instead of per-tab (sessionStorage). */
  persistSessions?: boolean;
  /** Disable journey/session tracking entirely (endpoint stats still collected). */
  disableSessions?: boolean;
  /** Honor the browser's Do-Not-Track signal by disabling journeys. Default true. */
  respectDoNotTrack?: boolean;
  /** Override the Supabase endpoint for endpoint-stats snapshots. */
  statsEndpoint?: string;
  /** Override the Supabase endpoint for session traces. */
  sessionEndpoint?: string;
  /** How often (ms) analytics snapshots flush. */
  analyticsFlushIntervalMs?: number;
  /**
   * Scrub potential PII from outgoing violation reports: template the endpoint URL
   * (drop query strings and path IDs) and redact any accidental data values in
   * expected/actual. Default true. Set false to ship raw URLs/values.
   */
  redactValues?: boolean;
}

export interface IndiDefaults {
  maxResponseTime?: number;
  expectedStatus?: number[];
  learningPeriod?: number;
  requiredThreshold?: number;
}

export interface WatchConfig {
  method?: string;
  maxResponseTime?: number;
  expectedStatus?: number[];
  learningPeriod?: number;
  requiredThreshold?: number;
}

export interface InterceptedRequest {
  url: string;
  method: string;
  startTime: number;
}

export interface InterceptedResponse {
  url: string;
  method: string;
  status: number;
  responseTime: number;
  body: unknown;
  contentType: string | null;
}

export type InterceptCallback = (response: InterceptedResponse) => void;

// Schema types (simple - used for type detection)
export type PrimitiveType = 'string' | 'number' | 'boolean' | 'null' | 'undefined';
export type SchemaType = PrimitiveType | SchemaObject | SchemaArray;
export interface SchemaObject {
  [key: string]: SchemaType;
}
export interface SchemaArray {
  type: 'array';
  items: SchemaType | SchemaType[] | null;
}

// Confidence-based schema types
export type FieldRequirement = 'required' | 'optional';

export interface ConfidenceField {
  types: Set<PrimitiveType | 'object' | 'array'>;
  appearances: number;
  requirement?: FieldRequirement;
  confidence?: number;
  children?: ConfidenceSchema; // For nested objects
  arrayItemSchema?: ConfidenceSchema; // For arrays of objects
}

export interface ConfidenceSchema {
  fields: Map<string, ConfidenceField>;
  totalObservations: number;
  isLocked: boolean;
  requiredFieldCount?: number;
  optionalFieldCount?: number;
}

export interface LearningState {
  schema: ConfidenceSchema;
  learningPeriod: number;
  requiredThreshold: number;
}

// Violation types
export type ViolationType =
  | 'schema_drift'
  | 'missing_field'
  | 'type_mismatch'
  | 'unexpected_status'
  | 'slow_response';

export interface Violation {
  type: ViolationType;
  path: string;
  message: string;
  expected?: unknown;
  actual?: unknown;
}

// Remote reporting types
export interface RemoteViolationReport {
  team_id?: string;
  endpoint: string;
  method: string;
  type: ViolationType;
  path: string;
  timestamp: number;
  expected?: unknown;
  actual?: unknown;
  message: string;
  responseTime: number;
  statusCode: number;
}

// Supabase format for inserting violations
export interface SupabaseViolationRow {
  team_id: string | null;
  endpoint: string;
  method: string;
  type: string;
  path: string | null;
  message: string;
  expected: unknown | null;
  actual: unknown | null;
  response_time: number;
  status_code: number;
}

export interface RemoteReporterConfig {
  apiKey: string;
  teamId?: string;
  endpoint: string;
  batchIntervalMs?: number;
  maxBatchSize?: number;
}
