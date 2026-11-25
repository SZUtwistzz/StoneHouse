import type { SzuCard } from './szuTimetable';

type Raster = Pick<ImageData,'width' | 'height' | 'data'>;
export interface CardBox { weekday: number; x: number; y: number; width: number; height: number }

/** SZU's my_schedule.png has a narrow section column followed by Sunday through Saturday.
 * Each course has a pastel rectangle with its orange schedule printed inside. The table
 * labels and highlighted current day have separate, nearly neutral backgrounds. */
export function locateSzuCards({ width, height, data }: Raster): CardBox[] {
  const boxes: CardBox[] = [];
  const labelWidth = width * 0.043;
  const dayWidth = (width-labelWidth)/7;
  for (let column=0; column<7; column++) {
    const x = Math.round(labelWidth+(column+0.08)*dayWidth);
    const right = Math.round(labelWidth+(column+0.92)*dayWidth);
    let top = -1, last = -1, ink = 0;
    for (let y=0; y<=height; y++) {
      let fill = 0, orange = 0;
      if (y<height) {
        for (let xx=x; xx<right; xx++) {
          const i = (width*y+xx)*4;
          if (data[i+3] < 220) continue;
          const r=data[i], g=data[i+1], b=data[i+2];
          const low=Math.min(r,g,b), high=Math.max(r,g,b);
          if (low>=160 && high>=210 && high-low>=16) fill++;
          if (r>=230 && g>=85 && g<=183 && b<90) orange++;
        }
      }
      if (fill >= (right-x)*0.20) {
        if (top<0) top=y;
        last=y;
        ink+=orange;
      } else if (top>=0 && (y-last>Math.max(1,Math.round(dayWidth*0.014)) || y===height)) {
        if (ink>=3 && last-top>dayWidth*0.20) {
          boxes.push({ weekday:column || 7, x:Math.floor(labelWidth+column*dayWidth), y:top,
            width:Math.floor(dayWidth), height:last-top+1 });
        }
        top=-1;
        ink=0;
      }
    }
  }
  if (!boxes.length) throw new Error('没有找到深大课表的彩色课程卡。请选择桌面「我的课表 → 下载」的原始 PNG。');
  return boxes;
}

export function matchSzuCards(boxes: CardBox[], cards: SzuCard[]) {
  const matched: { box:CardBox; card:SzuCard }[] = [];
  for (const day of [7,1,2,3,4,5,6]) {
    const slots = boxes.filter(b => b.weekday===day).sort((a,b) => a.y-b.y);
    const rows = cards.filter(c => c.weekday===day).sort((a,b) => a.first-b.first || a.last-b.last);
    if (slots.length !== rows.length) throw new Error('星期'+'日一二三四五六'[day%7]+'的图片有 '+slots.length+' 张课程卡，原文有 '+rows.length+' 张。请连同跨行重复的卡片一起核对。');
    slots.forEach((box,i) => matched.push({ box,card:rows[i] }));
  }
  return matched;
}

export async function readSzuPng(file: File) {
  if (file.size>12*1024*1024) throw new Error('课表图片超过 12 MB，请使用教务系统直接下载的文件。');
  const bytes = new Uint8Array(await file.slice(0,24).arrayBuffer());
  if (bytes.length!==24 || ![137,80,78,71,13,10,26,10].every((b,i) => bytes[i]===b) ||
      String.fromCharCode(...bytes.slice(12,16))!=='IHDR') throw new Error('文件不是有效的 PNG 课表。');
  const header = new DataView(bytes.buffer);
  const width = header.getUint32(16), height = header.getUint32(20);
  if (!width || !height || width*height>16_000_000 || height>16_000 || width<250) throw new Error('课表图片尺寸无法识别，请选择官方下载的原图。');
  // A data URL works under the private workbench's existing CSP. It never leaves this page.
  const source = await new Promise<string>((resolve,reject) => {
    const reader = new FileReader();
    reader.onload=() => resolve(String(reader.result));
    reader.onerror=() => reject(new Error('无法打开课表图片，请重新选择。'));
    reader.readAsDataURL(file);
  });
  const img = new Image();
  img.src=source;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width=Math.min(width,960);
  canvas.height=Math.max(1,Math.round(height*canvas.width/width));
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  if (!ctx) throw new Error('当前浏览器无法读取 PNG，请在 Safari 或 Chrome 打开导入页。');
  ctx.drawImage(img,0,0,canvas.width,canvas.height);
  return { source, boxes:locateSzuCards(ctx.getImageData(0,0,canvas.width,canvas.height)) };
}
