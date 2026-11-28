/**
 * Offline gazetteer: nearest city → province / country, plus city search.
 * A curated starter set (city centres, rounded). The tile build in deploy/tiles
 * can later replace it with a fuller GeoNames extract without changing callers.
 * Nothing here is sent anywhere; lookups run in-process.
 */
import { haversine } from './geo.js';

export interface Province { code: string; name: string }
export interface Country { code: string; name: string }
export interface City { id: string; name: string; province: string | null; country: string; lat: number; lng: number }

/** 34 provincial-level divisions used for 「点亮中国」. */
export const PROVINCES: Province[] = [
  ['BJ', '北京'], ['TJ', '天津'], ['HE', '河北'], ['SX', '山西'], ['NM', '内蒙古'], ['LN', '辽宁'], ['JL', '吉林'], ['HL', '黑龙江'],
  ['SH', '上海'], ['JS', '江苏'], ['ZJ', '浙江'], ['AH', '安徽'], ['FJ', '福建'], ['JX', '江西'], ['SD', '山东'], ['HA', '河南'],
  ['HB', '湖北'], ['HN', '湖南'], ['GD', '广东'], ['GX', '广西'], ['HI', '海南'], ['CQ', '重庆'], ['SC', '四川'], ['GZ', '贵州'],
  ['YN', '云南'], ['XZ', '西藏'], ['SN', '陕西'], ['GS', '甘肃'], ['QH', '青海'], ['NX', '宁夏'], ['XJ', '新疆'], ['TW', '台湾'],
  ['HK', '香港'], ['MO', '澳门'],
].map(([code, name]) => ({ code: code!, name: name! }));

export const COUNTRIES: Country[] = [
  ['CN', '中国'], ['JP', '日本'], ['KR', '韩国'], ['SG', '新加坡'], ['TH', '泰国'], ['MY', '马来西亚'], ['VN', '越南'], ['ID', '印度尼西亚'],
  ['US', '美国'], ['GB', '英国'], ['FR', '法国'], ['DE', '德国'], ['IT', '意大利'], ['ES', '西班牙'], ['AU', '澳大利亚'], ['NZ', '新西兰'],
  ['CA', '加拿大'], ['AE', '阿联酋'],
].map(([code, name]) => ({ code: code!, name: name! }));

const C = (id: string, name: string, province: string | null, country: string, lat: number, lng: number): City => ({ id, name, province, country, lat, lng });

export const CITIES: City[] = [
  C('shenzhen', '深圳', 'GD', 'CN', 22.543, 114.058), C('guangzhou', '广州', 'GD', 'CN', 23.129, 113.264), C('dongguan', '东莞', 'GD', 'CN', 23.021, 113.752),
  C('foshan', '佛山', 'GD', 'CN', 23.022, 113.122), C('zhuhai', '珠海', 'GD', 'CN', 22.271, 113.577), C('huizhou', '惠州', 'GD', 'CN', 23.112, 114.416),
  C('shantou', '汕头', 'GD', 'CN', 23.354, 116.682), C('hongkong', '香港', 'HK', 'CN', 22.302, 114.177), C('macau', '澳门', 'MO', 'CN', 22.199, 113.544),
  C('beijing', '北京', 'BJ', 'CN', 39.904, 116.407), C('tianjin', '天津', 'TJ', 'CN', 39.084, 117.201), C('shijiazhuang', '石家庄', 'HE', 'CN', 38.042, 114.515),
  C('taiyuan', '太原', 'SX', 'CN', 37.871, 112.549), C('hohhot', '呼和浩特', 'NM', 'CN', 40.842, 111.749), C('shenyang', '沈阳', 'LN', 'CN', 41.805, 123.431),
  C('dalian', '大连', 'LN', 'CN', 38.914, 121.615), C('changchun', '长春', 'JL', 'CN', 43.817, 125.324), C('harbin', '哈尔滨', 'HL', 'CN', 45.803, 126.535),
  C('shanghai', '上海', 'SH', 'CN', 31.230, 121.474), C('nanjing', '南京', 'JS', 'CN', 32.060, 118.797), C('suzhou', '苏州', 'JS', 'CN', 31.299, 120.585),
  C('hangzhou', '杭州', 'ZJ', 'CN', 30.274, 120.155), C('ningbo', '宁波', 'ZJ', 'CN', 29.868, 121.544), C('hefei', '合肥', 'AH', 'CN', 31.821, 117.227),
  C('huangshan', '黄山', 'AH', 'CN', 29.715, 118.338), C('fuzhou', '福州', 'FJ', 'CN', 26.075, 119.296), C('xiamen', '厦门', 'FJ', 'CN', 24.480, 118.089),
  C('nanchang', '南昌', 'JX', 'CN', 28.682, 115.858), C('jinan', '济南', 'SD', 'CN', 36.651, 117.120), C('qingdao', '青岛', 'SD', 'CN', 36.067, 120.383),
  C('zhengzhou', '郑州', 'HA', 'CN', 34.747, 113.625), C('luoyang', '洛阳', 'HA', 'CN', 34.620, 112.454), C('wuhan', '武汉', 'HB', 'CN', 30.593, 114.305),
  C('changsha', '长沙', 'HN', 'CN', 28.228, 112.939), C('zhangjiajie', '张家界', 'HN', 'CN', 29.117, 110.479), C('nanning', '南宁', 'GX', 'CN', 22.817, 108.366),
  C('guilin', '桂林', 'GX', 'CN', 25.274, 110.290), C('haikou', '海口', 'HI', 'CN', 20.044, 110.198), C('sanya', '三亚', 'HI', 'CN', 18.253, 109.512),
  C('chongqing', '重庆', 'CQ', 'CN', 29.563, 106.551), C('chengdu', '成都', 'SC', 'CN', 30.573, 104.066), C('guiyang', '贵阳', 'GZ', 'CN', 26.647, 106.630),
  C('kunming', '昆明', 'YN', 'CN', 25.039, 102.718), C('dali', '大理', 'YN', 'CN', 25.607, 100.268), C('lijiang', '丽江', 'YN', 'CN', 26.855, 100.227),
  C('lhasa', '拉萨', 'XZ', 'CN', 29.652, 91.172), C('xian', '西安', 'SN', 'CN', 34.341, 108.940), C('lanzhou', '兰州', 'GS', 'CN', 36.061, 103.834),
  C('dunhuang', '敦煌', 'GS', 'CN', 40.142, 94.662), C('xining', '西宁', 'QH', 'CN', 36.617, 101.778), C('yinchuan', '银川', 'NX', 'CN', 38.487, 106.231),
  C('urumqi', '乌鲁木齐', 'XJ', 'CN', 43.826, 87.617), C('taipei', '台北', 'TW', 'CN', 25.033, 121.565), C('kaohsiung', '高雄', 'TW', 'CN', 22.627, 120.301),
  C('tokyo', '东京', null, 'JP', 35.676, 139.650), C('osaka', '大阪', null, 'JP', 34.694, 135.502), C('kyoto', '京都', null, 'JP', 35.012, 135.768),
  C('seoul', '首尔', null, 'KR', 37.566, 126.978), C('busan', '釜山', null, 'KR', 35.180, 129.075), C('singapore', '新加坡', null, 'SG', 1.352, 103.820),
  C('bangkok', '曼谷', null, 'TH', 13.756, 100.502), C('chiangmai', '清迈', null, 'TH', 18.788, 98.985), C('kualalumpur', '吉隆坡', null, 'MY', 3.139, 101.687),
  C('hanoi', '河内', null, 'VN', 21.028, 105.834), C('bali', '巴厘岛', null, 'ID', -8.409, 115.189), C('newyork', '纽约', null, 'US', 40.713, -74.006),
  C('losangeles', '洛杉矶', null, 'US', 34.052, -118.244), C('sanfrancisco', '旧金山', null, 'US', 37.775, -122.419), C('london', '伦敦', null, 'GB', 51.507, -0.128),
  C('paris', '巴黎', null, 'FR', 48.857, 2.352), C('berlin', '柏林', null, 'DE', 52.520, 13.405), C('rome', '罗马', null, 'IT', 41.903, 12.496),
  C('barcelona', '巴塞罗那', null, 'ES', 41.385, 2.173), C('sydney', '悉尼', null, 'AU', -33.869, 151.209), C('auckland', '奥克兰', null, 'NZ', -36.849, 174.763),
  C('vancouver', '温哥华', null, 'CA', 49.283, -123.121), C('dubai', '迪拜', null, 'AE', 25.205, 55.271),
];

const BY_ID = new Map(CITIES.map((c) => [c.id, c]));
const PROVINCE_BY_CODE = new Map(PROVINCES.map((p) => [p.code, p]));
const COUNTRY_BY_CODE = new Map(COUNTRIES.map((c) => [c.code, c]));

export const cityById = (id: string | null | undefined): City | undefined => (id ? BY_ID.get(id) : undefined);
export const provinceName = (code: string | null) => (code ? PROVINCE_BY_CODE.get(code)?.name ?? null : null);
export const countryName = (code: string) => COUNTRY_BY_CODE.get(code)?.name ?? code;

/** Nearest known city within `maxKm` (default 80 km), else null. */
export function nearestCity(lat: number, lng: number, maxKm = 80): City | null {
  let best: City | null = null;
  let bestD = maxKm * 1000;
  for (const c of CITIES) {
    const d = haversine(lat, lng, c.lat, c.lng);
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best;
}

export function searchCities(q: string, limit = 8): City[] {
  const k = q.trim().toLowerCase();
  if (!k) return [];
  return CITIES.filter((c) => c.name.includes(k) || c.id.startsWith(k)).slice(0, limit);
}
