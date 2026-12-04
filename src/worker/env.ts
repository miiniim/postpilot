export interface Env {
  DB: D1Database;
  MEDIA: R2Bucket;
  ASSETS: Fetcher;
  /** One message per post target. Optional: without it the cron publishes inline. */
  PUBLISH_QUEUE?: Queue<{ target_id: string; lease: number }>;
  APP_URL: string;
  GRAPH_VERSION: string;
  SIGNUPS_OPEN: string;
  /** Targets worked per cron tick. 6 fits the free plan; raise on Workers Paid. */
  TARGETS_PER_TICK?: string;
  /** Test-only overrides so the publisher can run against a mock API. */
  META_GRAPH_BASE?: string;
  THREADS_GRAPH_BASE?: string;
  ENC_KEY: string;
  META_APP_ID: string;
  META_CONFIG_ID?: string;
  META_APP_SECRET: string;
  THREADS_APP_ID?: string;
  THREADS_APP_SECRET?: string;
}

export interface Ctx {
  userId: string;
  workspaceId: string;
  via: "session" | "token";
}

export type HonoEnv = { Bindings: Env; Variables: { ctx: Ctx } };
