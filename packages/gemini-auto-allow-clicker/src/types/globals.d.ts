// 油猴运行时全局 API 类型声明

declare function GM_getValue<T = unknown>(key: string, defaultValue?: T): T;
declare function GM_setValue(key: string, value: unknown): void;
declare function GM_registerMenuCommand(name: string, callback: () => void, accessKey?: string): number;
declare function GM_addValueChangeListener(
  name: string,
  callback: (name: string, oldValue: unknown, newValue: unknown, remote: boolean) => void,
): number;
declare function GM_removeValueChangeListener(listenerId: number): void;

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
