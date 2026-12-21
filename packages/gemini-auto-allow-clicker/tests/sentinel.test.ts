import { describe, expect, it } from 'vitest';
import { parseLastLineSentinel } from '../src/core/sentinel';

describe('Autopilot 哨兵解析（TypeScript 模块）', () => {
  it('正确解析中文与英文方头括号哨兵', () => {
    expect(parseLastLineSentinel('已完成所有修改\n【自动托管完成】')).toEqual({
      type: 'done',
      rawLine: '【自动托管完成】',
      reason: '',
    });
    expect(parseLastLineSentinel('下一轮继续处理\n【自动托管继续：补齐回归测试】')).toEqual({
      type: 'continue',
      rawLine: '【自动托管继续：补齐回归测试】',
      reason: '补齐回归测试',
    });
    expect(parseLastLineSentinel('已派发后台代理\n【等待子任务：等待 CI 结果】')).toEqual({
      type: 'waiting_subagent',
      rawLine: '【等待子任务：等待 CI 结果】',
      reason: '等待 CI 结果',
    });
    expect(parseLastLineSentinel('请确认方案\n【待人工：选择发布通道】')).toEqual({
      type: 'needs_user',
      rawLine: '【待人工：选择发布通道】',
      reason: '选择发布通道',
    });
    expect(parseLastLineSentinel('任务完毕\n【已完成】')).toEqual({
      type: 'turn_done',
      rawLine: '【已完成】',
      reason: '',
    });
    expect(parseLastLineSentinel('All checks passed\n[AUTOPILOT DONE]')).toEqual({
      type: 'done',
      rawLine: '[AUTOPILOT DONE]',
      reason: '',
    });
  });

  it('开启缺省兜底时可识别未完待续交接语', () => {
    const res = parseLastLineSentinel('本轮已完成第一阶段，下一轮继续验证构建产物。', true);
    expect(res?.type).toBe('continue');
    expect(res?.fallback).toBe(true);
    expect(parseLastLineSentinel('本轮已完成第一阶段，下一轮继续验证构建产物。', false)).toBeNull();
  });

  it('正确解析原生裸文本 WAITING_FOR_SUBAGENTS 及带原因和括号变体', () => {
    expect(parseLastLineSentinel('正在等待后台代理\nWAITING_FOR_SUBAGENTS')).toEqual({
      type: 'waiting_subagent',
      rawLine: 'WAITING_FOR_SUBAGENTS',
      reason: '',
    });
    expect(parseLastLineSentinel('等待中\nwaiting_for_subagents: run integration tests')).toEqual({
      type: 'waiting_subagent',
      rawLine: 'waiting_for_subagents: run integration tests',
      reason: 'run integration tests',
    });
    expect(parseLastLineSentinel('等待中\nWAITING_FOR_SUBAGENTS - collecting logs')).toEqual({
      type: 'waiting_subagent',
      rawLine: 'WAITING_FOR_SUBAGENTS - collecting logs',
      reason: 'collecting logs',
    });
    expect(parseLastLineSentinel('等待中\n[WAITING_FOR_SUBAGENTS: CI check]')).toEqual({
      type: 'waiting_subagent',
      rawLine: '[WAITING_FOR_SUBAGENTS: CI check]',
      reason: 'CI check',
    });
    expect(parseLastLineSentinel('等待中\n【WAITING_FOR_SUBAGENTS：等待子代理回报】')).toEqual({
      type: 'waiting_subagent',
      rawLine: '【WAITING_FOR_SUBAGENTS：等待子代理回报】',
      reason: '等待子代理回报',
    });
  });
});

