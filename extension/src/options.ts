// Options page logic: Second Brain URL, host permissions, login/token, Open WebUI, and mic unlock.
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

function setStatus(id: string, msg: string, kind: 'ok' | 'err' | '' = ''): void {
  const el = $(id);
  el.textContent = msg;
  el.className = `status ${kind}`.trim();
}

function originPattern(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return `${u.origin}/*`;
  } catch {
    return null;
  }
}

async function ensureHostPermission(rawUrl: string): Promise<boolean> {
  const pattern = originPattern(rawUrl);
  if (!pattern) return false;
  const has = await chrome.permissions.contains({ origins: [pattern] });
  if (has) return true;
  return chrome.permissions.request({ origins: [pattern] });
}

async function loadOptions(): Promise<void> {
  const res = (await chrome.runtime.sendMessage({ type: 'shop-get-settings' })) as { ok: boolean; settings?: any };
  if (res?.ok && res.settings) {
    ($('secondBrainUrl') as HTMLInputElement).value = res.settings.secondBrainUrl || '';
    ($('authToken') as HTMLInputElement).value = res.settings.authToken || '';
    ($('openWebuiUrl') as HTMLInputElement).value = res.settings.openWebuiUrl || '';
    ($('openWebuiFolderId') as HTMLInputElement).value = res.settings.openWebuiFolderId || '';
  }

  const params = new URLSearchParams(location.search);
  if (params.get('setupMic') === '1') {
    $('micHint').textContent = 'Kliknij przycisk poniżej, aby zatwierdzić w Chrome dostęp do mikrofonu dla Side Panelu.';
  }
}

$('btnUnlockMic').addEventListener('click', async () => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    for (const track of stream.getTracks()) track.stop();
    setStatus('micStatus', '✅ Mikrofon odblokowany dla wtyczki — możesz wrócić do Panelu Bocznego.', 'ok');
  } catch (err) {
    setStatus('micStatus', `❌ Nie udało się odblokować mikrofonu: ${err instanceof Error ? err.message : String(err)}`, 'err');
  }
});

$('btnSaveAll').addEventListener('click', async () => {
  const secondBrainUrl = ($('secondBrainUrl') as HTMLInputElement).value.trim();
  const authToken = ($('authToken') as HTMLInputElement).value.trim();
  const openWebuiUrl = ($('openWebuiUrl') as HTMLInputElement).value.trim();
  const openWebuiFolderId = ($('openWebuiFolderId') as HTMLInputElement).value.trim();

  if (secondBrainUrl) await ensureHostPermission(secondBrainUrl).catch(() => false);
  const res = (await chrome.runtime.sendMessage({
    type: 'shop-save-settings',
    settings: { secondBrainUrl, authToken, openWebuiUrl, openWebuiFolderId },
  })) as { ok: boolean; error?: string };

  if (res?.ok) setStatus('saveStatus', '✅ Zapisano ustawienia.', 'ok');
  else setStatus('saveStatus', `❌ Błąd zapisu: ${res?.error || 'nieznany'}`, 'err');
});

$('btnLogin').addEventListener('click', async () => {
  const baseUrl = ($('secondBrainUrl') as HTMLInputElement).value.trim();
  const username = ($('loginUser') as HTMLInputElement).value.trim();
  const password = ($('loginPass') as HTMLInputElement).value;
  if (!baseUrl || !username || !password) {
    setStatus('connStatus', 'Podaj adres URL, login oraz hasło.', 'err');
    return;
  }
  try {
    const granted = await ensureHostPermission(baseUrl);
    if (!granted) {
      setStatus('connStatus', '❌ Odmówiono uprawnienia dostępu do hosta.', 'err');
      return;
    }
    const res = (await chrome.runtime.sendMessage({ type: 'shop-login', baseUrl, username, password })) as any;
    ($('loginPass') as HTMLInputElement).value = '';
    if (!res?.ok) {
      setStatus('connStatus', `❌ Błąd logowania: ${res?.error || 'nieznany'}`, 'err');
      return;
    }
    ($('authToken') as HTMLInputElement).value = res.settings?.authToken || '';
    setStatus('connStatus', `✅ Zalogowano jako ${res.user?.username || username} (${res.user?.role || ''}). Token zapisany.`, 'ok');
  } catch (err) {
    setStatus('connStatus', `❌ ${err instanceof Error ? err.message : String(err)}`, 'err');
  }
});

$('btnTestConn').addEventListener('click', async () => {
  const baseUrl = ($('secondBrainUrl') as HTMLInputElement).value.trim();
  const token = ($('authToken') as HTMLInputElement).value.trim();
  if (!baseUrl) {
    setStatus('connStatus', 'Podaj adres URL serwera Second Brain.', 'err');
    return;
  }
  try {
    const granted = await ensureHostPermission(baseUrl);
    if (!granted) {
      setStatus('connStatus', '❌ Odmówiono uprawnienia dostępu do hosta.', 'err');
      return;
    }
    await chrome.runtime.sendMessage({
      type: 'shop-save-settings',
      settings: { secondBrainUrl: baseUrl, authToken: token },
    });
    const res = (await chrome.runtime.sendMessage({ type: 'shop-test-connection', baseUrl, token })) as any;
    if (!res?.ok) {
      setStatus('connStatus', `❌ Połączenie nieudane: ${res?.error || 'brak odpowiedzi'}`, 'err');
      return;
    }
    setStatus('connStatus', `✅ Połączono! DB: ${res.health?.database || 'OK'} · Zapisane wzorce: ${res.profileCount}`, 'ok');
  } catch (err) {
    setStatus('connStatus', `❌ ${err instanceof Error ? err.message : String(err)}`, 'err');
  }
});

void loadOptions();

export {};
