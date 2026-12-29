import { useSyncExternalStore } from 'react';

export type OcrEnginePreference = 'auto' | 'winrt' | 'rapidocr' | 'ai-vision';

export interface OcrConfig {
  /** Which OCR engine to use when recognizing images. */
  engine: OcrEnginePreference;
  /** Whether manual OCR may fall back to configured Vision AI if local OCR fails. */
  allowAiFallback: boolean;
  /** Whether desktop automatically runs offline OCR on newly pasted images after a short delay. */
  autoOcrOnPaste: boolean;
}

const STORAGE_KEY = 'xingyuenote.ocr.config.v1';

const DEFAULT_OCR_CONFIG: OcrConfig = {
  engine: 'auto',
  allowAiFallback: true,
  autoOcrOnPaste: true,
};

function isEngine(v: unknown): v is OcrEnginePreference {
  return v === 'auto' || v === 'winrt' || v === 'rapidocr' || v === 'ai-vision';
}

function readConfig(): OcrConfig {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_OCR_CONFIG };
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_OCR_CONFIG };
    const parsed = JSON.parse(raw) as Partial<OcrConfig>;
    return {
      engine: isEngine(parsed.engine) ? parsed.engine : 'auto',
      allowAiFallback: typeof parsed.allowAiFallback === 'boolean' ? parsed.allowAiFallback : true,
      autoOcrOnPaste: typeof parsed.autoOcrOnPaste === 'boolean' ? parsed.autoOcrOnPaste : true,
    };
  } catch {
    return { ...DEFAULT_OCR_CONFIG };
  }
}

let currentConfig: OcrConfig = readConfig();
const listeners = new Set<() => void>();

export function loadOcrConfig(): OcrConfig {
  return currentConfig;
}

export function updateOcrConfig(patch: Partial<OcrConfig>): OcrConfig {
  currentConfig = {
    engine: patch.engine !== undefined && isEngine(patch.engine) ? patch.engine : currentConfig.engine,
    allowAiFallback: typeof patch.allowAiFallback === 'boolean' ? patch.allowAiFallback : currentConfig.allowAiFallback,
    autoOcrOnPaste: typeof patch.autoOcrOnPaste === 'boolean' ? patch.autoOcrOnPaste : currentConfig.autoOcrOnPaste,
  };
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(currentConfig));
    }
  } catch {
    /* ignore */
  }
  listeners.forEach((fn) => fn());
  return currentConfig;
}

export function subscribeOcrConfig(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useOcrConfig(): OcrConfig {
  return useSyncExternalStore(subscribeOcrConfig, loadOcrConfig, () => DEFAULT_OCR_CONFIG);
}
