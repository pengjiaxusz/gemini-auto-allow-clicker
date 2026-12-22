// Agent Bus 信号总线纯逻辑单元测试

import { describe, expect, it } from 'vitest';
import {
  buildBusPromptForTask,
  buildQuotaSnapshotPayload,
  computeQuotaSnapshotFingerprint,
  decodeBase64Utf8,
  encodeUtf8Base64,
  extractEtagFromHeaders,
  normalizeAgentBusConfig,
  parseGitHubContentsJson,
  resolvePreferredAccountIndex,
  selectBestTargetTab,
  shouldClaimLeaderLease,
} from '../src/core/agentBus';

describe('Agent Bus 核心纯逻辑', () => {
  it('规范化配置并在缺少 Token 时强制关闭开关', () => {
    const cfgNoToken = normalizeAgentBusConfig({ enabled: true, token: '' });
    expect(cfgNoToken.enabled).toBe(false);
    expect(cfgNoToken.owner).toBe('pengjiaxusz');
    expect(cfgNoToken.repo).toBe('agent-bus');

    const cfgValid = normalizeAgentBusConfig({
      enabled: true,
      token: 'ghp_example_token',
      masterAccountIndex: 4,
      pollIntervalMs: 1000,
    });
    expect(cfgValid.enabled).toBe(true);
    expect(cfgValid.masterAccountIndex).toBe(4);
    expect(cfgValid.pollIntervalMs).toBe(5000);
  });

  it('Leader 选举支持自身续租与过期接管', () => {
    const now = 100000;
    expect(shouldClaimLeaderLease(null, 'tab-a', now, 35000)).toBe(true);
    expect(shouldClaimLeaderLease({ tabId: 'tab-a', accountIndex: 0, updatedAt: now - 5000 }, 'tab-a', now, 35000)).toBe(
      true,
    );
    expect(shouldClaimLeaderLease({ tabId: 'tab-a', accountIndex: 0, updatedAt: now - 5000 }, 'tab-b', now, 35000)).toBe(
      false,
    );
    expect(
      shouldClaimLeaderLease({ tabId: 'tab-a', accountIndex: 0, updatedAt: now - 40000 }, 'tab-b', now, 35000),
    ).toBe(true);
  });

  it('正确编解码含中文的 Base64 与 GitHub Contents JSON', () => {
    const raw = JSON.stringify({ action: 'task', title: '修复样式并提交PR', worker: 'pool' });
    const b64 = encodeUtf8Base64(raw);
    expect(decodeBase64Utf8(b64)).toBe(raw);
    const parsed = parseGitHubContentsJson<{ action: string; title: string }>(
      JSON.stringify({ encoding: 'base64', content: `${b64}\n` }),
    );
    expect(parsed?.action).toBe('task');
    expect(parsed?.title).toBe('修复样式并提交PR');
  });

  it('从响应头提取 ETag 不区分大小写', () => {
    expect(extractEtagFromHeaders('content-type: application/json\r\nETag: "abc123"\r\n')).toBe('"abc123"');
    expect(extractEtagFromHeaders('etag: W/"xyz"\n')).toBe('W/"xyz"');
  });

  it('按实时 5h/周额度自动路由，排除主账号、低额度、忙碌与限额等待账号', () => {
    const now = 200000;
    const registry = {
      accounts: {
        '2': {
          index: 2,
          fiveHourUsedPct: 90, // 仅剩 10%，低于 15% 阈值
          weeklyUsedPct: 20,
          tabs: {
            t2: { tabId: 't2', isChatPage: true, isNewChat: true, isGenerating: false, updatedAt: now },
          },
        },
        '4': {
          index: 4, // 主账号，应被排除
          fiveHourUsedPct: 0,
          weeklyUsedPct: 0,
          tabs: {
            t4: { tabId: 't4', isChatPage: true, isNewChat: true, isGenerating: false, updatedAt: now },
          },
        },
        '5': {
          index: 5,
          fiveHourUsedPct: 0, // 剩 100%
          weeklyUsedPct: 80, // 剩 20%
          tabs: {
            t5: { tabId: 't5', isChatPage: true, isNewChat: true, isGenerating: false, updatedAt: now },
          },
        },
        '9': {
          index: 9,
          fiveHourUsedPct: 0, // 剩 100%
          weeklyUsedPct: 40, // 剩 60% -> 综合分高于 #5
          tabs: {
            t9: { tabId: 't9', isChatPage: true, isNewChat: true, isGenerating: false, updatedAt: now },
          },
        },
      },
    };

    const best = selectBestTargetTab(registry, {
      masterAccountIndex: 4,
      minRem5hPct: 15,
      minRemWeekPct: 5,
      now,
    });
    expect(best?.accountIndex).toBe(9);
    expect(best?.tabId).toBe('t9');

    // 指定排除 #9（模拟故障转移）时应自动落到 #5
    const failover = selectBestTargetTab(registry, {
      masterAccountIndex: 4,
      excludeAccountIndices: [9],
      now,
    });
    expect(failover?.accountIndex).toBe(5);
    expect(failover?.tabId).toBe('t5');
  });

  it('正确识别指定分支与公共池分支的路由意图', () => {
    expect(resolvePreferredAccountIndex('cmd-05', { action: 'task' })).toBe(5);
    expect(resolvePreferredAccountIndex('cmd-pool', { action: 'task', worker: 'pool' })).toBe(null);
    expect(resolvePreferredAccountIndex('cmd-pool', { action: 'task', payload: { target_account: 7 } })).toBe(7);
  });

  it('生成脱敏额度快照且指纹稳定', () => {
    const now = 300000;
    const snap = buildQuotaSnapshotPayload(
      {
        accounts: {
          '1': {
            index: 1,
            fiveHourUsedPct: 10,
            weeklyUsedPct: 30,
            tabs: {
              t1: { tabId: 't1', isChatPage: true, isGenerating: false, updatedAt: now },
            },
          },
        },
      },
      now,
      4,
    );
    expect(snap.accounts).toHaveLength(1);
    expect(snap.accounts[0].rem5hPct).toBe(90);
    expect(snap.accounts[0].remWeekPct).toBe(70);
    expect(snap.accounts[0].idleTabCount).toBe(1);
    expect(computeQuotaSnapshotFingerprint(snap)).toContain('[1,0,90,70,1,0,0]');
  });

  it('空白新对话页（isChat=false 且 isNewChat=true）应被识别为空闲并优先接单', () => {
    const now = 400000;
    const registry = {
      accounts: {
        '1': {
          index: 1,
          fiveHourUsedPct: 4,
          weeklyUsedPct: 13,
          tabs: {
            t1: { tabId: 't1', isChat: false, isNewChat: true, generating: false, lastHeartbeatAt: now },
          },
        },
        '3': {
          index: 3,
          fiveHourUsedPct: 0,
          weeklyUsedPct: 0,
          tabs: {
            t3: { tabId: 't3', isChat: true, isNewChat: false, generating: false, lastHeartbeatAt: now },
          },
        },
        '6': {
          index: 6,
          fiveHourUsedPct: 0,
          weeklyUsedPct: 0,
          tabs: {
            t6: { tabId: 't6', isChat: false, isNewChat: false, generating: false, lastHeartbeatAt: now },
          },
        },
      },
    };

    const best = selectBestTargetTab(registry, { masterAccountIndex: 4, now });
    expect(best?.accountIndex).toBe(1);
    expect(best?.tabId).toBe('t1');
    expect(best?.isNewChat).toBe(true);

    const snap = buildQuotaSnapshotPayload(registry, now, 4);
    const acc1 = snap.accounts.find((a) => a.accountIndex === 1);
    const acc6 = snap.accounts.find((a) => a.accountIndex === 6);
    expect(acc1?.idleTabCount).toBe(1);
    expect(acc1?.busyTabCount).toBe(0);
    expect(acc6?.idleTabCount).toBe(0);
    expect(acc6?.busyTabCount).toBe(1);
  });

  it('组装包含 task_id、ack.py 回报命令与哨兵标记的派单提示词', () => {
    const prompt = buildBusPromptForTask(
      { action: 'task', task_id: 'task-88', title: '测试派单', payload: { instruction: 'ping' } },
      5,
      'pengjiaxusz/agent-bus',
      1,
    );
    expect(prompt).toContain('task-88');
    expect(prompt).toContain('ack-05');
    expect(prompt).toContain('第 1 次额度故障转移接力');
    expect(prompt).toContain('核心指令：ping');
    expect(prompt).toContain('严禁在命令中拼接');
    expect(prompt).toContain('【自动托管完成】');
  });
});
