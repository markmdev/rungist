export interface DBResult<T = unknown> { success: boolean; results: T[] }
export interface Statement {
  bind(...values: (string | number | null)[]): Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean }>;
}
export interface ObjectMetadata {
  size: number;
  httpMetadata?: { contentType?: string };
  customMetadata?: Record<string, string>;
}
export interface StoredObject extends ObjectMetadata { body: ReadableStream<Uint8Array>; text(): Promise<string> }
export interface Env {
  DB: { prepare(query: string): Statement; batch<T = unknown>(statements: Statement[]): Promise<DBResult<T>[]> };
  BUCKET: {
    head(key: string): Promise<ObjectMetadata | null>;
    get(key: string, options?: { range: { offset: number; length: number } }): Promise<StoredObject | null>;
    put(key: string, contents: string | Uint8Array<ArrayBuffer>, options: { onlyIf: Headers; httpMetadata: { contentType: string }; customMetadata?: Record<string, string> }): Promise<ObjectMetadata | null>;
    delete(key: string): Promise<void>;
    list(options: { limit: number }): Promise<unknown>;
  };
  ASSETS: { fetch(request: Request): Promise<Response> };
  ADMIN_TOKEN?: string;
  IP_HASH_SALT?: string;
}
