export interface ToastActionEntry {
  message: string;
  label: string;
  onAction: () => void;
}

let activeToastAction: ToastActionEntry | null = null;

export function setToastAction(entry: ToastActionEntry | null): void {
  activeToastAction = entry;
}

export function getToastAction(message: string): ToastActionEntry | null {
  if (!activeToastAction || activeToastAction.message !== message) return null;
  return activeToastAction;
}

export function clearToastAction(): void {
  activeToastAction = null;
}
