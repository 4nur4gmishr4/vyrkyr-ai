export interface RuntimeEnv extends Env {
  VYRKYR_UI_TOKEN?: string;
  AUTH_SIGNING_SECRET?: string;
  INVITE_CODE?: string;
  EDGE_DAILY_LIMIT?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  ORIGIN_URL?: string;
  ORIGIN_TOKEN?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  ALLOW_UNAUTHENTICATED?: string;
  GEMINI_API_KEY?: string;
  GROQ_API_KEY?: string;
  CEREBRAS_API_KEY?: string;
}
