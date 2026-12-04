import React, { useEffect, useState, useCallback } from 'react';
import {
  Bot,
  X,
  QrCode,
  Wifi,
  WifiOff,
  RefreshCw,
  Send,
  Play,
  CheckCircle2,
  Clock,
  AlertTriangle,
  Power,
  Download,
  KeyRound,
  ChevronDown,
  ChevronUp,
  Users,
  Save,
  Loader2,
  SkipForward,
} from 'lucide-react';
import {
  SiscomAutomationConfig,
  SiscomAutomationRun,
  DEFAULT_DOWNLOAD_WIN_URL,
  DEFAULT_DOWNLOAD_MAC_URL,
  fetchAutomationConfig,
  fetchAutomationRuns,
  updateAutomationSettings,
  sendWorkerCommand,
  subscribeAutomationRealtime,
  isWorkerOnline,
} from '../services/siscomAutomationService';

interface SiscomAutomationModalProps {
  isOpen: boolean;
  onClose: () => void;
  selectedDate: string; // YYYY-MM-DD
  onDataSynced?: () => void;
}

const STATUS_META: Record<
  SiscomAutomationRun['status'],
  { label: string; badgeClass: string; icon: React.ReactNode }
> = {
  scraping: {
    label: 'Coletando portais',
    badgeClass: 'bg-sky-500/15 text-sky-400 border-sky-500/30',
    icon: <Loader2 className="w-3.5 h-3.5 animate-spin" />,
  },
  awaiting_accounts: {
    label: 'Aguardando contas (WhatsApp)',
    badgeClass: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
    icon: <Clock className="w-3.5 h-3.5" />,
  },
  sending: {
    label: 'Enviando PNG',
    badgeClass: 'bg-indigo-500/15 text-indigo-400 border-indigo-500/30',
    icon: <Loader2 className="w-3.5 h-3.5 animate-spin" />,
  },
  sent: {
    label: 'Enviado no grupo',
    badgeClass: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
    icon: <CheckCircle2 className="w-3.5 h-3.5" />,
  },
  skipped_zero: {
    label: 'Encerrado (0 transf.)',
    badgeClass: 'bg-slate-500/15 text-slate-400 border-slate-500/30',
    icon: <SkipForward className="w-3.5 h-3.5" />,
  },
  error: {
    label: 'Erro',
    badgeClass: 'bg-rose-500/15 text-rose-400 border-rose-500/30',
    icon: <AlertTriangle className="w-3.5 h-3.5" />,
  },
};

export const SiscomAutomationModal: React.FC<SiscomAutomationModalProps> = ({
  isOpen,
  onClose,
  selectedDate,
  onDataSynced,
}) => {
  const [config, setConfig] = useState<SiscomAutomationConfig | null>(null);
  const [runs, setRuns] = useState<SiscomAutomationRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [commandBusy, setCommandBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Editable form state
  const [targetGroupJid, setTargetGroupJid] = useState('');
  const [startHour, setStartHour] = useState(9);
  const [endHour, setEndHour] = useState(18);
  const [minuteOffset, setMinuteOffset] = useState(15);
  const [reminderMinutes, setReminderMinutes] = useState(15);
  const [manualHour, setManualHour] = useState(() => {
    const h = new Date().getHours() - 1;
    return Math.max(8, Math.min(17, h));
  });

  // Portal credentials (stored in Supabase so .exe needs zero .env)
  const [showPortals, setShowPortals] = useState(false);
  const [sinergyUser, setSinergyUser] = useState('');
  const [sinergyPass, setSinergyPass] = useState('');
  const [sinergyOffice, setSinergyOffice] = useState('siscom');
  const [lemitvoxUser, setLemitvoxUser] = useState('');
  const [lemitvoxPass, setLemitvoxPass] = useState('');
  const [lemitvoxCampaign, setLemitvoxCampaign] = useState('AGV');
  const [savingPortals, setSavingPortals] = useState(false);

  const showToast = (msg: string) => {
    setFeedback(msg);
    setTimeout(() => setFeedback(null), 4000);
  };

  const loadAll = useCallback(async () => {
    const [cfg, runList] = await Promise.all([
      fetchAutomationConfig(),
      fetchAutomationRuns(selectedDate),
    ]);
    if (cfg) {
      setConfig(cfg);
      setTargetGroupJid(cfg.target_group_jid || '');
      setStartHour(cfg.schedule_start_hour ?? 9);
      setEndHour(cfg.schedule_end_hour ?? 18);
      setMinuteOffset(cfg.minute_offset ?? 15);
      setReminderMinutes(cfg.reminder_minutes ?? 15);
      setSinergyUser(cfg.sinergytech_user || '');
      setSinergyPass(cfg.sinergytech_pass || '');
      setSinergyOffice(cfg.sinergytech_office || 'siscom');
      setLemitvoxUser(cfg.lemitvox_user || '');
      setLemitvoxPass(cfg.lemitvox_pass || '');
      setLemitvoxCampaign(cfg.lemitvox_campaign || 'AGV');
    }
    setRuns(runList);
    setLoading(false);
  }, [selectedDate]);

  useEffect(() => {
    if (!isOpen) return;
    setLoading(true);
    loadAll();

    const unsubscribe = subscribeAutomationRealtime({
      onConfigChange: (nextCfg) => {
        setConfig(nextCfg);
        setCommandBusy(null);
      },
      onRunsChange: async () => {
        const updated = await fetchAutomationRuns(selectedDate);
        setRuns(updated);
        if (updated.some((r) => r.status === 'sent')) {
          onDataSynced?.();
        }
      },
    });

    // Periodic refresh for worker heartbeat indicator
    const pollId = setInterval(() => {
      fetchAutomationConfig().then((cfg) => {
        if (cfg) setConfig(cfg);
      });
    }, 15000);

    return () => {
      unsubscribe();
      clearInterval(pollId);
    };
  }, [isOpen, selectedDate, loadAll, onDataSynced]);

  if (!isOpen) return null;

  const workerOnline = isWorkerOnline(config?.worker_last_heartbeat);
  const waStatus = config?.whatsapp_status || 'disconnected';
  const groups = Array.isArray(config?.available_groups) ? config.available_groups : [];

  const handleToggleEnabled = async () => {
    if (!config) return;
    const next = !config.enabled;
    setConfig({ ...config, enabled: next });
    const ok = await updateAutomationSettings({ enabled: next });
    showToast(ok ? (next ? 'Automação HxH ativada!' : 'Automação HxH pausada.') : 'Erro ao atualizar status.');
  };

  const handleSaveSettings = async () => {
    setSaving(true);
    const selectedGroup = groups.find((g) => g.jid === targetGroupJid);
    const ok = await updateAutomationSettings({
      target_group_jid: targetGroupJid || null,
      target_group_name: selectedGroup?.name || config?.target_group_name || null,
      schedule_start_hour: startHour,
      schedule_end_hour: endHour,
      minute_offset: minuteOffset,
      reminder_minutes: reminderMinutes,
    });
    setSaving(false);
    showToast(ok ? 'Configurações salvas no Supabase!' : 'Erro ao salvar configurações.');
  };

  const handleSavePortals = async () => {
    setSavingPortals(true);
    const ok = await updateAutomationSettings({
      sinergytech_user: sinergyUser.trim(),
      sinergytech_pass: sinergyPass,
      sinergytech_office: sinergyOffice.trim() || 'siscom',
      lemitvox_user: lemitvoxUser.trim(),
      lemitvox_pass: lemitvoxPass,
      lemitvox_campaign: lemitvoxCampaign.trim() || 'AGV',
    });
    setSavingPortals(false);
    showToast(ok ? 'Credenciais dos portais salvas no Supabase!' : 'Erro ao salvar credenciais.');
  };

  const handleCommand = async (cmd: string, label: string) => {
    setCommandBusy(cmd);
    const ok = await sendWorkerCommand(cmd);
    if (!ok) {
      setCommandBusy(null);
      showToast(`Erro ao enviar comando "${label}".`);
    } else {
      showToast(`Comando "${label}" enviado ao worker.`);
      setTimeout(() => setCommandBusy(null), 6000);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-4xl max-h-[90vh] overflow-y-auto rounded-2xl bg-[#101010] border border-[#262626] shadow-2xl text-slate-200">
        {/* Header */}
        <div className="sticky top-0 z-10 flex items-center justify-between px-6 py-4 bg-[#101010]/95 backdrop-blur border-b border-[#222222]">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
              <Bot className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-black text-white tracking-wide flex items-center gap-2">
                Automação Hora a Hora — Siscom
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                    workerOnline
                      ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                      : 'bg-rose-500/15 text-rose-400 border-rose-500/30'
                  }`}
                >
                  <span
                    className={`w-2 h-2 rounded-full ${
                      workerOnline ? 'bg-emerald-400 animate-pulse' : 'bg-rose-400'
                    }`}
                  />
                  {workerOnline ? 'Worker Online' : 'Worker Offline'}
                </span>
              </h2>
              <p className="text-xs text-slate-400">
                Coleta automática Sinergytech + Lemitvox → Pergunta contas no WhatsApp → Envia PNG no grupo
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={handleToggleEnabled}
              disabled={loading}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-extrabold border transition-all flex items-center gap-1.5 cursor-pointer ${
                config?.enabled
                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40 hover:bg-emerald-500/30'
                  : 'bg-[#1a1a1a] text-slate-400 border-[#2e2e2e] hover:text-white'
              }`}
            >
              <Power className="w-3.5 h-3.5" />
              {config?.enabled ? 'Automação ATIVA' : 'Automação PAUSADA'}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl bg-[#181818] hover:bg-[#242424] text-slate-400 hover:text-white transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Toast feedback */}
        {feedback && (
          <div className="mx-6 mt-4 px-4 py-2.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-semibold">
            {feedback}
          </div>
        )}

        {/* Offline worker banner with 1-click installer downloads */}
        {!loading && !workerOnline && (
          <div className="mx-6 mt-4 p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <p className="text-xs font-extrabold text-amber-300 flex items-center gap-2">
                  <Download className="w-4 h-4 shrink-0" />
                  Aplicativo da Automação não detectado neste computador
                </p>
                <p className="text-[11px] text-amber-100/80">
                  Baixe e abra 1 única vez. Ele se configura sozinho em segundo plano sempre que o PC ligar — sem terminal e sem arquivos extras.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <a
                  href={config?.download_win_url || DEFAULT_DOWNLOAD_WIN_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3.5 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-black inline-flex items-center gap-1.5 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  Baixar Windows (.exe)
                </a>
                <a
                  href={config?.download_mac_url || DEFAULT_DOWNLOAD_MAC_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3.5 py-2 rounded-xl bg-[#1f1f1f] hover:bg-[#2a2a2a] border border-amber-500/40 text-amber-200 text-xs font-bold inline-flex items-center gap-1.5 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  Baixar Mac (.zip)
                </a>
              </div>
            </div>
            <p className="text-[10.5px] text-amber-200/70">
              Dica: na 1ª vez no Windows, se aparecer o aviso azul de proteção, clique em <strong>Mais informações → Executar assim mesmo</strong>.
            </p>
          </div>
        )}

        <div className="p-6 space-y-6">
          {/* Top Grid: WhatsApp Connection + Schedule Config */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Card 1: WhatsApp Connection */}
            <div className="p-5 rounded-2xl bg-[#151515] border border-[#242424] space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-300 flex items-center gap-2">
                  <QrCode className="w-4 h-4 text-emerald-400" />
                  Conexão WhatsApp Web
                </h3>
                <span
                  className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${
                    waStatus === 'connected'
                      ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                      : waStatus === 'qr_pending'
                        ? 'bg-amber-500/15 text-amber-400 border-amber-500/30'
                        : 'bg-slate-500/15 text-slate-400 border-slate-500/30'
                  }`}
                >
                  {waStatus === 'connected'
                    ? 'Conectado'
                    : waStatus === 'qr_pending'
                      ? 'Escaneie o QR Code'
                      : waStatus === 'connecting'
                        ? 'Conectando...'
                        : 'Desconectado'}
                </span>
              </div>

              {waStatus === 'connected' ? (
                <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/25 space-y-3">
                  <div className="flex items-center gap-3">
                    <Wifi className="w-5 h-5 text-emerald-400 shrink-0" />
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-white truncate">
                        {config?.whatsapp_name || 'WhatsApp Conectado'}
                      </p>
                      <p className="text-xs text-emerald-300/80 font-mono">
                        +{config?.whatsapp_phone}
                      </p>
                    </div>
                  </div>
                  <p className="text-[11px] text-slate-400">
                    A pergunta de <strong>Contas Abertas</strong> será enviada na conversa pessoal (<em>Você</em>) deste número.
                  </p>
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => handleCommand('refresh_groups', 'Atualizar Grupos')}
                      disabled={!workerOnline || commandBusy !== null}
                      className="px-3 py-1.5 rounded-lg bg-[#1f1f1f] hover:bg-[#2a2a2a] border border-[#303030] text-xs font-bold text-slate-200 flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${commandBusy === 'refresh_groups' ? 'animate-spin' : ''}`} />
                      Atualizar Grupos
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCommand('disconnect', 'Desconectar WhatsApp')}
                      disabled={!workerOnline || commandBusy !== null}
                      className="px-3 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-xs font-bold text-rose-300 flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                    >
                      <WifiOff className="w-3.5 h-3.5" />
                      Desconectar
                    </button>
                  </div>
                </div>
              ) : waStatus === 'qr_pending' && config?.whatsapp_qr_code ? (
                <div className="flex flex-col items-center justify-center p-4 rounded-xl bg-white text-slate-900 space-y-2">
                  <img
                    src={config.whatsapp_qr_code}
                    alt="QR Code WhatsApp"
                    className="w-52 h-52 object-contain"
                  />
                  <p className="text-xs font-bold text-slate-700 text-center">
                    Abra o WhatsApp no celular → Aparelhos conectados → Conectar aparelho
                  </p>
                </div>
              ) : (
                <div className="p-5 rounded-xl bg-[#111111] border border-dashed border-[#2b2b2b] text-center space-y-3">
                  <WifiOff className="w-8 h-8 text-slate-500 mx-auto" />
                  <p className="text-xs text-slate-400">
                    Conecte o WhatsApp Web do responsável para receber as perguntas de contas abertas e enviar o print automaticamente no grupo.
                  </p>
                  <button
                    type="button"
                    onClick={() => handleCommand('connect', 'Conectar WhatsApp')}
                    disabled={!workerOnline || commandBusy !== null}
                    className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-extrabold inline-flex items-center gap-2 disabled:opacity-50 cursor-pointer transition-colors"
                  >
                    {commandBusy === 'connect' || waStatus === 'connecting' ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <QrCode className="w-4 h-4" />
                    )}
                    Gerar QR Code WhatsApp
                  </button>
                </div>
              )}
            </div>

            {/* Card 2: Group & Schedule Configuration */}
            <div className="p-5 rounded-2xl bg-[#151515] border border-[#242424] space-y-4">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-300 flex items-center gap-2">
                <Users className="w-4 h-4 text-[#FACC15]" />
                Grupo & Agendamento (Seg–Sex)
              </h3>

              <div className="space-y-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-400 mb-1">
                    Grupo WhatsApp de Destino
                  </label>
                  <select
                    value={targetGroupJid}
                    onChange={(e) => setTargetGroupJid(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-[#101010] border border-[#2a2a2a] text-xs font-semibold text-white focus:outline-none focus:border-[#FACC15]"
                  >
                    <option value="">
                      {groups.length > 0
                        ? 'Selecione um grupo...'
                        : 'Conecte o WhatsApp para carregar os grupos'}
                    </option>
                    {groups.map((g) => (
                      <option key={g.jid} value={g.jid}>
                        {g.name} {g.participantsCount ? `(${g.participantsCount} membros)` : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-400 mb-1">
                      1º Disparo (h)
                    </label>
                    <input
                      type="number"
                      min={6}
                      max={22}
                      value={startHour}
                      onChange={(e) => setStartHour(Number(e.target.value))}
                      className="w-full px-3 py-2 rounded-xl bg-[#101010] border border-[#2a2a2a] text-xs font-bold text-white text-center"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-400 mb-1">
                      Último (h)
                    </label>
                    <input
                      type="number"
                      min={6}
                      max={23}
                      value={endHour}
                      onChange={(e) => setEndHour(Number(e.target.value))}
                      className="w-full px-3 py-2 rounded-xl bg-[#101010] border border-[#2a2a2a] text-xs font-bold text-white text-center"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-400 mb-1">
                      Minuto (:MM)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={59}
                      value={minuteOffset}
                      onChange={(e) => setMinuteOffset(Number(e.target.value))}
                      className="w-full px-3 py-2 rounded-xl bg-[#101010] border border-[#2a2a2a] text-xs font-bold text-white text-center"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-400 mb-1">
                      Lembrete (m)
                    </label>
                    <input
                      type="number"
                      min={5}
                      max={60}
                      value={reminderMinutes}
                      onChange={(e) => setReminderMinutes(Number(e.target.value))}
                      className="w-full px-3 py-2 rounded-xl bg-[#101010] border border-[#2a2a2a] text-xs font-bold text-white text-center"
                    />
                  </div>
                </div>

                <p className="text-[11px] text-slate-400">
                  Ex: Disparo das <strong>{String(startHour).padStart(2, '0')}:{String(minuteOffset).padStart(2, '0')}</strong> coleta a hora{' '}
                  <strong>{startHour - 1}h</strong>; às <strong>{String(endHour).padStart(2, '0')}:{String(minuteOffset).padStart(2, '0')}</strong> verifica{' '}
                  <strong>{endHour - 1}h</strong> e encerra automaticamente se houver 0 transferências.
                </p>

                <button
                  type="button"
                  onClick={handleSaveSettings}
                  disabled={saving}
                  className="w-full py-2.5 rounded-xl bg-[#FACC15] hover:bg-yellow-300 text-slate-950 text-xs font-black flex items-center justify-center gap-2 transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  Salvar Configurações
                </button>
              </div>
            </div>
          </div>

          {/* Manual Trigger / Dry-Run Bar */}
          <div className="p-4 rounded-2xl bg-[#151515] border border-[#242424] flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="text-xs font-extrabold uppercase tracking-wider text-slate-300">
                Disparo Manual:
              </span>
              <select
                value={manualHour}
                onChange={(e) => setManualHour(Number(e.target.value))}
                className="px-3 py-1.5 rounded-xl bg-[#101010] border border-[#2a2a2a] text-xs font-bold text-white"
              >
                {[8, 9, 10, 11, 12, 13, 14, 15, 16, 17].map((h) => (
                  <option key={h} value={h}>
                    Faixa {h}h ({String(h).padStart(2, '0')}h - {String(h + 1).padStart(2, '0')}h)
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => handleCommand(`dry_run:${manualHour}`, `Teste ${manualHour}h no self-chat`)}
                disabled={!workerOnline || waStatus !== 'connected' || commandBusy !== null}
                className="px-3.5 py-2 rounded-xl bg-[#1f1f1f] hover:bg-[#2a2a2a] border border-[#333333] text-xs font-bold text-slate-200 flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5 text-amber-400" />
                Testar só no meu WhatsApp
              </button>
              <button
                type="button"
                onClick={() => handleCommand(`trigger_hour:${manualHour}`, `Disparar ${manualHour}h`)}
                disabled={!workerOnline || waStatus !== 'connected' || commandBusy !== null}
                className="px-3.5 py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-xs font-bold text-emerald-300 flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                Disparar para o Grupo
              </button>
            </div>
          </div>

          {/* Portal Credentials Collapsible Section (Zero-.env support) */}
          <div className="rounded-2xl bg-[#151515] border border-[#242424] overflow-hidden">
            <button
              type="button"
              onClick={() => setShowPortals(!showPortals)}
              className="w-full px-5 py-3.5 flex items-center justify-between text-left hover:bg-white/[0.02] transition-colors cursor-pointer"
            >
              <span className="text-xs font-extrabold uppercase tracking-wider text-slate-300 flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-sky-400" />
                Credenciais dos Portais (Sinergytech & Lemitvox)
                {sinergyUser && lemitvoxUser ? (
                  <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 text-[10px] font-bold normal-case">
                    Configurado
                  </span>
                ) : (
                  <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-400 border border-amber-500/30 text-[10px] font-bold normal-case">
                    Pendente
                  </span>
                )}
              </span>
              {showPortals ? (
                <ChevronUp className="w-4 h-4 text-slate-400" />
              ) : (
                <ChevronDown className="w-4 h-4 text-slate-400" />
              )}
            </button>

            {showPortals && (
              <div className="px-5 pb-5 pt-2 border-t border-[#222222] space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Sinergytech */}
                  <div className="p-3.5 rounded-xl bg-[#101010] border border-[#222222] space-y-2.5">
                    <p className="text-[11px] font-extrabold text-sky-400 uppercase tracking-wider">
                      Sinergytech (Transferências / Boletos)
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[10px] font-bold text-slate-400 mb-1">Usuário</label>
                        <input
                          type="text"
                          value={sinergyUser}
                          onChange={(e) => setSinergyUser(e.target.value)}
                          placeholder="lab.lemit"
                          className="w-full px-2.5 py-1.5 rounded-lg bg-[#161616] border border-[#2a2a2a] text-xs text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-slate-400 mb-1">Senha</label>
                        <input
                          type="password"
                          value={sinergyPass}
                          onChange={(e) => setSinergyPass(e.target.value)}
                          placeholder="••••••••"
                          className="w-full px-2.5 py-1.5 rounded-lg bg-[#161616] border border-[#2a2a2a] text-xs text-white"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-slate-400 mb-1">Escritório</label>
                      <input
                        type="text"
                        value={sinergyOffice}
                        onChange={(e) => setSinergyOffice(e.target.value)}
                        placeholder="siscom"
                        className="w-full px-2.5 py-1.5 rounded-lg bg-[#161616] border border-[#2a2a2a] text-xs text-white"
                      />
                    </div>
                  </div>

                  {/* Lemitvox */}
                  <div className="p-3.5 rounded-xl bg-[#101010] border border-[#222222] space-y-2.5">
                    <p className="text-[11px] font-extrabold text-rose-400 uppercase tracking-wider">
                      Lemitvox (Chamadas Abandonadas)
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[10px] font-bold text-slate-400 mb-1">Usuário</label>
                        <input
                          type="text"
                          value={lemitvoxUser}
                          onChange={(e) => setLemitvoxUser(e.target.value)}
                          placeholder="paulocesar.siscom"
                          className="w-full px-2.5 py-1.5 rounded-lg bg-[#161616] border border-[#2a2a2a] text-xs text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-slate-400 mb-1">Senha</label>
                        <input
                          type="password"
                          value={lemitvoxPass}
                          onChange={(e) => setLemitvoxPass(e.target.value)}
                          placeholder="••••••••"
                          className="w-full px-2.5 py-1.5 rounded-lg bg-[#161616] border border-[#2a2a2a] text-xs text-white"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-slate-400 mb-1">Campanha</label>
                      <input
                        type="text"
                        value={lemitvoxCampaign}
                        onChange={(e) => setLemitvoxCampaign(e.target.value)}
                        placeholder="AGV"
                        className="w-full px-2.5 py-1.5 rounded-lg bg-[#161616] border border-[#2a2a2a] text-xs text-white"
                      />
                    </div>
                  </div>
                </div>

                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={handleSavePortals}
                    disabled={savingPortals}
                    className="px-4 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-black inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                  >
                    {savingPortals ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                    Salvar Credenciais dos Portais
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Today's Execution History */}
          <div className="p-5 rounded-2xl bg-[#151515] border border-[#242424] space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-300">
                Execuções do Dia ({selectedDate.split('-').reverse().join('/')})
              </h3>
              <button
                type="button"
                onClick={loadAll}
                className="text-[11px] font-bold text-slate-400 hover:text-white flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                Atualizar
              </button>
            </div>

            {runs.length === 0 ? (
              <p className="text-xs text-slate-500 py-4 text-center">
                Nenhuma execução registrada nesta data ainda.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-slate-500 border-b border-[#242424]">
                      <th className="py-2 text-left font-bold">HORA</th>
                      <th className="py-2 text-left font-bold">STATUS</th>
                      <th className="py-2 text-center font-bold">TRANSF.</th>
                      <th className="py-2 text-center font-bold">CONTAS</th>
                      <th className="py-2 text-center font-bold">ABAND.</th>
                      <th className="py-2 text-right font-bold">DETALHE</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1f1f1f]">
                    {runs.map((run) => {
                      const meta = STATUS_META[run.status] || STATUS_META.error;
                      return (
                        <tr key={run.id} className="hover:bg-white/[0.02]">
                          <td className="py-2.5 font-extrabold text-white">
                            {run.hour_index}h
                            {run.is_dry_run && (
                              <span className="ml-1.5 px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px]">
                                TESTE
                              </span>
                            )}
                          </td>
                          <td className="py-2.5">
                            <span
                              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${meta.badgeClass}`}
                            >
                              {meta.icon}
                              {meta.label}
                            </span>
                          </td>
                          <td className="py-2.5 text-center font-bold text-white">
                            {run.transferencias}
                          </td>
                          <td className="py-2.5 text-center font-bold text-emerald-400">
                            {run.contas_abertas ?? '—'}
                          </td>
                          <td className="py-2.5 text-center font-bold text-rose-400">
                            {run.abandonos}
                          </td>
                          <td className="py-2.5 text-right text-[11px] text-slate-400 max-w-[200px] truncate">
                            {run.error_message ||
                              (run.sent_at
                                ? `Enviado às ${new Date(run.sent_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`
                                : run.prompted_at
                                  ? `Perguntado às ${new Date(run.prompted_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`
                                  : '—')}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
