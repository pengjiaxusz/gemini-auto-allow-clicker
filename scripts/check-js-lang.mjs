#!/usr/bin/env node
// 油猴脚本与 TS/JS 源码语言门禁：
// 1. 强制 TS/JS 代码标识符使用英文（禁止中文等非 ASCII 标识符）
// 2. 强制代码注释使用中文（自动跳过 UserScript 元数据头、映射/类型简注与 lang-ok 豁免）
// 3. 校验构建产物 .user.js 元数据头包含 @name、@version、@updateURL 与 @downloadURL

import fs from 'node:fs';
import path from 'node:path';

const ROOT_DIR = process.cwd();
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', '.agents', '.github', '.pengj-templates', '.vitest']);
const HAN_RE = /[\u3400-\u9FFF\uF900-\uFAFF]/;
const ENGLISH_WORD_RE = /[A-Za-z]{3,}/g;
const REGEX_PREFIX_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'in',
  'of',
  'typeof',
  'void',
  'delete',
  'await',
  'yield',
  'else',
]);

// 递归收集仓库内的 .ts / .tsx / .js / .mjs 源码文件
function collectSourceFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectSourceFiles(fullPath, out);
    } else if (entry.isFile() && /\.(?:m?js|tsx?)$/.test(entry.name)) {
      out.push(fullPath);
    }
  }
  return out;
}

// 轻量词法扫描：分离注释、字符串/模板/正则字面量与代码区标识符
function scanSource(source, isTsx = false) {
  const comments = [];
  const nonAsciiIdents = [];

  let i = 0;
  let line = 1;
  const n = source.length;
  let inUserScriptHeader = false;
  let prevToken = '';

  const canStartRegex = (tok) =>
    tok === '' ||
    '([{:;,=!?&|+-*%^~<>'.includes(tok) ||
    REGEX_PREFIX_KEYWORDS.has(tok);

  while (i < n) {
    const ch = source[i];
    const next = source[i + 1] || '';

    if (ch === '\n') {
      line += 1;
      i += 1;
      continue;
    }

    // 单行注释
    if (ch === '/' && next === '/') {
      const startLine = line;
      const start = i;
      i += 2;
      while (i < n && source[i] !== '\n') i += 1;
      const raw = source.slice(start, i);
      if (/^\/\/\s*==UserScript==\s*$/.test(raw)) {
        inUserScriptHeader = true;
      } else if (/^\/\/\s*==\/UserScript==\s*$/.test(raw)) {
        inUserScriptHeader = false;
      } else if (!inUserScriptHeader) {
        comments.push({ line: startLine, text: raw.slice(2).trim() });
      }
      continue;
    }

    // 块注释
    if (ch === '/' && next === '*') {
      const startLine = line;
      const start = i;
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') line += 1;
        i += 1;
      }
      i = Math.min(n, i + 2);
      const raw = source.slice(start + 2, Math.max(start + 2, i - 2)).trim();
      comments.push({ line: startLine, text: raw });
      continue;
    }

    // 单/双引号字符串
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      while (i < n && source[i] !== quote) {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === '\n') line += 1;
        i += 1;
      }
      i = Math.min(n, i + 1);
      prevToken = quote;
      continue;
    }

    // 模板字符串（跳过字面量文本，不误报其中的中文提示）
    if (ch === '`') {
      i += 1;
      let braceDepth = 0;
      while (i < n) {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === '\n') {
          line += 1;
          i += 1;
          continue;
        }
        if (source[i] === '$' && source[i + 1] === '{') {
          braceDepth += 1;
          i += 2;
          continue;
        }
        if (braceDepth > 0 && source[i] === '}') {
          braceDepth -= 1;
          i += 1;
          continue;
        }
        if (braceDepth === 0 && source[i] === '`') {
          i += 1;
          break;
        }
        i += 1;
      }
      prevToken = '`';
      continue;
    }

    // 正则字面量（TSX 文件跳过以免与闭合标签冲突）
    if (!isTsx && ch === '/' && canStartRegex(prevToken)) {
      let j = i + 1;
      let inClass = false;
      let closed = false;
      while (j < n && source[j] !== '\n') {
        if (source[j] === '\\') {
          j += 2;
          continue;
        }
        if (source[j] === '[') inClass = true;
        else if (source[j] === ']') inClass = false;
        else if (source[j] === '/' && !inClass) {
          closed = true;
          j += 1;
          while (j < n && /[a-z]/i.test(source[j])) j += 1;
          break;
        }
        j += 1;
      }
      if (closed) {
        i = j;
        prevToken = '/';
        continue;
      }
    }

    // 识别 ASCII 标识符/关键字，用于准确判断正则前缀
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      while (i < n && /[A-Za-z0-9_$]/.test(source[i])) i += 1;
      prevToken = source.slice(start, i);
      continue;
    }

    // 检测代码区中的非 ASCII 标识符（TSX 文本节点内的中文文案允许）
    if (ch.charCodeAt(0) >= 0x80) {
      const startLine = line;
      const start = i;
      while (i < n && source[i].charCodeAt(0) >= 0x80) i += 1;
      if (!isTsx) {
        nonAsciiIdents.push({ line: startLine, text: source.slice(start, i) });
      }
      prevToken = 'ident';
      continue;
    }

    if (!/\s/.test(ch)) {
      prevToken = ch;
    }
    i += 1;
  }

  return { comments, nonAsciiIdents };
}

// 判断注释是否为英文自然语言句子（放行短符号/映射简注、URL 及 lang-ok）
function isEnglishProseComment(text) {
  if (!text) return false;
  if (HAN_RE.test(text)) return false;
  if (/lang-ok\s*:|eslint|@ts-|biome-ignore|https?:\/\//i.test(text)) return false;
  if (/->/.test(text)) return false;
  const cleaned = text
    .replace(/['"`][^'"`]*['"`]/g, ' ')
    .replace(/[{}()[\]|:<>=+\-/*.,;?!0-9_]/g, ' ');
  const words = cleaned.match(ENGLISH_WORD_RE) || [];
  return words.length >= 4;
}

// 校验油猴脚本头部元数据是否完整
function checkUserscriptHeader(relPath, source, errors) {
  const headerMatch = source.match(/\/\/\s*==UserScript==([\s\S]*?)\/\/\s*==\/UserScript==/);
  if (!headerMatch) {
    errors.push(`${relPath}: 缺少 // ==UserScript== 元数据块`);
    return;
  }
  const header = headerMatch[1];
  for (const field of ['@name', '@version', '@updateURL', '@downloadURL']) {
    const re = new RegExp(`^//\\s*${field}\\s+\\S+`, 'm');
    if (!re.test(header)) {
      errors.push(`${relPath}: UserScript 元数据缺少 ${field}`);
    }
  }
}

function main() {
  const files = collectSourceFiles(ROOT_DIR);
  const errors = [];

  for (const file of files) {
    const relPath = path.relative(ROOT_DIR, file);
    const source = fs.readFileSync(file, 'utf8');

    if (relPath.endsWith('.user.js')) {
      checkUserscriptHeader(relPath, source, errors);
    }

    const { comments, nonAsciiIdents } = scanSource(source, relPath.endsWith('.tsx'));

    for (const ident of nonAsciiIdents) {
      errors.push(`${relPath}:${ident.line}: 代码区禁止使用非英文标识符 "${ident.text}"`);
    }

    for (const comment of comments) {
      if (isEnglishProseComment(comment.text)) {
        errors.push(`${relPath}:${comment.line}: 注释需使用中文 -> "${comment.text.slice(0, 60)}"`);
      }
    }
  }

  // 若本地或 CI 已构建出油猴产物，同步校验其 UserScript 元数据头
  const builtScript = path.join(ROOT_DIR, 'packages/gemini-auto-allow-clicker/dist/gemini-auto-allow-clicker.user.js');
  if (fs.existsSync(builtScript)) {
    const relBuilt = path.relative(ROOT_DIR, builtScript);
    checkUserscriptHeader(relBuilt, fs.readFileSync(builtScript, 'utf8'), errors);
  }

  if (errors.length > 0) {
    console.error('TS/JS 语言与油猴元数据门禁未通过：');
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log(`TS/JS 语言与油猴元数据门禁通过（共检查 ${files.length} 个源码文件）。`);
}

main();
