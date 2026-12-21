import { describe, expect, it } from 'vitest';
import {
  detectActiveSubagentIndicator,
  matchInterruptedPendingHeaderText,
  matchNativeSubagentCompletedText,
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

  it('支持已完成子智能体文案与中断挂起头部文案匹配', () => {
    expect(matchNativeSubagentCompletedText('所有子智能体均已完成')).toBe(true);
    expect(matchNativeSubagentCompletedText('All subagents completed')).toBe(true);
    expect(matchNativeSubagentCompletedText('1 个子智能体正在运行')).toBe(false);

    expect(matchInterruptedPendingHeaderText('Task processing was interrupted and remains pending.')).toBe(true);
    expect(matchInterruptedPendingHeaderText('任务处理已中断，仍处于待处理状态')).toBe(true);
    expect(matchInterruptedPendingHeaderText('启动四个并行子代理执行全站优化与功能修复。')).toBe(false);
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

  it('前段回复已完成子智能体，最新回复出现中断挂起且正文为空时判定为等待子任务', () => {
    document.body.innerHTML = `
      <div class="conversation-container">
        <user-query>/go 全程交给你解决了</user-query>
        <model-response>
          <div class="markdown"><p>已启动 4 路并行子代理全力推进全托管闭环</p></div>
          <remy-subagents-status-row>
            <div role="status" class="subagents-status-row">
              <span class="gds-body-l">所有子智能体均已完成</span>
            </div>
          </remy-subagents-status-row>
        </model-response>
      </div>
      <div class="conversation-container">
        <user-query></user-query>
        <model-response>
          <spark-thinking-steps>
            <div class="spark-thinking-container">
              <div class="thinking-header clickable done">
                <span aria-hidden="true" class="gds-body-l">Task processing was interrupted and remains pending.</span>
              </div>
              <div class="thinking-collapsible">
                <div class="subagent-content">
                  <div role="button" class="subagent-main-line" aria-expanded="false">
                    <span class="subagent-tag">智能体 1</span>
                    <span class="subagent-description">Chahu Integrator &amp; Verifier</span>
                  </div>
                  <div class="subagent-drawer"></div>
                </div>
              </div>
            </div>
          </spark-thinking-steps>
          <structured-content-container class="model-response-text has-thoughts processing-state-visible">
            <message-content>
              <div class="markdown"></div>
            </message-content>
          </structured-content-container>
          <div class="response-footer complete has-thoughts gap"></div>
        </model-response>
      </div>
    `;

    expect(detectActiveSubagentIndicator([document], UI_ATTR)).toEqual({
      type: 'waiting_subagent',
      source: 'native',
      count: 1,
      reason: '界面中断待同步（1 个子智能体运行中）',
      interruptedPending: true,
    });
  });

  it('最新回复仅出现中断挂起头部且无子智能体卡片时也能避免误判为本轮结束', () => {
    document.body.innerHTML = `
      <div class="conversation-container">
        <user-query>/go 继续</user-query>
        <model-response>
          <spark-thinking-steps>
            <div class="thinking-header clickable done">
              <span aria-hidden="true" class="gds-body-l">Task processing was interrupted and remains pending.</span>
            </div>
          </spark-thinking-steps>
          <structured-content-container class="model-response-text has-thoughts processing-state-visible">
            <message-content><div class="markdown"></div></message-content>
          </structured-content-container>
        </model-response>
      </div>
    `;

    expect(detectActiveSubagentIndicator([document], UI_ATTR)).toEqual({
      type: 'waiting_subagent',
      source: 'native',
      count: null,
      reason: '界面中断待同步（后台任务挂起）',
      interruptedPending: true,
    });
  });

  it('头部文案变更但存在 processing-state-visible 与空抽屉子智能体卡片时走兜底识别', () => {
    document.body.innerHTML = `
      <div class="conversation-container">
        <user-query>/go 继续</user-query>
        <model-response>
          <spark-thinking-steps>
            <div class="thinking-header clickable done">
              <span aria-hidden="true" class="gds-body-l">Paused while waiting</span>
            </div>
            <div class="subagent-content">
              <div class="subagent-main-line">智能体 1 Worker</div>
              <div class="subagent-drawer"></div>
            </div>
          </spark-thinking-steps>
          <structured-content-container class="model-response-text has-thoughts processing-state-visible">
            <message-content><div class="markdown"></div></message-content>
          </structured-content-container>
        </model-response>
      </div>
    `;

    expect(detectActiveSubagentIndicator([document], UI_ATTR)).toEqual({
      type: 'waiting_subagent',
      source: 'native',
      count: 1,
      reason: '界面中断待同步（1 个子智能体运行中）',
      interruptedPending: true,
    });
  });

  it('最新回复已有非空正文或本条自带已完成状态行时不误报中断挂起态', () => {
    document.body.innerHTML = `
      <div class="conversation-container">
        <user-query>/go 继续</user-query>
        <model-response>
          <spark-thinking-steps>
            <div class="thinking-header clickable done">
              <span aria-hidden="true" class="gds-body-l">Task processing was interrupted and remains pending.</span>
            </div>
          </spark-thinking-steps>
          <structured-content-container class="model-response-text has-thoughts processing-state-visible">
            <message-content><div class="markdown"><p>已完成本轮整合与验证。</p></div></message-content>
          </structured-content-container>
        </model-response>
      </div>
    `;

    expect(detectActiveSubagentIndicator([document], UI_ATTR)).toBeNull();

    document.body.innerHTML = `
      <div class="conversation-container">
        <user-query>/go 继续</user-query>
        <model-response>
          <spark-thinking-steps>
            <div class="thinking-header clickable done">
              <span aria-hidden="true" class="gds-body-l">Task processing was interrupted and remains pending.</span>
            </div>
          </spark-thinking-steps>
          <remy-subagents-status-row>
            <div role="status" class="subagents-status-row">所有子智能体均已完成</div>
          </remy-subagents-status-row>
          <structured-content-container class="model-response-text has-thoughts processing-state-visible">
            <message-content><div class="markdown"></div></message-content>
          </structured-content-container>
        </model-response>
      </div>
    `;

    expect(detectActiveSubagentIndicator([document], UI_ATTR)).toBeNull();
  });

  it('头部文案变更且 subagent-drawer 非空时，满足 processing-state-visible、空 markdown 与无状态行仍判定为等待子任务', () => {
    document.body.innerHTML = `
      <div class="conversation-container">
        <user-query>/go 继续执行</user-query>
        <model-response>
          <spark-thinking-steps>
            <div class="thinking-header clickable done">
              <span aria-hidden="true" class="gds-body-l">Thinking process</span>
            </div>
            <div class="subagent-content">
              <div class="subagent-main-line">智能体 1 Worker</div>
              <div class="subagent-drawer"><p>正在运行测试并收集日志...</p></div>
            </div>
            <div class="subagent-content">
              <div class="subagent-main-line">智能体 2 Reviewer</div>
              <div class="subagent-drawer"><span>Analyzing diff</span></div>
            </div>
          </spark-thinking-steps>
          <structured-content-container class="model-response-text has-thoughts processing-state-visible">
            <message-content><div class="markdown"></div></message-content>
          </structured-content-container>
        </model-response>
      </div>
    `;

    expect(detectActiveSubagentIndicator([document], UI_ATTR)).toEqual({
      type: 'waiting_subagent',
      source: 'native',
      count: 2,
      reason: '界面中断待同步（2 个子智能体运行中）',
      interruptedPending: true,
    });
  });

  it('subagent-drawer 非空但已有非空正文或本条自带已完成状态行时不误报', () => {
    document.body.innerHTML = `
      <div class="conversation-container">
        <user-query>/go 继续执行</user-query>
        <model-response>
          <spark-thinking-steps>
            <div class="subagent-content">
              <div class="subagent-main-line">智能体 1 Worker</div>
              <div class="subagent-drawer"><p>执行日志</p></div>
            </div>
          </spark-thinking-steps>
          <structured-content-container class="model-response-text has-thoughts processing-state-visible">
            <message-content><div class="markdown"><p>已完成全部任务。</p></div></message-content>
          </structured-content-container>
        </model-response>
      </div>
    `;
    expect(detectActiveSubagentIndicator([document], UI_ATTR)).toBeNull();

    document.body.innerHTML = `
      <div class="conversation-container">
        <user-query>/go 继续执行</user-query>
        <model-response>
          <spark-thinking-steps>
            <div class="subagent-content">
              <div class="subagent-main-line">智能体 1 Worker</div>
              <div class="subagent-drawer"><p>执行日志</p></div>
            </div>
          </spark-thinking-steps>
          <remy-subagents-status-row>
            <div role="status" class="subagents-status-row">All subagents completed</div>
          </remy-subagents-status-row>
          <structured-content-container class="model-response-text has-thoughts processing-state-visible">
            <message-content><div class="markdown"></div></message-content>
          </structured-content-container>
        </model-response>
      </div>
    `;
    expect(detectActiveSubagentIndicator([document], UI_ATTR)).toBeNull();
  });
});

