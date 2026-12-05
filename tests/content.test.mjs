import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { validateContent } from '../content-validation.mjs';

const source = JSON.parse(await readFile(new URL('../data/content.json', import.meta.url), 'utf8'));

test('靜態載入的遊戲內容保留完整資料驗證', () => {
  const config = structuredClone(source);
  assert.equal(validateContent(config), config);

  config.maps[0].width = 1;
  assert.throws(() => validateContent(config), /寬度|width/);
});
