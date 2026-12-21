// 油猴运行时全局 API 类型声明

declare function GM_getValue<T = unknown>(key: string, defaultValue?: T): T;
declare function GM_setValue(key: string, value: unknown): void;
declare function GM_registerMenuCommand(name: string, callback: () => void, accessKey?: string): number;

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
