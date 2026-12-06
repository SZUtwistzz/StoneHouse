/**
 * Ledger category engine. Everything is local: bills never leave the server to be classified.
 *
 * Order: the owner's own merchant memory → the payment app's own category (Alipay 交易分类,
 * WeChat 交易类型 for transfers) → merchant keywords → WeChat QR payments as 餐饮 → 其他.
 */
export const EXPENSE_CATEGORIES = [
  '餐饮', '交通', '购物', '日用', '住房', '通讯', '服饰美容', '娱乐', '游戏', '旅行', '学习', '医疗', '订阅', '人情转账', '其他',
] as const;
export const INCOME_CATEGORIES = ['生活费', '工资', '奖学金', '红包', '转账收入', '退款', '其他收入'] as const;

export type TxType = 'expense' | 'income';
export type CategoryOrigin = 'learned' | 'bill' | 'rule' | 'user';

export const isCategoryOf = (type: TxType, category: string) =>
  (type === 'expense' ? (EXPENSE_CATEGORIES as readonly string[]) : (INCOME_CATEGORIES as readonly string[])).includes(category);

/**
 * Two tiers, each tried merchant-first. A named brand anywhere in the bill beats a generic word, so
 * 古茗 in a 服装城 mall stays 餐饮 and 山姆会员商店 is not a 会员 subscription. Patterns run on
 * normalized text: NFKC, lower case, dashes as spaces, single spaces.
 */
const BRANDS: Array<[RegExp, string]> = [
  [/steam|valve|蒸汽平台|网易游戏|米哈游|mihoyo|hoyoverse|腾讯游戏|王者荣耀|和平精英|原神|崩坏|鹰角|hypergryph|epic ?games|playstation|nintendo|任天堂|xbox|破壳网络|加速器/, '游戏'],
  [/icloud|爱奇艺|优酷|腾讯视频|哔哩哔哩|bilibili|网易云音乐|qq音乐|spotify|netflix|youtube|chatgpt|openai|anthropic|claude|github|notion|app ?store|apple ?music|apple\.com|腾讯云|阿里云|华为云|火山引擎|深度求索|deepseek|openrouter|硅基流动|月之暗面|智谱/, '订阅'],
  [/中国移动|中国联通|中国电信|广东移动|联通|电信|无忧行/, '通讯'],
  [/携程|ctrip|trip\.com|去哪儿|飞猪|同程|艺龙|途牛|马蜂窝|booking|airbnb|agoda|长隆|迪士尼|disney|欢乐谷|海洋公园|方特/, '旅行'],
  [/滴滴|didi|哈啰|青桔|曹操出行|高德打车|高德顺风车|t3出行|如祺|小马智行|萝卜快跑|12306|中铁网络|深圳通|羊城通|岭南通|珠海通|八达通|octopus|\bmtr\b|citybus|中石化|中石油/, '交通'],
  [/7 ?eleven|eleven ?7|seven ?eleven|全家|family ?mart|罗森|lawson|美宜佳|喜士多|天虹|沃尔玛|walmart|永辉|盒马|山姆|sam'?s ?club|costco|开市客|华润万家|大润发|家乐福|物美|卜蜂莲花|名创优品|miniso|kkv|无印良品|muji|宜家|ikea|屈臣氏|watsons|aeon|永旺|百佳|惠康|wellcome|顺丰|菜鸟|丰巢|红旗连锁/, '日用'],
  [/优衣库|uniqlo|\bzara\b|h&m|\bnike\b|耐克|adidas|阿迪达斯|李宁|安踏|特步|丝芙兰|sephora/, '服饰美容'],
  [/淘宝|天猫|京东|拼多多|唯品会|得物|闲鱼|小红书|抖音电商|苏宁|小米|华为|\bapple\b/, '购物'],
  [/麦当劳|mcdonald|肯德基|kfc|必胜客|汉堡王|burger ?king|达美乐|domino|赛百味|subway|德克士|华莱士|塔斯汀|瑞幸|luckin|星巴克|starbucks|喜茶|奈雪|蜜雪|茶百道|古茗|霸王茶姬|库迪|cotti|益禾堂|沪上阿姨|书亦|一点点|茶颜悦色|manner|袁记|老乡鸡|西贝|海底捞|太二|真功夫|永和大王|马记永|馬記永|寿司郎|吉野家|味千|百果园|maxim|美心|大家乐|大快活|翠华|美团外卖|饿了么/, '餐饮'],
];

// Generic words, narrow categories first and the broad dining words last.
const WORDS: Array<[RegExp, string]> = [
  [/转账|红包|aa收款|群收款|亲属卡/, '人情转账'],
  [/游戏|点券|电竞/, '游戏'],
  [/会员|订阅|云存储|网盘|\bvip\b|云服务|服务器|域名|\bapi\b/, '订阅'],
  [/话费|流量|手机充值|通信|上网|esim|sim卡/, '通讯'],
  [/房租|租金|物业|水费|电费|燃气|水电|宽带|供电|自来水|公寓/, '住房'],
  [/酒店|宾馆|民宿|客栈|旅舍|青旅|旅馆|景区|风景|名胜|门票|机票|航空|旅游|旅行|游船|漂流|竹筏|博物馆|出入境|签证|通行证|行李寄存/, '旅行'],
  [/地铁|公交|巴士|\bbus\b|小巴|轮渡|ferry|出行|铁路|高铁|动车|火车|客运|打车|出租|\btaxi\b|单车|骑行|自行车|顺风车|加油|交通卡|停车|\betc\b|乘车|过闸/, '交通'],
  [/药房|药店|药业|医药|医院|门诊|诊所|卫生院|体检|口腔|牙科|医疗|挂号/, '医疗'],
  [/书店|图书|书城|教材|课程|学费|培训|打印|复印|文印|冲印|考试|报名费|知网|文具|当当|教育/, '学习'],
  [/服饰|服装|鞋|理发|美发|发型|剪发|美容|美甲|护肤|化妆|面膜/, '服饰美容'],
  [/电影|影城|影院|猫眼|淘票票|ktv|演出|演唱会|大麦|票务|ticketing|剧本杀|密室|桌游|卡游|健身|游泳|球馆|台球|网吧|网咖|酒吧|livehouse|电玩|抓娃娃|彩票|体彩|福彩/, '娱乐'],
  [/超市|便利|日用|生活用品|百货|洗衣|快递|厨具/, '日用'],
  [/商城|旗舰店|专卖店|数码|电子商务|电商|钢化膜|手机壳|毛绒|玩偶|玩具|手办|周边/, '购物'],
  [/食堂|餐厅|餐饮|饭店|饭堂|外卖|咖啡|奶茶|茶饮|茶餐厅|冰室|糖水|豆花|甜品|面包|烘焙|蛋糕|甜甜圈|donut|汉堡|披萨|寿司|料理|小吃|快餐|轻食|美食|食|饮|午餐|晚餐|早餐|午饭|晚饭|早饭|湘菜|川菜|粤菜|火锅|烧烤|烤肉|烤鸭|烧鹅|烧腊|卤|滷|炸鸡|鸡|鸭|牛杂|猪杂|猪脚|猪扒|猪排|肠粉|生煎|锅盔|饺|馄饨|云吞|包子|米线|麻辣烫|面|粉|粥|饼|水果|果切|鲜果|生鲜|农副产品|肉|茶|(?<!套)餐|饭|美团/, '餐饮'],
];

// Platforms whose own name says nothing about the purchase: read the goods line first.
const PLATFORM = /^(美团|美团平台商户|大众点评|抖音|抖音电商商家|抖音生活服务商家|拼多多|拼多多平台商户|淘宝|淘宝平台商户|天猫|京东|京东商城平台商户|深圳大学|财付通|银联)$/;

const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\u2010-\u2015\-_·・]/g, ' ').replace(/\s+/g, ' ').trim();
// Branch and mall names in brackets ("（金纺服装城店）") describe where, not what.
const withoutBranch = (s: string) => s.replace(/[（(【\[][^）)】\]]*[）)】\]]/g, ' ');

function firstHit(table: Array<[RegExp, string]>, texts: string[]): string | null {
  for (const text of texts) {
    const hit = table.find(([re]) => re.test(text));
    if (hit) return hit[1];
  }
  return null;
}

/** Alipay's own 交易分类. `soft` ones are vague enough that a merchant keyword hit wins. */
const ALIPAY_CATEGORY: Record<string, { category: string; soft?: true }> = {
  餐饮美食: { category: '餐饮' },
  交通出行: { category: '交通' },
  爱车养车: { category: '交通' },
  日用百货: { category: '日用' },
  充值缴费: { category: '日用', soft: true },
  生活服务: { category: '日用', soft: true },
  住房物业: { category: '住房' },
  服饰装扮: { category: '服饰美容' },
  美容美发: { category: '服饰美容' },
  数码电器: { category: '购物' },
  家居家装: { category: '购物' },
  母婴亲子: { category: '购物' },
  文化休闲: { category: '娱乐', soft: true },
  运动户外: { category: '娱乐' },
  酒店旅游: { category: '旅行' },
  教育培训: { category: '学习' },
  医疗健康: { category: '医疗' },
  转账红包: { category: '人情转账' },
  商业服务: { category: '其他', soft: true },
};

/** WeChat 交易类型 values that are person-to-person money, not a purchase. */
const WECHAT_TRANSFER = /^(转账|微信红包|群红包|群收款|亲属卡)/;
/** A scanned personal QR code with no readable merchant is, on the owner's say-so, most often a food stall. */
const WECHAT_QR_PAYMENT = /^扫二维码付款/;

/** Merchant-memory key: case- and space-insensitive counterparty, else the title. */
export function matchKey(counterparty: string, title: string): string {
  const base = (counterparty && counterparty !== '/' ? counterparty : title).normalize('NFKC');
  return base.replace(/\s+/g, '').toLowerCase().slice(0, 80);
}

export function keywordCategory(text: string, type: TxType, counterparty = ''): string | null {
  if (type === 'income') {
    text = `${text} ${counterparty}`;
    if (/退款/.test(text)) return '退款';
    if (/红包/.test(text)) return '红包';
    if (/工资|薪资|薪酬/.test(text)) return '工资';
    if (/奖学金|助学金/.test(text)) return '奖学金';
    if (/生活费/.test(text)) return '生活费';
    if (/转账|二维码收款/.test(text)) return '转账收入';
    return null;
  }
  const merchant = counterparty && counterparty !== '/' ? counterparty : '';
  const fields = merchant && !PLATFORM.test(merchant.trim()) ? [merchant, text] : [text, merchant];
  const texts = fields.filter(Boolean).flatMap((f) => [normalize(withoutBranch(f)), normalize(f)]);
  return firstHit(BRANDS, texts) ?? firstHit(WORDS, texts);
}

export interface ClassifyInput {
  type: TxType;
  source: 'manual' | 'alipay' | 'wechatpay';
  title: string;
  counterparty?: string;
  rawCategory?: string;
}

export interface Classification { category: string; origin: Exclude<CategoryOrigin, 'user'>; reason: string }

/** `learned` maps `${type}:${matchKey}` → category. */
export function classify(input: ClassifyInput, learned?: ReadonlyMap<string, string>): Classification {
  const { type, source } = input;
  const counterparty = input.counterparty ?? '';
  const raw = input.rawCategory ?? '';
  const remembered = learned?.get(`${type}:${matchKey(counterparty, input.title)}`);
  if (remembered && isCategoryOf(type, remembered)) return { category: remembered, origin: 'learned', reason: '按你以前的记录' };

  const keyword = keywordCategory(`${input.title} ${raw}`, type, counterparty);
  if (type === 'expense') {
    const alipay = source === 'alipay' ? ALIPAY_CATEGORY[raw] : undefined;
    if (alipay && !(alipay.soft && keyword)) return { category: alipay.category, origin: 'bill', reason: `支付宝分类「${raw}」` };
    if (source === 'wechatpay' && WECHAT_TRANSFER.test(raw)) return { category: '人情转账', origin: 'bill', reason: `微信「${raw}」` };
  }
  if (keyword) return { category: keyword, origin: 'rule', reason: '按商户名' };
  if (type === 'expense' && source === 'wechatpay' && WECHAT_QR_PAYMENT.test(raw)) return { category: '餐饮', origin: 'bill', reason: '扫码付款，默认算餐饮' };
  return { category: type === 'expense' ? '其他' : '其他收入', origin: 'rule', reason: '没有认出' };
}
