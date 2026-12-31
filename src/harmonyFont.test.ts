import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  detectWebFontIds,
  rewriteFallbackHarmonyCss,
  rewriteFontsourceNotoCss,
  rewriteLxgwFallbackCss,
  rewriteLxgwPrimaryCss,
  rewritePrimaryHarmonyCss,
  usesHarmonyFont,
} from './harmonyFont.ts';

test('harmonyFont detects all 4 curated open-source fonts and rewrites split CSS to local-first HTTPS rules', () => {
  assert.equal(usesHarmonyFont('"HarmonyOS Sans SC", "HarmonyOS Sans"'), true);
  assert.equal(usesHarmonyFont('"Microsoft YaHei"'), false);
  assert.deepEqual(detectWebFontIds('"LXGW WenKai Screen", "LXGW WenKai"'), ['lxgw-wenkai']);
  assert.deepEqual(detectWebFontIds('"Noto Sans SC", "Source Han Sans SC"'), ['noto-sans-sc']);
  assert.deepEqual(detectWebFontIds('"Noto Serif SC", "Source Han Serif SC"'), ['noto-serif-sc']);
  assert.deepEqual(
    detectWebFontIds('<p style="font-family: HarmonyOS Sans SC">a</p><p style="font-family: LXGW WenKai">b</p>'),
    ['harmonyos', 'lxgw-wenkai'],
  );

  const sampleRegular = `@font-face {\n  font-family: 'HarmonyOS_Regular';\n  font-weight: 400;\n  src: url('//s1.hdslb.com/bfs/static/jinkela/long/font/HarmonyOS_Regular.a.woff2') format('woff2');\n}`;
  const outReg = rewritePrimaryHarmonyCss(sampleRegular, 'regular');
  assert.ok(outReg.includes("font-family: 'HarmonyOS Sans SC';"));
  assert.ok(outReg.includes("local('HarmonyOS Sans SC')"));
  assert.ok(outReg.includes("url('https://s1.hdslb.com/bfs/static/jinkela/long/font/HarmonyOS_Regular.a.woff2')"));

  const sampleMedium = `@font-face {\n  font-family: 'HarmonyOS_Medium';\n  font-weight: 500;\n  src: url('//s1.hdslb.com/bfs/static/jinkela/long/font/HarmonyOS_Medium.a.woff2') format('woff2');\n}`;
  const outMed = rewritePrimaryHarmonyCss(sampleMedium, 'medium');
  assert.ok(outMed.includes('font-weight: 500 700;'));

  const outFb = rewriteFallbackHarmonyCss(`src: url('../fonts/HarmonyOS_Sans_SC_Regular.woff2') format('woff2');`);
  assert.ok(outFb.includes("url('https://cdn.jsdelivr.net/npm/@lobehub/webfont-harmony-sans-sc@1.0.0/fonts/HarmonyOS_Sans_SC_Regular.woff2')"));

  const outLxgw = rewriteLxgwPrimaryCss(`@font-face { font-family: 'LXGW WenKai Screen'; font-weight: 400; src: url('./files/lxgwwenkaiscreen-subset-4.woff2') format('woff2'); }`);
  assert.ok(outLxgw.includes("local('LXGW WenKai Screen')"));
  assert.ok(outLxgw.includes("url('https://cdn.jsdelivr.net/npm/lxgw-wenkai-screen-webfont@1.7.0/files/lxgwwenkaiscreen-subset-4.woff2')"));
  assert.ok(outLxgw.includes('font-weight: 400 700;'));

  const outLxgwFb = rewriteLxgwFallbackCss(`@font-face{font-family:"LXGW WenKai";src:local("LXGW WenKai"),url("./abc.woff2")format("woff2");}`);
  assert.ok(outLxgwFb.includes("font-family: 'LXGW WenKai Screen'"));
  assert.ok(outLxgwFb.includes("url('https://fontsapi.zeoseven.com/292/main/abc.woff2')"));

  const outNoto = rewriteFontsourceNotoCss(
    `@font-face { font-family: 'Noto Serif SC'; src: url(./files/noto-serif-sc-4-400-normal.woff2) format('woff2'), url(./files/noto-serif-sc-4-400-normal.woff) format('woff'); }`,
    'Noto Serif SC',
    'Source Han Serif SC',
    'https://cdn.jsdelivr.net/npm/@fontsource/noto-serif-sc@5.1.1/',
  );
  assert.ok(outNoto.includes("local('Noto Serif SC'), local('Source Han Serif SC')"));
  assert.ok(outNoto.includes("url('https://cdn.jsdelivr.net/npm/@fontsource/noto-serif-sc@5.1.1/files/noto-serif-sc-4-400-normal.woff2')"));
  assert.ok(!outNoto.includes('.woff)'));
});
