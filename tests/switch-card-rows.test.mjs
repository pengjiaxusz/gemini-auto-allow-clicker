import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = path.resolve(__dirname, '..', 'packages/gemini-auto-allow-clicker/dist/gemini-auto-allow-clicker.user.js');
const scriptSource = fs.readFileSync(SCRIPT_PATH, 'utf8');

// 回归保护：顶部 switchCard 必须挂载核心三行开关，避免精简开关时误删 appendChild 导致面板顶部空白
test('switchCard mounts auto-allow, autopilot, and auto-preset rows in order', () => {
  const autoIdx = scriptSource.indexOf('switchCard.appendChild(autoRow.rowBtn);');
  const apIdx = scriptSource.indexOf('switchCard.appendChild(apRow.rowBtn);');
  const presetIdx = scriptSource.indexOf('switchCard.appendChild(presetRow.rowBtn);');
  const cardMountIdx = scriptSource.indexOf('expanded.appendChild(switchCard);');

  assert.notEqual(autoIdx, -1, 'missing switchCard.appendChild(autoRow.rowBtn)');
  assert.notEqual(apIdx, -1, 'missing switchCard.appendChild(apRow.rowBtn)');
  assert.notEqual(presetIdx, -1, 'missing switchCard.appendChild(presetRow.rowBtn)');
  assert.notEqual(cardMountIdx, -1, 'missing expanded.appendChild(switchCard)');

  assert.ok(autoIdx < apIdx && apIdx < presetIdx, 'switchCard rows should be mounted in order: auto -> autopilot -> preset');
  assert.ok(presetIdx < cardMountIdx, 'switchCard rows should be appended before switchCard is mounted to expanded panel');
});
