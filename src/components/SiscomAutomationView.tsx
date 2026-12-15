import React, { useEffect, useState, useCallback, useRef } from 'react';
import {
  ArrowLeft,
  Bot,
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
  Save,
  Loader2,
  SkipForward,
} from 'lucide-react';
import {
  SiscomAutomationConfig,
  SiscomAutomationRun,
  DEFAULT_DOWNLOAD_WIN_URL,
  DEFAULT_DOWNLOAD_MAC_URL,
  getAutomationUserKey,
  fetchAutomationConfig,
  fetchAutomationRuns,
  updateAutomationSettings,
  sendWorkerCommand,
  subscribeAutomationRealtime,
  isWorkerOnline,
} from '../services/siscomAutomationService';

interface SiscomAutomationViewProps {
  selectedDate: string; // YYYY-MM-DD
  onBack: () => void;
  onDataSynced?: () => void;
}

const STATUS_META: Record<
  SiscomAutomationRun['status'],
  { label: string; dotClass: string; textClass: string; icon: React.ReactNode }
> = {
  scraping: {
    label: 'Coletando',
    dotClass: 'bg-sky-400',
    textClass: 'text-sky-400',
    icon: <Loader2 className="w-3.5 h-3.5 animate-spin" />,
  },
  awaiting_accounts: {
    label: 'Aguardando contas',
    dotClass: 'bg-amber-400',
    textClass: 'text-amber-400',
    icon: <Clock className="w-3.5 h-3.5" />,
  },
  sending: {
    label: 'Enviando',
    dotClass: 'bg-indigo-400',
    textClass: 'text-indigo-400',
    icon: <Loader2 className="w-3.5 h-3.5 animate-spin" />,
  },
  sent: {
    label: 'Enviado',
    dotClass: 'bg-emerald-400',
    textClass: 'text-emerald-400',
    icon: <CheckCircle2 className="w-3.5 h-3.5" />,
  },
  skipped_zero: {
    label: 'Encerrado (0 transf.)',
    dotClass: 'bg-slate-500',
    textClass: 'text-slate-400',
    icon: <SkipForward className="w-3.5 h-3.5" />,
  },
  error: {
    label: 'Erro',
    dotClass: 'bg-rose-400',
    textClass: 'text-rose-400',
    icon: <AlertTriangle className="w-3.5 h-3.5" />,
  },
};

export const SiscomAutomationView: React.FC<SiscomAutomationViewProps> = ({
  selectedDate,
  onBack,
  onDataSynced,
}) => {
  const [config, setConfig] = useState<SiscomAutomationConfig | null>(null);
  const [runs, setRuns] = useState<SiscomAutomationRun[]>([]);
  const [initialLoaded, setInitialLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savingPortals, setSavingPortals] = useState(false);
  const [commandBusy, setCommandBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [showPortals, setShowPortals] = useState(false);

  // Editable form state
  const [targetGroupJid, setTargetGroupJid] = useState('');
  const [notifyPhone, setNotifyPhone] = useState('');
  const [startHour, setStartHour] = useState(9);
  const [endHour, setEndHour] = useState(18);
  const [minuteOffset, setMinuteOffset] = useState(15);
  const [reminderMinutes, setReminderMinutes] = useState(15);
  const [manualHour, setManualHour] = useState(() => {
    const h = new Date().getHours() - 1;
    return Math.max(8, Math.min(17, h));
  });
  const [inlineAccounts, setInlineAccounts] = useState<Record<number, string>>({});

  // Portal credentials state
  const [sinergyUser, setSinergyUser] = useState('');
  const [sinergyPass, setSinergyPass] = useState('');
  const [sinergyOffice, setSinergyOffice] = useState('siscom');
  const [lemitvoxUser, setLemitvoxUser] = useState('');
  const [lemitvoxPass, setLemitvoxPass] = useState('');
  const [lemitvoxCampaign, setLemitvoxCampaign] = useState('AGV');

  // Keep latest callback in a ref so parent re-renders never re-trigger effects/flicker
  const onDataSyncedRef = useRef(onDataSynced);
  useEffect(() => {
    onDataSyncedRef.current = onDataSynced;
  }, [onDataSynced]);

  const showToast = (msg: string) => {
    setFeedback(msg);
    setTimeout(() => setFeedback(null), 3500);
  };

  const hydrateFormFromConfig = useCallback((cfg: SiscomAutomationConfig) => {
    setTargetGroupJid(cfg.target_group_jid || '');
    setNotifyPhone(cfg.notify_phone || '');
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
  }, []);

  // Load config once on mount & subscribe to realtime updates
  useEffect(() => {
    let active = true;

    (async () => {
      const [cfg, runList] = await Promise.all([
        fetchAutomationConfig(),
        fetchAutomationRuns(selectedDate),
      ]);
      if (!active) return;
      if (cfg) {
        setConfig(cfg);
        hydrateFormFromConfig(cfg);
      }
      setRuns(runList);
      setInitialLoaded(true);
    })();

    const unsubscribe = subscribeAutomationRealtime({
      onConfigChange: (nextCfg) => {
        if (!active) return;
        setConfig(nextCfg);
        setCommandBusy(null);
      },
      onRunsChange: async () => {
        const updated = await fetchAutomationRuns(selectedDate);
        if (!active) return;
        setRuns(updated);
        if (updated.some((r) => r.status === 'sent')) {
          onDataSyncedRef.current?.();
        }
      },
    });

    const pollId = setInterval(() => {
      fetchAutomationConfig().then((cfg) => {
        if (active && cfg) setConfig(cfg);
      });
    }, 20000);

    return () => {
      active = false;
      unsubscribe();
      clearInterval(pollId);
    };
  }, [selectedDate, hydrateFormFromConfig]);

  const workerOnline = isWorkerOnline(config?.worker_last_heartbeat);
  const waStatus = config?.whatsapp_status || 'disconnected';
  const groups = Array.isArray(config?.available_groups) ? config.available_groups : [];

  const handleToggleEnabled = async () => {
    if (!config) return;
    const next = !config.enabled;
    setConfig({ ...config, enabled: next });
    const ok = await updateAutomationSettings({ enabled: next });
    showToast(ok ? (next ? 'Automação ativada.' : 'Automação pausada.') : 'Erro ao atualizar.');
  };

  const handleSaveSettings = async () => {
    setSaving(true);
    const selectedGroup = groups.find((g) => g.jid === targetGroupJid);
    const cleanPhone = notifyPhone.replace(/\D/g, '');
    const ok = await updateAutomationSettings({
      target_group_jid: targetGroupJid || null,
      target_group_name: selectedGroup?.name || config?.target_group_name || null,
      notify_phone: cleanPhone || null,
      schedule_start_hour: startHour,
      schedule_end_hour: endHour,
      minute_offset: minuteOffset,
      reminder_minutes: reminderMinutes,
    });
    setSaving(false);
    showToast(ok ? 'Configurações salvas.' : 'Erro ao salvar configurações.');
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
    showToast(ok ? 'Credenciais dos portais salvas.' : 'Erro ao salvar credenciais.');
  };

  const handleCommand = async (cmd: string, label: string) => {
    setCommandBusy(cmd);
    const ok = await sendWorkerCommand(cmd);
    if (!ok) {
      setCommandBusy(null);
      showToast(`Erro ao enviar "${label}".`);
    } else {
      showToast(`"${label}" solicitado.`);
      setTimeout(() => setCommandBusy(null), 6000);
    }
  };

  const refreshRuns = async () => {
    const list = await fetchAutomationRuns(selectedDate);
    setRuns(list);
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6 pb-10 text-slate-200">
      {/* Clean Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-[#1f1f1f]">
        <div className="flex items-center gap-3.5">
          <button
            type="button"
            onClick={onBack}
            className="p-2 rounded-xl bg-[#141414] hover:bg-[#1e1e1e] border border-[#242424] text-slate-300 hover:text-white transition-colors cursor-pointer"
            title="Voltar ao Dashboard Siscom"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-lg font-bold text-white tracking-tight">
                Automação Hora a Hora
              </h1>
              {initialLoaded && (
                <span
                  className={`inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-0.5 rounded-full ${
                    workerOnline
                      ? 'bg-emerald-500/10 text-emerald-400'
                      : 'bg-neutral-800 text-neutral-400'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      workerOnline ? 'bg-emerald-400 animate-pulse' : 'bg-neutral-500'
                    }`}
                  />
                  {workerOnline ? 'Aplicativo online' : 'Aplicativo offline'}
                </span>
              )}
            </div>
            <p className="text-xs text-neutral-400 mt-0.5">
              Envio automático da tabela Siscom no WhatsApp de segunda a sexta · conta{' '}
              <span className="text-neutral-200 font-medium">{getAutomationUserKey()}</span>
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleToggleEnabled}
          disabled={!initialLoaded}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition-all inline-flex items-center gap-2 cursor-pointer disabled:opacity-50 ${
            config?.enabled
              ? 'bg-emerald-500 text-neutral-950 hover:bg-emerald-400'
              : 'bg-[#171717] text-neutral-300 border border-[#2a2a2a] hover:text-white'
          }`}
        >
          <Power className="w-3.5 h-3.5" />
          {config?.enabled ? 'Automação ativa' : 'Automação pausada'}
        </button>
      </div>

      {/* Subtle Toast */}
      {feedback && (
        <div className="px-4 py-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-emerald-300 text-xs font-medium">
          {feedback}
        </div>
      )}

      {/* Stable Download Strip (never flickers; compact when online, highlighted when offline) */}
      <div
        className={`p-5 rounded-2xl border transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
          initialLoaded && !workerOnline
            ? 'bg-[#141414] border-amber-500/30'
            : 'bg-[#111111] border-[#1f1f1f]'
        }`}
      >
        <div className="space-y-1">
          <p className="text-sm font-semibold text-white flex items-center gap-2">
            <Bot className="w-4 h-4 text-emerald-400" />
            Aplicativo da Automação (Computador)
          </p>
          <p className="text-xs text-neutral-400">
            Baixe e abra 1 única vez. Ele inicia automaticamente em segundo plano sempre que o computador ligar.
          </p>
          <p className="text-[11px] text-neutral-500">
            No Windows, se aparecer aviso azul na 1ª abertura: clique em <span className="text-neutral-300">Mais informações → Executar assim mesmo</span>.
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <a
            href={config?.download_win_url || DEFAULT_DOWNLOAD_WIN_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="px-4 py-2.5 rounded-xl bg-white hover:bg-neutral-200 text-neutral-950 text-xs font-bold inline-flex items-center gap-2 transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            Windows (.exe)
          </a>
          <a
            href={config?.download_mac_url || DEFAULT_DOWNLOAD_MAC_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="px-4 py-2.5 rounded-xl bg-[#1a1a1a] hover:bg-[#242424] border border-[#2c2c2c] text-neutral-200 text-xs font-bold inline-flex items-center gap-2 transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            Mac (.zip)
          </a>
        </div>
      </div>

      {/* Main 2-Column Clean Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Card 1: WhatsApp */}
        <div className="p-6 rounded-2xl bg-[#111111] border border-[#1f1f1f] flex flex-col justify-between space-y-5">
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">WhatsApp conectado</h2>
              <span
                className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full ${
                  waStatus === 'connected'
                    ? 'bg-emerald-500/10 text-emerald-400'
                    : waStatus === 'qr_pending'
                      ? 'bg-amber-500/10 text-amber-400'
                      : 'bg-neutral-800 text-neutral-400'
                }`}
              >
                {waStatus === 'connected'
                  ? 'Conectado'
                  : waStatus === 'qr_pending'
                    ? 'Aguardando leitura'
                    : waStatus === 'connecting'
                      ? 'Conectando...'
                      : 'Desconectado'}
              </span>
            </div>

            {waStatus === 'connected' ? (
              <div className="space-y-4">
                <div className="p-4 rounded-xl bg-[#161616] flex items-center gap-3">
                  <div className="w-9 h-9 rounded-full bg-emerald-500/15 flex items-center justify-center text-emerald-400 shrink-0">
                    <Wifi className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-white truncate">
                      {config?.whatsapp_name || 'WhatsApp ativo'}
                    </p>
                    <p className="text-xs text-neutral-400 font-mono">
                      +{config?.whatsapp_phone}
                    </p>
                  </div>
                </div>
                <p className="text-xs text-neutral-400 leading-relaxed">
                  Perguntas de <span className="text-neutral-200">Contas Abertas</span>, testes e confirmações vão para{' '}
                  <span className="text-neutral-200 font-mono">
                    {notifyPhone.replace(/\D/g, '') ? `+${notifyPhone.replace(/\D/g, '')}` : 'sua conversa pessoal (Você)'}
                  </span>.
                </p>
              </div>
            ) : waStatus === 'qr_pending' && config?.whatsapp_qr_code ? (
              <div className="flex flex-col items-center justify-center p-5 rounded-xl bg-white text-neutral-900 space-y-2.5">
                <img
                  src={config.whatsapp_qr_code}
                  alt="QR Code WhatsApp"
                  className="w-48 h-48 object-contain"
                />
                <p className="text-xs font-medium text-neutral-600 text-center">
                  WhatsApp no celular → Aparelhos conectados → Conectar aparelho
                </p>
              </div>
            ) : (
              <div className="py-8 px-4 rounded-xl bg-[#151515] text-center space-y-3">
                <WifiOff className="w-7 h-7 text-neutral-500 mx-auto" />
                <p className="text-xs text-neutral-400 max-w-xs mx-auto">
                  Conecte seu WhatsApp para receber a pergunta de contas abertas e enviar o print no grupo.
                </p>
                <button
                  type="button"
                  onClick={() => handleCommand('connect', 'Conectar WhatsApp')}
                  disabled={commandBusy !== null}
                  className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-neutral-950 text-xs font-bold inline-flex items-center gap-2 disabled:opacity-40 cursor-pointer transition-colors"
                >
                  {commandBusy === 'connect' || waStatus === 'connecting' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <QrCode className="w-3.5 h-3.5" />
                  )}
                  Conectar WhatsApp
                </button>
              </div>
            )}
          </div>

          {waStatus === 'connected' && (
            <div className="flex items-center gap-2 pt-2 border-t border-[#1c1c1c]">
              <button
                type="button"
                onClick={() => handleCommand('refresh_groups', 'Atualizar grupos')}
                disabled={!workerOnline || commandBusy !== null}
                className="px-3 py-1.5 rounded-lg bg-[#181818] hover:bg-[#222222] text-xs font-medium text-neutral-300 inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${commandBusy === 'refresh_groups' ? 'animate-spin' : ''}`} />
                Atualizar grupos
              </button>
              <button
                type="button"
                onClick={() => handleCommand('disconnect', 'Desconectar')}
                disabled={!workerOnline || commandBusy !== null}
                className="px-3 py-1.5 rounded-lg hover:bg-rose-500/10 text-xs font-medium text-rose-400 inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
              >
                <WifiOff className="w-3.5 h-3.5" />
                Desconectar
              </button>
            </div>
          )}
        </div>

        {/* Card 2: Group & Schedule */}
        <div className="p-6 rounded-2xl bg-[#111111] border border-[#1f1f1f] flex flex-col justify-between space-y-5">
          <div className="space-y-4">
            <h2 className="text-sm font-semibold text-white">Grupo e horários</h2>

            <div>
              <label className="block text-xs text-neutral-400 mb-1.5">
                Grupo de destino no WhatsApp
              </label>
              <select
                value={targetGroupJid}
                onChange={(e) => setTargetGroupJid(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#161616] border border-[#262626] text-xs text-white focus:outline-none focus:border-neutral-400"
              >
                <option value="">
                  {groups.length > 0
                    ? 'Selecione um grupo...'
                    : 'Conecte o WhatsApp para listar os grupos'}
                </option>
                {groups.map((g) => (
                  <option key={g.jid} value={g.jid}>
                    {g.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs text-neutral-400 mb-1.5">
                Número para perguntas, testes e confirmações <span className="text-neutral-500">(opcional)</span>
              </label>
              <input
                type="text"
                value={notifyPhone}
                onChange={(e) => setNotifyPhone(e.target.value)}
                placeholder="Vazio = seu próprio número (ex: 5511999999999)"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#161616] border border-[#262626] text-xs text-white placeholder:text-neutral-500 focus:outline-none focus:border-neutral-400 font-mono"
              />
            </div>

            <div className="grid grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] text-neutral-400 mb-1">Início (h)</label>
                <input
                  type="number"
                  min={6}
                  max={22}
                  value={startHour}
                  onChange={(e) => setStartHour(Number(e.target.value))}
                  className="w-full px-2 py-2 rounded-xl bg-[#161616] border border-[#262626] text-xs font-semibold text-white text-center"
                />
              </div>
              <div>
                <label className="block text-[11px] text-neutral-400 mb-1">Fim (h)</label>
                <input
                  type="number"
                  min={6}
                  max={23}
                  value={endHour}
                  onChange={(e) => setEndHour(Number(e.target.value))}
                  className="w-full px-2 py-2 rounded-xl bg-[#161616] border border-[#262626] text-xs font-semibold text-white text-center"
                />
              </div>
              <div>
                <label className="block text-[11px] text-neutral-400 mb-1">Minuto</label>
                <input
                  type="number"
                  min={0}
                  max={59}
                  value={minuteOffset}
                  onChange={(e) => setMinuteOffset(Number(e.target.value))}
                  className="w-full px-2 py-2 rounded-xl bg-[#161616] border border-[#262626] text-xs font-semibold text-white text-center"
                />
              </div>
              <div>
                <label className="block text-[11px] text-neutral-400 mb-1">Lembrete</label>
                <input
                  type="number"
                  min={5}
                  max={60}
                  value={reminderMinutes}
                  onChange={(e) => setReminderMinutes(Number(e.target.value))}
                  className="w-full px-2 py-2 rounded-xl bg-[#161616] border border-[#262626] text-xs font-semibold text-white text-center"
                />
              </div>
            </div>

            <p className="text-[11px] text-neutral-500">
              Disparos das {String(startHour).padStart(2, '0')}:{String(minuteOffset).padStart(2, '0')} às{' '}
              {String(endHour).padStart(2, '0')}:{String(minuteOffset).padStart(2, '0')} (coletando sempre a hora anterior). Às{' '}
              {String(endHour).padStart(2, '0')}h, se houver 0 transferências, encerra sem enviar.
            </p>
          </div>

          <button
            type="button"
            onClick={handleSaveSettings}
            disabled={saving}
            className="w-full py-2.5 rounded-xl bg-[#FACC15] hover:bg-amber-300 text-neutral-950 text-xs font-bold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50 cursor-pointer"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            Salvar alterações
          </button>
        </div>
      </div>

      {/* Manual Test / Trigger Bar */}
      <div className="p-5 rounded-2xl bg-[#111111] border border-[#1f1f1f] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="text-xs font-semibold text-neutral-300">Disparo manual</span>
          <select
            value={manualHour}
            onChange={(e) => setManualHour(Number(e.target.value))}
            className="px-3 py-1.5 rounded-xl bg-[#161616] border border-[#262626] text-xs text-white"
          >
            {[8, 9, 10, 11, 12, 13, 14, 15, 16, 17].map((h) => (
              <option key={h} value={h}>
                Faixa {h}h ({String(h).padStart(2, '0')}h–{String(h + 1).padStart(2, '0')}h)
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => handleCommand(`dry_run:${manualHour}`, `Teste ${manualHour}h`)}
            disabled={!workerOnline || waStatus !== 'connected' || commandBusy !== null}
            className="px-3.5 py-2 rounded-xl bg-[#181818] hover:bg-[#222222] border border-[#2a2a2a] text-xs font-semibold text-neutral-200 inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5 text-amber-400" />
            {notifyPhone.replace(/\D/g, '') ? 'Enviar teste ao contato' : 'Testar no meu WhatsApp'}
          </button>
          <button
            type="button"
            onClick={() => handleCommand(`trigger_hour:${manualHour}`, `Enviar ${manualHour}h`)}
            disabled={!workerOnline || waStatus !== 'connected' || commandBusy !== null}
            className="px-3.5 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-xs font-semibold text-emerald-300 inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            Enviar para o grupo
          </button>
        </div>
      </div>

      {/* Executions Table */}
      <div className="p-6 rounded-2xl bg-[#111111] border border-[#1f1f1f] space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-white">
            Histórico de hoje ({selectedDate.split('-').reverse().join('/')})
          </h2>
          <button
            type="button"
            onClick={refreshRuns}
            className="text-xs text-neutral-400 hover:text-white inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Atualizar
          </button>
        </div>

        {runs.length === 0 ? (
          <p className="text-xs text-neutral-500 py-6 text-center">
            Nenhuma execução registrada nesta data ainda.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-neutral-500 border-b border-[#1f1f1f]">
                  <th className="py-2.5 text-left font-medium">Hora</th>
                  <th className="py-2.5 text-left font-medium">Status</th>
                  <th className="py-2.5 text-center font-medium">Transf.</th>
                  <th className="py-2.5 text-center font-medium">Contas</th>
                  <th className="py-2.5 text-center font-medium">Aband.</th>
                  <th className="py-2.5 text-center font-medium">Pausa</th>
                  <th className="py-2.5 text-right font-medium">Horário</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1a1a1a]">
                {runs.map((run) => {
                  const meta = STATUS_META[run.status] || STATUS_META.error;
                  return (
                    <tr key={run.id} className="hover:bg-white/[0.015]">
                      <td className="py-3 font-semibold text-white">
                        {run.hour_index}h
                        {run.is_dry_run && (
                          <span className="ml-2 text-[10px] text-amber-400 font-medium">
                            teste
                          </span>
                        )}
                      </td>
                      <td className="py-3">
                        <span className={`inline-flex items-center gap-1.5 font-medium ${meta.textClass}`}>
                          {meta.icon}
                          {meta.label}
                        </span>
                      </td>
                      <td className="py-3 text-center text-white font-medium">{run.transferencias}</td>
                      <td className="py-3 text-center text-emerald-400 font-medium">
                        {run.status === 'awaiting_accounts' ? (
                          <div className="inline-flex items-center gap-1.5">
                            <input
                              type="number"
                              min={0}
                              max={999}
                              placeholder="0"
                              value={inlineAccounts[run.hour_index] ?? ''}
                              onChange={(e) =>
                                setInlineAccounts((prev) => ({
                                  ...prev,
                                  [run.hour_index]: e.target.value,
                                }))
                              }
                              className="w-14 px-2 py-1 rounded-lg bg-[#161616] border border-amber-500/40 text-xs text-white text-center font-semibold focus:outline-none focus:border-emerald-400"
                            />
                            <button
                              type="button"
                              disabled={
                                !workerOnline ||
                                waStatus !== 'connected' ||
                                commandBusy !== null ||
                                (inlineAccounts[run.hour_index] ?? '').trim() === ''
                              }
                              onClick={() => {
                                const val = Number(inlineAccounts[run.hour_index]);
                                if (!Number.isNaN(val) && val >= 0) {
                                  handleCommand(
                                    `reply_accounts:${run.hour_index}:${Math.trunc(val)}`,
                                    `Enviar ${run.hour_index}h (${Math.trunc(val)} contas)`
                                  );
                                }
                              }}
                              className="px-2.5 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-neutral-950 text-[11px] font-bold disabled:opacity-40 cursor-pointer"
                            >
                              Enviar
                            </button>
                          </div>
                        ) : (
                          run.contas_abertas ?? '—'
                        )}
                      </td>
                      <td className="py-3 text-center text-rose-400 font-medium">{run.abandonos}</td>
                      <td className="py-3 text-center text-amber-400 font-medium">
                        {run.tempo_medio_pausa && run.tempo_medio_pausa > 0
                          ? `${Math.floor(run.tempo_medio_pausa / 60)}m${String(Math.round(run.tempo_medio_pausa % 60)).padStart(2, '0')}s`
                          : '—'}
                      </td>
                      <td className="py-3 text-right text-neutral-400 max-w-[220px] truncate">
                        {run.error_message ||
                          (run.sent_at
                            ? new Date(run.sent_at).toLocaleTimeString('pt-BR', {
                                hour: '2-digit',
                                minute: '2-digit',
                              })
                            : run.prompted_at
                              ? new Date(run.prompted_at).toLocaleTimeString('pt-BR', {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })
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

      {/* Collapsible Advanced: Portal Credentials */}
      <div className="rounded-2xl bg-[#111111] border border-[#1f1f1f] overflow-hidden">
        <button
          type="button"
          onClick={() => setShowPortals(!showPortals)}
          className="w-full px-6 py-4 flex items-center justify-between text-left hover:bg-white/[0.015] transition-colors cursor-pointer"
        >
          <span className="text-xs font-semibold text-neutral-300 flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-neutral-400" />
            Acessos dos portais (Sinergytech & Lemitvox)
            <span
              className={`text-[10px] font-medium px-2 py-0.5 rounded-full ${
                sinergyUser && lemitvoxUser
                  ? 'bg-emerald-500/10 text-emerald-400'
                  : 'bg-amber-500/10 text-amber-400'
              }`}
            >
              {sinergyUser && lemitvoxUser ? 'Configurado' : 'Pendente'}
            </span>
          </span>
          {showPortals ? (
            <ChevronUp className="w-4 h-4 text-neutral-500" />
          ) : (
            <ChevronDown className="w-4 h-4 text-neutral-500" />
          )}
        </button>

        {showPortals && (
          <div className="px-6 pb-6 pt-3 border-t border-[#1c1c1c] space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-4 rounded-xl bg-[#151515] space-y-3">
                <p className="text-xs font-semibold text-white">Sinergytech (Transferências)</p>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-neutral-400 mb-1">Usuário</label>
                    <input
                      type="text"
                      value={sinergyUser}
                      onChange={(e) => setSinergyUser(e.target.value)}
                      className="w-full px-3 py-1.5 rounded-lg bg-[#101010] border border-[#262626] text-xs text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-neutral-400 mb-1">Senha</label>
                    <input
                      type="password"
                      value={sinergyPass}
                      onChange={(e) => setSinergyPass(e.target.value)}
                      className="w-full px-3 py-1.5 rounded-lg bg-[#101010] border border-[#262626] text-xs text-white"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">Escritório</label>
                  <input
                    type="text"
                    value={sinergyOffice}
                    onChange={(e) => setSinergyOffice(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-lg bg-[#101010] border border-[#262626] text-xs text-white"
                  />
                </div>
              </div>

              <div className="p-4 rounded-xl bg-[#151515] space-y-3">
                <p className="text-xs font-semibold text-white">Lemitvox (Abandonadas)</p>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-neutral-400 mb-1">Usuário</label>
                    <input
                      type="text"
                      value={lemitvoxUser}
                      onChange={(e) => setLemitvoxUser(e.target.value)}
                      className="w-full px-3 py-1.5 rounded-lg bg-[#101010] border border-[#262626] text-xs text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-neutral-400 mb-1">Senha</label>
                    <input
                      type="password"
                      value={lemitvoxPass}
                      onChange={(e) => setLemitvoxPass(e.target.value)}
                      className="w-full px-3 py-1.5 rounded-lg bg-[#101010] border border-[#262626] text-xs text-white"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">Campanha</label>
                  <input
                    type="text"
                    value={lemitvoxCampaign}
                    onChange={(e) => setLemitvoxCampaign(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-lg bg-[#101010] border border-[#262626] text-xs text-white"
                  />
                </div>
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={handleSavePortals}
                disabled={savingPortals}
                className="px-4 py-2 rounded-xl bg-white hover:bg-neutral-200 text-neutral-950 text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                {savingPortals ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                Salvar acessos
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
