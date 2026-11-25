/**
 * Ledger category engine. Everything is local: bills never leave the server to be classified.
 *
 * Order: the owner's own merchant memory → the payment app's own category (Alipay 交易分类,
 * WeChat 交易类型 for transfers) → merchant keywords → 其他.
 */
export const EXPENSE_CATEGORIES = [
  '餐饮', '交通', '购物', '日用', '住房', '通讯', '服饰美容', '娱乐', '游戏', '旅行', '学习', '医疗', '订阅', '人情转账', '其他',
] as const;
export const INCOME_CATEGORIES = ['生活费', '工资', '奖学金', '红包', '退款', '其他收入'] as const;

export type TxType = 'expense' | 'income';
export type CategoryOrigin = 'learned' | 'bill' | 'rule' | 'user';

export const isCategoryOf = (type: TxType, category: string) =>
  (type === 'expense' ? (EXPENSE_CATEGORIES as readonly string[]) : (INCOME_CATEGORIES as readonly string[])).includes(category);

// Narrow, unambiguous merchant words first; the broad dining words (餐 / 饭) last.
const KEYWORDS: Array<[RegExp, string]> = [
  [/转账|红包|AA收款|群收款|亲属卡/, '人情转账'],
  [/steam|steampowered|网易游戏|米哈游|mihoyo|hoyoverse|腾讯游戏|王者荣耀|和平精英|原神|崩坏|epic ?games|playstation|nintendo|任天堂|xbox|点券|游戏/i, '游戏'],
  [/会员|订阅|icloud|云存储|网盘|视频vip|爱奇艺|优酷|腾讯视频|大会员|网易云音乐|qq音乐|spotify|netflix|youtube|chatgpt|openai|anthropic|github|notion|app ?store|apple ?music|apple\.com/i, '订阅'],
  [/中国移动|中国联通|中国电信|话费|流量包|手机充值|通信/, '通讯'],
  [/房租|租金|物业|水费|电费|燃气|水电|宽带|供电|自来水|公寓/, '住房'],
  [/携程|去哪儿|飞猪|同程|艺龙|途牛|酒店|宾馆|民宿|景区|门票|机票|航空|booking|airbnb/i, '旅行'],
  [/地铁|公交|滴滴|出行|铁路|12306|打车|单车|哈啰|青桔|加油|中石化|中石油|交通卡|停车|高德|曹操|ETC|乘车/i, '交通'],
  [/药房|药店|医院|门诊|诊所|卫生院|体检|口腔|牙科|医疗|挂号/, '医疗'],
  [/书店|图书|书城|教材|课程|学费|培训|打印|复印|考试|报名费|知网|文具|当当/, '学习'],
  [/服饰|服装|鞋|优衣库|uniqlo|zara|nike|adidas|李宁|安踏|理发|美发|发型|美容|美甲|护肤|化妆|丝芙兰/i, '服饰美容'],
  [/电影|影城|影院|猫眼|淘票票|ktv|演出|演唱会|大麦|剧本杀|密室|桌游|健身|游泳|球馆|台球|网吧|网咖|酒吧|livehouse/i, '娱乐'],
  [/超市|便利店|7-eleven|全家|罗森|美宜佳|天虹|沃尔玛|永辉|盒马|山姆|日用|生活用品|百货|洗衣|快递|顺丰|菜鸟|屈臣氏/i, '日用'],
  [/淘宝|天猫|京东|拼多多|唯品会|得物|闲鱼|商城|旗舰店|专卖店|数码|小米|华为/, '购物'],
  [/食堂|餐厅|餐饮|饭店|饭堂|外卖|美团|饿了么|咖啡|奶茶|茶饮|面包|烘焙|小吃|快餐|麦当劳|肯德基|kfc|必胜客|汉堡|瑞幸|luckin|星巴克|喜茶|奈雪|蜜雪|茶百道|古茗|霸王茶姬|库迪|猪排|面馆|火锅|烧烤|烤肉|寿司|料理|午餐|晚餐|早餐|午饭|晚饭|早饭|餐|饭/i, '餐饮'],
];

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

/** Merchant-memory key: case- and space-insensitive counterparty, else the title. */
export function matchKey(counterparty: string, title: string): string {
  const base = (counterparty && counterparty !== '/' ? counterparty : title).normalize('NFKC');
  return base.replace(/\s+/g, '').toLowerCase().slice(0, 80);
}

export function keywordCategory(text: string, type: TxType): string | null {
  if (type === 'income') {
    if (/退款/.test(text)) return '退款';
    if (/红包/.test(text)) return '红包';
    if (/工资|薪资|薪酬/.test(text)) return '工资';
    if (/奖学金|助学金/.test(text)) return '奖学金';
    if (/生活费/.test(text)) return '生活费';
    return null;
  }
  return KEYWORDS.find(([re]) => re.test(text))?.[1] ?? null;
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

  const text = `${raw} ${counterparty} ${input.title}`;
  const keyword = keywordCategory(text, type);
  if (type === 'expense') {
    const alipay = source === 'alipay' ? ALIPAY_CATEGORY[raw] : undefined;
    if (alipay && !(alipay.soft && keyword)) return { category: alipay.category, origin: 'bill', reason: `支付宝分类「${raw}」` };
    if (source === 'wechatpay' && WECHAT_TRANSFER.test(raw)) return { category: '人情转账', origin: 'bill', reason: `微信「${raw}」` };
  }
  if (keyword) return { category: keyword, origin: 'rule', reason: '按商户名' };
  return { category: type === 'expense' ? '其他' : '其他收入', origin: 'rule', reason: '没有认出' };
}
