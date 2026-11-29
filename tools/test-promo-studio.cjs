'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');

const compliance = require('../promo-studio/lib/compliance.cjs');
const contentEngine = require('../promo-studio/lib/contentEngine.cjs');
const { handleApi } = require('../promo-studio/server.cjs');

async function invokeApi(method, pathname, body) {
  const raw = body !== undefined ? JSON.stringify(body) : '';
  const req = Readable.from(raw ? [Buffer.from(raw, 'utf8')] : []);
  req.method = method;
  req.headers = { 'content-type': 'application/json' };
  return new Promise((resolve, reject) => {
    let statusCode = 200;
    const chunks = [];
    const res = {
      writeHead(code) { statusCode = code; },
      end(chunk) {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        try {
          resolve({ statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
        } catch (err) {
          reject(err);
        }
      },
    };
    handleApi(req, res, pathname).catch(reject);
  });
}

test('compliance catches platform veto words AND AI manual jargon', () => {
  const veto = compliance.checkCompliance({
    title: '全网最全电影神器，赶紧去用',
    body: '微信搜标记吧，私信领取二维码！标记吧真的最好用。',
  });
  assert.equal(veto.status, 'blocked');
  assert.ok(veto.vetoCount >= 4);

  const slop = compliance.checkCompliance({
    title: 'Top250 观影墙',
    body: '已完成高亮呈现，未完成清晰留白，可视化矩阵，真实记录·理性参考。',
  });
  assert.equal(slop.status, 'warning');
  assert.ok(slop.issues.some((i) => i.ruleId === 'manual-jargon'));
});

test('all built-in high-CTR playbooks pass compliance with zero slop and compiled Notion prompts', () => {
  for (const key of Object.keys(contentEngine.PLAYBOOKS)) {
    const draft = contentEngine.attachPromptsToDraft(contentEngine.PLAYBOOKS[key], 'notion');
    const comp = compliance.checkCompliance(draft);
    assert.equal(comp.status, 'pass', `playbook ${key} failed compliance: ${JSON.stringify(comp.issues)}`);
    assert.equal(comp.vetoCount, 0);
    assert.ok(draft.titleOptions.length >= 3);
    assert.ok(draft.pages.length >= 3);
    assert.ok(draft.pages[0].imagePrompt.includes('Hand-drawn illustration'));
    assert.ok(draft.pages[0].imagePrompt.includes('NEVER include QR codes'));
  }
});

test('HTTP API handlers return visual styles, angles, playbooks, and prompt compilation', async () => {
  const health = await invokeApi('GET', '/api/health');
  assert.equal(health.statusCode, 200);
  assert.equal(health.body.ok, true);
  assert.ok(health.body.visualStyles.some((s) => s.id === 'notion'));
  assert.ok(health.body.hookAngles.length === 4);

  const compiled = await invokeApi('POST', '/api/prompts/compile', {
    style: 'notion',
    aspect: '3:4',
    pages: [{
      role: 'cover',
      headline: '影评人吹爆，观众却骂烂？',
      subheadline: '烂番茄两个分差在哪',
      highlightWords: ['吹爆', '骂烂'],
      visualMetaphor: '中间锯齿裂缝劈开左右对峙',
    }],
  });
  assert.equal(compiled.statusCode, 200);
  assert.ok(compiled.body.pages[0].imagePrompt.includes('影评人吹爆，观众却骂烂？'));
});
