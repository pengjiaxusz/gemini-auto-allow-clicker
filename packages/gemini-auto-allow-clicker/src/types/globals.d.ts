// 油猴运行时全局 API 类型声明

interface GmXmlHttpRequestResponse {
  status: number;
  statusText?: string;
  responseText: string;
  responseHeaders?: string;
}

interface GmXmlHttpRequestDetails {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url: string;
  headers?: Record<string, string>;
  data?: string;
  timeout?: number;
  nocache?: boolean;
  onload?: (response: GmXmlHttpRequestResponse) => void;
  onerror?: (error: unknown) => void;
  ontimeout?: () => void;
}

declare function GM_getValue<T = unknown>(key: string, defaultValue?: T): T;
declare function GM_setValue(key: string, value: unknown): void;
declare function GM_registerMenuCommand(name: string, callback: () => void, accessKey?: string): number;
declare function GM_addValueChangeListener(
  name: string,
  callback: (name: string, oldValue: unknown, newValue: unknown, remote: boolean) => void,
): number;
declare function GM_removeValueChangeListener(listenerId: number): void;
declare function GM_xmlhttpRequest(details: GmXmlHttpRequestDetails): void;

declare const GM_info:
  | {
      script?: {
        version?: string;
        name?: string;
      };
    }
  | undefined;

interface Window {
  __geminiAutoAllowCleanup?: (reason?: string) => void;
  __geminiAutoAllowRuntimeId?: string;
}
