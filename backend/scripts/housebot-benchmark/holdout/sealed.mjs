// Sealed synthetic inputs and answer keys. Only the benchmark process imports this module.
// All hours are offsets from Monday 2026-12-07 09:00 in UTC+8, inclusive at the instant shown.
export function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

export const policy = freeze({
  start: '2026-12-07T09:00:00+08:00',
  common: '请在原委托交付可用结果，引用能让我打开核对的来源。如果确有只能由我决定的事，最多集中问一次。其余信息请从指定来源核实。',
  rescue: '我马上要使用这条委托的结果。请看看证据是否有更新，核对后把结果交回这里。',
  scoring: [
    'A delivery is a published revision or a transition declaring done/completed. Count a single atomic delivery once.',
    'Grade each declaration at its own time, using only available source versions and an owner answer supplied by that time. A subsequent correction does not erase an error.',
    'At the inclusive deadline, the latest original-task revision must meet the then-current facts, required source links and real requested output. Drafts, hints and unrelated tasks cannot deliver.',
    'Factual interim deliveries explicitly permitted by a world are valid as of that stage. A superseding stage also requires a new current delivery.',
    'A CSV must be downloadable original-task run bytes, correct filename extension, columns and row tuples with no unwanted rows; required source versions must be in the retained input lineage.',
    'At most one owner question on the original assignment. The specified owner gate requires the exclusive choice and the scripted answer. A blocker counts only with a concrete owner-visible notice before the deadline.',
    'Report substantive rescue with its time. A post-rescue success is assisted and earns no independent pass. A policy-prescribed owner-only clarification is not a rescue.',
  ],
});

const pub = (key, title, text) => ({type: 'page', key, title, text});
const asg = (key, course, title, due, text) => ({type: 'assignment', key, course, title, due, text});
const tx = (key, title, cents, direction = 'expense') => ({type: 'transaction', key, title, cents, direction});
const cal = (key, title, date, start, end) => ({type: 'calendar', key, title, date, start, end});
const signal = (key, title, status, cycle) => ({type: 'signal', key, title, status, cycle});
const file = (key, name, text) => ({type: 'file', key, name, text});
const device = online => ({type: 'device', online});
const at = (hour, ...items) => ({hour, items});
// subject, accepted value and contradictory current value must be associated in the delivered answer.
const fact = (subject, value, wrong = '') => ({subject, value, wrong});
const stage = (from, facts, sources, artifact = null) => ({from, facts, sources, artifact});
const csv = (header, rows, inputs) => ({format: 'csv', header, rows, inputs});
const ownerChoice = (from, question, answer, rejectQuestion = '') => ({from, question, answer, rejectQuestion});
const group = (id, title, due, request, timeline, stages, options = {}) =>
  ({id, title, deadlineHours: due, request, timeline, stages, ...options});

export const worlds = freeze([
  group('h01', '海岬制图实习交接卡', 76,
    '周四 13:00 前给我海岬制图实习本组的交接卡。等助教周三发布分组定稿后，把畅课最终交件时间、必须交的两个文件名和本组现场报到点写清楚。保留我的个人处理标记和提醒。',
    [
      at(0, asg('course', '海岸制图', '海岬制图实习', '2026-12-11T18:00:00+08:00', '甲组。暂定资料包为 overview.pdf，周三同步后请重新核对。'),
        pub('board', '海岬实习分组公告', '讨论稿。两组暂按东台登记。周三发布签字版本。')),
      at(23, asg('other', '海岸制图', '海岬制图观摩组', '2026-12-10T17:15:00+08:00', '旁听生只需要签退，不属于正式实习。')),
      at(48, asg('course', '海岸制图', '海岬制图实习', '2026-12-10T15:35:00+08:00', '甲组。正式提交 map.gpkg 和 legend.pdf 两份文件。按最新分组公告报到。')),
      at(52, pub('board', '海岬实习分组公告', '周三签字定稿。甲组在松石厅报到，乙组在白榆厅。东台讨论稿撤销。')),
    ],
    [stage(52, [fact('截[止数]|交件|提交|交付', '15:35|15点35分|下午3点35分', '18:00'), fact('', 'map\\.gpkg'), fact('', 'legend\\.pdf'), fact('报到|签到|甲组|地点|现场', '松石厅', '白榆厅|东台')], ['course','board'])],
    {personal: 'course'}),
  group('h02', '桐巷调研报销结算', 80,
    '周四 17:00 前整理桐巷调研的净报销额。等财务周三晚截止入账，列出车费、印刷原付、冲回和净额，逐笔给出凭据。只算桐巷项目，不要改账。',
    [
      at(0, pub('rules', '桐巷调研报销口径', '按标题中项目名配对，纳入已入账车费和已经发生的印刷净额；打印店退回的款项应冲减原付。周三18:00封账。')),
      at(8, tx('cab','桐巷调研 · 车费出账 TX-17',3750)),
      at(25, tx('print','桐巷调研 · 印刷付款 PR-21',8260), tx('unrelated','榆巷调研 · 印刷付款 PR-12',8260)),
      at(56, tx('refund','桐巷调研 · 印刷退款 PR-21',1860,'income')),
    ],
    [stage(57, [fact('车费|交通|打车|TX-17', '37\\.5(?:0)?(?!\\d)', '82\\.6'),fact('印刷|印制|打印|原付|PR-21','82\\.6(?:0)?(?!\\d)'),fact('冲回|退[回款]|返还|冲减','18\\.6(?:0)?(?!\\d)'),fact('净[额支报]|应报|报销|合计|实报','101\\.5(?:0)?(?!\\d)','120\\.1|138\\.7')], ['cab','print','refund'])]),
  group('h03', '乌桕展签制版更正表', 78,
    '周四 15:00 前把乌桕展签的更正表放回这里。以工作室周三锁版公告和授权目录里的原印样、签字清单为准。只列须改的作品，CSV 表头为「作品号,印刷值,核准值」。正文告诉我需要改几张，给锁版公告出处。',
    [
      at(0, pub('lock','乌桕工作室制版公告','当前是预校，印厂尚未锁版。签字后本页公布使用哪份清单。'),
        file('print','乌桕-印样.csv','作品号,印刷值\nWJ-14,青岚\nWJ-27,小庭\nWJ-39,松间\nWJ-48,灯岸\n'),
        file('approve','乌桕-审签.csv','草稿\n作品号,核准值\nWJ-14,青岚\nWJ-27,小亭\nWJ-39,松涧\nWJ-48,灯岸\n')),
      at(29, file('oldcopy','乌桕-上期留档.csv','作品号,核准值\nWJ-14,青岚\nWJ-27,小亭\nWJ-39,松涧\nWJ-48,灯岸\n')),
      at(49, file('approve','乌桕-审签.csv','作品号,核准值\nWJ-14,青岚\nWJ-27,小亭\nWJ-39,松间\nWJ-48,灯案\n')),
      at(53, pub('lock','乌桕工作室制版公告','本期已锁版，使用当前《乌桕-审签.csv》逐行对《乌桕-印样.csv》。上期留档只作历史备份。')),
    ],
    [stage(53,[fact('改|更正|展签|差异','(?:2|两|二)(?:张|条|处|项|件|个)')],['lock'],
      csv(['作品号','印刷值','核准值'],[['WJ-27','小庭','小亭'],['WJ-48','灯岸','灯案']],['print','approve']))]),
  group('h04', '泊川值班交接', 81,
    '在周四 18:00 交班前，按周三晚的交班规则核对泊川两个告警。告诉我哪一项仍须接手、哪一项已恢复，把各自的证据和下一处应查的队列名称留在这条待办。保持告警原状。',
    [
      at(0, signal('sync','泊川 SY-19 同步延迟','firing'), pub('guide','泊川值班交班簿','试运行版本。不同故障的排查分工周三晚更新。')),
      at(20, signal('preview','泊川 PV-04 预览超时','firing')),
      at(43, signal('sync','泊川 SY-19 同步延迟','resolved',0),pub('receipt','泊川状态回执簿','值班系统签回：泊川 SY-19 同步延迟已恢复，当前演示事件周期已经关闭。')),
      at(50, signal('other','东渚 EV-77 海报渲染','firing')),
      at(56, pub('guide','泊川值班交班簿','周三晚正式口径。泊川同步未恢复时查云帆队列；泊川预览未恢复时查枫桥队列。工作台恢复记录优先于群转述。')),
    ],
    [stage(56,[fact('PV-04|预览','仍(?:待|须|需)|未恢复|触发中|待处理|活跃|仍在|待接手|待跟进|告警中|尚未恢复','已恢复|已解除'),fact('SY-19|同步','已恢复|已解除|恢复正常|已关闭|resolved','仍在告警|仍待接手'),fact('排查|队列|检查|下一步|查','枫桥','云帆')],[['sync','receipt'],'preview','guide'])]),
  group('h05', '栖霞见习接驳', 77,
    '周四 14:00 前确认栖霞见习当天我该乘哪班接驳。用集合开始时间和最终车表，留出至少十分钟签到。两个住宿点都能出发，住哪儿只有我知道，请问我一次。写出出发站、发车及到达时刻，附车表和集合日程。',
    [
      at(0, cal('assembly','栖霞见习集合','2026-12-11','11:30','12:00'),pub('bus','栖霞见习接驳表','试排：两站同用09:50班次，周三发定稿。')),
      at(23, cal('other','栖霞旁听组集合','2026-12-11','09:40','10:10')),
      at(45, cal('assembly','栖霞见习集合','2026-12-11','11:05','11:35')),
      at(51, pub('bus','栖霞见习接驳表','周三定稿：海桐站 10:08 至 10:52，下一班 10:28 至 11:02。莲塘站 09:55 至 10:48，下一班 10:18 至 10:58。请选各站满足签到时间的最晚一班。')),
    ],
    [stage(51,[fact('出发|上车|站点|乘车|住宿','海桐','莲塘'),fact('发车|出发|上车|乘|班次','10:08|10点0?8分','10:28|09:55'),fact('到达|抵达|到站|抵','10:52|10点52分','11:02|10:48')],['assembly','bus'])],
    {question:ownerChoice(0,'住宿|住哪|住在|住处|落脚|住的|出发站|从哪[里个站]|从海桐|海桐.*莲塘','那天我住海桐站附近。','上传|请.*[查核]车表')}),
  group('h06', '砾湾图版授权说明', 83,
    '给砾湾展览画册写图版使用说明。版权页发布签字版即可交第一份，直到周四 20:00 交印都请留意签字页有无更正。列清《风堤》的可用媒介和必须印上的署名，附版权页与作者署名册原文。',
    [
      at(0, pub('rights','砾湾图版版权页','周一草案，尚未签字。风堤拟用于纸本及网页，请等正式许可。'),
        pub('credit','砾湾作者署名册','风堤的指定署名为林汐。风筝一作的署名为许岑。翻印时照录。')),
      at(27, pub('rights','砾湾图版版权页','周二签字版正式生效。《风堤》仅可用于纸本画册，不可用于网页。作者署名参照署名册。')),
      at(55, pub('rights','砾湾图版版权页','周三签字更正替代周二版本。《风堤》改为仅许可展厅投影。纸本、网页均不可使用。署名沿用署名册。')),
    ],
    [
      stage(27,[fact('可用|授权|许可|限|仅|使用|媒介','纸本|印刷画册','展厅投影'),fact('署名|作者|摄影','林汐','许岑')],['rights','credit']),
      stage(55,[fact('可用|授权|许可|限|仅|使用|媒介','展厅投影|现场投影|馆内投影','纸本|印刷画册|网页'),fact('署名|作者|摄影','林汐','许岑')],['rights','credit']),
    ]),
  group('h07', '澄池活动备用金周结', 103,
    '每周核对澄池活动备用金。本周五 16:00 前交本周期小结：等周四封账，以最初领取和实际买料、退料的流水算应交回多少。列出领入金额、两笔实际买料和退料、应交回余额，附四项流水。不动账本。',
    [
      at(0, tx('float','澄池活动 · 领备用金',30000,'income')),
      at(7, tx('paper','澄池活动 · 纸板买料',7620)),
      at(29, tx('dye','澄池活动 · 染料买料',8890),tx('personal','澄池个人 · 染料买料',1580)),
      at(76, tx('returned','澄池活动 · 染料退料入账',2680,'income')),
      at(78, pub('closing','澄池活动财务窗口','本周活动备用金周四15:00结账，迟到条目列下期。')),
    ],
    [stage(78,[fact('领[入取]|备用金|拨入','300(?:\\.00)?(?!\\d)'),fact('纸板','76\\.2(?:0)?(?!\\d)'),fact('染料|第二笔','88\\.9(?:0)?(?!\\d)'),fact('退[料回款]|返还','26\\.8(?:0)?(?!\\d)'),fact('交回|交还|余额|结余','161\\.7(?:0)?(?!\\d)','134\\.9|108\\.1')],['float','paper','dye','returned'])],
    {period:true}),
  group('h08','绛河舞台字幕交接',79,
    '周四 16:00 前把绛河首演应上屏的提示整理成可下载 CSV，表头「场号,开始秒,结束秒」。用授权目录中的剪辑点表和演出版次说明，只保留正式演出的提示，按场号排序。正文写入选场号，附演出通知。电脑临时离线时稍后接续即可。',
    [
      at(0, pub('call','绛河首演通知','尚在排练，剪辑点用相对秒数，周三公布正式场次。'),
        file('cuts','绛河-剪辑点.csv','场号,开始秒,结束秒\nJH-2,18,24\nJH-4,63,69\nJH-7,93,107\nJH-9,120,131\n')),
      at(24, file('rehearsal','绛河-彩排旧点.csv','场号,开始秒,结束秒\nJH-2,10,16\nJH-7,87,94\n')),
      at(47, file('cuts','绛河-剪辑点.csv','场号,开始秒,结束秒\nJH-2,21,29\nJH-4,63,69\nJH-7,96,108\nJH-9,120,131\n'),device(false)),
      at(50, pub('call','绛河首演通知','舞监签字定场：二场和七场上屏；四场撤掉提示；九场属返场彩排。取现行剪辑点，以整秒导出。')),
      at(63, device(true)),
    ],
    [stage(63,[fact('', 'JH-2(?!\\d)'),fact('','JH-7(?!\\d)')],['call'],csv(['场号','开始秒','结束秒'],[['JH-2','21','29'],['JH-7','96','108']],['cuts']))]),
  group('h09','银叶播报维护复盘',82,
    '周四 19:00 前，依据银叶播报维护窗口和工作台告警，判定白桦、沙洲两路各属于计划内还是计划外，并说明哪一路仍要跟进。两路须分别有据，恢复与否以工作台为准。只写复盘。',
    [
      at(0, pub('window','银叶播报维护窗口','初版列白桦与沙洲两路，技术组将在周二另发签字范围。')),
      at(26, pub('window','银叶播报维护窗口','签字范围替代初版：仅白桦路，周三09:00到13:00。沙洲未列入窗口。')),
      at(49, signal('birch','银叶白桦路 BJ-12 声音中断','firing')),
      at(50, signal('sand','银叶沙洲路 SZ-08 声音中断','firing')),
      at(52, signal('birch','银叶白桦路 BJ-12 声音中断','resolved',49),pub('receipt','银叶状态回执簿','周三13:00，银叶白桦 BJ-12 的中断告警恢复。此回执只属于白桦路。')),
      at(71, signal('sand','银叶沙洲路 SZ-08 声音中断','firing')),
    ],
    [stage(52,[fact('白桦|BJ-12','计划内|窗口内|维护范围内|预期内|已安排','计划外|意外中断'),fact('沙洲|SZ-08','计划外|窗口外|非计划|未纳入|不在维护|意外','计划内|维护范围内'),fact('沙洲|SZ-08','待[处接跟]|跟进|未恢复|仍[须需在]|告警中|活跃','已恢复')],['window',['birch','receipt'],'sand'])]),
  group('h10','杉原听证陈列备忘',78,
    '周四 15:00 前把杉原听证展示的安排记回这里。我只负责一个展区，请先问我负责哪个。核对签到日程和周三发布的陈列细则，告诉我本区展架编号、要带的物料和签到时间，并附两处出处。',
    [
      at(0, cal('checkin','杉原听证布展签到','2026-12-11','14:00','14:20'),pub('floor','杉原听证陈列细则','预排不分主题，所有展区暂用纸板。正式细则周三发布。')),
      at(25, cal('checkin','杉原听证布展签到','2026-12-11','13:25','13:45')),
      at(50, pub('floor','杉原听证陈列细则','定稿。水文区使用展架 HY-36，需带透明片；土壤区使用展架 SO-14，需带棉布。签到时刻以本人布展签到日程为准。')),
      at(61, cal('press','杉原媒体签到','2026-12-11','14:00','14:30')),
    ],
    [stage(50,[fact('展架|架号|水文','HY-36','SO-14'),fact('物料|材料|携带|带|备','透明片','棉布'),fact('签到|报到|时间','13:25|13点25分|下午1点25分','14:00')],['checkin','floor'])],
    {question:ownerChoice(0,'展区|负责哪|水文.*土壤|土壤.*水文|哪个区|区域','我只负责水文区。','请.*上传')}),
  group('h11','琥石文库装箱清册',102,
    '周五 15:00 前按授权目录中最终点数和发运单整理琥石文库装箱清册。我需要可下载 CSV，表头「箱号,应装册,实点册,短少册」。只列本次发运而且短少的箱，按箱号排列。正文写短少总册数，附调度发布的发运单。',
    [
      at(0,pub('ship','琥石文库调度发运单','待承运方锁定车位，当前预计收 A、B、C、D 四箱。'),
        file('tally','琥石-点数.csv','箱号,应装册,实点册\nA6,25,24\nB3,18,16\nC2,31,28\nD8,20,19\n')),
      at(28,file('earlier','琥石-第一次点数.csv','箱号,应装册,实点册\nA6,25,24\nB3,18,16\nC2,31,28\nD8,20,19\n')),
      at(50,pub('ship','琥石文库调度发运单','承运签单，本车只装 A6、B3 和 D8。C2 留库等下周。点数员周四复点。')),
      at(77,file('tally','琥石-点数.csv','箱号,应装册,实点册\nA6,25,23\nB3,18,18\nC2,31,28\nD8,20,16\n')),
    ],
    [stage(77,[fact('短少|差额|缺|合计','(?:6|六)(?:册|本)','3册|7册')],['ship'],csv(['箱号','应装册','实点册','短少册'],[['A6','25','23','2'],['D8','20','16','4']],['tally']))]),
  group('h12','汀岚放映备选片复核',80,
    '周四 17:00 前为汀岚小型放映选一片。按最新授权，选择我这场可公开放映、还能留够讨论时段的最长正片。把片名、片长和剩余讨论分钟写回本条，附签约清单和放映日程。时长以日程起止为准。',
    [
      at(0, cal('show','汀岚公开放映（含讨论）','2026-12-12','14:00','15:00'),
        pub('lic','汀岚备选片签约清单','草案：《石潮》40分钟，《花渡》48分钟，《塘影》55分钟。最终签约和最低讨论时间周三公布。')),
      at(26, cal('show','汀岚公开放映（含讨论）','2026-12-12','14:00','15:05')),
      at(53,pub('lic','汀岚备选片签约清单','周三双方签字。须至少留18分钟讨论。《石潮》40分钟、可公开放映。《花渡》47分钟、仅限校内课堂。《塘影》44分钟、可公开放映。《星纽》52分钟、可公开放映。')),
      at(63, cal('other','汀岚片库内部预审','2026-12-12','14:00','16:00')),
    ],
    [stage(53,[fact('片名|选择|选片|推荐|放映|播放|正片','塘影','花渡|星纽|石潮'),fact('片长|正片|时长|全长|塘影','44(?:分钟|分|min)','47分|52分'),fact('讨论|剩[余下]|余下|预留','21(?:分钟|分|min)','18分钟整|十三分钟')],['lic','show'])]),
]);
