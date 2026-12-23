import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  Activity,
  BarChart3,
  Download,
  Globe,
  Plus,
  RotateCcw,
  Search,
  Settings2,
  Trash2,
  Upload,
} from 'lucide-react';
import { HardwareSwitch } from '../components/HardwareSwitch';
import { NoiseOverlay } from '../components/NoiseOverlay';
import { RollingCounter } from '../components/RollingCounter';
import { VeilMark } from '../components/VeilMark';
import {
  addCustomSelector,
  clearActivityLogs,
  exportSettingsJson,
  getSettings,
  getTelemetry,
  parseImportedSettingsJson,
  removeCustomSelector,
  resetTelemetry,
  saveSettings,
  subscribeStorageChanges,
  toggleDomainWhitelist,
  updateSettings,
} from '../shared/storage';
import {
  DEFAULT_SETTINGS,
  DEFAULT_TELEMETRY,
  type EngineId,
  type VeilSettings,
  type VeilTelemetry,
} from '../shared/types';
import {
  formatCompactNumber,
  formatShortDay,
  formatTimeSaved,
  formatTimestamp,
  getLast7DayKeys,
  isValidCssSelector,
  normalizeDomain,
} from '../shared/utils';

type SectionId = 'overview' | 'logs' | 'rules' | 'settings';
type LogFilter = 'ALL' | 'WEB' | 'YOUTUBE' | 'SPOTIFY';
type ChartMetric = 'count' | 'time';

function parseInitialSection(): SectionId {
  const hash = window.location.hash.replace('#', '').toLowerCase();
  if (hash === 'logs' || hash === 'rules' || hash === 'settings') return hash;
  return 'overview';
}

const ENGINE_BADGE_COLORS: Record<EngineId, string> = {
  web: '#10B981',
  youtube: '#F59E0B',
  spotify: '#7E8694',
};

export function OptionsApp() {
  const [section, setSection] = useState<SectionId>(parseInitialSection);
  const [settings, setSettings] = useState<VeilSettings>(DEFAULT_SETTINGS);
  const [telemetry, setTelemetry] = useState<VeilTelemetry>(DEFAULT_TELEMETRY);

  const [chartMetric, setChartMetric] = useState<ChartMetric>('count');
  const [hoveredDay, setHoveredDay] = useState<string | null>(null);

  const [logFilter, setLogFilter] = useState<LogFilter>('ALL');
  const [logQuery, setLogQuery] = useState('');

  const [whitelistInput, setWhitelistInput] = useState('');
  const [ruleDomainInput, setRuleDomainInput] = useState('');
  const [ruleSelectorInput, setRuleSelectorInput] = useState('');
  const [ruleError, setRuleError] = useState<string | null>(null);

  const [statusNotice, setStatusNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(
    null
  );
  const [confirmReset, setConfirmReset] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let mounted = true;
    void (async () => {
      const [s, t] = await Promise.all([getSettings(), getTelemetry()]);
      if (!mounted) return;
      setSettings(s);
      setTelemetry(t);
    })();

    const unsubscribe = subscribeStorageChanges((changes) => {
      if (changes.settings) setSettings(changes.settings);
      if (changes.telemetry) setTelemetry(changes.telemetry);
    });

    const onHashChange = () => setSection(parseInitialSection());
    window.addEventListener('hashchange', onHashChange);

    return () => {
      mounted = false;
      unsubscribe();
      window.removeEventListener('hashchange', onHashChange);
    };
  }, []);

  useEffect(() => {
    if (!statusNotice) return;
    const t = window.setTimeout(() => setStatusNotice(null), 3200);
    return () => window.clearTimeout(t);
  }, [statusNotice]);

  const navigate = (next: SectionId) => {
    setSection(next);
    window.history.replaceState(null, '', `#${next}`);
  };

  const chartDays = useMemo(() => {
    const keys = getLast7DayKeys();
    return keys.map((key) => {
      const stat = telemetry.dailyStats[key];
      return {
        key,
        label: formatShortDay(key),
        count: stat?.count ?? 0,
        timeSavedMs: stat?.timeSavedMs ?? 0,
      };
    });
  }, [telemetry.dailyStats]);

  const chartMax = useMemo(() => {
    const maxVal = Math.max(
      1,
      ...chartDays.map((d) => (chartMetric === 'count' ? d.count : d.timeSavedMs))
    );
    return maxVal;
  }, [chartDays, chartMetric]);

  const activeDay = useMemo(() => {
    if (hoveredDay) {
      return chartDays.find((d) => d.key === hoveredDay) ?? chartDays[chartDays.length - 1];
    }
    return chartDays[chartDays.length - 1];
  }, [chartDays, hoveredDay]);

  const filteredLogs = useMemo(() => {
    const q = logQuery.trim().toLowerCase();
    return telemetry.logs.filter((entry) => {
      if (logFilter === 'WEB' && entry.engine !== 'web') return false;
      if (logFilter === 'YOUTUBE' && entry.engine !== 'youtube') return false;
      if (logFilter === 'SPOTIFY' && entry.engine !== 'spotify') return false;
      if (q) {
        return (
          entry.domain.toLowerCase().includes(q) ||
          entry.action.toLowerCase().includes(q) ||
          entry.detail.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [logFilter, logQuery, telemetry.logs]);

  const customRuleEntries = useMemo(
    () =>
      Object.entries(settings.customSelectors).sort(([a], [b]) => a.localeCompare(b)),
    [settings.customSelectors]
  );

  const totalCustomRules = useMemo(
    () => customRuleEntries.reduce((sum, [, list]) => sum + list.length, 0),
    [customRuleEntries]
  );

  const handleAddWhitelist = async () => {
    const domain = normalizeDomain(whitelistInput);
    if (!domain) return;
    if (settings.whitelistedDomains.includes(domain)) {
      setWhitelistInput('');
      return;
    }
    const updated = await toggleDomainWhitelist(domain);
    setSettings(updated);
    setWhitelistInput('');
  };

  const handleAddRule = async () => {
    setRuleError(null);
    const domain = normalizeDomain(ruleDomainInput);
    const selector = ruleSelectorInput.trim();
    if (!domain) {
      setRuleError('Enter a valid hostname such as example.com.');
      return;
    }
    if (!isValidCssSelector(selector)) {
      setRuleError('Enter a valid CSS selector.');
      return;
    }
    const updated = await addCustomSelector(domain, selector);
    setSettings(updated);
    setRuleSelectorInput('');
  };

  const handleExport = () => {
    const json = exportSettingsJson(settings);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `veil-config-${new Date().toISOString().slice(0, 10)}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
    setStatusNotice({ kind: 'ok', text: 'Configuration exported as JSON.' });
  };

  const handleImportFile = async (file: File) => {
    try {
      const text = await file.text();
      const imported = parseImportedSettingsJson(text);
      const saved = await saveSettings(imported);
      setSettings(saved);
      setStatusNotice({ kind: 'ok', text: 'Configuration imported and applied.' });
    } catch (err) {
      setStatusNotice({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to import JSON file.',
      });
    }
  };

  const handleResetTelemetry = async () => {
    if (!confirmReset) {
      setConfirmReset(true);
      window.setTimeout(() => setConfirmReset(false), 4000);
      return;
    }
    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      try {
        await chrome.runtime.sendMessage({ type: 'RESET_TELEMETRY' });
      } catch {
        await resetTelemetry();
      }
    } else {
      await resetTelemetry();
    }
    setTelemetry(await getTelemetry());
    setConfirmReset(false);
    setStatusNotice({ kind: 'ok', text: 'Telemetry counters and activity logs cleared.' });
  };

  const navItems: Array<{ id: SectionId; label: string; icon: typeof BarChart3 }> = [
    { id: 'overview', label: 'Overview', icon: BarChart3 },
    { id: 'logs', label: 'Live Activity Log', icon: Activity },
    { id: 'rules', label: 'Site Rules & Whitelist', icon: Globe },
    { id: 'settings', label: 'Engine Settings', icon: Settings2 },
  ];

  const totalEngine = Math.max(
    1,
    telemetry.byEngine.web + telemetry.byEngine.youtube + telemetry.byEngine.spotify
  );

  return (
    <div className="min-h-screen bg-canvas text-ink-primary">
      <NoiseOverlay />

      <div className="relative z-10 mx-auto flex min-h-screen max-w-[1280px]">
        {/* Left Sidebar */}
        <aside className="flex w-[248px] shrink-0 flex-col justify-between border-r border-hairline px-5 py-7">
          <div>
            <div className="flex items-center justify-between">
              <VeilMark
                size="md"
                statusColor={settings.globalEnabled ? '#10B981' : '#64748B'}
              />
              <span className="rounded border border-hairline bg-surface px-1.5 py-[2px] font-mono text-[9px] tracking-[0.08em] text-ink-muted">
                MV3
              </span>
            </div>

            <nav className="mt-8 flex flex-col gap-1" aria-label="Dashboard sections">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = section === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => navigate(item.id)}
                    className={`relative flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-[13px] font-medium transition-colors ${
                      active
                        ? 'text-ink-primary'
                        : 'text-ink-secondary hover:bg-surface/60 hover:text-ink-primary'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="veil-nav-active"
                        transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                        className="veil-card absolute inset-0 rounded-lg"
                      />
                    )}
                    <Icon
                      className={`relative z-10 h-4 w-4 ${
                        active ? 'text-veil-emerald' : 'text-ink-muted'
                      }`}
                      strokeWidth={1.5}
                    />
                    <span className="relative z-10">{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="veil-card rounded-xl p-3.5">
            <div className="flex items-center justify-between">
              <div>
                <div className="font-mono text-[10px] tracking-[0.08em] text-ink-muted">
                  MASTER STATE
                </div>
                <div className="mt-0.5 text-[12px] font-medium text-ink-primary">
                  {settings.globalEnabled ? 'Stealth Armed' : 'Global Standby'}
                </div>
              </div>
              <HardwareSwitch
                checked={settings.globalEnabled}
                ariaLabel="Toggle global stealth mode"
                onChange={(next) => void updateSettings({ globalEnabled: next })}
              />
            </div>
          </div>
        </aside>

        {/* Main Content */}
        <main className="min-w-0 flex-1 px-10 py-8">
          {section === 'overview' && (
            <motion.div
              key="overview"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.18 }}
              className="flex flex-col gap-6"
            >
              <header className="flex items-end justify-between border-b border-hairline pb-5">
                <div>
                  <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-ink-primary">
                    Overview
                  </h1>
                  <p className="mt-1 text-[13px] text-ink-secondary">
                    Post-load neutralization metrics across Chromium and Edge tabs.
                  </p>
                </div>
                <span className="font-mono text-[11px] tracking-[0.06em] text-ink-muted">
                  ZERO NETWORK BLOCKING
                </span>
              </header>

              {/* Stat Cards */}
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                {[
                  {
                    label: 'TOTAL NEUTRALIZED',
                    value: formatCompactNumber(telemetry.totalNeutralized),
                    meta: 'All engines combined',
                  },
                  {
                    label: 'TIME SAVED',
                    value: formatTimeSaved(telemetry.totalTimeSavedMs),
                    meta: 'YouTube and Spotify',
                  },
                  {
                    label: 'WHITELISTED SITES',
                    value: String(settings.whitelistedDomains.length),
                    meta: 'Bypassed domains',
                  },
                  {
                    label: 'CUSTOM SELECTORS',
                    value: String(totalCustomRules),
                    meta: 'Picker ghost rules',
                  },
                ].map((stat) => (
                  <div key={stat.label} className="veil-card rounded-xl p-4">
                    <div className="font-mono text-[10px] tracking-[0.08em] text-ink-muted">
                      {stat.label}
                    </div>
                    <div className="mt-2 font-mono text-[22px] font-semibold tracking-[-0.02em] text-ink-primary">
                      <RollingCounter value={stat.value} />
                    </div>
                    <div className="mt-1 text-[11px] text-ink-secondary">{stat.meta}</div>
                  </div>
                ))}
              </div>

              {/* 7-Day Activity Chart + Engine Share */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                <section className="veil-card rounded-xl p-5 lg:col-span-2">
                  <div className="flex items-center justify-between">
                    <div>
                      <h2 className="text-[14px] font-medium text-ink-primary">
                        7-Day Neutralization Activity
                      </h2>
                      <p className="mt-0.5 font-mono text-[11px] text-ink-secondary tabular-nums">
                        {activeDay
                          ? `${activeDay.key} · ${activeDay.count} events · ${formatTimeSaved(
                              activeDay.timeSavedMs
                            )} saved`
                          : 'No activity recorded'}
                      </p>
                    </div>
                    <div className="veil-well inline-flex rounded-md p-0.5">
                      {(['count', 'time'] as ChartMetric[]).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => setChartMetric(mode)}
                          className={`rounded px-2.5 py-1 font-mono text-[10px] tracking-[0.06em] transition-colors ${
                            chartMetric === mode
                              ? 'bg-surface text-ink-primary'
                              : 'text-ink-muted hover:text-ink-secondary'
                          }`}
                        >
                          {mode === 'count' ? 'COUNT' : 'TIME'}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="mt-6">
                    <svg
                      viewBox="0 0 560 190"
                      className="h-[190px] w-full overflow-visible"
                      role="img"
                      aria-label="Seven day neutralized ads bar chart"
                    >
                      {[0, 0.5, 1].map((step) => {
                        const y = 148 - step * 124;
                        return (
                          <line
                            key={step}
                            x1="0"
                            y1={y}
                            x2="560"
                            y2={y}
                            stroke="rgba(255,255,255,0.06)"
                            strokeWidth="1"
                          />
                        );
                      })}

                      {chartDays.map((day, idx) => {
                        const val = chartMetric === 'count' ? day.count : day.timeSavedMs;
                        const height = val > 0 ? Math.max(6, (val / chartMax) * 120) : 2;
                        const slotW = 560 / chartDays.length;
                        const barW = 38;
                        const x = idx * slotW + (slotW - barW) / 2;
                        const y = 148 - height;
                        const isActive = activeDay?.key === day.key;
                        const barFill =
                          chartMetric === 'time'
                            ? isActive
                              ? '#F59E0B'
                              : 'rgba(245, 158, 11, 0.45)'
                            : isActive
                              ? '#10B981'
                              : 'rgba(16, 185, 129, 0.42)';

                        return (
                          <g
                            key={day.key}
                            onMouseEnter={() => setHoveredDay(day.key)}
                            onMouseLeave={() => setHoveredDay(null)}
                            className="cursor-pointer"
                          >
                            <rect x={idx * slotW} y="0" width={slotW} height="184" fill="transparent" />
                            <rect
                              x={x}
                              y={y}
                              width={barW}
                              height={height}
                              rx="4"
                              fill={barFill}
                            />
                            <text
                              x={x + barW / 2}
                              y={Math.max(12, y - 7)}
                              textAnchor="middle"
                              fill={isActive ? '#F2F4F7' : '#7E8694'}
                              fontSize="10"
                              fontFamily="JetBrains Mono, monospace"
                            >
                              {chartMetric === 'count'
                                ? day.count
                                : `${Math.round(day.timeSavedMs / 1000)}s`}
                            </text>
                            <text
                              x={x + barW / 2}
                              y="170"
                              textAnchor="middle"
                              fill={isActive ? '#F2F4F7' : '#4E5563'}
                              fontSize="10"
                              fontFamily="JetBrains Mono, monospace"
                            >
                              {day.label}
                            </text>
                          </g>
                        );
                      })}
                    </svg>
                  </div>
                </section>

                <section className="veil-card flex flex-col justify-between rounded-xl p-5">
                  <div>
                    <h2 className="text-[14px] font-medium text-ink-primary">
                      Engine Distribution
                    </h2>
                    <p className="mt-0.5 text-[12px] text-ink-secondary">
                      Neutralizations grouped by runtime engine.
                    </p>

                    <div className="mt-6 flex flex-col gap-4">
                      {(
                        [
                          { id: 'web', label: 'Web Ghoster', count: telemetry.byEngine.web },
                          {
                            id: 'youtube',
                            label: 'YouTube Warp',
                            count: telemetry.byEngine.youtube,
                          },
                          {
                            id: 'spotify',
                            label: 'Spotify Guard',
                            count: telemetry.byEngine.spotify,
                          },
                        ] as const
                      ).map((row) => {
                        const pct = Math.round((row.count / totalEngine) * 100);
                        return (
                          <div key={row.id}>
                            <div className="flex items-center justify-between text-[12px]">
                              <span className="text-ink-primary">{row.label}</span>
                              <span className="font-mono text-[11px] text-ink-secondary tabular-nums">
                                {row.count} ({pct}%)
                              </span>
                            </div>
                            <div className="veil-well mt-2 h-1.5 w-full overflow-hidden rounded-full">
                              <div
                                style={{
                                  width: `${Math.min(100, pct)}%`,
                                  backgroundColor: ENGINE_BADGE_COLORS[row.id],
                                }}
                                className="h-full rounded-full transition-all duration-300"
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  <div className="veil-well mt-6 rounded-lg p-3 font-mono text-[10px] leading-relaxed text-ink-secondary">
                    Off-screen ghosting keeps offsetHeight positive and DOM nodes intact so anti-adblock checks pass silently.
                  </div>
                </section>
              </div>
            </motion.div>
          )}

          {section === 'logs' && (
            <motion.div
              key="logs"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.18 }}
              className="flex flex-col gap-5"
            >
              <header className="flex items-end justify-between border-b border-hairline pb-5">
                <div>
                  <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-ink-primary">
                    Live Activity Log
                  </h1>
                  <p className="mt-1 text-[13px] text-ink-secondary">
                    Chronological event stream capped at the latest 250 operations.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void clearActivityLogs()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-hairline bg-surface px-3 font-mono text-[10px] tracking-[0.06em] text-ink-secondary transition-colors hover:border-hairline-strong hover:text-ink-primary"
                >
                  <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                  CLEAR LOG
                </button>
              </header>

              <div className="flex items-center justify-between gap-4">
                <div className="veil-well inline-flex rounded-lg p-0.5">
                  {(['ALL', 'WEB', 'YOUTUBE', 'SPOTIFY'] as LogFilter[]).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setLogFilter(f)}
                      className={`rounded-md px-3 py-1.5 font-mono text-[10px] tracking-[0.08em] transition-colors ${
                        logFilter === f
                          ? 'bg-surface text-ink-primary'
                          : 'text-ink-muted hover:text-ink-secondary'
                      }`}
                    >
                      {f}
                    </button>
                  ))}
                </div>

                <div className="relative w-64">
                  <Search
                    className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
                    strokeWidth={1.5}
                  />
                  <input
                    type="text"
                    value={logQuery}
                    onChange={(e) => setLogQuery(e.target.value)}
                    placeholder="Filter domain or action"
                    className="veil-well h-8 w-full rounded-md pl-8 pr-3 font-mono text-[11px] text-ink-primary placeholder:text-ink-muted"
                  />
                </div>
              </div>

              <div className="veil-card overflow-hidden rounded-xl">
                <div className="grid grid-cols-[84px_170px_145px_1fr_76px] border-b border-hairline bg-well px-4 py-2.5 font-mono text-[10px] tracking-[0.08em] text-ink-muted">
                  <span>TIME</span>
                  <span>DOMAIN</span>
                  <span>ACTION</span>
                  <span>DETAIL</span>
                  <span className="text-right">SAVED</span>
                </div>

                <div className="veil-scroll max-h-[480px] overflow-y-auto divide-y divide-white/[0.04]">
                  {filteredLogs.length === 0 ? (
                    <div className="px-4 py-12 text-center font-mono text-[12px] text-ink-muted">
                      No matching events recorded.
                    </div>
                  ) : (
                    filteredLogs.map((entry) => (
                      <div
                        key={entry.id}
                        className="grid grid-cols-[84px_170px_145px_1fr_76px] items-center px-4 py-2.5 font-mono text-[11px] hover:bg-white/[0.015]"
                      >
                        <span className="text-ink-muted tabular-nums">
                          {formatTimestamp(entry.timestamp)}
                        </span>
                        <span className="truncate pr-3 text-ink-primary">{entry.domain}</span>
                        <span
                          style={{ color: ENGINE_BADGE_COLORS[entry.engine] }}
                          className="truncate pr-2 text-[10px] tracking-[0.04em]"
                        >
                          {entry.action}
                        </span>
                        <span className="truncate pr-3 text-ink-secondary">{entry.detail}</span>
                        <span className="text-right text-ink-secondary tabular-nums">
                          {entry.timeSavedMs > 0 ? formatTimeSaved(entry.timeSavedMs) : String(entry.count)}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </motion.div>
          )}

          {section === 'rules' && (
            <motion.div
              key="rules"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.18 }}
              className="flex flex-col gap-6"
            >
              <header className="border-b border-hairline pb-5">
                <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-ink-primary">
                  Site Rules & Whitelist
                </h1>
                <p className="mt-1 text-[13px] text-ink-secondary">
                  Control bypassed domains and inspect custom selectors created by the Element Ghost Picker.
                </p>
              </header>

              <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                {/* Whitelist */}
                <section className="veil-card flex flex-col rounded-xl p-5">
                  <h2 className="text-[14px] font-medium text-ink-primary">Whitelisted Domains</h2>
                  <p className="mt-0.5 text-[12px] text-ink-secondary">
                    All Veil engines stand down on these domains and their subdomains.
                  </p>

                  <div className="mt-4 flex gap-2">
                    <input
                      type="text"
                      value={whitelistInput}
                      onChange={(e) => setWhitelistInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleAddWhitelist();
                      }}
                      placeholder="example.com"
                      className="veil-well h-9 flex-1 rounded-md px-3 font-mono text-[12px] text-ink-primary placeholder:text-ink-muted"
                    />
                    <button
                      type="button"
                      onClick={() => void handleAddWhitelist()}
                      className="inline-flex h-9 items-center gap-1.5 rounded-md border border-hairline-strong bg-surface px-3 font-mono text-[11px] text-ink-primary hover:bg-[#171A21]"
                    >
                      <Plus className="h-3.5 w-3.5" strokeWidth={1.5} />
                      ADD
                    </button>
                  </div>

                  <div className="mt-4 flex flex-col gap-1.5">
                    {settings.whitelistedDomains.length === 0 ? (
                      <div className="veil-well rounded-lg px-3 py-6 text-center font-mono text-[11px] text-ink-muted">
                        No whitelisted domains.
                      </div>
                    ) : (
                      settings.whitelistedDomains.map((domain) => (
                        <div
                          key={domain}
                          className="veil-well flex items-center justify-between rounded-md px-3 py-2"
                        >
                          <span className="font-mono text-[12px] text-ink-primary">{domain}</span>
                          <button
                            type="button"
                            onClick={() => void toggleDomainWhitelist(domain)}
                            aria-label={`Remove ${domain} from whitelist`}
                            className="text-ink-muted transition-colors hover:text-ink-primary"
                          >
                            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                </section>

                {/* Custom Selectors */}
                <section className="veil-card flex flex-col rounded-xl p-5">
                  <h2 className="text-[14px] font-medium text-ink-primary">
                    Custom Ghost Selectors
                  </h2>
                  <p className="mt-0.5 text-[12px] text-ink-secondary">
                    Per-domain CSS selectors neutralized off-screen after page load.
                  </p>

                  <div className="mt-4 flex flex-col gap-2">
                    <input
                      type="text"
                      value={ruleDomainInput}
                      onChange={(e) => setRuleDomainInput(e.target.value)}
                      placeholder="Domain (e.g. news.example.com)"
                      className="veil-well h-9 rounded-md px-3 font-mono text-[12px] text-ink-primary placeholder:text-ink-muted"
                    />
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={ruleSelectorInput}
                        onChange={(e) => setRuleSelectorInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void handleAddRule();
                        }}
                        placeholder="CSS selector (e.g. .promo-banner)"
                        className="veil-well h-9 flex-1 rounded-md px-3 font-mono text-[12px] text-ink-primary placeholder:text-ink-muted"
                      />
                      <button
                        type="button"
                        onClick={() => void handleAddRule()}
                        className="inline-flex h-9 items-center gap-1.5 rounded-md border border-hairline-strong bg-surface px-3 font-mono text-[11px] text-ink-primary hover:bg-[#171A21]"
                      >
                        <Plus className="h-3.5 w-3.5" strokeWidth={1.5} />
                        ADD
                      </button>
                    </div>
                    {ruleError && (
                      <div className="font-mono text-[11px] text-veil-amber">{ruleError}</div>
                    )}
                  </div>

                  <div className="veil-scroll mt-4 flex max-h-[340px] flex-col gap-3 overflow-y-auto">
                    {customRuleEntries.length === 0 ? (
                      <div className="veil-well rounded-lg px-3 py-6 text-center font-mono text-[11px] text-ink-muted">
                        Use the Element Ghost Picker in the popup or add a rule above.
                      </div>
                    ) : (
                      customRuleEntries.map(([domain, selectors]) => (
                        <div key={domain} className="veil-well rounded-lg p-3">
                          <div className="font-mono text-[11px] font-medium text-veil-emerald">
                            {domain}
                          </div>
                          <div className="mt-2 flex flex-col gap-1.5">
                            {selectors.map((selector) => (
                              <div
                                key={`${domain}-${selector}`}
                                className="flex items-center justify-between gap-2 rounded bg-canvas/80 px-2.5 py-1.5"
                              >
                                <code className="truncate font-mono text-[11px] text-ink-primary">
                                  {selector}
                                </code>
                                <button
                                  type="button"
                                  onClick={() => void removeCustomSelector(domain, selector)}
                                  aria-label={`Delete selector ${selector} on ${domain}`}
                                  className="shrink-0 text-ink-muted transition-colors hover:text-ink-primary"
                                >
                                  <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </section>
              </div>
            </motion.div>
          )}

          {section === 'settings' && (
            <motion.div
              key="settings"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.18 }}
              className="flex flex-col gap-6"
            >
              <header className="border-b border-hairline pb-5">
                <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-ink-primary">
                  Engine Settings
                </h1>
                <p className="mt-1 text-[13px] text-ink-secondary">
                  Fine-tune runtime behavior, experimental hooks, and configuration backups.
                </p>
              </header>

              {statusNotice && (
                <div
                  className={`rounded-lg border px-4 py-2.5 font-mono text-[11px] ${
                    statusNotice.kind === 'ok'
                      ? 'border-veil-emerald/35 bg-veil-emerald/10 text-veil-emerald'
                      : 'border-veil-amber/35 bg-veil-amber/10 text-veil-amber'
                  }`}
                >
                  {statusNotice.text}
                </div>
              )}

              <section className="veil-card divide-y divide-white/[0.05] rounded-xl">
                {[
                  {
                    title: 'Web Stealth Ghoster',
                    desc: 'Post-load off-screen displacement for standard websites with bait immunity.',
                    checked: settings.webStealthEnabled,
                    onChange: (next: boolean) => void updateSettings({ webStealthEnabled: next }),
                  },
                  {
                    title: 'YouTube Ad Warp',
                    desc: 'Mutes active video ads, applies 16x warp, and triggers skip controls cleanly.',
                    checked: settings.youtubeWarpEnabled,
                    onChange: (next: boolean) => void updateSettings({ youtubeWarpEnabled: next }),
                  },
                  {
                    title: 'YouTube Warp Overlay Badge',
                    desc: 'Shows a subtle top-right player pill while an ad break is being warped.',
                    checked: settings.youtubeWarpBadge,
                    onChange: (next: boolean) => void updateSettings({ youtubeWarpBadge: next }),
                  },
                  {
                    title: 'Spotify Audio Guard',
                    desc: 'Mutes the browser tab during Spotify Web audio ads while respecting manual mute.',
                    checked: settings.spotifyGuardEnabled,
                    onChange: (next: boolean) => void updateSettings({ spotifyGuardEnabled: next }),
                  },
                  {
                    title: 'Spotify Experimental Deep Skip',
                    desc: 'Layer 3 MAIN-world payload neutralizer. Falls back immediately to tab mute on error.',
                    checked: settings.spotifyDeepSkip,
                    accent: 'amber' as const,
                    onChange: (next: boolean) => void updateSettings({ spotifyDeepSkip: next }),
                  },
                  {
                    title: 'Unlock Scroll Traps',
                    desc: 'Restores page overflow only when a confirmed anti-adblock modal has been ghosted.',
                    checked: settings.unlockScrollTraps,
                    onChange: (next: boolean) => void updateSettings({ unlockScrollTraps: next }),
                  },
                  {
                    title: 'Toolbar Badge Counter',
                    desc: 'Displays per-tab neutralized count on the extension icon.',
                    checked: settings.showBadgeCount,
                    onChange: (next: boolean) => void updateSettings({ showBadgeCount: next }),
                  },
                ].map((row) => (
                  <div key={row.title} className="flex items-center justify-between gap-6 px-5 py-4">
                    <div>
                      <div className="text-[13.5px] font-medium text-ink-primary">{row.title}</div>
                      <div className="mt-0.5 text-[12px] text-ink-secondary">{row.desc}</div>
                    </div>
                    <HardwareSwitch
                      checked={row.checked}
                      size="md"
                      accent={row.accent ?? 'emerald'}
                      ariaLabel={`Toggle ${row.title}`}
                      onChange={row.onChange}
                    />
                  </div>
                ))}
              </section>

              <section className="veil-card rounded-xl p-5">
                <h2 className="text-[14px] font-medium text-ink-primary">
                  Backup & Telemetry Maintenance
                </h2>
                <p className="mt-0.5 text-[12px] text-ink-secondary">
                  Export or restore your whitelist, custom selectors, and engine toggles.
                </p>

                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={handleExport}
                    className="inline-flex h-9 items-center gap-2 rounded-md border border-hairline-strong bg-surface px-4 font-mono text-[11px] text-ink-primary transition-colors hover:bg-[#171A21]"
                  >
                    <Download className="h-3.5 w-3.5 text-veil-emerald" strokeWidth={1.5} />
                    EXPORT JSON
                  </button>

                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex h-9 items-center gap-2 rounded-md border border-hairline bg-surface px-4 font-mono text-[11px] text-ink-primary transition-colors hover:border-hairline-strong hover:bg-[#171A21]"
                  >
                    <Upload className="h-3.5 w-3.5 text-ink-secondary" strokeWidth={1.5} />
                    IMPORT JSON
                  </button>

                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="application/json,.json"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) {
                        void handleImportFile(file);
                      }
                      e.target.value = '';
                    }}
                  />

                  <button
                    type="button"
                    onClick={() => void handleResetTelemetry()}
                    className={`ml-auto inline-flex h-9 items-center gap-2 rounded-md border px-4 font-mono text-[11px] transition-colors ${
                      confirmReset
                        ? 'border-veil-amber/60 bg-veil-amber/15 text-veil-amber'
                        : 'border-hairline bg-well text-ink-secondary hover:border-hairline-strong hover:text-ink-primary'
                    }`}
                  >
                    <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.5} />
                    {confirmReset ? 'CONFIRM RESET' : 'RESET TELEMETRY'}
                  </button>
                </div>
              </section>
            </motion.div>
          )}
        </main>
      </div>
    </div>
  );
}
