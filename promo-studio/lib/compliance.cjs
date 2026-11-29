'use strict';

/**
 * Dual quality gate:
 * 1) Platform Compliance (docs/推广/合规-推广避坑清单.md)
 * 2) Anti-AI-Slop / Anti-Manual-Jargon detector (确保说人话、有点击欲)
 */

const VETO_RULES = [
  {
    id: 'platform-wechat',
    category: '跨平台名称/谐音',
    severity: 'veto',
    pattern: /(微信|威信|微芯|绿泡泡|(?<![a-zA-Z0-9])(vx|wx|wechat)(?![a-zA-Z0-9]))/gi,
    suggestion: '删除跨平台名称或谐音，让内容在当前平台内独立成立。',
  },
  {
    id: 'contact-or-link',
    category: '二维码/网址/外部联系方式',
    severity: 'veto',
    pattern: /(二维码|小程序码|https?:\/\/|www\.|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|(?<!\d)1[3-9]\d{9}(?!\d))/gi,
    suggestion: '移除二维码、网址或外部联系方式。',
  },
  {
    id: 'offplatform-cta',
    category: '跨平台导流指令',
    severity: 'veto',
    pattern: /(扫码|扫一扫|加我|私信领取|评论区发你|主页有入口|全网同名|点击链接|去搜一下|搜索小程序|去搜索)/gi,
    suggestion: '改为内容讨论收尾（如“你看过多少部？”），不写行动/导流指令。',
  },
  {
    id: 'absolute-claims',
    category: '绝对化/无法证明承诺',
    severity: 'veto',
    pattern: /(最好用|全网最全|全网第一|百分百准确|100%准确|永久免费|绝对准确|史上最强)/gi,
    suggestion: '改用真实体验或具体事实描述。',
  },
  {
    id: 'hype-marketing',
    category: '明显营销词堆叠',
    severity: 'veto',
    pattern: /(神器|宝藏工具|赶紧去用|强烈安利|闭眼冲|不看后悔|必备工具)/gi,
    suggestion: '去掉营销感词，用真实用户口吻分享观察。',
  },
  {
    id: 'induced-engagement',
    category: '诱导互动',
    severity: 'veto',
    pattern: /(扣\s*1|关注后发|转发领取|点赞私信|评论区扣|三连领取)/gi,
    suggestion: '用开放式观点/站队提问替代诱导互动。',
  },
];

const SLOP_RULES = [
  {
    id: 'manual-jargon',
    category: '说明书黑话 / AI味过重',
    severity: 'warn',
    pattern: /(高亮呈现|清晰留白|可视化矩阵|真实记录\s*[·・]\s*理性参考|一键生成专属|赋能|极致体验|全方位满足)/gi,
    suggestion: '这不像人话！换成真实用户的具体感受、吐槽或具体电影名/数字。',
  },
];

function checkCompliance(payload = {}) {
  const pages = Array.isArray(payload.pages) ? payload.pages : (Array.isArray(payload.cards) ? payload.cards : []);
  const fields = [
    { key: 'title', label: '标题', text: String(payload.title || '') },
    { key: 'body', label: '正文', text: String(payload.body || '') },
    { key: 'script', label: '口播稿', text: Array.isArray(payload.videoScenes) ? payload.videoScenes.map((s) => s.narration || '').join('\n') : String(payload.script || '') },
    { key: 'tags', label: '标签', text: Array.isArray(payload.tags) ? payload.tags.join(' ') : String(payload.tags || '') },
    { key: 'endingQuestion', label: '结尾提问', text: String(payload.endingQuestion || '') },
    { key: 'pages', label: '图卡文案', text: pages.map((c) => `${c.headline || c.heading || ''} ${c.subheadline || c.subheading || ''} ${(c.bullets || []).join(' ')}`).join('\n') },
  ];

  const issues = [];
  for (const field of fields) {
    if (!field.text) continue;
    for (const rule of [...VETO_RULES, ...SLOP_RULES]) {
      const matches = [...field.text.matchAll(rule.pattern)].map((m) => m[0]);
      if (matches.length > 0) {
        issues.push({
          ruleId: rule.id,
          severity: rule.severity,
          category: rule.category,
          field: field.key,
          fieldLabel: field.label,
          matches: [...new Set(matches)],
          suggestion: rule.suggestion,
        });
      }
    }
  }

  const mainCopy = `${payload.title || ''}\n${payload.body || ''}`;
  const brandMentions = (mainCopy.match(/标记吧/g) || []).length;
  if (brandMentions > 1) {
    issues.push({
      ruleId: 'brand-over-mention',
      severity: 'warn',
      category: '品牌露出过多',
      field: 'body',
      fieldLabel: '正文/标题',
      matches: [`出现 ${brandMentions} 次“标记吧”`],
      suggestion: '正文最多自然出现 1 次「标记吧」，产品只做幕后道具。',
    });
  }

  const vetoCount = issues.filter((i) => i.severity === 'veto').length;
  const warnCount = issues.filter((i) => i.severity === 'warn').length;
  const score = Math.max(0, 100 - vetoCount * 30 - warnCount * 12);
  const status = vetoCount > 0 ? 'blocked' : warnCount > 0 ? 'warning' : 'pass';

  return {
    status,
    score,
    vetoCount,
    warnCount,
    brandMentions,
    issues,
  };
}

function sanitizeText(text) {
  let out = String(text || '');
  const replacements = [
    [/微信|威信|绿泡泡/g, ''],
    [/(?<![a-zA-Z0-9])(vx|wx|wechat)(?![a-zA-Z0-9])/gi, ''],
    [/神器|宝藏工具|赶紧去用|强烈安利|闭眼冲/g, '工具'],
    [/全网最全|最好用|史上最强/g, '顺手'],
    [/扫码|私信领取|评论区发你|主页有入口|全网同名|搜索小程序/g, ''],
  ];
  for (const [regex, rep] of replacements) {
    out = out.replace(regex, rep);
  }
  return out.replace(/\s{2,}/g, ' ').trim();
}

module.exports = {
  VETO_RULES,
  SLOP_RULES,
  checkCompliance,
  sanitizeText,
};
