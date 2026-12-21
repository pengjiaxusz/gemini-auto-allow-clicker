import { describe, expect, it } from 'vitest';
import {
  computeGoogleVerifyDeferMs,
  findBlockingGoogleVerifyTab,
} from '../src/core/refreshGuard';

describe('跨标签页谷歌人机验证刷新联动门禁（refreshGuard）', () => {
  const NOW = 1_700_000_000_000;

  it('存在存活且心跳新鲜的 google_verify 标签页时返回阻塞信息', () => {
    const blocker = findBlockingGoogleVerifyTab(
      {
        accounts: {
          '0': {
            tabs: {
              'tab-normal': {
                tabId: 'tab-normal',
                refreshMode: 'normal',
                lastHeartbeatAt: NOW - 5_000,
              },
            },
          },
          '8': {
            tabs: {
              'tab-verify-old': {
                tabId: 'tab-verify-old',
                title: '旧验证页',
                refreshMode: 'google_verify',
                lastHeartbeatAt: NOW - 20_000,
                verifyTargetAt: NOW + 60_000,
              },
              'tab-verify-new': {
                tabId: 'tab-verify-new',
                title: 'Chahu 界面优化',
                refreshMode: 'google_verify',
                lastHeartbeatAt: NOW - 3_000,
                verifyTargetAt: NOW + 45_000,
                verifyPaused: false,
              },
            },
          },
        },
      },
      { currentTabId: 'tab-normal', now: NOW },
    );

    expect(blocker).toEqual({
      accountIndex: '8',
      tabId: 'tab-verify-new',
      title: 'Chahu 界面优化',
      lastHeartbeatAt: NOW - 3_000,
      verifyTargetAt: NOW + 45_000,
      verifyPaused: false,
    });
  });

  it('忽略当前标签页自身、已关闭超宽限、离线、休眠或心跳超时的陈旧记录', () => {
    const blocker = findBlockingGoogleVerifyTab(
      {
        accounts: {
          '1': {
            tabs: {
              'tab-self': {
                tabId: 'tab-self',
                refreshMode: 'google_verify',
                lastHeartbeatAt: NOW - 1_000,
              },
              'tab-closed': {
                tabId: 'tab-closed',
                refreshMode: 'google_verify',
                lastHeartbeatAt: NOW - 1_000,
                closedAt: NOW - 4_000,
              },
              'tab-offline': {
                tabId: 'tab-offline',
                refreshMode: 'google_verify',
                lastHeartbeatAt: NOW - 1_000,
                offline: true,
              },
              'tab-sleeping': {
                tabId: 'tab-sleeping',
                refreshMode: 'google_verify',
                lastHeartbeatAt: NOW - 1_000,
                sleeping: true,
              },
              'tab-retained': {
                tabId: 'tab-retained',
                refreshMode: 'google_verify',
                lastHeartbeatAt: NOW - 1_000,
                retainedClosed: true,
              },
              'tab-stale': {
                tabId: 'tab-stale',
                refreshMode: 'google_verify',
                lastHeartbeatAt: NOW - 4 * 60 * 1000,
              },
            },
          },
        },
      },
      { currentTabId: 'tab-self', now: NOW },
    );

    expect(blocker).toBeNull();
  });

  it('无验证页或注册表为空时返回 null，并正确计算顺延时长', () => {
    expect(findBlockingGoogleVerifyTab(null, { now: NOW })).toBeNull();
    expect(findBlockingGoogleVerifyTab({ accounts: {} }, { now: NOW })).toBeNull();
    expect(computeGoogleVerifyDeferMs({ baseDeferMs: 15_000, jitterMs: 2_300 })).toBe(17_300);
    expect(computeGoogleVerifyDeferMs()).toBe(15_000);
  });
});
