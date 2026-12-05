import { readFileSync } from 'node:fs';
import { validateContent } from './content-validation.mjs';

export function loadContent(path) {
  let config;
  try { config = JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) { throw new Error('無法讀取遊戲資料。請檢查資料檔的位置與 JSON 語法。', { cause: error }); }
  return validateContent(config);
}
