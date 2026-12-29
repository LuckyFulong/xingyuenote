declare namespace chrome {
  namespace runtime {
    const id: string;
    const lastError: { message?: string } | undefined;
    function sendMessage<T = unknown>(message: unknown): Promise<T>;
    const onMessage: {
      addListener(
        callback: (
          message: unknown,
          sender: { tab?: { id?: number; windowId?: number } },
          sendResponse: (response?: unknown) => void,
        ) => boolean | void,
      ): void;
      removeListener(
        callback: (
          message: unknown,
          sender: { tab?: { id?: number; windowId?: number } },
          sendResponse: (response?: unknown) => void,
        ) => boolean | void,
      ): void;
    };
    const onInstalled: {
      addListener(callback: () => void): void;
    };
    const onStartup: {
      addListener(callback: () => void): void;
    };
  }
  namespace storage {
    const local: {
      get(keys: string | string[] | Record<string, unknown>): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string | string[]): Promise<void>;
    };
    const session: {
      get(keys: string | string[] | Record<string, unknown>): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string | string[]): Promise<void>;
    };
  }
  namespace tabs {
    interface Tab {
      id?: number;
      windowId?: number;
      url?: string;
      title?: string;
    }
    function query(queryInfo: { active?: boolean; currentWindow?: boolean; windowId?: number }): Promise<Tab[]>;
    function sendMessage<T = unknown>(tabId: number, message: unknown): Promise<T>;
    function captureVisibleTab(
      windowId: number | undefined,
      options: { format: 'png' | 'jpeg'; quality?: number },
    ): Promise<string>;
  }
  namespace scripting {
    function executeScript(injection: {
      target: { tabId: number; allFrames?: boolean };
      files?: string[];
      func?: (...args: unknown[]) => unknown;
    }): Promise<Array<{ result?: unknown }>>;
  }
  namespace contextMenus {
    function removeAll(callback?: () => void): void;
    function create(createProperties: {
      id: string;
      parentId?: string;
      title: string;
      contexts: string[];
    }): void;
    const onClicked: {
      addListener(callback: (info: { menuItemId: string | number; selectionText?: string }, tab?: chrome.tabs.Tab) => void): void;
    };
  }
  namespace action {
    function setBadgeText(details: { text: string; tabId?: number }): Promise<void>;
    function setBadgeBackgroundColor(details: { color: string; tabId?: number }): Promise<void>;
    function setTitle(details: { title: string; tabId?: number }): Promise<void>;
  }
  namespace commands {
    const onCommand: {
      addListener(callback: (command: string) => void): void;
    };
  }
}

interface ChromeDebuggerApi {
  attach(target: { tabId?: number }, requiredVersion: string, callback?: () => void): void;
  detach(target: { tabId?: number }, callback?: () => void): void;
  sendCommand<T = unknown>(
    target: { tabId?: number },
    method: string,
    commandParams?: Record<string, unknown>,
    callback?: (result?: T) => void,
  ): void;
}
