export type SpriteCategory = "Compute" | "Data" | "Network" | "App";

export interface CanvasSpriteDef {
  key: string;
  label: string;
  category: SpriteCategory;
  accent: string;
  tint: string;
  keywords: string;
  /** Crisp 24x24 vector SVG inner markup (stroke-based, theme-friendly). */
  svgBody: string;
}

export const SPRITE_CATEGORIES: SpriteCategory[] = ["Compute", "Data", "Network", "App"];

/**
 * Curated Eraser.io-style architecture diagram icon library.
 * Pure inline SVG vectors — zero network requests, instant render, crisp at any zoom.
 */
export const CANVAS_SPRITES: CanvasSpriteDef[] = [
  // --- Compute & Containers ---
  {
    key: "server",
    label: "Server",
    category: "Compute",
    accent: "#2563eb",
    tint: "#dbeafe",
    keywords: "host vm compute node machine backend",
    svgBody:
      `<rect x="3" y="3" width="18" height="7" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/>` +
      `<rect x="3" y="14" width="18" height="7" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/>` +
      `<circle cx="7" cy="6.5" r="1" fill="currentColor"/><circle cx="7" cy="17.5" r="1" fill="currentColor"/>` +
      `<line x1="11" y1="6.5" x2="17" y2="6.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>` +
      `<line x1="11" y1="17.5" x2="17" y2="17.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>`,
  },
  {
    key: "pod",
    label: "K8s Pod",
    category: "Compute",
    accent: "#326ce5",
    tint: "#dce7fe",
    keywords: "kubernetes k8s pod cluster deployment helm",
    svgBody:
      `<polygon points="12,2.5 20.5,7.2 20.5,16.8 12,21.5 3.5,16.8 3.5,7.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>` +
      `<polygon points="12,7 16.5,9.5 16.5,14.5 12,17 7.5,14.5 7.5,9.5" fill="currentColor" fill-opacity="0.16" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>` +
      `<circle cx="12" cy="12" r="1.6" fill="currentColor"/>`,
  },
  {
    key: "container",
    label: "Container",
    category: "Compute",
    accent: "#0284c7",
    tint: "#e0f2fe",
    keywords: "docker image container box oci",
    svgBody:
      `<path d="M12 2.5L20 7v10l-8 4.5L4 17V7l8-4.5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>` +
      `<path d="M4 7l8 4.5L20 7M12 11.5V21.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>`,
  },
  {
    key: "worker",
    label: "Worker",
    category: "Compute",
    accent: "#b45309",
    tint: "#fef3c7",
    keywords: "job background cron async processor",
    svgBody:
      `<circle cx="12" cy="12" r="3.4" fill="none" stroke="currentColor" stroke-width="1.8"/>` +
      `<path d="M12 2.8v2.6M12 18.6v2.6M2.8 12h2.6M18.6 12h2.6M5.5 5.5l1.9 1.9M16.6 16.6l1.9 1.9M18.5 5.5l-1.9 1.9M7.4 16.6l-1.9 1.9" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>`,
  },
  {
    key: "function",
    label: "Function",
    category: "Compute",
    accent: "#d97706",
    tint: "#fef3c7",
    keywords: "lambda serverless faas edge compute",
    svgBody:
      `<path d="M13 2.5L4.5 13.5h6.5L10.5 21.5 19.5 10.5H13l0-8z" fill="currentColor" fill-opacity="0.16" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>`,
  },

  // --- Data & Storage ---
  {
    key: "database",
    label: "Database",
    category: "Data",
    accent: "#6d28d9",
    tint: "#ede9fe",
    keywords: "postgres postgresql mysql sql mongo db storage",
    svgBody:
      `<ellipse cx="12" cy="5.5" rx="8" ry="3" fill="currentColor" fill-opacity="0.16" stroke="currentColor" stroke-width="1.8"/>` +
      `<path d="M4 5.5v13c0 1.66 3.58 3 8 3s8-1.34 8-3v-13" fill="none" stroke="currentColor" stroke-width="1.8"/>` +
      `<path d="M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3" fill="none" stroke="currentColor" stroke-width="1.7"/>`,
  },
  {
    key: "cache",
    label: "Cache",
    category: "Data",
    accent: "#dc2626",
    tint: "#fee2e2",
    keywords: "redis memcached memory fast kv store",
    svgBody:
      `<polygon points="12,3 21,7.5 12,12 3,7.5" fill="currentColor" fill-opacity="0.16" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>` +
      `<path d="M3 12l9 4.5 9-4.5M3 16.5L12 21l9-4.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`,
  },
  {
    key: "bucket",
    label: "Storage",
    category: "Data",
    accent: "#166534",
    tint: "#dcfce7",
    keywords: "s3 blob object bucket files media",
    svgBody:
      `<path d="M5 7h14l-1.5 12.2a2 2 0 0 1-2 1.8h-7a2 2 0 0 1-2-1.8L5 7z" fill="currentColor" fill-opacity="0.14" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>` +
      `<ellipse cx="12" cy="7" rx="7" ry="2.6" fill="none" stroke="currentColor" stroke-width="1.8"/>` +
      `<path d="M9 12.5h6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>`,
  },
  {
    key: "queue",
    label: "Queue",
    category: "Data",
    accent: "#be185d",
    tint: "#fce7f3",
    keywords: "kafka sqs rabbitmq stream message broker pubsub",
    svgBody:
      `<rect x="3" y="4.5" width="18" height="4" rx="1.5" fill="currentColor" fill-opacity="0.16" stroke="currentColor" stroke-width="1.7"/>` +
      `<rect x="3" y="10" width="18" height="4" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.7"/>` +
      `<rect x="3" y="15.5" width="18" height="4" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.7"/>`,
  },
  {
    key: "vector-db",
    label: "Vector DB",
    category: "Data",
    accent: "#7c3aed",
    tint: "#ede9fe",
    keywords: "embeddings rag pgvector pinecone ai index",
    svgBody:
      `<circle cx="6.5" cy="7" r="2.2" fill="currentColor" fill-opacity="0.2" stroke="currentColor" stroke-width="1.7"/>` +
      `<circle cx="17.5" cy="6.5" r="2.2" fill="none" stroke="currentColor" stroke-width="1.7"/>` +
      `<circle cx="12" cy="17.5" r="2.2" fill="currentColor" fill-opacity="0.2" stroke="currentColor" stroke-width="1.7"/>` +
      `<path d="M8.5 8.1l2.4 7.3M15.8 8.3l-2.7 7.1M8.7 6.9l6.6-.3" stroke="currentColor" stroke-width="1.6"/>`,
  },

  // --- Network & Cloud ---
  {
    key: "cloud",
    label: "Cloud",
    category: "Network",
    accent: "#0ea5e9",
    tint: "#e0f2fe",
    keywords: "aws gcp azure vpc internet infra",
    svgBody:
      `<path d="M7 18h10.5a4 4 0 0 0 .5-7.97A5.5 5.5 0 0 0 7.2 8.7 3.8 3.8 0 0 0 7 18z" fill="currentColor" fill-opacity="0.14" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>`,
  },
  {
    key: "load-balancer",
    label: "Load Bal.",
    category: "Network",
    accent: "#2d7a72",
    tint: "#d7eae6",
    keywords: "elb alb nginx proxy traffic router ingress",
    svgBody:
      `<circle cx="5" cy="12" r="2.2" fill="currentColor" fill-opacity="0.2" stroke="currentColor" stroke-width="1.7"/>` +
      `<circle cx="19" cy="6" r="2" fill="none" stroke="currentColor" stroke-width="1.7"/>` +
      `<circle cx="19" cy="12" r="2" fill="none" stroke="currentColor" stroke-width="1.7"/>` +
      `<circle cx="19" cy="18" r="2" fill="none" stroke="currentColor" stroke-width="1.7"/>` +
      `<path d="M7.2 12H17M7.2 11.2L17 6.4M7.2 12.8L17 17.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>`,
  },
  {
    key: "api-gateway",
    label: "API GW",
    category: "Network",
    accent: "#0f766e",
    tint: "#ccfbf1",
    keywords: "rest graphql gateway endpoint route axum",
    svgBody:
      `<rect x="3" y="4" width="18" height="16" rx="3" fill="currentColor" fill-opacity="0.12" stroke="currentColor" stroke-width="1.8"/>` +
      `<path d="M8.5 9.2L5.8 12l2.7 2.8M15.5 9.2l2.7 2.8-2.7 2.8M13.2 8.2l-2.4 7.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`,
  },
  {
    key: "cdn",
    label: "CDN",
    category: "Network",
    accent: "#0369a1",
    tint: "#e0f2fe",
    keywords: "edge cloudflare dns globe network",
    svgBody:
      `<circle cx="12" cy="12" r="8.8" fill="currentColor" fill-opacity="0.1" stroke="currentColor" stroke-width="1.8"/>` +
      `<ellipse cx="12" cy="12" rx="4" ry="8.8" fill="none" stroke="currentColor" stroke-width="1.6"/>` +
      `<line x1="3.5" y1="9" x2="20.5" y2="9" stroke="currentColor" stroke-width="1.5"/>` +
      `<line x1="3.5" y1="15" x2="20.5" y2="15" stroke="currentColor" stroke-width="1.5"/>`,
  },
  {
    key: "firewall",
    label: "Firewall",
    category: "Network",
    accent: "#b91c1c",
    tint: "#fee2e2",
    keywords: "waf security shield auth guard tls",
    svgBody:
      `<path d="M12 2.8L4.5 6v5.6c0 4.8 3.2 8.3 7.5 9.8 4.3-1.5 7.5-5 7.5-9.8V6L12 2.8z" fill="currentColor" fill-opacity="0.14" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>` +
      `<path d="M9.2 12l2 2 3.8-4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>`,
  },

  // --- Clients & App ---
  {
    key: "browser",
    label: "Web App",
    category: "App",
    accent: "#2563eb",
    tint: "#dbeafe",
    keywords: "frontend react browser web ui client",
    svgBody:
      `<rect x="3" y="4" width="18" height="16" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/>` +
      `<line x1="3" y1="9" x2="21" y2="9" stroke="currentColor" stroke-width="1.7"/>` +
      `<circle cx="6.2" cy="6.5" r="0.9" fill="currentColor"/><circle cx="9.2" cy="6.5" r="0.9" fill="currentColor"/>` +
      `<rect x="6.5" y="12" width="11" height="5" rx="1" fill="currentColor" fill-opacity="0.16"/>`,
  },
  {
    key: "mobile",
    label: "Mobile",
    category: "App",
    accent: "#2d7a72",
    tint: "#d7eae6",
    keywords: "ios android capacitor phone app client",
    svgBody:
      `<rect x="6.5" y="2.8" width="11" height="18.4" rx="2.4" fill="none" stroke="currentColor" stroke-width="1.8"/>` +
      `<line x1="10" y1="5.6" x2="14" y2="5.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>` +
      `<circle cx="12" cy="18" r="1" fill="currentColor"/>`,
  },
  {
    key: "user",
    label: "User",
    category: "App",
    accent: "#475569",
    tint: "#e2e8f0",
    keywords: "actor person customer client enduser",
    svgBody:
      `<circle cx="12" cy="8" r="3.8" fill="currentColor" fill-opacity="0.16" stroke="currentColor" stroke-width="1.8"/>` +
      `<path d="M4.5 20c0-3.8 3.4-6.2 7.5-6.2s7.5 2.4 7.5 6.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>`,
  },
  {
    key: "auth",
    label: "Auth",
    category: "App",
    accent: "#9d174d",
    tint: "#fce7f3",
    keywords: "oauth jwt login lock session rbac",
    svgBody:
      `<rect x="5" y="10.5" width="14" height="10" rx="2.2" fill="currentColor" fill-opacity="0.14" stroke="currentColor" stroke-width="1.8"/>` +
      `<path d="M8 10.5V7.8a4 4 0 0 1 8 0v2.7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>` +
      `<circle cx="12" cy="15.5" r="1.4" fill="currentColor"/>`,
  },
  {
    key: "ai",
    label: "AI / LLM",
    category: "App",
    accent: "#6d28d9",
    tint: "#ede9fe",
    keywords: "gemini openai model llm agent inference",
    svgBody:
      `<path d="M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2L12 3z" fill="currentColor" fill-opacity="0.18" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>` +
      `<path d="M19 4v3M17.5 5.5h3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>`,
  },
  {
    key: "monitor",
    label: "Monitor",
    category: "App",
    accent: "#16a34a",
    tint: "#dcfce7",
    keywords: "metrics logs grafana prometheus alerts health",
    svgBody:
      `<rect x="3" y="4" width="18" height="16" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/>` +
      `<path d="M5.5 13h3l2-4.5 3 7.5 2-3h3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`,
  },
];

const SPRITE_MAP = new Map(CANVAS_SPRITES.map((s) => [s.key, s]));

export function getSpriteByKey(key: string | undefined): CanvasSpriteDef | undefined {
  return key ? SPRITE_MAP.get(key) : undefined;
}
