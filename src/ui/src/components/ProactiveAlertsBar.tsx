import { AlertTriangle, BatteryWarning, Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { HealthPayload, ObsRuntimeState } from "../lib/types";

interface ProactiveAlertsBarProps {
  obs: ObsRuntimeState | null;
  health: HealthPayload | null;
  batteryLow: number | null;
  t: (key: string, values?: Record<string, string | number>) => string;
}

const SOUND_PREF_KEY = "mc_alert_sound";

function playAlertBeep(): void {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(660, now);
    osc.frequency.setValueAtTime(520, now + 0.14);
    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.34);
    setTimeout(() => void ctx.close().catch(() => {}), 500);
  } catch {
    // AudioContext blocked or unavailable
  }
}

export function ProactiveAlertsBar({
  obs,
  health,
  batteryLow,
  t,
}: ProactiveAlertsBarProps) {
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SOUND_PREF_KEY) === "1";
    } catch {
      return false;
    }
  });
  const wasObsConnectedRef = useRef<boolean>(false);

  const obsDisconnected = Boolean(obs?.enabled && obs.connected === false && wasObsConnectedRef.current);
  const filesBroken = health?.filesOk === false;

  useEffect(() => {
    if (obs?.connected) {
      wasObsConnectedRef.current = true;
    } else if (obs?.enabled && obs.connected === false && wasObsConnectedRef.current && soundEnabled) {
      playAlertBeep();
    }
  }, [obs?.connected, obs?.enabled, soundEnabled]);

  useEffect(() => {
    if (filesBroken && soundEnabled) {
      playAlertBeep();
    }
  }, [filesBroken, soundEnabled]);

  const alerts: Array<{ id: string; text: string; isBattery?: boolean }> = [];
  if (filesBroken) {
    alerts.push({
      id: "files",
      text: t("alert.filesFailed", { error: health?.lastError || "—" }),
    });
  }
  if (obsDisconnected) {
    alerts.push({
      id: "obs",
      text: t("alert.obsDisconnected"),
    });
  }
  if (batteryLow !== null) {
    alerts.push({
      id: "battery",
      text: t("alert.batteryLow", { level: batteryLow }),
      isBattery: true,
    });
  }

  if (alerts.length === 0) return null;

  const toggleSound = () => {
    const next = !soundEnabled;
    setSoundEnabled(next);
    try {
      localStorage.setItem(SOUND_PREF_KEY, next ? "1" : "0");
    } catch {
      // ignore
    }
    if (next) playAlertBeep();
  };

  return (
    <div className="border-b border-amber-500/30 bg-amber-500/12 px-4 py-1.5 text-xs text-amber-200">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-3">
          {alerts.map((a) => (
            <span key={a.id} className="inline-flex items-center gap-1.5 font-semibold">
              {a.isBattery ? (
                <BatteryWarning className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
              ) : (
                <AlertTriangle className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
              )}
              <span>{a.text}</span>
            </span>
          ))}
        </div>

        <button
          type="button"
          onClick={toggleSound}
          title={soundEnabled ? t("alert.soundOn") : t("alert.soundOff")}
          className="inline-flex items-center gap-1 rounded-full border border-amber-500/35 bg-black/25 px-2.5 py-0.5 text-[11px] font-semibold text-amber-100 transition hover:bg-black/40"
        >
          {soundEnabled ? (
            <Volume2 className="h-3 w-3" aria-hidden="true" />
          ) : (
            <VolumeX className="h-3 w-3 opacity-75" aria-hidden="true" />
          )}
          <span>{soundEnabled ? t("alert.soundOn") : t("alert.soundOff")}</span>
        </button>
      </div>
    </div>
  );
}
