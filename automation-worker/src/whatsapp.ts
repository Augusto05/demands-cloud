import fs from 'node:fs';
import path from 'node:path';
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
  type proto,
  type WASocket,
  type WAMessage,
} from '@whiskeysockets/baileys';
import { Boom } from '@hapi/boom';
import pino from 'pino';
import QRCode from 'qrcode';
import { DATA_DIR } from './config.js';
import { updateAutomationConfig } from './supabase.js';

const AUTH_DIR = path.join(DATA_DIR, 'auth_info_baileys');

function normalizePhoneJid(jid: string | undefined | null): string {
  if (!jid) return '';
  // Converts "5511999999999:12@s.whatsapp.net" -> "5511999999999@s.whatsapp.net"
  const [userPart, serverPart] = jid.split('@');
  if (!userPart || !serverPart) return jid;
  const cleanUser = userPart.split(':')[0];
  return `${cleanUser}@${serverPart}`;
}

function extractMessageText(msg: WAMessage): string {
  const m = msg.message;
  if (!m) return '';
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.ephemeralMessage?.message?.conversation ||
    m.ephemeralMessage?.message?.extendedTextMessage?.text ||
    ''
  ).trim();
}

export class WhatsAppManager {
  private sock: WASocket | null = null;
  private isConnecting = false;
  private manualDisconnect = false;
  private sentBotMessageIds = new Set<string>();
  private sentMessagesStore = new Map<string, proto.IMessage>();
  private controlMessageHandler: ((text: string, fromJid: string) => Promise<void>) | null = null;
  private allowedControlJids = new Set<string>();
  private phoneToJidCache = new Map<string, string>();

  public onControlMessage(handler: (text: string, fromJid: string) => Promise<void>): void {
    this.controlMessageHandler = handler;
  }

  public isConnected(): boolean {
    return Boolean(this.sock && this.sock.user);
  }

  public getSelfJid(): string | null {
    if (!this.sock?.user?.id) return null;
    return normalizePhoneJid(this.sock.user.id);
  }

  /**
   * Resolves a configured phone number (e.g. "11999999999" or "+55 11 99999-9999")
   * to its exact WhatsApp JID via `onWhatsApp`, falling back to self-chat if empty.
   */
  public async resolveControlJid(notifyPhone?: string | null): Promise<string> {
    const cleanDigits = (notifyPhone || '').replace(/\D/g, '');
    if (!cleanDigits) {
      const selfJid = this.getSelfJid();
      if (!selfJid) throw new Error('WhatsApp não conectado.');
      return selfJid;
    }

    const withCountry =
      cleanDigits.length === 10 || cleanDigits.length === 11 ? `55${cleanDigits}` : cleanDigits;

    const cached = this.phoneToJidCache.get(withCountry);
    if (cached) {
      this.allowedControlJids.add(cached);
      return cached;
    }

    let resolved = `${withCountry}@s.whatsapp.net`;
    if (this.sock) {
      try {
        const results = await this.sock.onWhatsApp(withCountry);
        const match = Array.isArray(results) ? results.find((r) => r.exists && r.jid) : null;
        if (match?.jid) {
          resolved = normalizePhoneJid(match.jid);
        }
      } catch (err) {
        console.warn('[whatsapp] Aviso ao resolver número no WhatsApp:', err);
      }
    }

    this.phoneToJidCache.set(withCountry, resolved);
    this.allowedControlJids.add(resolved);
    return resolved;
  }

  public async syncNotifyPhone(notifyPhone?: string | null): Promise<void> {
    this.allowedControlJids.clear();
    if (notifyPhone && notifyPhone.replace(/\D/g, '').length >= 10 && this.isConnected()) {
      await this.resolveControlJid(notifyPhone).catch(() => {});
    }
  }

  public async connect(): Promise<void> {
    if (this.isConnecting || this.isConnected()) return;
    this.isConnecting = true;
    this.manualDisconnect = false;

    try {
      await updateAutomationConfig({
        whatsapp_status: 'connecting',
        whatsapp_qr_code: null,
      });

      fs.mkdirSync(AUTH_DIR, { recursive: true });
      const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
      const { version } = await fetchLatestBaileysVersion();

      const sock = makeWASocket({
        version,
        auth: state,
        logger: pino({ level: 'silent' }),
        printQRInTerminal: false,
        browser: ['Demands Siscom HxH', 'Chrome', '1.0.0'],
        syncFullHistory: false,
        getMessage: async (key) => {
          if (!key.id) return undefined;
          return this.sentMessagesStore.get(key.id);
        },
      });

      this.sock = sock;

      sock.ev.on('creds.update', saveCreds);

      sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          try {
            const qrDataUrl = await QRCode.toDataURL(qr, { width: 320, margin: 2 });
            await updateAutomationConfig({
              whatsapp_status: 'qr_pending',
              whatsapp_qr_code: qrDataUrl,
            });
            console.log('[whatsapp] QR Code gerado e sincronizado com o Demands.');
          } catch (err) {
            console.error('[whatsapp] Erro ao gerar QR DataURL:', err);
          }
        }

        if (connection === 'open') {
          this.isConnecting = false;
          const selfJid = normalizePhoneJid(sock.user?.id);
          const phone = selfJid.split('@')[0] || null;
          const name = sock.user?.name || null;

          console.log(`[whatsapp] Conectado como ${name || phone} (${selfJid})`);
          await updateAutomationConfig({
            whatsapp_status: 'connected',
            whatsapp_qr_code: null,
            whatsapp_phone: phone,
            whatsapp_name: name,
          });

          await this.refreshGroups();
        }

        if (connection === 'close') {
          this.isConnecting = false;
          const statusCode = (lastDisconnect?.error as Boom)?.output?.statusCode;
          const loggedOut = statusCode === DisconnectReason.loggedOut;
          const replaced = statusCode === DisconnectReason.connectionReplaced;

          console.log(`[whatsapp] Conexão encerrada (statusCode=${statusCode}, loggedOut=${loggedOut})`);
          this.sock = null;

          if (replaced) {
            console.warn('[whatsapp] Sessão substituída por outra instância (440). Aguardando sem reconectar em loop.');
            return;
          }

          if (loggedOut || this.manualDisconnect) {
            if (loggedOut) {
              fs.rmSync(AUTH_DIR, { recursive: true, force: true });
            }
            await updateAutomationConfig({
              whatsapp_status: 'disconnected',
              whatsapp_qr_code: null,
              whatsapp_phone: null,
              whatsapp_name: null,
            });
          } else {
            await updateAutomationConfig({
              whatsapp_status: 'connecting',
              whatsapp_qr_code: null,
            });
            setTimeout(() => {
              this.connect().catch((e) => console.error('[whatsapp] Erro ao reconectar:', e));
            }, 4000);
          }
        }
      });

      sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify') return;
        const selfJid = normalizePhoneJid(sock.user?.id);
        const selfLid = normalizePhoneJid((sock.user as { lid?: string } | undefined)?.lid);

        for (const msg of messages) {
          const msgId = msg.key.id;
          if (!msgId) continue;

          // Ignore messages sent by this bot itself
          if (this.sentBotMessageIds.has(msgId)) continue;

          const remoteJid = normalizePhoneJid(msg.key.remoteJid);
          const isSelfChat =
            remoteJid === selfJid || (Boolean(selfLid) && remoteJid === selfLid);
          const isAllowedContact = this.allowedControlJids.has(remoteJid);

          if (!isSelfChat && !isAllowedContact) continue;

          const text = extractMessageText(msg);
          if (!text) continue;

          console.log(`[whatsapp] Mensagem de controle recebida (${remoteJid}): "${text}"`);
          if (this.controlMessageHandler) {
            try {
              await this.controlMessageHandler(text, remoteJid);
            } catch (err) {
              console.error('[whatsapp] Erro no handler de mensagem de controle:', err);
            }
          }
        }
      });
    } catch (err) {
      this.isConnecting = false;
      console.error('[whatsapp] Erro ao iniciar conexão:', err);
      await updateAutomationConfig({
        whatsapp_status: 'disconnected',
        whatsapp_qr_code: null,
      });
    }
  }

  public async disconnect(clearSession = true): Promise<void> {
    this.manualDisconnect = true;
    try {
      if (this.sock) {
        if (clearSession) {
          await this.sock.logout().catch(() => {});
        }
        this.sock.end(undefined);
        this.sock = null;
      }
    } finally {
      if (clearSession) {
        fs.rmSync(AUTH_DIR, { recursive: true, force: true });
      }
      await updateAutomationConfig({
        whatsapp_status: 'disconnected',
        whatsapp_qr_code: null,
        whatsapp_phone: null,
        whatsapp_name: null,
      });
    }
  }

  public async refreshGroups(): Promise<Array<{ jid: string; name: string; participantsCount: number }>> {
    if (!this.sock || !this.isConnected()) return [];
    try {
      const groupsMap = await this.sock.groupFetchAllParticipating();
      const groups = Object.values(groupsMap)
        .map((g) => ({
          jid: g.id,
          name: g.subject || g.id,
          participantsCount: g.participants?.length || 0,
        }))
        .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));

      await updateAutomationConfig({ available_groups: groups });
      console.log(`[whatsapp] ${groups.length} grupos sincronizados com o Demands.`);
      return groups;
    } catch (err) {
      console.error('[whatsapp] Erro ao listar grupos:', err);
      return [];
    }
  }

  private trackBotMessage(sent: WAMessage | undefined): void {
    const id = sent?.key?.id;
    if (!id) return;
    this.sentBotMessageIds.add(id);
    if (sent?.message) {
      this.sentMessagesStore.set(id, sent.message);
      if (this.sentMessagesStore.size > 100) {
        const firstKey = this.sentMessagesStore.keys().next().value;
        if (firstKey) this.sentMessagesStore.delete(firstKey);
      }
    }
    // Keep Set bounded
    if (this.sentBotMessageIds.size > 200) {
      const first = this.sentBotMessageIds.values().next().value;
      if (first) this.sentBotMessageIds.delete(first);
    }
  }

  public async sendControlMessage(text: string, notifyPhone?: string | null): Promise<void> {
    if (!this.sock || !this.isConnected()) {
      throw new Error('WhatsApp não conectado para enviar mensagem.');
    }
    const targetJid = await this.resolveControlJid(notifyPhone);
    const sent = await this.sock.sendMessage(targetJid, { text });
    this.trackBotMessage(sent);
  }

  public async sendImage(jid: string, pngBuffer: Buffer, caption: string): Promise<void> {
    if (!this.sock || !this.isConnected()) {
      throw new Error('WhatsApp não conectado para enviar imagem.');
    }
    const sent = await this.sock.sendMessage(jid, {
      image: pngBuffer,
      mimetype: 'image/png',
      caption,
    });
    this.trackBotMessage(sent);
  }
}
