import { describe, expect, it } from 'vitest';
import {
  detectActiveSubagentIndicator,
  matchNativeSubagentRunningText,
} from '../src/core/subagent';

const UI_ATTR = 'data-gemini-auto-allow-ui';

describe('原生子智能体运行指示器检测（TypeScript 模块）', () => {
  it('支持简繁中文、英文以及带总数后缀的运行文案', () => {
    expect(matchNativeSubagentRunningText('1 个子智能体正在运行')).toEqual({
      text: '1 个子智能体正在运行',
      count: 1,
    });
    expect(matchNativeSubagentRunningText('1 个子智能体正在运行（共 2 个）')).toEqual({
      text: '1 个子智能体正在运行（共 2 个）',
      count: 1,
    });
    expect(matchNativeSubagentRunningText('2 個子代理程式正在執行 (共 3 個)')).toEqual({
      text: '2 個子代理程式正在執行 (共 3 個)',
      count: 2,
    });
    expect(matchNativeSubagentRunningText('1 sub-agent running (2 total)')).toEqual({
      text: '1 sub-agent running (2 total)',
      count: 1,
    });
    expect(matchNativeSubagentRunningText('1 of 2 sub-agents running')).toEqual({
      text: '1 of 2 sub-agents running',
      count: 1,
    });
    expect(matchNativeSubagentRunningText('1/2 subagents running')).toEqual({
      text: '1/2 subagents running',
      count: 1,
    });
    expect(matchNativeSubagentRunningText('Subagents are running')).toEqual({
      text: 'Subagents are running',
      count: null,
    });
  });

  it('拒绝正文长句、已完成文案与无关提示', () => {
    expect(matchNativeSubagentRunningText('')).toBeNull();
    expect(matchNativeSubagentRunningText('已派发子代理前往触发远程 CI 门禁，如果弹出权限申请直接同意即可。')).toBeNull();
    expect(matchNativeSubagentRunningText('1 个子智能体已完成运行')).toBeNull();
    expect(matchNativeSubagentRunningText('1 subagent finished running')).toBeNull();
  });

  it('下方追加空 user-query 与新 model-response 时仍能识别前段回复的 remy-subagents-status-row', () => {
    document.body.innerHTML = `
      <div class="conversation-container">
        <user-query>请并行启动两个子代理处理任务</user-query>
        <model-response>
          <div class="markdown"><p>已启动两个子代理并行推进前置准备</p></div>
          <remy-subagents-status-row>
            <div role="status" class="subagents-status-row">
              <span class="gds-body-l">1 个子智能体正在运行（共 2 个）</span>
            </div>
          </remy-subagents-status-row>
        </model-response>
      </div>
      <div class="conversation-container">
        <user-query></user-query>
        <model-response>
          <spark-thinking-steps>
            <div class="step-text">读取子智能体输出</div>
          </spark-thinking-steps>
        </model-response>
      </div>
    `;

    expect(detectActiveSubagentIndicator([document], UI_ATTR)).toEqual({
      type: 'waiting_subagent',
      source: 'native',
      count: 1,
      reason: '1 个子智能体正在运行（共 2 个）',
    });
  });

  it('忽略 markdown 正文、思考步骤与更早历史轮次中的普通文本节点', () => {
    document.body.innerHTML = `
      <div class="conversation-container">
        <user-query>上一轮问题</user-query>
        <model-response>
          <span>1 个子智能体正在运行</span>
        </model-response>
      </div>
      <div class="conversation-container">
        <user-query>本轮新问题</user-query>
        <model-response>
          <spark-thinking-steps>
            <div>1 个子智能体正在运行（共 2 个）</div>
          </spark-thinking-steps>
          <div class="markdown"><p>1 个子智能体正在运行</p></div>
        </model-response>
      </div>
    `;

    expect(detectActiveSubagentIndicator([document], UI_ATTR)).toBeNull();
  });
});
