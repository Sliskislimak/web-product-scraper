// Thin Service-Worker-only REST client for Unified Second Brain (`/api/shop/*`, `/api/auth/login`).
// Never imported in content scripts to avoid store CSP/CORS and token exposure.

export interface SecondBrainProfile {
  id: number;
  name: string;
  category: string;
  raw_description: string;
  structured_specs: Record<string, any>;
  soft_preferences: string;
  is_default: boolean;
}

export interface IngestOfferPayload {
  url: string;
  title: string;
  price_pln: number | null;
  currency: string;
  selected_variant: string | null;
  seller: string | null;
  free_return: boolean | null;
  attributes: Record<string, string>;
  raw_description: string;
  image_urls: string[];
}

export interface BatchIngestPayload {
  title: string;
  source_site: string;
  category: string;
  mission_prompt: string;
  execution_mode: 'sieve_only' | 'antigravity_mission' | 'open_webui';
  profile_id: number | null;
  new_profile_text?: string | null;
  new_profile_name?: string | null;
  new_profile_soft_preferences?: string;
  save_new_profile: boolean;
  items: IngestOfferPayload[];
}

export class SecondBrainClient {
  readonly baseUrl: string;
  readonly token: string;

  constructor(baseUrl: string, token = '') {
    this.baseUrl = String(baseUrl || '').trim().replace(/\/+$/, '');
    this.token = String(token || '').trim();
  }

  private async request<T>(path: string, init: RequestInit = {}, timeoutMs = 25_000): Promise<T> {
    if (!this.baseUrl) {
      throw new Error('Nie skonfigurowano adresu Unified Second Brain (Otwórz Opcje).');
    }
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...(init.headers as Record<string, string> | undefined),
    };
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }
    const res = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { detail: text };
    }
    if (!res.ok) {
      const msg = (data && (data.detail || data.message || data.error)) || `HTTP ${res.status}`;
      const err = new Error(String(msg)) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }
    return data as T;
  }

  async login(username: string, password: string): Promise<{ token: string; user: Record<string, unknown> }> {
    return this.request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
  }

  async health(): Promise<Record<string, unknown>> {
    return this.request('/api/health');
  }

  async listProfiles(category?: string): Promise<SecondBrainProfile[]> {
    const qs = category ? `?category=${encodeURIComponent(category)}` : '';
    return this.request<SecondBrainProfile[]>(`/api/shop/profiles${qs}`);
  }

  async ingestBatch(payload: BatchIngestPayload): Promise<Record<string, any>> {
    return this.request('/api/shop/batches/ingest', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async scanBatchImages(batchId: number, mode: 'ocr_only' | 'ocr_then_vision'): Promise<Record<string, any>> {
    return this.request(
      `/api/shop/batches/${batchId}/scan-images`,
      {
        method: 'POST',
        body: JSON.stringify({ mode }),
      },
      120_000,
    );
  }
}
