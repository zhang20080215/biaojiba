'use strict';

/**
 * High-CTR, human-first content & visual prompt engine for XiaoBiaoji (标记吧).
 * Zero product-manual jargon. Built around real human psychology:
 * 1) Pain-point & anti-flop (避雷省时)
 * 2) Rating contrast & debate (反差争议)
 * 3) Identity & progress flex (影迷自测/晒进度)
 * 4) Mood-based saveable list (情绪干货收藏)
 */

const VISUAL_STYLES = {
  notion: {
    id: 'notion',
    name: 'Notion 极简手绘信息图（实测高点击）',
    badge: '最推荐 · 小红书爆款',
    desc: '纯白底 + 手绘黑线插画 + 淡黄/淡蓝/淡粉荧光笔高亮 + 40% 呼吸留白，像真人做的神仙笔记',
    specBlock: [
      '## Image Specifications',
      '- Type: Xiaohongshu Infographic',
      '- Orientation: Portrait (vertical), Aspect Ratio: 3:4',
      '- Style: Hand-drawn illustration, Notion minimalist line-art aesthetic',
      '',
      '## Core Principles',
      '- Hand-drawn quality throughout — NO realistic or photographic elements',
      '- Keep information concise, highlight keywords and core concepts',
      '- Use 40%+ whitespace for effortless mobile scanning',
      '- Maintain unmistakable visual hierarchy (1 hero headline + 1 central visual metaphor)',
      '',
      '## Text Style (CRITICAL)',
      '- ALL text MUST be clean hand-drawn Simplified Chinese style (简体中文，中文标点)',
      '- Main headline large, bold, eye-catching',
      '- Use pastel-yellow (#F9E79F) / pastel-blue (#A8D4F0) / pastel-pink (#FADBD8) highlighter strokes behind key hook words',
      '- DO NOT use stiff corporate PPT boxes or generic computer UI chrome',
      '',
      '## Color Palette',
      '- Background: Pure white (#FFFFFF) with subtle off-white panels (#FAFAFA)',
      '- Ink: Deep black (#1A1A1A) and charcoal gray (#4A4A4A)',
      '- Accents: Pastel yellow (#F9E79F), pastel blue (#A8D4F0), pastel pink (#FADBD8)',
      '- Doodles: Wobble lines, small stick figures, curved arrows, sparkles, rounded-rect hand-drawn cards',
    ].join('\n'),
  },
  magazine: {
    id: 'magazine',
    name: '胶片手账 / 杂志拼贴风',
    badge: '高颜值 · 观影/旅行',
    desc: '暖米白纸感 + 电影票根/胶片齿孔 + 手写荧光圈画，适合晒观影墙、片单与旅行足迹',
    specBlock: [
      '## Image Specifications',
      '- Type: Xiaohongshu Editorial Journal Card',
      '- Orientation: Portrait (vertical), Aspect Ratio: 3:4',
      '- Style: Warm Kinfolk / Japanese cinema magazine collage + tactile hand-annotated paper journal',
      '',
      '## Core Principles',
      '- Warm cream paper texture (#FBF7EE) with subtle film grain and clean editorial grid',
      '- Visual metaphors: cinema ticket stubs, filmstrip sprocket holes, stamped checkmarks, hand-circled numbers',
      '- Clean Simplified Chinese editorial typography mixed with hand-drawn red/olive pen annotations',
      '- Generous margins, looks like a tasteful movie lover’s personal notebook, NEVER like an ad banner',
    ].join('\n'),
  },
  contrast: {
    id: 'contrast',
    name: '高反差大字报 / VS 对决卡',
    badge: '高评论 · 争议科普',
    desc: '强视觉分裂构图（左 vs 右 / 红 vs 蓝）+ 超大痛点金句，信息流 0.5 秒锁死视线',
    specBlock: [
      '## Image Specifications',
      '- Type: High-CTR Split Comparison Cover / Infographic',
      '- Orientation: Portrait (vertical), Aspect Ratio: 3:4',
      '- Style: Bold modern editorial graphic design with crisp hand-drawn contrast elements',
      '',
      '## Core Principles',
      '- Dramatic left-vs-right visual tension (e.g., jagged crack line, tug-of-war scale, contrasting score badges)',
      '- Oversized Simplified Chinese hook headline at top (max 12 chars, instantly readable at thumbnail size)',
      '- High contrast ink on clean off-white canvas with vivid tomato-red (#E04B3E) and popcorn-gold (#E6A23C) accents',
      '- Zero clutter, zero corporate jargon, maximum curiosity gap',
    ].join('\n'),
  },
  cinematic: {
    id: 'cinematic',
    name: '电影剧照氛围感（适合抖音/情绪片单）',
    badge: '强情绪 · 氛围感',
    desc: '深色暖光影院氛围 + 电影中文字幕排版 + 胶片质感，适合情绪选片和深夜影单',
    specBlock: [
      '## Image Specifications',
      '- Type: Atmospheric Cinema Mood Card',
      '- Orientation: Portrait (vertical), Aspect Ratio: 3:4 (or 9:16 for video)',
      '- Style: Moody Wong Kar-wai / A24 cinematic lighting, warm amber projector glow, subtle 35mm film grain',
      '',
      '## Core Principles',
      '- Cozy dark evening ambiance with warm tungsten rim light and shallow depth of field',
      '- Clean cinematic Chinese subtitle typography (warm yellow or crisp ivory) positioned with ample breathing room',
      '- Evokes solitude, nostalgia, and weekend movie-night comfort — zero promotional feel',
    ].join('\n'),
  },
};

const HOOK_ANGLES = [
  {
    id: 'pain',
    name: '痛点避雷型',
    desc: '戳中「挑片半小时看十分钟弃剧 / 踩雷」的烦躁，给极简解决方案',
    example: '选片纠结症有救了：一个片名，4个平台评分一次看全',
  },
  {
    id: 'contrast',
    name: '反差争议型',
    desc: '用极端评分撕裂或反常识观点，逼着影迷进评论区站队吵架',
    example: '影评人吹爆 92%，观众却只给 54%？烂番茄两个分到底信谁',
  },
  {
    id: 'identity',
    name: '影迷自测 / 晒进度型',
    desc: '激发「我到底看过多少部 / 我算什么段位」的攀比与晒图欲',
    example: '豆瓣 Top250 看过 100 部算什么水平？晒出墙才发现漏了这么多神作',
  },
  {
    id: 'mood',
    name: '情绪片单 / 干货收藏型',
    desc: '帮人直接按当下情绪做决定，极高收藏率和转发率',
    example: '周五晚上脑子已死：按 3 种情绪直接挑片，别再翻半小时片单了',
  },
];

/**
 * Curated, high-CTR starter playbooks modeled on real human posts — ZERO manual jargon.
 * Used both as instant high-quality drafts (when no API key) and as few-shot quality bar for AI.
 */
const PLAYBOOKS = {
  'rating-contrast': {
    topic: '影评人吹爆、观众骂烂？烂番茄两个分差在哪',
    platform: '小红书',
    angle: 'contrast',
    style: 'notion',
    titleOptions: [
      '影评人吹爆92%，观众却骂烂？看片前先看懂这2个分',
      '选片老踩雷？因为你只看了豆瓣，没看专业分和观众分打架',
      '为什么有些高分神作看10分钟就睡着？两个评分一对比全懂了',
    ],
    title: '影评人吹爆92%，观众却骂烂？看片前先看懂这2个分',
    body: [
      '有没有过这种崩溃瞬间：冲着超高评分点开一部片，结果看了半小时如坐针毡，怀疑是不是自己没品位？',
      '',
      '后来发现，真不是你的问题，是不同平台的分根本在评两件事——',
      '🍅 专业影评分（Tomatometer）：看导演技法、叙事先锋性、影史表达。影评人一天看三部片，他们最怕无聊套路。',
      '🍿 观众爆米花分（Popcornmeter）：只管一个字——爽不爽、感不感人、值不值这俩小时。',
      '',
      '所以会出现特别好玩的分裂：',
      '• 专业分90%+ 但观众分只有60%：大概率是节奏极慢、偏作者表达的文艺片，适合一个人静静看，周末解压千万别碰。',
      '• 专业分50% 但观众分90%+：影评人嫌套路，但普通人看得超级爽，爆米花大片直接冲。',
      '',
      '现在我挑片前都会把豆瓣、IMDb、烂番茄这两个分拉到一起扫一眼（图里的对比是用标记吧查的），踩雷率直接掉了一大半。',
      '',
      '专业分和观众分打架的时候，你一般站哪一边？',
    ].join('\n'),
    tags: ['#电影评分', '#烂番茄', '#选片避雷', '#周末看什么', '#影迷日常'],
    endingQuestion: '专业分和观众分打架的时候，你一般站哪一边？',
    pages: [
      {
        role: 'cover',
        layout: 'comparison',
        headline: '影评人吹爆，观众却骂烂？',
        subheadline: '烂番茄的两个分，到底差在哪',
        highlightWords: ['吹爆', '骂烂'],
        visualMetaphor: '中间一道手绘锯齿裂缝把画面劈成左右两半：左边是戴眼镜拿钢笔的简笔画影评人+🍅大番茄+竖大拇指；右边是抱爆米花桶的普通观众+🍿爆米花+竖倒拇指；裂缝正中一个超大问号「？」',
        bullets: ['左：影评人 · 专业分 92% ↑', '右：普通人 · 观众分 54% ↓'],
        bottomTag: '选片避雷 · 涨知识',
      },
      {
        role: 'comparison',
        layout: 'two-column',
        headline: '🍅专业分 VS 🍿观众分',
        subheadline: '它们根本不是在回答同一个问题',
        highlightWords: ['专业分', '观众分', '一起看'],
        visualMetaphor: '左右双栏手绘对比表：左栏画小钢笔+放大镜（影评人看重艺术性、叙事、表达）；右栏画爆米花+笑脸（普通观众看重好不好看、爽不爽）；底部一条淡黄荧光笔横幅结论框',
        bullets: [
          '文艺片：🍅高 ↑ ｜ 🍿低 ↓（适合独处沉浸）',
          '爽片：🍅低 ↓ ｜ 🍿高 ↑（适合周末放空）',
          '结论：两个分一起看，才知道适不适合今晚的你',
        ],
        bottomTag: '别被单一高分骗了',
      },
      {
        role: 'proof',
        layout: 'balanced',
        headline: '选片不踩雷的 4 个参照系',
        subheadline: '一个片名，4 个平台分差一眼看穿',
        highlightWords: ['4个平台', '分差'],
        visualMetaphor: '画面中央画一个极简手绘搜索框，向外伸出 4 条弯箭头指向 4 张圆角手绘评分卡：豆瓣 8.6（淡蓝）、IMDb 8.1（淡粉）、🍅专业 92%（淡黄）、🍿观众 78%（淡黄），旁边画小灯泡涂鸦',
        bullets: [
          '豆瓣：最贴近中文观众的泪点与共鸣',
          'IMDb：全球影迷多年沉淀的硬核口碑',
          '烂番茄双分：专门提前排雷“叫好不叫座”',
        ],
        bottomTag: '选片纠结症自救',
      },
      {
        role: 'ending',
        layout: 'sparse',
        headline: '专业分和观众分，你更信哪个？',
        subheadline: '评论区聊聊你踩过最离谱的一次高分雷',
        highlightWords: ['标记吧', '你更信哪个'],
        visualMetaphor: '极简大留白收尾：中间画一张简洁手绘手机卡片，搜索框里写着「标记吧」并用淡黄荧光笔轻扫，旁边一只挥手的简笔画小人和小星星',
        bullets: ['全平台电影评分，一搜就有'],
        bottomTag: '选片不纠结 · 看片不踩雷',
      },
    ],
    videoScenes: [
      {
        timeRange: '0-3s',
        phase: '强反差钩子',
        narration: '影评人给到92%的神作，为什么你看了十分钟就想关？',
        subtitle: '影评人吹爆，观众却骂烂？',
        visualNote: '高反差双分对峙画面，92%红番茄 vs 54%倒扣爆米花',
        veoPrompt: 'Dramatic cinematic close-up of a cozy dark living room, a person on a couch looking puzzled and putting down a remote control while glowing movie light flickers across their face, warm amber and cool blue contrast lighting, 35mm film grain, shallow depth of field, 9:16 vertical, no text, no watermark',
      },
      {
        timeRange: '3-10s',
        phase: '一语道破痛点',
        narration: '真不是你看不懂，是烂番茄的两个分，根本在评两码事。专业分看导演怎么炫技，观众分只管这俩小时爽不爽。',
        subtitle: '专业分看技法 · 观众分看爽感',
        visualNote: '左右分屏对比：严肃影评人推眼镜记笔记 vs 观众吃爆米花大笑',
        veoPrompt: 'Split-mood cinematic visual metaphor: warm sunlit vintage cinema projection booth with spinning 35mm film reels smoothly transitioning to a warm pile of golden buttered popcorn in a cozy theater seat, smooth dolly motion, 24fps, 9:16 vertical, no text',
      },
      {
        timeRange: '10-21s',
        phase: '实用避雷心法',
        narration: '所以周末想解压，遇到专业分90、观众分60的片千万别硬啃；反过来影评人嫌套路、观众分飙到90的，直接放心冲。我现在看片前都会把豆瓣、IMDb和烂番茄拉到一起扫一眼。',
        subtitle: '4平台分差一起看，直接避雷',
        visualNote: '手绘四平台评分卡片依次弹出，对比分差一目了然',
        veoPrompt: 'Top-down aesthetic shot of a minimalist cream wooden desk with a hand-drawn cinema notebook, warm coffee steam rising, soft afternoon window light casting clean shadows, calming editorial vibe, 9:16 vertical, no text',
      },
      {
        timeRange: '21-27s',
        phase: '站队提问收尾',
        narration: '那张四平台对比图是用标记吧查的。专业分和观众分打架时，你站哪一边？',
        subtitle: '专业分 vs 观众分，你信谁？',
        visualNote: '定格干净的提问画面，留出评论区互动钩子',
        veoPrompt: 'Gentle slow pull-back of a warm evening home theater lamp turning on softly, cozy cinematic glow, inviting peaceful mood, 9:16 vertical, no text, no watermark',
      },
    ],
  },

  'top250-identity': {
    topic: '豆瓣 Top250 看过多少部算真影迷？',
    platform: '小红书',
    angle: 'identity',
    style: 'notion',
    titleOptions: [
      '豆瓣Top250看过100部算什么水平？刷完墙才发现我漏了好多神作',
      '花3年把豆瓣Top250标了一遍：这6部一直躺收藏夹，结果最封神',
      '测测你的影迷段位！豆瓣Top250我才刷了86部，你呢？',
    ],
    title: '豆瓣Top250看过100部算什么水平？刷完墙才发现我漏了好多神作',
    body: [
      '一直以为自己算半个资深影迷，结果昨天把豆瓣 Top250 挨个勾了一遍，直接破防——250 部里我居然才看过 86 部，连一半都没到！',
      '',
      '最扎心的还不是数字，是把看过和没看的摊开成一整面墙之后，发现自己漏掉的全是公认神作：',
      '• 一直听说封神但总觉得片长太劝退的：《美国往事》《教父2》',
      '• 明明在收藏夹躺了五年、每次说“周末一定看”的：《海蒂和爷爷》《控方证人》',
      '• 还有几部小时候在电视上看过半截、居然一直没补全的经典',
      '',
      '但不得不说，把看过的电影密密麻麻点亮成一面墙的时候，真的巨有成就感（图里的观影墙是用标记吧生成的），瞬间治好了我的片荒，接下来半年按灰掉的格子慢慢补就行。',
      '',
      '来报个数！豆瓣 Top250 你大概看过多少部？有没有哪部是你觉得最不该漏的？',
    ].join('\n'),
    tags: ['#豆瓣Top250', '#影迷日常', '#电影片单', '#观影记录', '#高分电影'],
    endingQuestion: '豆瓣 Top250 你大概看过多少部？哪部最不该漏？',
    pages: [
      {
        role: 'cover',
        layout: 'sparse',
        headline: '豆瓣 Top250 你看过多少部？',
        subheadline: '以为自己是老影迷，一勾才发现才刷了 86 / 250',
        highlightWords: ['Top250', '86 / 250'],
        visualMetaphor: '画面中央画一面极简手绘电影海报墙网格（约 5×6 小格子），三分之一格子涂上温暖淡黄/淡蓝并打勾✓，其余留白画小问号？旁边一个捂脸震惊的简笔画小人',
        bullets: ['< 50部：刚入坑', '50~120部：资深影迷', '150+部：骨灰级大佬'],
        bottomTag: '影迷段位自测',
      },
      {
        role: 'checklist',
        layout: 'balanced',
        headline: '为什么收藏夹永远在吃灰？',
        subheadline: '列表滑不到头，但一面墙能逼着你想把它点亮',
        highlightWords: ['一面墙', '点亮'],
        visualMetaphor: '左右对比涂鸦：左边是一团乱麻般的手机备忘录文字列表（画着蜘蛛网和小睡帽）；右边是一整面整齐亮起的电影格子进度条（34% 已完成），上面有小星星',
        bullets: [
          '以前：存了 300 部想看，周五晚上还是不知道看啥',
          '现在：看一眼灰掉的空位，直接挑一部补齐',
        ],
        bottomTag: '治好片荒的方法',
      },
      {
        role: 'proof',
        layout: 'list',
        headline: '我最不该拖到今年的 5 部空缺',
        subheadline: '每一部都在收藏夹躺了 3 年以上…',
        highlightWords: ['拖到今年', '5部空缺'],
        visualMetaphor: '手绘 5 张迷你电影票根纵向排开，每张票根写上真实片名和一句话吐槽/期待，左侧画小方框待打勾 □',
        bullets: [
          '□ 《控方证人》— 1957年的神反转，居然一直没看',
          '□ 《美国往事》— 4小时劝退过我三次，今年必啃',
          '□ 《海蒂和爷爷》— 留给最累的一个周五晚上治愈',
          '□ 《窃听风暴》— 影史最顶级结尾之一',
          '□ 《一一》— 听说要过了25岁才看得懂',
        ],
        bottomTag: '我的补片清单',
      },
      {
        role: 'ending',
        layout: 'sparse',
        headline: '来报个数，你刷了多少部？',
        subheadline: '如果只能推荐 1 部给还没看的人，你选哪部？',
        highlightWords: ['报个数', '标记吧'],
        visualMetaphor: '极简大留白收尾：中间画一张迷你手绘观影墙进度卡，角落轻标「标记吧」，旁边一个举牌的简笔画小人',
        bullets: ['把看过的电影，攒成看得见的记忆'],
        bottomTag: '评论区晒出你的进度',
      },
    ],
    videoScenes: [
      {
        timeRange: '0-3s',
        phase: '身份戳痛钩子',
        narration: '总觉得自己电影看挺多的，结果把豆瓣Top250挨个勾了一遍，我居然才看过86部。',
        subtitle: '豆瓣Top250，我居然才看86部？',
        visualNote: '手绘/真实观影墙进度条从0飙到86/250突然停住，强烈反差',
        veoPrompt: 'Close-up cinematic shot of warm golden light illuminating a neat wall grid of tiny vintage cinema cards, only one-third glowing warmly while the rest stay soft muted charcoal, slow camera push-in, 9:16 vertical, no text',
      },
      {
        timeRange: '3-10s',
        phase: '共鸣吐槽',
        narration: '最离谱的是，好多公认封神的片子，像控方证人、美国往事，在收藏夹躺了五年，每次都说下次一定。',
        subtitle: '收藏夹躺了5年，每次都“下次一定”',
        visualNote: '电影票根与手写待看清单画面，带一点自嘲幽默感',
        veoPrompt: 'Overhead aesthetic shot of vintage paper cinema tickets and a hand-checked movie list on a sunlit wooden table, a pen hovering thoughtfully over unchecked boxes, soft morning light, 9:16 vertical, no text',
      },
      {
        timeRange: '10-21s',
        phase: '爽感解法',
        narration: '后来我把看过的高亮、没看的留灰拼成一面墙，看着那些空着的格子强迫症直接犯了，反而再也没片荒过。',
        subtitle: '把看过的拼成墙，瞬间治好片荒',
        visualNote: '灰色格子一个个被点亮成暖色调的解压过程',
        veoPrompt: 'Satisfying rhythmic macro shot of muted grey minimalist tiles smoothly lighting up into warm amber and olive tones one by one like dominos of light, cozy cinema studio atmosphere, 9:16 vertical, no text',
      },
      {
        timeRange: '21-27s',
        phase: '晒进度提问',
        narration: '这张观影墙是用标记吧生成的。来报个数，Top250你看过多少部？',
        subtitle: '报个数：Top250 你看过多少部？',
        visualNote: '干净定格 + 互动问题',
        veoPrompt: 'Cozy evening desk with a glowing film lamp and an open journal, warm bokeh background, calm inviting mood, 9:16 vertical, no text',
      },
    ],
  },

  'weekend-mood': {
    topic: '周五晚上脑子已死：按 3 种情绪直接挑电影',
    platform: '小红书',
    angle: 'mood',
    style: 'notion',
    titleOptions: [
      '周五晚上脑子已死：按3种情绪直接挑片，别再翻半小时了',
      '挑片1小时、看片10分钟？收好这张情绪选片图，今晚直接开看',
      '别再刷高分榜了！下班只想放空，这3类电影闭眼点开',
    ],
    title: '周五晚上脑子已死：按3种情绪直接挑片，别再翻半小时了',
    body: [
      '打工人周五晚上的经典死循环：外卖都凉了，还在片单里上下滑动半小时，最后随便点开一个综艺下饭…',
      '',
      '后来我彻底放弃了“从高分榜里挑片”，改成了按当下剩多少电量来选，5 秒就能定下来：',
      '',
      '🔋 电量 < 20%（脑子已死，只想笑或被治愈）',
      '千万别碰烧脑悬疑和 3 小时史诗！直接挑观众分 85%+ 的轻松片：《绿皮书》《触不可及》《白日梦想家》。',
      '',
      '🔋 电量 50%（想彻底逃离现实 2 小时）',
      '选视听拉满、世界观强沉浸的：《星际穿越》《布达佩斯大饭店》《银翼杀手2049》，关灯拉窗帘直接穿越。',
      '',
      '🔋 电量 80%（今晚想看点狠的、看完还想刷影评）',
      '挑专业分与观众分反差大、或者强反转的：《控方证人》《寄生虫》《消失的爱人》。',
      '',
      '看完顺手把片名记进自己的观影日历（我平时用标记吧留一张小票海报），年底翻回来全是当时心情的切片。',
      '',
      '今晚你大概剩多少电量？评论区说个心情，我帮你挑一部！',
    ].join('\n'),
    tags: ['#周末看什么', '#打工人下班', '#电影推荐', '#情绪片单', '#拯救片荒'],
    endingQuestion: '今晚你剩多少电量？说个心情我帮你挑一部！',
    pages: [
      {
        role: 'cover',
        layout: 'sparse',
        headline: '周五晚上，别再翻半小时片单了',
        subheadline: '按剩余电量挑电影，5 秒钟直接开看',
        highlightWords: ['剩余电量', '5秒钟'],
        visualMetaphor: '画面中央画 3 格手绘电池图标（20%红格躺平小人、50%黄格戴耳机小人、80%蓝格亮灯泡小人），每个电池引出一条手绘箭头指向对应电影类型',
        bullets: ['电量20%：无脑治愈', '电量50%：沉浸逃离', '电量80%：高能反转'],
        bottomTag: '打工人周末自救指南',
      },
      {
        role: 'list',
        layout: 'balanced',
        headline: '电量 20%：脑子已死，只想被治愈',
        subheadline: '避开烧脑与说教，直接冲观众分 85%+ 轻松神作',
        highlightWords: ['20%', '被治愈'],
        visualMetaphor: '顶部一只快没电的红色手绘电池 + 瘫在沙发上的简笔画小人，下方 3 张圆角电影手绘小卡，写上真实片名与关键词',
        bullets: [
          '《触不可及》— 笑中带暖，全程零压力',
          '《白日梦想家》— 看完好想明天就买机票',
          '《绿皮书》— 绝佳下饭公路片，节奏丝滑',
        ],
        bottomTag: '外卖绝配清单',
      },
      {
        role: 'list',
        layout: 'balanced',
        headline: '电量 50% vs 80%：沉浸或刺激',
        subheadline: '关灯 2 小时，彻底把烦恼按暂停键',
        highlightWords: ['50% 沉浸', '80% 刺激'],
        visualMetaphor: '上下分栏手绘笔记：上栏画小星球+放映机（沉浸片单），下栏画放大镜+惊叹号（反转片单）',
        bullets: [
          '沉浸逃离：《布达佩斯大饭店》《星际穿越》',
          '高能反转：《控方证人》《寄生虫》《消失的爱人》',
        ],
        bottomTag: '建议直接收藏备用',
      },
      {
        role: 'ending',
        layout: 'sparse',
        headline: '今晚你剩多少电量？',
        subheadline: '评论区留个状态，我按你的心情挑一部',
        highlightWords: ['剩多少电量', '标记吧'],
        visualMetaphor: '大留白极简收尾：手绘一张电影票根小票，角落写「标记吧 · 观影小票」，旁边一只挥手端奶茶的简笔画小人',
        bullets: ['好电影不该死在收藏夹里'],
        bottomTag: '周末快乐 · 看片不纠结',
      },
    ],
    videoScenes: [
      {
        timeRange: '0-3s',
        phase: '打工人痛点钩子',
        narration: '周五外卖都凉了，你是不是还在片单里划拉半小时不知道看啥？',
        subtitle: '外卖都凉了，电影还没挑好？',
        visualNote: '昏暗客厅里捧着手机反复滑动、一脸纠结的真实氛围',
        veoPrompt: 'Cozy Friday night apartment living room, warm takeout box on a coffee table while soft screen glow illuminates a tired person deciding on a movie, relatable atmospheric 35mm film aesthetic, 9:16 vertical, no text',
      },
      {
        timeRange: '3-12s',
        phase: '电量选片法',
        narration: '别看排行榜了，按今晚剩多少电量挑：电量只剩20%脑子已死，直接冲触不可及、白日梦想家，零压力纯治愈。',
        subtitle: '电量20%：直接冲无脑治愈片',
        visualNote: '暖灯、毛毯、热饮的松弛周末观影氛围',
        veoPrompt: 'Warm cozy close-up of a steaming mug of tea, soft knit blanket, and golden evening lamp light in a quiet movie room, ultra relaxing editorial mood, 9:16 vertical, no text',
      },
      {
        timeRange: '12-21s',
        phase: '沉浸与反转档',
        narration: '电量还有一半想逃离现实，关灯看布达佩斯大饭店；精力够足想看反转，直接开控方证人或寄生虫，两小时根本舍不得看手机。',
        subtitle: '电量50%沉浸 · 80%高能反转',
        visualNote: '放映机光束划破暗房，电影感拉满',
        veoPrompt: 'Cinematic beam of warm projector light cutting through a dark cozy room with gentle floating dust motes, magical escapist cinema atmosphere, 24fps, 9:16 vertical, no text',
      },
      {
        timeRange: '21-27s',
        phase: '强互动收尾',
        narration: '看完顺手在标记吧存张观影小票。今晚你剩多少电量？说个心情我帮你挑一部。',
        subtitle: '今晚剩多少电量？评论区我帮你挑',
        visualNote: '定格电影票根与温暖光晕',
        veoPrompt: 'Close-up of a minimalist printed paper movie ticket resting gently on a wooden table under warm amber light, slow pull-back, 9:16 vertical, no text',
      },
    ],
  },

  'travel-5a-flex': {
    topic: '全国 359 个 5A 景区，你点亮了多少个？',
    platform: '小红书',
    angle: 'identity',
    style: 'magazine',
    titleOptions: [
      '全国359个5A景区我才去过28个？点亮中国足迹地图太上头了',
      '测测你的旅行段位！去过50个5A景区算什么水平？',
      '把走过的省份和5A景区拼成一张图，原来这些年我也去了这么多地方',
    ],
    title: '全国359个5A景区我才去过28个？点亮中国足迹地图太上头了',
    body: [
      '刷手机相册总觉得自己这几年没怎么出门，结果把全国 359 个 5A 景区挨个划了一遍，居然也默默点亮了 28 个、横跨了 11 个省！',
      '',
      '整理完发现特别有意思的两个反差：',
      '• 有些地方离家只有两小时高铁，居然一次没去过；',
      '• 真正后劲最大的，反而是当年临时起意买票冲的那几趟（比如九寨沟的秋、喀纳斯的晨雾、故宫下雪那天）。',
      '',
      '把走过的山河做成一张带省份点阵的足迹图（图是用标记吧生成的），看着亮起来的小圆点，突然又有动力攒年假了。',
      '',
      '来晒晒你的进度！全国 5A 景区你去过多少个？哪一个是最让你觉得“值回票价”的？',
    ].join('\n'),
    tags: ['#5A景区', '#旅行足迹', '#中国旅游', '#去过的地方', '#旅游打卡'],
    endingQuestion: '全国 5A 景区你去过多少个？哪个最值回票价？',
    pages: [
      {
        role: 'cover',
        layout: 'sparse',
        headline: '全国 359 个 5A 景区，你去过几个？',
        subheadline: '把走过的山河点亮成地图，28 / 359 进度解锁',
        highlightWords: ['359个5A', '28 / 359'],
        visualMetaphor: '暖米白手账纸上，手绘中国省份极简点阵足迹图，点亮11个橄榄绿圆点与小山峰/高铁涂鸦，其余省份为温柔浅灰，留白高级有呼吸感',
        bullets: ['< 15个：打工人起步', '15~50个：资深玩家', '80+个：在逃地理课代表'],
        bottomTag: '旅行足迹自测',
      },
      {
        role: 'proof',
        layout: 'list',
        headline: '去过之后，真香到想二刷的 4 个',
        subheadline: '不滤镜、不吹捧，亲测值回票价',
        highlightWords: ['真香二刷', '值回票价'],
        visualMetaphor: '4 张手账邮票风格小卡片错落排版，配山水/雪景/古建极简线条插画和绿色印章「已去 ✓」',
        bullets: [
          '✓ 九寨沟 — 相机拍不出肉眼一半的蓝',
          '✓ 故宫 — 下雪或清晨刚开馆时封神',
          '✓ 喀纳斯 — 秋天像直接闯进油画里',
          '✓ 龙门石窟 — 站在大佛脚下会瞬间失语',
        ],
        bottomTag: '我的实测红榜',
      },
      {
        role: 'ending',
        layout: 'sparse',
        headline: '你点亮了多少个 5A 景区？',
        subheadline: '评论区提名一个你最推荐的城市或景区！',
        highlightWords: ['点亮了多少', '标记吧'],
        visualMetaphor: '极简手账风收尾：一枚手绘橄榄绿旅行护照印章写着「标记吧 · 足迹记录」，旁边画一个小背包和指南针',
        bullets: ['走过的每一步，都值得被记住'],
        bottomTag: '晒出你的中国足迹',
      },
    ],
    videoScenes: [
      {
        timeRange: '0-3s',
        phase: '旅行自测钩子',
        narration: '全国359个5A景区，你猜自己这辈子到现在去过几个？我一数居然才28个。',
        subtitle: '全国359个5A景区，你去过几个？',
        visualNote: '手账地图上一个个省份圆点依次点亮',
        veoPrompt: 'Overhead sunlit editorial shot of a textured cream travel map journal where small olive-green wooden pins illuminate one by one across scenic landmarks, warm morning light, 9:16 vertical, no text',
      },
      {
        timeRange: '3-14s',
        phase: '情绪共鸣',
        narration: '以前总觉得自己没怎么出去玩，把走过的山河标在一张图上才发现，那些累到想辞职的年份，其实全靠这几趟旅行续命。',
        subtitle: '走过的山河，都在悄悄给你续命',
        visualNote: '火车窗外掠过的山川湖泊与复古票根画面',
        veoPrompt: 'Poetic sunlit train window view gliding past misty green mountains and turquoise lakes in golden hour light, nostalgic cinematic film grain, 24fps, 9:16 vertical, no text',
      },
      {
        timeRange: '14-24s',
        phase: '互动收尾',
        narration: '这张足迹图是用标记吧生成的。来报个数，5A景区你去过多少个？哪个最值回票价？',
        subtitle: '你去过几个5A？哪个最值回票价？',
        visualNote: '定格暖调旅行手账与提问',
        veoPrompt: 'Gentle slow zoom out from a sunlit vintage compass and open travel notebook on a cafe table, peaceful wanderlust mood, 9:16 vertical, no text',
      },
    ],
  },
};

/**
 * Compiles a structured page object into a production-ready Gemini Image / Nano Banana Pro prompt
 * matching the exact precision of docs/推广/xhs-images/movie-rating-search/prompts/*.md
 */
function buildMasterImagePrompt(page, styleKey = 'notion', pageIndex = 0, totalPages = 4, aspect = '3:4') {
  const style = VISUAL_STYLES[styleKey] || VISUAL_STYLES.notion;
  const highlights = (page.highlightWords || []).filter(Boolean);
  const bullets = (page.bullets || []).filter(Boolean);

  return [
    `Create a high-click-through Xiaohongshu visual card (${aspect}) following these exact specifications:`,
    '',
    style.specBlock.replace('Aspect Ratio: 3:4', `Aspect Ratio: ${aspect}`),
    '',
    `## Page Position & Layout`,
    `- Position: Page ${pageIndex + 1} of ${totalPages} (${page.role || 'content'})`,
    `- Layout Structure: ${page.layout || 'sparse'} — clean breathing room, scannable in 1 second on mobile`,
    '',
    `## Exact Chinese Text & Visual Composition`,
    `- Main Headline (largest, top): 「${page.headline || ''}」`,
    page.subheadline ? `- Subheadline (below headline): ${page.subheadline}` : '',
    highlights.length ? `- Highlighter Emphasis (pastel yellow/blue marker strokes): ${highlights.map((w) => `「${w}」`).join('、')}` : '',
    `- Central Visual Metaphor (MUST draw this clearly): ${page.visualMetaphor || ''}`,
    bullets.length ? `- Key Visual Elements / Concise Labels:\n${bullets.map((b) => `  - ${b}`).join('\n')}` : '',
    page.bottomTag ? `- Small Bottom Pill Tag: ${page.bottomTag}` : '',
    '',
    '## Hard Compliance Constraints (CRITICAL)',
    '- Language: Simplified Chinese (简体中文) ONLY. Ensure crisp, legible, properly written Chinese characters.',
    '- NEVER include QR codes, URLs, WeChat icons/text, phone numbers, or "search/scan/DM" calls to action.',
    '- NEVER look like a stiff corporate PowerPoint slide or generic software manual.',
  ].filter(Boolean).join('\n');
}

function attachPromptsToDraft(draft, styleKey = 'notion', aspect = '3:4') {
  const pages = (draft.pages || []).map((p, idx, arr) => ({
    ...p,
    imagePrompt: p.imagePrompt && p.imagePrompt.includes('## Exact Chinese Text')
      ? p.imagePrompt
      : buildMasterImagePrompt(p, styleKey, idx, arr.length, aspect),
  }));
  return { ...draft, style: styleKey, pages };
}

function selectPlaybook({ topic = '', angle = '', style = 'notion', themeTitle = '', themeDesc = '', hook = '', endingQuestion = '' }) {
  const haystack = `${topic} ${themeTitle} ${hook}`.toLowerCase();
  let key = 'top250-identity';
  if (/评分|烂番茄|imdb|专业分|观众分|避雷|分差|反差/.test(haystack) || angle === 'contrast' || angle === 'pain') {
    key = 'rating-contrast';
  } else if (/周末|情绪|雨夜|片单|选片|下班/.test(haystack) || angle === 'mood') {
    key = 'weekend-mood';
  } else if (/5a|景区|博物馆|省份|城市|旅行|足迹/.test(haystack)) {
    key = 'travel-5a-flex';
  }

  const base = JSON.parse(JSON.stringify(PLAYBOOKS[key]));

  // If user picked a specific theme that isn't covered verbatim, adapt cleanly in human voice
  if (themeTitle && !base.topic.includes(themeTitle) && !/top250|评分|5a/i.test(themeTitle)) {
    base.topic = `${themeTitle}：你刷过多少？`;
    base.titleOptions = [
      `把「${themeTitle}」挨个勾了一遍，我居然漏了这么多神作`,
      `${themeTitle}你看过多少？测测你的真实浓度`,
      `别再瞎找了！照着「${themeTitle}」补完，今年不愁片荒`,
    ];
    base.title = base.titleOptions[0];
    base.body = [
      `一直听说「${themeTitle}」含金量很高${themeDesc ? `（${themeDesc}）` : ''}，昨天干脆从头到尾挨个勾了一遍，结果直接把我干沉默了——以为自己看了挺多，实际连一半都没到。`,
      '',
      '最神奇的是，把看过的点亮、没看的空出来摊成一整张图之后，那些躺在收藏夹里吃灰好几年的神作一下子全跳出来了，瞬间治好了我的选择困难。',
      '',
      '图里的进度墙是用标记吧生成的，接下来打算每个周末按空缺慢慢补。',
      '',
      endingQuestion || `这份「${themeTitle}」你大概刷过多少？哪一部是你心里的 Top 1？`,
    ].join('\n');
    base.endingQuestion = endingQuestion || `这份「${themeTitle}」你大概刷过多少？哪一部是你心里的 Top 1？`;
    if (base.pages[0]) {
      base.pages[0].headline = `「${themeTitle}」你刷过多少？`;
      base.pages[0].subheadline = hook || '一勾才发现，好多公认神作一直躺收藏夹里';
      base.pages[0].highlightWords = [themeTitle.slice(0, 8), '躺收藏夹'];
    }
    if (base.pages[base.pages.length - 1]) {
      base.pages[base.pages.length - 1].headline = base.endingQuestion;
    }
  }

  return attachPromptsToDraft(base, style || base.style || 'notion');
}

function buildHighCtrSystemPrompt({ platform = '小红书', angle = 'pain', style = 'notion' }) {
  const angleObj = HOOK_ANGLES.find((a) => a.id === angle) || HOOK_ANGLES[0];
  const styleObj = VISUAL_STYLES[style] || VISUAL_STYLES.notion;

  return [
    '你是顶级小红书/抖音爆款内容总监，正在为「标记吧」打造高点击率、高收藏率的自然流量内容。',
    '',
    '【最高铁律 — 违背即作废】',
    '1. 严禁写产品说明书！禁止出现“已完成高亮呈现、未完成清晰留白、可视化矩阵、真实记录·理性参考、核心功能”等机器人黑话！',
    '2. 必须说人话：用真实影迷/读者/旅行者的第一人称口吻，带具体情绪、具体吐槽、具体真实电影名或真实数据/数字反差。',
    '3. 推广的本质是「产品只做幕后道具」：正文最多自然带一句“图是用标记吧生成的/查的”，绝不吹嘘产品。',
    '4. 合规红线：严禁微信/VX/二维码/网址/搜索/扫码/私信领取/神器/宝藏工具/最好/第一/扣1。',
    '',
    `当前平台：${platform}`,
    `当前爆款切入角度：${angleObj.name}（${angleObj.desc}；参考方向：${angleObj.example}）`,
    `当前视觉画风：${styleObj.name}（${styleObj.desc}）`,
    '',
    '请仅返回严格合法的 JSON（不要输出多余解释），结构如下：',
    JSON.stringify({
      titleOptions: ['高点击备选标题1（18字内）', '高点击备选标题2（18字内）', '高点击备选标题3（18字内）'],
      title: '最终推荐主标题',
      body: '真实口语化正文，含具体片名/数字/反差，空行分段，末尾用强互动问题收尾',
      tags: ['#具体标签1', '#具体标签2', '#具体标签3', '#具体标签4'],
      endingQuestion: '让人忍不住评论站队或报数的提问？',
      pages: [
        {
          role: 'cover | comparison | checklist | proof | ending',
          layout: 'sparse | comparison | two-column | list | balanced',
          headline: '封面/内页大字金句（12字内，极强点击欲）',
          subheadline: '一句人话副标题（戳痛点或给数字）',
          highlightWords: ['荧光笔高亮词1', '荧光笔高亮词2'],
          visualMetaphor: '具体的画面视觉隐喻（如：左右裂缝对峙、手绘搜索框发散4张真实评分卡、3格电量电池+简笔画小人、5张真实电影票根）',
          bullets: ['具体信息点1（带真实片名或数字）', '具体信息点2'],
          bottomTag: '底部极简小标签（4-8字）',
        },
      ],
      videoScenes: [
        {
          timeRange: '0-3s',
          phase: '强反差钩子',
          narration: '口语化旁白（像跟朋友聊天，绝不念稿）',
          subtitle: '屏幕大字金句（12字内）',
          visualNote: '画面内容',
          veoPrompt: 'Cinematic 9:16 vertical English prompt for Google Veo/Flow (subject, motion, lighting, 35mm film mood, no text, no watermark)',
        },
      ],
    }, null, 2),
  ].join('\n');
}

module.exports = {
  VISUAL_STYLES,
  HOOK_ANGLES,
  PLAYBOOKS,
  buildMasterImagePrompt,
  attachPromptsToDraft,
  selectPlaybook,
  buildHighCtrSystemPrompt,
};
