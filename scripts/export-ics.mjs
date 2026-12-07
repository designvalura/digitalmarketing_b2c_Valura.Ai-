#!/usr/bin/env node
// Exports data/plan.json to calendar/valura-content-plan.ics (one event per content piece, IST).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const plan = JSON.parse(readFileSync(join(root, 'data/plan.json'), 'utf8'));
const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
const fold = (l) => (l.length <= 74 ? l : l.match(/.{1,74}/g).join('\r\n '));
const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Valura.Ai//Content Planner//EN', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:Valura.Ai Content Plan', 'X-WR-TIMEZONE:Asia/Kolkata'];
for (const r of plan.rows) {
  const d = r.date.replace(/-/g, '');
  const [h, m] = r.publishTime.split(':').map(Number);
  const t = (hh, mm) => `${d}T${String(hh).padStart(2, '0')}${String(mm).padStart(2, '0')}00`;
  const end = m + 30 >= 60 ? t(h + 1, m - 30) : t(h, m + 30);
  const desc = [`Bucket: ${r.stream} | Funnel: ${r.funnel}`, `Series: ${r.series}`, `Channels: ${r.channels.join(', ')}`, `Hook: ${r.hook}`, `Key message: ${r.keyMessage}`, `CTA: ${r.cta}`, `KPI: ${r.kpi}`, `Owner: ${r.owner}`, `Status: ${r.status}`, r.notes ? `Notes: ${r.notes}` : ''].filter(Boolean).join('\n');
  lines.push('BEGIN:VEVENT', `UID:${r.id}@valura-content-plan`, 'DTSTAMP:20261207T000000Z', `DTSTART;TZID=Asia/Kolkata:${t(h, m)}`, `DTEND;TZID=Asia/Kolkata:${end}`, fold(`SUMMARY:${esc(`${r.reserved ? '🟣' : ({ TOFU: '🔵', MOFU: '🟠', BOFU: '🟢' })[r.funnel]} [${r.streamShort}] ${r.reserved ? r.topic : r.format + ': ' + r.topic}`)}`), fold(`DESCRIPTION:${esc(desc)}`), fold(`CATEGORIES:${esc(r.stream)},${esc(r.funnel)}`), 'TRANSP:TRANSPARENT', 'END:VEVENT');
}
lines.push('END:VCALENDAR');
mkdirSync(join(root, 'calendar'), { recursive: true });
writeFileSync(join(root, 'calendar/valura-content-plan.ics'), lines.join('\r\n') + '\r\n');
console.log(`Wrote calendar/valura-content-plan.ics with ${plan.rows.length} events`);
