#!/usr/bin/env node
// Generates data/plan.json from config/rules.json + data/topic_bank.json + data/pulse_templates.json
// Usage: node scripts/generate-plan.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { validatePlan, printReport } from './validate-plan.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const rd = (p) => JSON.parse(readFileSync(join(root, p), 'utf8'));
const rules = rd('config/rules.json');
const bank = rd('data/topic_bank.json');
const pulse = rd('data/pulse_templates.json');
const C = rules.cadence;

const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const start = new Date(rules.startDate + 'T00:00:00Z');
const dayInfo = (n) => {
  const d = new Date(start.getTime() + (n - 1) * 86400000);
  return {
    n,
    date: d.toISOString().slice(0, 10),
    day: WD[d.getUTCDay()],
    week: Math.floor((n - 1) / 7) + 1,
    month: n <= rules.monthSplitDay ? 1 : 2,
  };
};
const days = Array.from({ length: rules.totalDays }, (_, i) => dayInfo(i + 1));
const byWeekday = (wd, maxWeek = 99) => days.filter((d) => d.day === wd && d.week <= maxWeek);

const rows = [];
let order = 0;
const keyToRow = new Map();

const flagText = (flags) =>
  (flags || '').split(',').map((f) => f.trim()).filter(Boolean).map((f) => rules.disclaimers[f]).filter(Boolean);

function add(o) {
  const d = days[o.day - 1];
  const funnel = o.funnel;
  const owner = o.owner || (o.pillar === 'Market Pulse' ? rules.owners.pulse : rules.owners.default[o.format]);
  const kpi = rules.kpis[funnel][o.format];
  const notes = [o.notes, ...flagText(o.flags)].filter(Boolean).join(' | ');
  const row = {
    key: o.key,
    date: d.date,
    day: d.day,
    dayNo: d.n,
    week: d.week,
    month: d.month,
    pillar: o.pillar,
    bucket: o.bucket,
    bucketName: rules.buckets[o.bucket],
    funnel,
    format: o.format,
    channels: o.channels,
    topic: o.topic,
    hook: o.hook,
    keyMessage: o.keyMessage,
    cta: o.cta,
    series: o.series,
    repurposedFromKey: o.from || null,
    targetKeyword: o.keyword || '',
    kpi,
    owner,
    status: o.status || (d.week === 1 && o.pillar === 'Evergreen Core' ? 'Scripting' : 'Idea'),
    publishTime: o.time,
    isTemplate: !!o.template,
    reserved: !!o.reserved,
    notes,
    _order: order++,
  };
  rows.push(row);
  keyToRow.set(o.key, row);
  return row;
}

const EG = 'Evergreen Core';
const MP = 'Market Pulse';
const SOCIAL_VIDEO = ['Instagram', 'YouTube', 'LinkedIn'];
const STATIC_CH = ['LinkedIn', 'Instagram'];

// ---------- Long videos + derived pieces ----------
const ddDays = byWeekday(C.longVideoWeekday, C.longVideoMaxWeeks);
const oddDays = days.filter((d) => (d.n - 1) % C.shortVideoEveryNDays === 0);
const shortAssign = new Map(); // dayNo -> {ddIdx, shortIdx}
const carouselAssign = new Map(); // dayNo -> ddIdx

ddDays.forEach((dd, i) => {
  const next = oddDays.filter((d) => d.n > dd.n).slice(0, 3);
  next.forEach((d, k) => shortAssign.set(d.n, { i, k }));
  const win = days.filter((d) => d.n > dd.n && d.n <= dd.n + 3 && (d.n - 1) % 2 === 0);
  carouselAssign.set(win[0].n, i);
});

bank.deepDives.forEach((b, i) => {
  const dd = ddDays[i];
  if (!dd) return;
  const key = `dd${i + 1}`;
  const [f, topic, hook, msg, cta] = b.dd;
  add({ key, day: dd.n, pillar: EG, bucket: b.bucket, funnel: f, format: 'Long video', channels: ['YouTube'], topic, hook, keyMessage: msg, cta, series: 'The Valura Deep Dive', time: rules.times.longVideo, owner: b.owner, flags: b.flags, notes: 'Chapters in description. Pinned comment with the tool link.' });

  // blog on Thursday after the video
  const thu = days.find((d) => d.day === C.newsletterWeekday && d.week === dd.week);
  const [bf, btitle, bkw, bhook, bcta] = b.blog;
  add({ key: `blog-dd${i + 1}`, day: thu.n, pillar: EG, bucket: b.bucket, funnel: bf, format: 'Blog', channels: ['Website Blog'], topic: btitle, hook: bhook, keyMessage: `Target keyword: ${bkw}. ${bhook}`, cta: bcta, series: 'The Valura Playbook', from: key, keyword: bkw, time: rules.times.blog, owner: 'Manas', flags: b.flags, notes: 'H2s plus FAQ block. Internal link to the free tool.' });
  const [ef, esub, ehook, ecta] = b.email;
  add({ key: `email-dd${i + 1}`, day: thu.n, pillar: EG, bucket: b.bucket, funnel: ef, format: 'Email', channels: ['Email'], topic: `Valura Letter: ${esub}`, hook: ehook, keyMessage: `Subject line: ${esub}`, cta: ecta, series: 'The Valura Letter', from: key, time: rules.times.newsletter, owner: 'Manas', flags: 'rk', notes: 'Subject under 50 characters. Footer disclaimer and unsubscribe link.' });
});

// ---------- Short videos ----------
const extraShorts = [...bank.extraShorts];
oddDays.forEach((d) => {
  const as = shortAssign.get(d.n);
  if (as) {
    const b = bank.deepDives[as.i];
    const [f, series, topic, hook, msg, cta] = b.shorts[as.k];
    add({ key: `short-${d.n}`, day: d.n, pillar: EG, bucket: b.bucket, funnel: f, format: 'Short video', channels: SOCIAL_VIDEO, topic: `${series}: ${topic}`, hook, keyMessage: msg, cta, series, from: `dd${as.i + 1}`, time: rules.times.shortVideo, owner: b.owner, flags: b.flags, notes: 'Cross-post Reels, Shorts, LinkedIn video. Captions burned in.' });
  } else {
    const x = extraShorts.shift();
    if (!x) throw new Error('Not enough extra shorts in topic bank for day ' + d.n);
    const [bucket, f, series, hook, msg, cta, flags, owner] = x;
    add({ key: `short-${d.n}`, day: d.n, pillar: EG, bucket, funnel: f, format: 'Short video', channels: SOCIAL_VIDEO, topic: hook.startsWith(series) ? hook : `${series}: ${hook}`, hook, keyMessage: msg, cta, series, time: rules.times.shortVideo, owner, flags, notes: 'Cross-post Reels, Shorts, LinkedIn video. Captions burned in.' });
  }
});

// ---------- Static posts ----------
const staticQ = {};
Object.entries(bank.statics).forEach(([s, arr]) => (staticQ[s] = [...arr]));
days.forEach((d) => {
  const format = (d.n - 1) % 2 === 0 ? 'Carousel' : 'Single post';
  if (carouselAssign.has(d.n)) {
    const i = carouselAssign.get(d.n);
    const b = bank.deepDives[i];
    const [f, topic, hook, msg, cta] = b.carousel;
    add({ key: `static-${d.n}`, day: d.n, pillar: EG, bucket: b.bucket, funnel: f, format, channels: STATIC_CH, topic, hook, keyMessage: msg, cta, series: 'Deep Dive Recap', from: `dd${i + 1}`, time: rules.times.staticMain, owner: 'Bhoomi', flags: b.flags, notes: 'Recap carousel of this week\'s Deep Dive. Last slide: save and share.' });
    return;
  }
  const series = rules.staticSeriesByWeekday[d.day];
  const t = staticQ[series].shift();
  if (!t) throw new Error(`Not enough statics for ${series} on day ${d.n}`);
  const [bucket, f, topic, hook, msg, cta, flags, owner, notes] = t;
  add({ key: `static-${d.n}`, day: d.n, pillar: EG, bucket, funnel: f, format, channels: STATIC_CH, topic, hook, keyMessage: msg, cta, series, time: rules.times.staticMain, owner, flags, notes });
});

// ---------- Blogs (Mon + day 60 stub) ----------
const extraBlogs = [...bank.extraBlogs];
const blogDays = days.filter((d) => C.blogDays[0] === d.day && d.week <= 8).map((d) => d.n);
blogDays.push(C.blogStubExtraOnDay);
blogDays.forEach((n) => {
  const x = extraBlogs.shift();
  if (!x) throw new Error('Not enough extra blogs');
  const [bucket, f, title, kw, hook, cta, flags] = x;
  add({ key: `blog-${n}`, day: n, pillar: EG, bucket, funnel: f, format: 'Blog', channels: ['Website Blog'], topic: title, hook, keyMessage: `Target keyword: ${kw}. ${hook}`, cta, series: 'The Valura Playbook', keyword: kw, time: rules.times.blog, owner: 'Manas', flags, notes: 'H2s plus FAQ block with schema. Internal link to the free tool.' });
});

// ---------- Reddit and Quora ----------
const qa = (list, wds, channel, time, extraDays, key) => {
  const q = [...list];
  const dayList = days.filter((d) => wds.includes(d.day));
  dayList.forEach((d) => {
    const t = q.shift();
    if (!t) throw new Error(`Not enough ${channel} answers for day ${d.n}`);
    const [bucket, f, title, hook, msg, cta, flags] = t;
    add({ key: `${key}-${d.n}`, day: d.n, pillar: EG, bucket, funnel: f, format: 'Answer', channels: [channel], topic: title, hook, keyMessage: msg, cta, series: "Answer, Don't Pitch", time, owner: 'Bhoomi', flags, notes: channel === 'Reddit' ? 'Check subreddit rules first (for example r/IndiaInvestments, r/personalfinanceindia). Disclose affiliation if Valura is mentioned.' : 'Answer the exact question. One soft mention at most, disclosed in profile.' });
  });
};
qa(bank.reddit, C.redditDays, 'Reddit', rules.times.reddit, 0, 'reddit');
qa(bank.quora, C.quoraDays, 'Quora', rules.times.quora, 0, 'quora');

// ---------- Market Pulse: daily snapshot ----------
days.forEach((d) => {
  const variants = pulse.snapshots[d.day];
  const v = variants[(d.week - 1) % variants.length];
  const f = pulse.snapshotFunnel[String(d.month)][d.day];
  const event = pulse.eventNotes[d.date];
  add({ key: `snap-${d.n}`, day: d.n, pillar: MP, bucket: 'PS', funnel: f, format: 'Story', channels: ['Instagram', 'WhatsApp', 'LinkedIn'], topic: v[0], hook: v[1], keyMessage: v[2], cta: pulse.cta[f], series: 'Morning Pulse', time: rules.times.snapshot, owner: rules.owners.pulse, template: true, flags: 'vf', notes: ['Fill-in template: replace [BRACKETS] with live data. Instagram Story + WhatsApp broadcast + LinkedIn post. Informational only, not investment advice.', event].filter(Boolean).join(' | ') });
});

// ---------- Market Pulse: Week in Markets wrap ----------
byWeekday(C.wrapWeekday, C.wrapMaxWeeks).forEach((d, i) => {
  const w = pulse.wraps[i];
  const m = d.month;
  const fCar = m === 1 ? 'TOFU' : 'MOFU';
  const fEmail = m === 1 ? 'MOFU' : 'BOFU';
  const fShort = 'TOFU';
  const ctaCar = m === 1 ? 'Follow for the weekly wrap.' : 'Get the weekly wrap by email or WhatsApp.';
  const ctaEmail = m === 1 ? 'Forward this to one friend who invests.' : 'Open Command Centre to see how this week touched your portfolio.';
  const ctaShort = 'Follow for the weekly wrap.';
  const ck = `wrap-car-${d.week}`;
  add({ key: ck, day: d.n, pillar: MP, bucket: 'WM', funnel: fCar, format: 'Carousel', channels: STATIC_CH, topic: `Week in Markets: ${w.theme}`, hook: w.carousel, keyMessage: 'Fill-in template. Five points: what moved, why, what did not change, one number, one thing to ignore.', cta: ctaCar, series: 'Week in Markets', time: rules.times.wrap, template: true, flags: 'vf', notes: 'Fill-in template for the weekly wrap carousel.' });
  add({ key: `wrap-email-${d.week}`, day: d.n, pillar: MP, bucket: 'WM', funnel: fEmail, format: 'Email', channels: ['Email'], topic: `Week in Markets email: ${w.theme}`, hook: w.email, keyMessage: 'Subject line above. Body: 5 bullets from the carousel plus one chart plus one reader question.', cta: ctaEmail, series: 'Week in Markets', from: ck, time: rules.times.wrapEmail, template: true, flags: 'vf', notes: 'Fill-in template. Footer disclaimer and unsubscribe link.' });
  add({ key: `wrap-short-${d.week}`, day: d.n, pillar: MP, bucket: 'WM', funnel: fShort, format: 'Short video', channels: SOCIAL_VIDEO, topic: `Week in Markets in 45 seconds: ${w.theme}`, hook: w.short, keyMessage: 'Voiceover from the carousel. Three beats: what moved, why, what to ignore.', cta: ctaShort, series: 'Week in Markets', from: ck, time: '11:00', template: true, flags: 'vf', notes: 'Fill-in template. Cross-post Reels, Shorts, LinkedIn video.' });
});

// ---------- Market Pulse: reserved Breaking Brief slots ----------
const fixedSlots = { '2027-01-28': 'US Fed decision', '2027-02-01': 'Union Budget reaction', '2027-02-04': 'RBI MPC decision' };
const slotNames = pulse.reserved.slots.filter((x) => !Object.values(fixedSlots).includes(x));
let slotIdx = 0;
const nextSlot = () => slotNames[slotIdx++ % slotNames.length];
const reservedDays = [];
for (let w = 1; w <= 8; w++) {
  const count = C.reservedOverrides?.[String(w)] ?? C.reservedPerWeek;
  const cand = days.filter((d) => d.week === w && C.reservedWeekdays.includes(d.day));
  if (count > cand.length) {
    const extra = days.filter((d) => d.week === w && !C.reservedWeekdays.includes(d.day) && d.day === 'Mon');
    cand.unshift(...extra);
  }
  cand.sort((a, b) => a.n - b.n);
  reservedDays.push(...cand.slice(0, count).map((d) => d.n));
}
const stubWd = C.reservedStubWeekday ? [C.reservedStubWeekday] : C.reservedWeekdays;
const stubDays = days.filter((d) => d.week === 9 && stubWd.includes(d.day)).slice(0, C.reservedStubCount);
reservedDays.push(...stubDays.map((d) => d.n));
reservedDays.forEach((n) => {
  const slot = fixedSlots[days[n - 1].date] || nextSlot();
  add({ key: `res-${n}`, day: n, pillar: MP, bucket: 'BB', funnel: 'TOFU', format: 'Single post', channels: ['LinkedIn', 'Instagram', 'WhatsApp'], topic: `RESERVED: ${slot}`, hook: pulse.reserved.hook, keyMessage: pulse.reserved.message, cta: pulse.reserved.cta, series: 'Breaking Brief', time: rules.times.reserved, template: true, reserved: true, flags: 'vf', notes: `Reserved slot tagged: ${slot}. Leave empty unless news breaks. Compliance to approve wording before posting.` });
});

// ---------- Funnel overrides (rules.funnelOverrides) ----------
const group = (r) => ({ 'Short video': 'video', 'Long video': 'video', Carousel: 'post', 'Single post': 'post', Blog: 'blog', Email: 'email', Answer: 'answer', Story: 'story' }[r.format]);
(rules.funnelOverrides || []).forEach((o) => {
  let n = 0;
  rows.filter((r) => !r.reserved && r.series === o.series && (!o.month || r.month === o.month) && (!o.from || r.funnel === o.from) && (!o.weeks || o.weeks.includes(r.week)) && (!o.day || r.day === o.day) && (!o.format || r.format === o.format) && r.funnel !== o.to)
    .sort((a, b) => a.dayNo - b.dayNo)
    .forEach((r) => {
      if (o.limit && n >= o.limit) return;
      r.funnel = o.to;
      r.kpi = rules.kpis[o.to][r.format];
      if (!o.keepCta) r.cta = rules.ctaLadder[o.to][group(r)];
      n++;
    });
});

// ---------- Four buckets and weekly cadence (rules.streams) ----------
const S = rules.streams;
const drop = new Set();
// weekly newsletter is not one of the four buckets
rows.filter((r) => r.format === 'Email' && r.pillar === EG).forEach((r) => drop.add(r));
// long video moves to Saturday
const sats = days.filter((d) => d.day === S.longVideoWeekday);
rows.filter((r) => r.format === 'Long video').sort((a, b) => a.dayNo - b.dayNo).forEach((r, i) => {
  const d = sats[i];
  Object.assign(r, { date: d.date, day: d.day, dayNo: d.n, week: d.week, month: d.month });
});
// 2 a week: pick the pieces nearest to target positions inside each 7-day window
const pick = (pred, targets) => {
  const pool = rows.filter(pred);
  const keep = new Set();
  const windows = Math.ceil(rules.totalDays / 7);
  for (let w = 0; w < windows; w++) {
    const start = w * 7;
    const tg = start + 7 > rules.totalDays ? [targets[0]] : targets;
    tg.forEach((t) => {
      const target = start + t;
      const best = pool.filter((r) => !keep.has(r) && r.dayNo > start && r.dayNo <= Math.min(start + 7, rules.totalDays)).sort((a, b) => Math.abs(a.dayNo - target) - Math.abs(b.dayNo - target) || a.dayNo - b.dayNo)[0];
      if (best) keep.add(best);
    });
  }
  pool.filter((r) => !keep.has(r)).forEach((r) => drop.add(r));
};
pick((r) => r.pillar === EG && r.format === 'Short video', S.shortTargets);
pick((r) => r.pillar === EG && ['Carousel', 'Single post'].includes(r.format), S.postTargets);
const streamOf = (r) => (r.pillar === MP ? 'marketMinute' : r.format === 'Answer' ? 'community' : r.format === 'Blog' ? 'speakUps' : 'academy');
for (let i = rows.length - 1; i >= 0; i--) if (drop.has(rows[i])) rows.splice(i, 1);
rows.forEach((r) => {
  r.stream = S.list[streamOf(r)].name;
  r.streamShort = S.list[streamOf(r)].short;
  if (r.format === 'Long video') r.series = S.longVideoSeries;
});

// ---------- Funnel by 20-day phase (rules.targets.funnelPhases) ----------
const NAT = { TOFU: 0, MOFU: 1, BOFU: 2 };
for (const ph of rules.targets.funnelPhases.phases) {
  const rs = rows.filter((r) => !r.reserved && r.dayNo >= ph.from && r.dayNo <= ph.to);
  const total = rs.length;
  const nT = Math.round((total * ph.mix.TOFU) / 100);
  const nM = Math.round((total * ph.mix.MOFU) / 100);
  // keep each piece close to its natural funnel stage, spread evenly over the days
  const hash = (r) => (r.dayNo * 7919 + r._order * 104729) % 1009;
  rs.sort((a, b) => NAT[a.funnel] - NAT[b.funnel] || hash(a) - hash(b));
  rs.forEach((r, i) => {
    const f = i < nT ? 'TOFU' : i < nT + nM ? 'MOFU' : 'BOFU';
    r.phase = ph.name;
    if (r.funnel !== f) {
      r.funnel = f;
      r.kpi = rules.kpis[f][r.format];
      r.cta = rules.ctaLadder[f][group(r)];
    }
  });
}
rows.filter((r) => r.reserved).forEach((r) => (r.phase = rules.targets.funnelPhases.phases.find((p) => r.dayNo >= p.from && r.dayNo <= p.to)?.name || ''));

// ---------- Final ids and links ----------
rows.sort((a, b) => a.date.localeCompare(b.date) || a.publishTime.localeCompare(b.publishTime) || a._order - b._order);
rows.forEach((r, i) => (r.id = `VAL-${String(i + 1).padStart(3, '0')}`));
rows.forEach((r) => {
  r.repurposedFrom = r.repurposedFromKey ? keyToRow.get(r.repurposedFromKey)?.id || '' : '';
  delete r.repurposedFromKey;
  delete r._order;
});

const keyIds = Object.fromEntries([...keyToRow.entries()].map(([k, v]) => [k, v.id]));
const repurposing = ddDays.map((dd, i) => {
  const from = keyIds[`dd${i + 1}`];
  const kids = rows.filter((r) => r.repurposedFrom === from);
  return {
    week: dd.week,
    from,
    shorts: kids.filter((r) => r.format === 'Short video').map((r) => r.id),
    carousel: kids.filter((r) => r.format === 'Carousel').map((r) => r.id),
    blog: kids.filter((r) => r.format === 'Blog').map((r) => r.id),
    email: kids.filter((r) => r.format === 'Email').map((r) => r.id),
  };
});

const plan = {
  meta: {
    brand: rules.brand,
    startDate: rules.startDate,
    endDate: days[days.length - 1].date,
    totalDays: rules.totalDays,
    timezone: rules.timezone,
    generatedBy: 'scripts/generate-plan.mjs',
    buckets: rules.buckets,
    targets: rules.targets,
  },
  repurposing,
  rows,
};
writeFileSync(join(root, 'data/plan.json'), JSON.stringify(plan, null, 2));
console.log(`Wrote data/plan.json with ${rows.length} rows (${rules.startDate} to ${plan.meta.endDate})`);

const report = validatePlan(plan, rules);
printReport(report);
if (!report.ok) process.exitCode = 1;
