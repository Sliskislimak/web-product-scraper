// Side Panel UI controller for Second Brain Shopper (0 external CDN, safe DOM creation).
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

interface SavedProfile {
  id: number;
  name: string;
  category: string;
  raw_description: string;
  structured_specs: Record<string, any>;
}

let activeCategory = 'ubrania';
let activeTabId: number | null = null;
let activeTabTitle = '';
let activeTabHost = '';
let pendingOriginPattern: string | null = null;
let profiles: SavedProfile[] = [];
let lastBatchResult: Record<string, any> | null = null;
let currentSettings: { secondBrainUrl: string; openWebuiUrl: string; openWebuiFolderId: string } = {
  secondBrainUrl: 'http://127.0.0.1:18765',
  openWebuiUrl: 'https://second-brain-hub.tailbdc6f9.ts.net:8448',
  openWebuiFolderId: '',
};
let owuiLoaded = false;
let pollTimer: ReturnType<typeof setInterval> | null = null;

async function askBg<T = any>(msg: Record<string, unknown>): Promise<T> {
  return (await chrome.runtime.sendMessage(msg)) as T;
}

// ---- Top Tabs ----
function switchTopTab(tab: 'sieve' | 'owui', targetOwuiUrl?: string): void {
  const isSieve = tab === 'sieve';
  $('tabBtnSieve').classList.toggle('active', isSieve);
  $('tabBtnOwui').classList.toggle('active', !isSieve);
  $('panelSieve').classList.toggle('hidden', !isSieve);
  $('owuiContainer').classList.toggle('hidden', isSieve);

  if (!isSieve) {
    const frame = $('owuiFrame') as HTMLIFrameElement;
    if (targetOwuiUrl) {
      frame.src = targetOwuiUrl;
      owuiLoaded = true;
    } else if (!owuiLoaded) {
      frame.src = buildOpenWebUiUrl();
      owuiLoaded = true;
    }
  }
}

function buildOpenWebUiUrl(prompt?: string): string {
  const base = (currentSettings.openWebuiUrl || 'https://second-brain-hub.tailbdc6f9.ts.net:8448').replace(/\/+$/, '');
  const folder = (currentSettings.openWebuiFolderId || '').trim();
  const path = folder ? `/folders/${encodeURIComponent(folder)}` : '/';
  const u = new URL(`${base}${path}`);
  if (prompt) {
    u.searchParams.set('q', prompt.slice(0, 1800));
  }
  return u.toString();
}

$('tabBtnSieve').addEventListener('click', () => switchTopTab('sieve'));
$('tabBtnOwui').addEventListener('click', () => switchTopTab('owui'));
$('btnOpenOptions').addEventListener('click', () => {
  void chrome.runtime.openOptionsPage();
});
$('btnUnlockMic').addEventListener('click', () => {
  void chrome.tabs.create({ url: chrome.runtime.getURL('options.html?setupMic=1') });
});

// ---- Category & Profiles ----
async function loadProfiles(): Promise<void> {
  const res = await askBg<{ ok: boolean; profiles?: SavedProfile[]; error?: string }>({
    type: 'shop-list-profiles',
    category: activeCategory,
  });
  const sel = $('profileSelect') as HTMLSelectElement;
  sel.replaceChildren();
  const emptyOpt = document.createElement('option');
  emptyOpt.value = '';
  emptyOpt.textContent = '— Nowy / jednorazowy opis —';
  sel.appendChild(emptyOpt);

  if (!res?.ok) {
    $('profilePreview').textContent = res?.error ? `Uwaga: ${res.error}` : 'Nie udało się pobrać wzorców (sprawdź ⚙️ Opcje).';
    profiles = [];
    return;
  }

  profiles = res.profiles || [];
  for (const p of profiles) {
    const opt = document.createElement('option');
    opt.value = String(p.id);
    opt.textContent = p.name;
    sel.appendChild(opt);
  }
  renderProfilePreview();
}

function renderProfilePreview(): void {
  const selVal = ($('profileSelect') as HTMLSelectElement).value;
  const prof = profiles.find((p) => String(p.id) === selVal);
  if (!prof) {
    $('profilePreview').textContent = profiles.length
      ? `Dostępne wzorce (${profiles.length}) — wybierz powyżej lub wpisz wymiary poniżej.`
      : 'Brak zapisanych wzorców w tej kategorii.';
    return;
  }
  const specs = prof.structured_specs || {};
  const dims = specs.dimensions_cm || {};
  const parts: string[] = [];
  if (dims.waist_flat_cm != null) parts.push(`pas ${dims.waist_flat_cm}cm`);
  if (dims.length_outer_cm != null) parts.push(`dł. ${dims.length_outer_cm}cm`);
  if (dims.leg_opening_cm != null) parts.push(`dół ${dims.leg_opening_cm}cm`);
  if (specs.max_price_pln != null) parts.push(`max ${specs.max_price_pln} zł`);
  if (specs.min_cotton_pct != null) parts.push(`min ${specs.min_cotton_pct}% bawełny`);
  $('profilePreview').textContent = parts.length ? `Wzorzec: ${parts.join(' · ')}` : prof.raw_description.slice(0, 120);
}

document.querySelectorAll('#categoryPills .pill').forEach((btn) => {
  btn.addEventListener('click', () => {
    activeCategory = (btn as HTMLElement).dataset.cat || 'ubrania';
    document.querySelectorAll('#categoryPills .pill').forEach((b) => b.classList.toggle('active', b === btn));
    void loadProfiles();
  });
});

$('profileSelect').addEventListener('change', () => {
  const selVal = ($('profileSelect') as HTMLSelectElement).value;
  const prof = profiles.find((p) => String(p.id) === selVal);
  if (prof && !($('profileText') as HTMLTextAreaElement).value.trim()) {
    ($('profileText') as HTMLTextAreaElement).placeholder = prof.raw_description || 'Nadpisz lub zostaw puste, aby użyć wzorca powyżej...';
  }
  renderProfilePreview();
});

$('saveProfileChk').addEventListener('change', () => {
  const checked = ($('saveProfileChk') as HTMLInputElement).checked;
  $('newProfileName').classList.toggle('hidden', !checked);
});

// ---- Inspect Active Tab (Cart vs Single Offer) ----
function isScriptableUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  return /^https?:\/\//i.test(rawUrl);
}

function originPatternForTabUrl(rawUrl: string): string | null {
  if (!isScriptableUrl(rawUrl)) return null;
  try {
    const u = new URL(rawUrl);
    return `${u.origin}/*`;
  } catch {
    return null;
  }
}

async function inspectActiveTab(): Promise<void> {
  const res = await askBg<{
    ok: boolean;
    tabId?: number | null;
    url?: string;
    title?: string;
    isAllegroCart?: boolean;
    cartCount?: number;
    totalInCart?: number;
    checkedCount?: number;
    usingCheckedOnly?: boolean;
    needsPermission?: boolean;
    originPattern?: string | null;
  }>({ type: 'shop-inspect-tab' });

  activeTabId = res?.tabId ?? null;
  activeTabTitle = res?.title || '';
  pendingOriginPattern = res?.needsPermission ? (res.originPattern ?? originPatternForTabUrl(res.url || '')) : null;
  try {
    activeTabHost = res?.url ? new URL(res.url).hostname : '';
  } catch {
    activeTabHost = '';
  }

  $('btnGrantSiteAccess').classList.toggle('hidden', !pendingOriginPattern);

  const sel = $('scopeSelect') as HTMLSelectElement;
  const cartOpt = sel.querySelector('option[value="cart"]') as HTMLOptionElement | null;
  if (pendingOriginPattern) {
    if (cartOpt) cartOpt.textContent = 'Cały koszyk Allegro';
    sel.value = 'single';
    $('scopeBadge').textContent = `Brak zgody: ${activeTabHost || 'ta strona'}`;
  } else if (res?.isAllegroCart) {
    const total = res.totalInCart ?? res.cartCount ?? 0;
    const checked = res.checkedCount ?? 0;
    let label = `Koszyk Allegro: ${total} wykrytych`;
    if (checked > 0) {
      label = `Koszyk Allegro: ${checked} zaznaczonych (z ${total} w koszyku)`;
    } else if (total > 0) {
      label = `Koszyk Allegro: ${total} ofert (0 zaznaczonych — zaznacz checkboxy, aby pobrać tylko wybrane)`;
    } else {
      label = 'Koszyk Allegro: 0 wykrytych ofert';
    }
    if (cartOpt) cartOpt.textContent = checked > 0 ? `Koszyk Allegro (${checked}/${total} zazn.)` : `Koszyk Allegro (${total} ofert)`;
    sel.value = 'cart';
    $('scopeBadge').textContent = label;
  } else if (activeTabId === null) {
    if (cartOpt) cartOpt.textContent = 'Cały koszyk Allegro';
    sel.value = 'single';
    $('scopeBadge').textContent = 'Karta systemowa / brak strony';
  } else {
    if (cartOpt) cartOpt.textContent = 'Cały koszyk Allegro';
    sel.value = 'single';
    $('scopeBadge').textContent = activeTabHost || 'Bieżąca karta';
  }
}

$('btnGrantSiteAccess').addEventListener('click', async () => {
  if (!pendingOriginPattern) return;
  const granted = await chrome.permissions.request({ origins: [pendingOriginPattern] }).catch(() => false);
  if (granted) {
    pendingOriginPattern = null;
    await inspectActiveTab();
    $('runNotice').textContent = '';
  } else {
    $('runNotice').textContent = 'Odmówiono dostępu do tej strony.';
  }
});

$('btnRefreshTab').addEventListener('click', () => {
  void inspectActiveTab();
});

// ---- Shared Continuous SpeechRecognition (1 instance for both mic buttons) ----
const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
let sharedRec: any = null;
let activeMicTarget: 'mission' | 'profile' | null = null;
let isLiveDictating = false;
let manualStopRequested = false;
let restartTimer: ReturnType<typeof setTimeout> | null = null;

function updateMicButtonsUi(): void {
  const mBtn = $('btnMicMission');
  const pBtn = $('btnMicProfile');
  mBtn.classList.toggle('mic-active', isLiveDictating && activeMicTarget === 'mission');
  mBtn.textContent = isLiveDictating && activeMicTarget === 'mission' ? '⏹ Zatrzymaj' : '🎙️ Dyktuj';
  pBtn.classList.toggle('mic-active', isLiveDictating && activeMicTarget === 'profile');
  pBtn.textContent = isLiveDictating && activeMicTarget === 'profile' ? '⏹ Zatrzymaj' : '🎙️ Dyktuj';
  if (!isLiveDictating) {
    $('interimMission').classList.add('hidden');
    $('interimMission').textContent = '';
    $('interimProfile').classList.add('hidden');
    $('interimProfile').textContent = '';
  }
}

function stopSharedDictation(): void {
  manualStopRequested = true;
  isLiveDictating = false;
  activeMicTarget = null;
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  try {
    sharedRec?.stop();
  } catch {
    /* ignore */
  }
  updateMicButtonsUi();
}

function startSharedDictation(target: 'mission' | 'profile'): void {
  if (!SpeechRec) {
    $('runNotice').textContent = 'Przeglądarka nie obsługuje Web Speech API.';
    return;
  }
  if (isLiveDictating && activeMicTarget === target) {
    stopSharedDictation();
    return;
  }
  if (isLiveDictating) {
    stopSharedDictation();
  }

  if (!sharedRec) {
    sharedRec = new SpeechRec();
    sharedRec.lang = 'pl-PL';
    sharedRec.continuous = true;
    sharedRec.interimResults = true;

    sharedRec.onstart = () => {
      isLiveDictating = true;
      updateMicButtonsUi();
    };

    sharedRec.onresult = (e: any) => {
      const inputEl = $(activeMicTarget === 'profile' ? 'profileText' : 'missionPrompt') as HTMLTextAreaElement;
      const interimEl = $(activeMicTarget === 'profile' ? 'interimProfile' : 'interimMission');
      let finalChunk = '';
      let interimChunk = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const part = e.results[i]?.[0]?.transcript || '';
        if (e.results[i].isFinal) finalChunk += part;
        else interimChunk += part;
      }
      if (finalChunk.trim() && inputEl) {
        const existing = inputEl.value.trimEnd();
        inputEl.value = existing ? `${existing} ${finalChunk.trim()}` : finalChunk.trim();
      }
      if (interimEl) {
        if (interimChunk.trim()) {
          interimEl.textContent = `Na żywo: ${interimChunk.trim()}`;
          interimEl.classList.remove('hidden');
        } else {
          interimEl.textContent = '';
          interimEl.classList.add('hidden');
        }
      }
    };

    sharedRec.onerror = (e: any) => {
      const errCode = e?.error ? String(e.error) : '';
      if (errCode === 'no-speech' || errCode === 'aborted') return;
      if (errCode === 'not-allowed' || errCode === 'service-not-allowed' || errCode === 'audio-capture') {
        stopSharedDictation();
        $('micUnlockBox').classList.remove('hidden');
        $('runNotice').textContent = `Brak dostępu do mikrofonu (${errCode}). Kliknij „Odblokuj mikrofon”.`;
      }
    };

    sharedRec.onend = () => {
      if (isLiveDictating && !manualStopRequested) {
        restartTimer = setTimeout(() => {
          if (isLiveDictating && !manualStopRequested) {
            try {
              sharedRec.start();
            } catch {
              /* ignore */
            }
          }
        }, 150);
        return;
      }
      isLiveDictating = false;
      activeMicTarget = null;
      updateMicButtonsUi();
    };
  }

  activeMicTarget = target;
  manualStopRequested = false;
  isLiveDictating = true;
  updateMicButtonsUi();
  try {
    sharedRec.start();
  } catch {
    stopSharedDictation();
  }
}

$('btnMicMission').addEventListener('click', () => startSharedDictation('mission'));
$('btnMicProfile').addEventListener('click', () => startSharedDictation('profile'));

// ---- Run / Poll / Results ----
function renderResults(res: Record<string, any>): void {
  lastBatchResult = res;
  $('resultsCard').classList.remove('hidden');
  $('resultsBatchLabel').textContent = `Paczka #${res.batch_id}`;

  const counters = $('resultsCounters');
  counters.replaceChildren();
  const makeBadge = (cls: string, txt: string) => {
    const s = document.createElement('span');
    s.className = `badge ${cls}`;
    s.textContent = txt;
    return s;
  };
  counters.append(
    makeBadge('pass', `✅ Pasują: ${res.pass_count ?? 0}`),
    makeBadge('needs_ai', `🔍 Do oceny AI: ${res.needs_ai_count ?? 0}`),
    makeBadge('rejected', `❌ Odrzucone: ${res.rejected_count ?? 0}`),
  );

  $('missionPathInfo').textContent = res.mission_file_path
    ? `Zapisano misję: ${res.mission_file_path}`
    : res.saved_profile
      ? `Zapisano wzorzec: ${res.saved_profile.name}`
      : '';
}

function updateRunUi(state: any): void {
  const status = state.status;
  const running = status === 'running' || status === 'submitting';
  const paused = status === 'paused_captcha';

  $('btnRun').classList.toggle('hidden', running || paused);
  $('btnStop').classList.toggle('hidden', !running && !paused);
  $('btnResume').classList.toggle('hidden', !paused);
  $('progressBox').classList.toggle('hidden', status === 'idle');

  const pct = state.total > 0 ? Math.min(100, Math.round((state.done / state.total) * 100)) : 0;
  $('progressFill').style.width = `${pct}%`;
  $('progressText').textContent = state.message || '';

  if (status === 'error' || paused || status === 'done' || status === 'stopped') {
    $('runNotice').textContent = state.message || '';
  }

  if (status === 'done' && state.lastResult) {
    const prevId = lastBatchResult?.batch_id;
    renderResults(state.lastResult);
    if (prevId !== state.lastResult.batch_id) {
      const mode = state.pendingContext?.execution_mode;
      if (mode === 'antigravity_mission' && state.lastResult.antigravity_mission_md) {
        void navigator.clipboard.writeText(state.lastResult.antigravity_mission_md).catch(() => undefined);
      } else if (mode === 'open_webui' && state.lastResult.open_webui_prompt) {
        void navigator.clipboard.writeText(state.lastResult.open_webui_prompt).catch(() => undefined);
        switchTopTab('owui', buildOpenWebUiUrl(state.lastResult.open_webui_prompt));
      }
      if (state.lastResult.saved_profile) {
        void loadProfiles();
      }
    }
    stopPolling();
  } else if (status === 'error' || status === 'stopped' || status === 'paused_captcha') {
    stopPolling();
  }
}

function startPolling(): void {
  if (pollTimer) return;
  pollTimer = setInterval(async () => {
    const res = await askBg<{ ok: boolean; state?: any }>({ type: 'shop-run-status' });
    if (res?.ok && res.state) updateRunUi(res.state);
  }, 500);
}

function stopPolling(): void {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

$('btnRun').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.url || !isScriptableUrl(tab.url)) {
    $('runNotice').textContent = 'Aktywna karta nie jest stroną sklepu (otwórz stronę http/https).';
    return;
  }
  const pattern = pendingOriginPattern || originPatternForTabUrl(tab.url);
  if (pattern) {
    const hasPerm = await chrome.permissions.contains({ origins: [pattern] });
    if (!hasPerm) {
      const granted = await chrome.permissions.request({ origins: [pattern] }).catch(() => false);
      if (!granted) {
        $('runNotice').textContent = `Brak zgody na odczyt strony (${pattern}).`;
        return;
      }
    }
  }
  await inspectActiveTab();
  if (activeTabId === null) {
    $('runNotice').textContent = 'Brak aktywnej karty sklepu.';
    return;
  }
  const scope = ($('scopeSelect') as HTMLSelectElement).value as 'cart' | 'single';
  const mode = ((document.querySelector('input[name="execMode"]:checked') as HTMLInputElement)?.value || 'sieve_only') as
    | 'sieve_only'
    | 'antigravity_mission'
    | 'open_webui';
  const profIdRaw = ($('profileSelect') as HTMLSelectElement).value;
  const profText = ($('profileText') as HTMLTextAreaElement).value.trim();
  const saveNew = ($('saveProfileChk') as HTMLInputElement).checked;
  const newName = ($('newProfileName') as HTMLInputElement).value.trim();

  const context = {
    tabId: activeTabId,
    scope,
    title: scope === 'cart' ? `Koszyk ${activeTabHost || 'Allegro'}` : activeTabTitle || activeTabHost || 'Oferta',
    source_site: activeTabHost || 'allegro.pl',
    category: activeCategory,
    mission_prompt: ($('missionPrompt') as HTMLTextAreaElement).value.trim(),
    execution_mode: mode,
    profile_id: profIdRaw ? Number(profIdRaw) : null,
    new_profile_text: profText || null,
    new_profile_name: newName || null,
    save_new_profile: saveNew,
    image_scan_mode: (($('imageScanMode') as HTMLSelectElement)?.value || 'none') as
      | 'none'
      | 'ocr_only'
      | 'ocr_then_vision',
  };

  $('runNotice').textContent = 'Uruchamianie...';
  const res = await askBg<{ ok: boolean; error?: string }>({ type: 'shop-run-start', context });
  if (!res?.ok) {
    $('runNotice').textContent = `Błąd: ${res?.error || 'nie udało się uruchomić'}`;
    return;
  }
  startPolling();
});

$('btnStop').addEventListener('click', async () => {
  await askBg({ type: 'shop-run-stop' });
});

$('btnResume').addEventListener('click', async () => {
  const res = await askBg<{ ok: boolean; error?: string }>({ type: 'shop-run-resume' });
  if (!res?.ok) {
    $('runNotice').textContent = `Błąd wznowienia: ${res?.error || ''}`;
    return;
  }
  startPolling();
});

// ---- Result & Open WebUI Actions ----
$('btnCopyMission').addEventListener('click', async () => {
  if (!lastBatchResult?.antigravity_mission_md) return;
  await navigator.clipboard.writeText(lastBatchResult.antigravity_mission_md);
  $('runNotice').textContent = '✅ Skopiowano Misję Markdown dla Antigravity.';
});

$('btnOpenOwuiResult').addEventListener('click', async () => {
  const prompt = lastBatchResult?.open_webui_prompt || '';
  if (prompt) await navigator.clipboard.writeText(prompt).catch(() => undefined);
  switchTopTab('owui', buildOpenWebUiUrl(prompt));
});

$('btnOpenShopPage').addEventListener('click', () => {
  const base = (currentSettings.secondBrainUrl || 'http://127.0.0.1:18765').replace(/\/+$/, '');
  void chrome.tabs.create({ url: `${base}/shop` });
});

$('btnOwuiCopyPrompt').addEventListener('click', async () => {
  const prompt = lastBatchResult?.open_webui_prompt;
  if (!prompt) return;
  await navigator.clipboard.writeText(prompt);
});

$('btnOwuiRefresh').addEventListener('click', () => {
  const frame = $('owuiFrame') as HTMLIFrameElement;
  frame.src = frame.src || buildOpenWebUiUrl();
});

$('btnOwuiNewTab').addEventListener('click', () => {
  const frame = $('owuiFrame') as HTMLIFrameElement;
  void chrome.tabs.create({ url: frame.src || buildOpenWebUiUrl(lastBatchResult?.open_webui_prompt) });
});

// ---- Bootstrap ----
async function init(): Promise<void> {
  const sRes = await askBg<{ ok: boolean; settings?: any }>({ type: 'shop-get-settings' });
  if (sRes?.ok && sRes.settings) currentSettings = sRes.settings;

  await Promise.all([inspectActiveTab(), loadProfiles()]);

  const st = await askBg<{ ok: boolean; state?: any }>({ type: 'shop-run-status' });
  if (st?.ok && st.state) {
    if (st.state.lastResult) renderResults(st.state.lastResult);
    if (st.state.status === 'running' || st.state.status === 'submitting') {
      updateRunUi(st.state);
      startPolling();
    } else if (st.state.status === 'paused_captcha') {
      updateRunUi(st.state);
    }
  }
}

void init();

export {};
