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
import { getAuthDirForUser, loadBoundUserKey } from './config.js';
import { updateAutomationConfig } from './supabase.js';

function getCurrentAuthDir(): string {
  return getAuthDirForUser(loadBoundUserKey() || 'admin');
}

function normalizePhoneJid(jid: string | undefined | null): string {
  if (!jid) return '';
  // Converts "5511999999999:12@s.whatsapp.net" -> "5511999999999@s.whatsapp.net"
  const [userPart, serverPart] = jid.split('@');
  if (!userPart || !serverPart) return jid;
  const cleanUser = userPart.split(':')[0];
  return `${cleanUser}@${serverPart}`;
}

function extractMessageText(msg: WAMessage): string {
  // Unwrap nested Baileys message containers (deviceSentMessage, ephemeralMessage, viewOnce, edited)
  let current: proto.IMessage | null | undefined = msg.message;
  for (let depth = 0; depth < 5 && current; depth++) {
    if (current.deviceSentMessage?.message) {
      current = current.deviceSentMessage.message;
    } else if (current.ephemeralMessage?.message) {
      current = current.ephemeralMessage.message;
    } else if (current.viewOnceMessage?.message) {
      current = current.viewOnceMessage.message;
    } else if (current.viewOnceMessageV2?.message) {
      current = current.viewOnceMessageV2.message;
    } else if (current.editedMessage?.message) {
      current = current.editedMessage.message;
    } else {
      break;
    }
  }
  if (!current) return '';
  return (current.conversation || current.extendedTextMessage?.text || '').trim();
}

export class WhatsAppManager {
  private sock: WASocket | null = null;
  private isConnecting = false;
  private manualDisconnect = false;
  private sentBotMessageIds = new Set<string>();
  private sentMessagesStore = new Map<string, proto.IMessage>();
  private controlMessageHandler: ((text: string, fromJid: string) => Promise<void>) | null = null;
  private allowedControlJids = new Set<string>();
  private allowedControlLast8 = new Set<string>();
  private lastNotifyPhone: string | null = null;
  private lastPromptRemoteJid: string | null = null;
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
  private registerAllowedPhoneVariants(rawDigits: string, resolvedJid?: string): void {
    const clean = rawDigits.replace(/\D/g, '');
    if (!clean) return;
    const withCountry = clean.length === 10 || clean.length === 11 ? `55${clean}` : clean;
    this.allowedControlJids.add(`${withCountry}@s.whatsapp.net`);
    if (withCountry.length >= 8) {
      this.allowedControlLast8.add(withCountry.slice(-8));
    }
    // Brazilian 9th-digit variant (55 + DD + 9 + 8digits <-> 55 + DD + 8digits)
    if (withCountry.startsWith('55') && withCountry.length === 13 && withCountry[4] === '9') {
      const without9 = `${withCountry.slice(0, 4)}${withCountry.slice(5)}`;
      this.allowedControlJids.add(`${without9}@s.whatsapp.net`);
    } else if (withCountry.startsWith('55') && withCountry.length === 12) {
      const with9 = `${withCountry.slice(0, 4)}9${withCountry.slice(4)}`;
      this.allowedControlJids.add(`${with9}@s.whatsapp.net`);
    }
    if (resolvedJid) {
      this.allowedControlJids.add(normalizePhoneJid(resolvedJid));
    }
  }

  public async resolveControlJid(notifyPhone?: string | null): Promise<string> {
    const cleanDigits = (notifyPhone || '').replace(/\D/g, '');
    if (!cleanDigits) {
      const selfJid = this.getSelfJid();
      if (!selfJid) throw new Error('WhatsApp não conectado.');
      return selfJid;
    }

    this.lastNotifyPhone = cleanDigits;
    const withCountry =
      cleanDigits.length === 10 || cleanDigits.length === 11 ? `55${cleanDigits}` : cleanDigits;

    const cached = this.phoneToJidCache.get(withCountry);
    if (cached) {
      this.registerAllowedPhoneVariants(withCountry, cached);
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
    this.registerAllowedPhoneVariants(withCountry, resolved);
    return resolved;
  }

  public async syncNotifyPhone(notifyPhone?: string | null): Promise<void> {
    this.allowedControlJids.clear();
    this.allowedControlLast8.clear();
    const clean = (notifyPhone || '').replace(/\D/g, '');
    this.lastNotifyPhone = clean || null;
    if (clean.length >= 10) {
      this.registerAllowedPhoneVariants(clean);
      if (this.isConnected()) {
        await this.resolveControlJid(clean).catch(() => {});
      }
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

      const authDir = getCurrentAuthDir();
      fs.mkdirSync(authDir, { recursive: true });
      const { state, saveCreds } = await useMultiFileAuthState(authDir);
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
          if (this.lastNotifyPhone) {
            await this.syncNotifyPhone(this.lastNotifyPhone);
          }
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
              fs.rmSync(getCurrentAuthDir(), { recursive: true, force: true });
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
        const selfLid = normalizePhoneJid(
          (sock.user as { lid?: string } | undefined)?.lid ||
            (sock.authState?.creds?.me as { lid?: string } | undefined)?.lid
        );

        for (const msg of messages) {
          const msgId = msg.key.id;
          if (!msgId) continue;

          // Ignore messages sent by this bot itself
          if (this.sentBotMessageIds.has(msgId)) continue;

          const remoteJid = normalizePhoneJid(msg.key.remoteJid);
          if (!remoteJid || remoteJid.endsWith('@g.us') || remoteJid === 'status@broadcast') {
            continue;
          }

          const remoteJidAlt = normalizePhoneJid(
            (msg.key as { remoteJidAlt?: string }).remoteJidAlt
          );
          const candidateJids = [remoteJid, remoteJidAlt].filter(Boolean);

          const selfDigits = selfJid.split('@')[0]?.replace(/\D/g, '') || '';
          const selfLast8 = selfDigits.length >= 8 ? selfDigits.slice(-8) : '';

          const isSelfChat = candidateJids.some((jid) => {
            if (jid === selfJid || (Boolean(selfLid) && jid === selfLid)) return true;
            const digits = jid.split('@')[0]?.replace(/\D/g, '') || '';
            return Boolean(selfLast8) && digits.length >= 8 && digits.slice(-8) === selfLast8;
          });

          const isAllowedByJid = candidateJids.some((jid) => this.allowedControlJids.has(jid));
          const isAllowedByLast8 = candidateJids.some((jid) => {
            const digits = jid.split('@')[0]?.replace(/\D/g, '') || '';
            return digits.length >= 8 && this.allowedControlLast8.has(digits.slice(-8));
          });
          const isSamePromptChat = Boolean(
            this.lastPromptRemoteJid && candidateJids.includes(this.lastPromptRemoteJid)
          );

          // Check if user replied directly (quoted) to one of the bot's messages
          const quotedId =
            msg.message?.extendedTextMessage?.contextInfo?.stanzaId ||
            msg.message?.deviceSentMessage?.message?.extendedTextMessage?.contextInfo?.stanzaId ||
            msg.message?.ephemeralMessage?.message?.extendedTextMessage?.contextInfo?.stanzaId;
          const isReplyToBot = Boolean(quotedId && this.sentBotMessageIds.has(quotedId));

          const text = extractMessageText(msg);
          if (!text) continue;

          // Safe fallback for WhatsApp Web/Desktop self-chat delivered as @lid when creds.me.lid is absent:
          // only accepts messages sent by the user themselves (fromMe=true) that are strictly a 1-2 digit number
          const isSelfLidNumericReply =
            Boolean(msg.key.fromMe) &&
            remoteJid.endsWith('@lid') &&
            /^\d{1,2}$/.test(text);

          if (
            !isSelfChat &&
            !isAllowedByJid &&
            !isAllowedByLast8 &&
            !isSamePromptChat &&
            !isReplyToBot &&
            !isSelfLidNumericReply
          ) {
            continue;
          }

          console.log(
            `[whatsapp] Mensagem de controle recebida (jid=${remoteJid}, alt=${remoteJidAlt || '-'}, fromMe=${Boolean(msg.key.fromMe)}): "${text}"`
          );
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
        fs.rmSync(getCurrentAuthDir(), { recursive: true, force: true });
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
    this.lastPromptRemoteJid = normalizePhoneJid(sent?.key?.remoteJid || targetJid);
    this.trackBotMessage(sent);
  }

  public async sendImage(
    jid: string,
    pngBuffer: Buffer,
    caption: string,
    meta?: { width?: number; height?: number; jpegThumbnail?: string }
  ): Promise<void> {
    if (!this.sock || !this.isConnected()) {
      throw new Error('WhatsApp não conectado para enviar imagem.');
    }
    const sent = await this.sock.sendMessage(jid, {
      image: pngBuffer,
      mimetype: 'image/png',
      caption,
      width: meta?.width,
      height: meta?.height,
      jpegThumbnail: meta?.jpegThumbnail,
    });
    this.trackBotMessage(sent);
  }
}
