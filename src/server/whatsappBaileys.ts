import fs from 'fs';
import path from 'path';
import pino from 'pino';
import QRCode from 'qrcode';
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
  type WASocket,
} from '@whiskeysockets/baileys';

export type WaConnectionState = 'disconnected' | 'connecting' | 'qr' | 'connected';

export interface WaStatusSnapshot {
  status: WaConnectionState;
  qrDataUrl: string | null;
  pairingCode: string | null;
  phone: string | null;
  name: string | null;
  lastError: string | null;
}

export interface IncomingDoctorReply {
  id: string;
  from: string;
  text: string;
  timestamp: string;
}

const AUTH_DIR = path.resolve(process.cwd(), 'data/wa-baileys');
const REPLIES_FILE = path.resolve(process.cwd(), 'data/wa-replies.json');

let sock: WASocket | null = null;
let starting = false;
let state: WaStatusSnapshot = {
  status: 'disconnected',
  qrDataUrl: null,
  pairingCode: null,
  phone: null,
  name: null,
  lastError: null,
};
let repliesCache: IncomingDoctorReply[] = [];

function loadRepliesFromDisk() {
  try {
    if (fs.existsSync(REPLIES_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(REPLIES_FILE, 'utf8'));
      if (Array.isArray(parsed)) repliesCache = parsed.slice(-100);
    }
  } catch {
    repliesCache = [];
  }
}

function saveRepliesToDisk() {
  try {
    fs.mkdirSync(path.dirname(REPLIES_FILE), { recursive: true });
    fs.writeFileSync(REPLIES_FILE, JSON.stringify(repliesCache.slice(-100), null, 2));
  } catch {
    // ignore disk errors
  }
}

export function normalizeWaDigits(raw: string): string {
  const digits = String(raw || '').replace(/\D+/g, '');
  if (!digits) return '';
  if (digits.length === 10 && digits.startsWith('9')) return `977${digits}`;
  if (digits.startsWith('00')) return digits.slice(2);
  return digits;
}

function extractMessageText(message: any): string {
  if (!message) return '';
  return (
    message.conversation ||
    message.extendedTextMessage?.text ||
    message.imageMessage?.caption ||
    message.videoMessage?.caption ||
    ''
  ).trim();
}

export function getWaStatus(): WaStatusSnapshot {
  return { ...state };
}

export function getIncomingDoctorReplies(): IncomingDoctorReply[] {
  return [...repliesCache].reverse();
}

export async function connectWhatsApp(options?: { pairingPhone?: string }): Promise<WaStatusSnapshot> {
  if (state.status === 'connected' && sock) {
    return getWaStatus();
  }
  if (starting) {
    return getWaStatus();
  }

  starting = true;
  state = {
    ...state,
    status: 'connecting',
    lastError: null,
    pairingCode: null,
  };

  try {
    fs.mkdirSync(AUTH_DIR, { recursive: true });
    const { state: authState, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    let version: [number, number, number] | undefined;
    try {
      const fetched = await fetchLatestBaileysVersion();
      version = fetched.version;
    } catch {
      // use default bundled version
    }

    const logger = pino({ level: 'silent' });
    const newSock = makeWASocket({
      version,
      auth: authState,
      logger: logger as any,
      printQRInTerminal: false,
      browser: ['SwasthyaSathi', 'Chrome', '124.0.0'],
      syncFullHistory: false,
      markOnlineOnConnect: false,
    });

    sock = newSock;
    newSock.ev.on('creds.update', saveCreds);

    newSock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        try {
          const qrPng = await QRCode.toDataURL(qr, {
            width: 280,
            margin: 2,
            color: { dark: '#1d1d1f', light: '#ffffff' },
          });
          state = {
            ...state,
            status: 'qr',
            qrDataUrl: qrPng,
            lastError: null,
          };
        } catch (err) {
          state = {
            ...state,
            status: 'qr',
            lastError: err instanceof Error ? err.message : 'Could not render QR code',
          };
        }
      }

      if (connection === 'open') {
        const userJid = newSock.user?.id || '';
        const phone = userJid.split(':')[0]?.split('@')[0] || null;
        state = {
          status: 'connected',
          qrDataUrl: null,
          pairingCode: null,
          phone,
          name: newSock.user?.name || null,
          lastError: null,
        };
      }

      if (connection === 'close') {
        const statusCode = (lastDisconnect?.error as any)?.output?.statusCode;
        const loggedOut = statusCode === DisconnectReason.loggedOut;
        sock = null;

        if (loggedOut) {
          try {
            fs.rmSync(AUTH_DIR, { recursive: true, force: true });
          } catch {
            // ignore
          }
          state = {
            status: 'disconnected',
            qrDataUrl: null,
            pairingCode: null,
            phone: null,
            name: null,
            lastError: 'WhatsApp was logged out. Scan the QR again to reconnect.',
          };
        } else {
          const errMsg = (lastDisconnect?.error as Error)?.message || 'Connection closed';
          state = {
            ...state,
            status: 'disconnected',
            qrDataUrl: null,
            lastError: errMsg.includes('Connection Failure')
              ? 'WhatsApp connection dropped. Tap Connect to retry.'
              : null,
          };
          // Auto-reconnect if we already had registered credentials
          if (authState.creds?.registered && statusCode !== DisconnectReason.restartRequired) {
            setTimeout(() => {
              void connectWhatsApp();
            }, 3500);
          } else if (statusCode === DisconnectReason.restartRequired) {
            setTimeout(() => {
              void connectWhatsApp();
            }, 800);
          }
        }
      }
    });

    newSock.ev.on('messages.upsert', ({ messages, type }) => {
      if (type !== 'notify') return;
      for (const msg of messages) {
        if (!msg.message || msg.key.fromMe) continue;
        const remoteJid = msg.key.remoteJid || '';
        if (!remoteJid.endsWith('@s.whatsapp.net')) continue;
        const text = extractMessageText(msg.message);
        if (!text) continue;
        const fromDigits = remoteJid.replace('@s.whatsapp.net', '');
        const entry: IncomingDoctorReply = {
          id: msg.key.id || `wa-${Date.now()}`,
          from: fromDigits,
          text: text.slice(0, 1500),
          timestamp: new Date().toISOString(),
        };
        if (!repliesCache.some((r) => r.id === entry.id)) {
          repliesCache.push(entry);
          saveRepliesToDisk();
        }
      }
    });

    // Optional 8-digit Pairing Code mode if user provided their phone number
    const cleanPhone = normalizeWaDigits(options?.pairingPhone || '');
    if (cleanPhone && !authState.creds.registered) {
      await new Promise((r) => setTimeout(r, 1500));
      if (sock === newSock) {
        try {
          const code = await newSock.requestPairingCode(cleanPhone);
          const formatted = code.match(/.{1,4}/g)?.join('-') || code;
          state = {
            ...state,
            pairingCode: formatted,
            status: 'qr',
            lastError: null,
          };
        } catch (err) {
          state = {
            ...state,
            lastError: err instanceof Error ? err.message : 'Could not generate pairing code.',
          };
        }
      }
    }
  } catch (err) {
    sock = null;
    state = {
      status: 'disconnected',
      qrDataUrl: null,
      pairingCode: null,
      phone: null,
      name: null,
      lastError: err instanceof Error ? err.message : 'Failed to start WhatsApp client.',
    };
  } finally {
    starting = false;
  }

  return getWaStatus();
}

export async function disconnectWhatsApp(): Promise<WaStatusSnapshot> {
  try {
    if (sock) {
      await sock.logout().catch(() => {});
      sock.end(undefined);
      sock = null;
    }
  } catch {
    sock = null;
  }
  try {
    fs.rmSync(AUTH_DIR, { recursive: true, force: true });
  } catch {
    // ignore
  }
  state = {
    status: 'disconnected',
    qrDataUrl: null,
    pairingCode: null,
    phone: null,
    name: null,
    lastError: null,
  };
  return getWaStatus();
}

export async function sendWhatsAppMessage(
  toRaw: string,
  text: string,
): Promise<{ ok: boolean; id?: string; jid?: string; error?: string; fallbackUrl?: string }> {
  const digits = normalizeWaDigits(toRaw);
  if (!digits || digits.length < 8) {
    return { ok: false, error: 'Please save a valid doctor WhatsApp number (include country code, e.g. +977).' };
  }
  const cleanText = String(text || '').trim();
  if (!cleanText) {
    return { ok: false, error: 'Message text cannot be empty.' };
  }
  const fallbackUrl = `https://wa.me/${digits}?text=${encodeURIComponent(cleanText)}`;

  if (!sock || state.status !== 'connected') {
    return {
      ok: false,
      error: 'WhatsApp is not linked yet. Scan the QR code in WhatsApp link or send via WhatsApp app.',
      fallbackUrl,
    };
  }

  try {
    const jid = `${digits}@s.whatsapp.net`;
    const sent = await sock.sendMessage(jid, { text: cleanText });
    return { ok: true, id: sent?.key?.id || `wa-${Date.now()}`, jid };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to send over WhatsApp.',
      fallbackUrl,
    };
  }
}

export function resumeWhatsAppIfSaved() {
  loadRepliesFromDisk();
  try {
    const credsFile = path.join(AUTH_DIR, 'creds.json');
    if (fs.existsSync(credsFile)) {
      const raw = JSON.parse(fs.readFileSync(credsFile, 'utf8'));
      if (raw?.registered) {
        void connectWhatsApp();
      }
    }
  } catch {
    // ignore corrupt credentials file
  }
}
