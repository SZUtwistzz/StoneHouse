/**
 * Fully synthetic personal corpus for the hybrid-retrieval ablation (search:eval).
 * Fictional student, fictional shops/orders; no real mail, chat or ledger rows. It is
 * safe to send to an external embedding endpoint in `--real` mode.
 *
 * Relevance: 2 = the record the query is about, 1 = clearly related. Negative queries
 * have no relevant record and measure false recall.
 */
import type { SearchEntityType } from '../../src/platform/search.js';

export interface EvalDoc {
  id: string;
  type: Exclude<SearchEntityType, 'message'>;
  title: string;
  body: string;
}

export type EvalCategory = 'exact' | 'synonym' | 'mixed' | 'fuzzy';

export interface EvalQuery {
  id: string;
  category: EvalCategory;
  q: string;
  /** docId → graded relevance (empty = negative sample). */
  rel: Record<string, 1 | 2>;
  note?: string;
}

export const CATEGORY_LABEL: Record<EvalCategory, string> = {
  exact: '① 精确子串 / 编号',
  synonym: '② 同义词与口语改写',
  mixed: '③ 中英混合技术概念',
  fuzzy: '④ 模糊语义与负样本',
};

const d = (id: string, type: EvalDoc['type'], title: string, body = ''): EvalDoc => ({ id, type, title, body });

export const DOCS: EvalDoc[] = [
  // ---- campus ----
  d('c-db', 'course', '数据库系统 CS2031', '王老师 · 周二 10:30 · L1-302 · 关系模型、SQL、事务与并发控制'),
  d('a-db3', 'assignment', '数据库实验三：事务与并发控制', '数据库系统 CS2031 · 提交 SQL 脚本与实验报告 PDF，截止 11 月 19 日 13:50'),
  d('a-db2', 'assignment', '数据库实验二：索引与查询优化', '数据库系统 CS2031 · 用 EXPLAIN 分析 B+ 树索引命中'),
  d('c-net', 'course', '计算机网络 CS2042', '李老师 · 周三 14:00 · N203 · 分层模型、TCP/IP'),
  d('a-net2', 'assignment', '计算机网络实验二：Wireshark 抓包分析', '计算机网络 CS2042 · 分析 TCP 三次握手与四次挥手报文'),
  d('c-os', 'course', '操作系统 CS2050', '陈老师 · 周四 08:30 · L4-101'),
  d('a-os4', 'assignment', '操作系统作业四：页面置换算法模拟', '操作系统 CS2050 · 实现 LRU、FIFO、OPT 并比较缺页率'),
  d('c-ml', 'course', '机器学习导论 CS3105', '周五 10:30 · 线性模型、神经网络、注意力机制'),
  d('a-ml', 'assignment', '机器学习大作业：基于 Transformer 的文本分类', '机器学习导论 CS3105 · 在中文新闻数据集上微调 BERT，提交代码与报告'),
  d('c-eng', 'course', '学术英语写作 EN2201', '外教 Emily · 周一 16:00'),
  d('a-eng', 'assignment', '学术英语写作：Argumentative Essay 第二稿', '学术英语写作 EN2201 · 1500 words，按 peer review 意见修改'),
  d('c-prob', 'course', '概率论与数理统计 MA2010', '周二 14:00 · 随机变量、大数定律'),
  d('a-prob6', 'assignment', '概率论习题六：中心极限定理', '概率论与数理统计 MA2010 · 课本第 5 章 3、7、12 题'),
  d('c-pe', 'course', '体育（羽毛球）', '周四 16:00 · 西南体育馆'),

  // ---- tasks ----
  d('t-resume', 'task', '实习项目经历润色', '把 Stone House 后端项目的描述按 STAR 改写，补上可量化的结果，投递前请学长过目'),
  d('t-fall', 'task', '秋招项目复盘', '整理深圳几家公司后端岗位的面试题，复盘项目亮点与不足，准备下一轮'),
  d('t-gym', 'task', '周四晚上去健身房练腿', '深蹲 5 组，硬拉 3 组，拉伸 10 分钟'),
  d('t-mom', 'task', '给妈妈打电话问体检结果', ''),
  d('t-power', 'task', '宿舍电费充值', '斋区宿舍余额不足 10 元'),
  d('t-paper', 'task', '读完 RAG 综述第 3 节', 'dense retrieval 与 reranker 部分，做笔记'),
  d('t-reserv', 'task', '排查 unresolved reservation 告警', '记账服务里超时未结算的预占额度一直挂着，检查预占释放逻辑'),
  d('t-bike', 'task', '修自行车后刹车', '刹车片磨损，去南门车铺'),
  d('t-library', 'task', '图书馆还书：《深入理解计算机系统》', '借期到 11 月 25 日'),
  d('t-flight', 'task', '订寒假回家的机票', '深圳 → 成都，1 月 18 日前后，比价后再下单'),
  d('t-group', 'task', '组会准备：周五汇报检索实验进展', '做 4 页 slides，说明召回率对比'),
  d('t-laundry', 'task', '买洗衣液和纸巾', ''),
  d('t-desk', 'task', '整理书桌和电脑桌面文件', ''),
  d('t-movie', 'task', '周末和室友看《奥本海默》', ''),
  d('t-haircut', 'task', '理发', '学校理发店，下午人少'),
  d('t-scholar', 'task', '填写奖学金申请表', '附成绩单与获奖证明，交到学院办公室'),
  d('t-vpn', 'task', '续费校园网套餐', ''),

  // ---- collections (saved articles) ----
  d('col-rag', 'collection', '从零实现 RAG：embedding、向量数据库与重排序', '检索增强生成的完整链路：切块、dense embedding、ANN 索引（HNSW）、cross-encoder rerank'),
  d('col-rust', 'collection', 'Rust 所有权与借用：内存安全是怎么做到的', '借用检查器、生命周期、零成本抽象'),
  d('col-fts', 'collection', 'SQLite FTS5 trigram 分词器的中文全文检索实践', '倒排索引、BM25 打分、短词回退 LIKE'),
  d('col-redis', 'collection', '后端面试八股：Redis 缓存击穿与雪崩', '布隆过滤器、互斥锁、热点 key 永不过期'),
  d('col-pourover', 'collection', '手冲咖啡入门：研磨度与水温', 'V60 滤杯、粉水比 1:15'),
  d('col-rent', 'collection', '深圳租房避坑指南：南山科技园附近', '押一付三、中介费、看房注意采光与噪音'),
  d('col-film', 'collection', '胶片摄影：富士 C200 的色彩', '过曝半档、扫描参数'),
  d('col-llm', 'collection', '大模型推理加速：KV Cache 与投机解码', 'PagedAttention、continuous batching、speculative decoding 提升吞吐'),
  d('col-react', 'collection', 'React 19 新特性：Actions 与 use()', 'Server Components、useOptimistic、表单 Actions'),
  d('col-neck', 'collection', '久坐族保护颈椎的 5 个动作', '下巴回收、肩胛后缩、每小时起身活动'),
  d('col-cook', 'collection', '宿舍小锅也能做的 10 道快手菜', '番茄炒蛋、蒜蓉西兰花'),
  d('col-travel', 'collection', '川西自驾 7 日路线', '康定、新都桥、稻城亚丁'),
  d('col-k8s', 'collection', 'Kubernetes 入门：Pod、Service 与 Ingress', '声明式部署与滚动更新'),
  d('col-sleep', 'collection', '睡眠卫生：如何改善入睡困难', '固定作息、睡前减少咖啡因与蓝光'),
  d('col-git', 'collection', 'Git rebase 与 merge 的取舍', '交互式变基、保持线性历史'),

  // ---- portfolio ----
  d('pf-sh', 'portfolio', 'Stone House 个人工作台', 'Fastify + SQLite FTS5 全文检索、跨端同步、HouseBot 智能体'),
  d('pf-market', 'portfolio', '校园二手交易小程序', '微信小程序 + 云开发，支持发布与砍价'),
  d('pf-senti', 'portfolio', '课程项目：基于 BERT 的情感分析', '在酒店评论数据集上 F1 0.91'),

  // ---- journal ----
  d('j-interview', 'journal', '11 月 12 日 · 面试被问懵了', '二面问到向量检索和倒排索引有什么区别，我没答好，回来要把 ANN 和 HNSW 补一下'),
  d('j-hike', 'journal', '11 月 3 日 · 周末爬梧桐山', '和室友去爬山，天气很好，下山腿都软了'),
  d('j-anxious', 'journal', '10 月 28 日 · 有点焦虑', '简历投了二十份只有两个回复，是不是项目经历写得太空了'),
  d('j-insomnia', 'journal', '11 月 16 日 · 咖啡喝多了', '下午连喝两杯，凌晨两点还清醒'),
  d('j-ok', 'journal', '11 月 8 日 · 普通的一天', '上课、吃饭、写作业'),

  // ---- transactions ----
  d('tx-sbux', 'transaction', '星巴克', '餐饮 · 大杯拿铁 · 招商银行信用卡 · 订单号 2026111809300042'),
  d('tx-luckin', 'transaction', '瑞幸', '餐饮 · 生椰拿铁 · 支付宝'),
  d('tx-didi', 'transaction', '滴滴出行', '交通 · 深大 → 科技园 · 微信支付'),
  d('tx-meituan', 'transaction', '美团外卖', '餐饮 · 麻辣香锅 · 微信支付'),
  d('tx-canteen', 'transaction', '荔天餐厅', '餐饮 · 校园卡'),
  d('tx-rent', 'transaction', '11 月房租', '住房 · 南山区 · 银行转账'),
  d('tx-jd', 'transaction', '京东', '购物 · Keychron 机械键盘 · 招商银行信用卡'),
  d('tx-gymcard', 'transaction', '乐刻运动', '运动健身 · 月卡 · 支付宝'),
  d('tx-dangdang', 'transaction', '当当网', '购物 · 教材《数据库系统概念》'),
  d('tx-mobile', 'transaction', '中国移动', '通讯 · 话费充值 · 支付宝'),
  d('tx-power', 'transaction', '深圳大学后勤', '生活缴费 · 宿舍电费 · 斋区'),
  d('tx-metro', 'transaction', '深圳通', '交通 · 地铁充值'),
  d('tx-uniqlo', 'transaction', '优衣库', '服饰 · 摇粒绒外套'),
  d('tx-hema', 'transaction', '盒马鲜生', '日用 · 水果 · 牛奶'),
  d('tx-steam', 'transaction', 'Steam', '娱乐 · 游戏'),
  d('tx-hospital', 'transaction', '校医院', '医疗 · 挂号费'),

  // ---- email (only the subject is embedded; the body is FTS-only) ----
  d('e-offer', 'email', '【面试邀请】后端开发实习生（深圳）二面安排', 'HR · 时间 11 月 21 日 15:00，腾讯会议，请准备项目讲解'),
  d('e-lib', 'email', '图书馆：您借阅的图书即将到期', '图书馆 · 《深入理解计算机系统》将于 11 月 25 日到期'),
  d('e-bank', 'email', '招商银行信用卡 11 月电子账单', '招商银行 · 本期应还 1,286.40 元'),
  d('e-exam', 'email', '【教务】2026-2027 学年第一学期期末考试安排', '教务部 · 请登录系统查看个人考表'),
  d('e-github', 'email', '[GitHub] Dependabot alert: undici in backend', 'GitHub · upgrade to 8.12.3'),
  d('e-weekly', 'email', 'Weekly: The state of vector databases in 2026', 'Newsletter · pgvector, Qdrant, LanceDB benchmarks'),
  d('e-club', 'email', '摄影协会：周六外拍集合通知', '摄影协会 · 早上 8 点南门集合'),
  d('e-ticket', 'email', '您的火车票订单已出票', '铁路 12306 · 深圳北 → 广州南'),
];

export const QUERIES: EvalQuery[] = [
  // ① exact substrings / identifiers: hybrid must not demote the exact hit
  { id: 'Q01', category: 'exact', q: 'CS2031', rel: { 'c-db': 2, 'a-db3': 1, 'a-db2': 1 } },
  { id: 'Q02', category: 'exact', q: '2026111809300042', rel: { 'tx-sbux': 2 }, note: '账单订单号' },
  { id: 'Q03', category: 'exact', q: '数据库实验三', rel: { 'a-db3': 2 } },
  { id: 'Q04', category: 'exact', q: 'N203', rel: { 'c-net': 2 } },
  { id: 'Q05', category: 'exact', q: 'Wireshark', rel: { 'a-net2': 2 } },
  { id: 'Q06', category: 'exact', q: '梧桐山', rel: { 'j-hike': 2 } },
  { id: 'Q07', category: 'exact', q: 'Dependabot', rel: { 'e-github': 2 } },
  { id: 'Q08', category: 'exact', q: '页面置换', rel: { 'a-os4': 2 } },

  // ② synonyms and colloquial rewrites
  { id: 'Q09', category: 'synonym', q: '简历修改', rel: { 't-resume': 2, 'j-anxious': 1 } },
  { id: 'Q10', category: 'synonym', q: '买咖啡支出', rel: { 'tx-sbux': 2, 'tx-luckin': 2 } },
  { id: 'Q11', category: 'synonym', q: '深圳实习准备', rel: { 't-fall': 2, 'e-offer': 2, 't-resume': 1 } },
  { id: 'Q12', category: 'synonym', q: '打车花了多少钱', rel: { 'tx-didi': 2 } },
  { id: 'Q13', category: 'synonym', q: '锻炼身体', rel: { 't-gym': 2, 'tx-gymcard': 2, 'col-neck': 1 } },
  { id: 'Q14', category: 'synonym', q: '租房', rel: { 'tx-rent': 2, 'col-rent': 2 }, note: '「房租」词序颠倒' },
  { id: 'Q15', category: 'synonym', q: '吃饭花销', rel: { 'tx-meituan': 2, 'tx-canteen': 2 } },
  { id: 'Q16', category: 'synonym', q: '借的书快到期了', rel: { 'e-lib': 2, 't-library': 2 } },

  // ③ Chinese/English technical concepts
  { id: 'Q17', category: 'mixed', q: '向量检索', rel: { 'col-rag': 2, 'j-interview': 2, 't-paper': 1, 'e-weekly': 1 } },
  { id: 'Q18', category: 'mixed', q: '超时挂账', rel: { 't-reserv': 2 } },
  { id: 'Q19', category: 'mixed', q: 'embedding 模型', rel: { 'col-rag': 2 } },
  { id: 'Q20', category: 'mixed', q: '大模型推理优化', rel: { 'col-llm': 2 } },
  { id: 'Q21', category: 'mixed', q: '倒排索引 inverted index', rel: { 'col-fts': 2, 'j-interview': 1 } },
  { id: 'Q22', category: 'mixed', q: 'React 新版本有什么变化', rel: { 'col-react': 2 } },
  { id: 'Q23', category: 'mixed', q: 'transformer 分类作业', rel: { 'a-ml': 2, 'pf-senti': 1 } },

  // ④ fuzzy / time-ish recall and negatives
  { id: 'Q24', category: 'fuzzy', q: '上次面试没答好的那个问题', rel: { 'j-interview': 2, 'e-offer': 1 } },
  { id: 'Q25', category: 'fuzzy', q: '寒假回家', rel: { 't-flight': 2 } },
  { id: 'Q26', category: 'fuzzy', q: '脖子酸怎么缓解', rel: { 'col-neck': 2 } },
  { id: 'Q27', category: 'fuzzy', q: '晚上睡不着', rel: { 'j-insomnia': 2, 'col-sleep': 2 } },
  { id: 'Q28', category: 'fuzzy', q: '量子纠缠实验报告', rel: {}, note: '负样本' },
  { id: 'Q29', category: 'fuzzy', q: '宠物医院预约', rel: {}, note: '负样本' },
  { id: 'Q30', category: 'fuzzy', q: '股票期权行权', rel: {}, note: '负样本' },
];
