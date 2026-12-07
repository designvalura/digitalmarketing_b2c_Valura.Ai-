#!/usr/bin/env node
// Validates data/plan.json against config/rules.json. Usage: node scripts/validate-plan.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : 0);

export function validatePlan(plan, rules) {
  const rows = plan.rows;
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok, detail });
  const filled = rows.filter((r) => !r.reserved);
  const isEvergreen = (r) => r.pillar === 'Evergreen Core';

  // 1. Days covered
  const dates = new Set(rows.map((r) => r.date));
  check('60 days fully populated', dates.size === rules.totalDays, `${dates.size} of ${rules.totalDays} days have content`);

  // 2. Completeness
  const missing = rows.filter((r) => !r.pillar || !r.funnel || !r.channels?.length || !r.hook || !r.cta);
  check('Every row has pillar, funnel, channel, hook, CTA', missing.length === 0, `${missing.length} incomplete rows`);
  const placeholder = rows.filter((r) => /^post about/i.test(r.topic) || /^post about/i.test(r.hook));
  check('No "Post about X" placeholders', placeholder.length === 0, `${placeholder.length} found`);

  // 3. Cadence counts
  const c = {
    'Short video (Evergreen)': rows.filter((r) => isEvergreen(r) && r.format === 'Short video').length,
    'Long video': rows.filter((r) => r.format === 'Long video').length,
    'Static posts': rows.filter((r) => isEvergreen(r) && ['Carousel', 'Single post'].includes(r.format)).length,
    Blog: rows.filter((r) => r.format === 'Blog').length,
    'Newsletter email': rows.filter((r) => isEvergreen(r) && r.format === 'Email').length,
    'Reddit answers': rows.filter((r) => r.format === 'Answer' && r.channels.includes('Reddit')).length,
    'Quora answers': rows.filter((r) => r.format === 'Answer' && r.channels.includes('Quora')).length,
    'Daily snapshot': rows.filter((r) => r.series === 'Morning Pulse').length,
    'Week in Markets wrap pieces': rows.filter((r) => r.series === 'Week in Markets').length,
  };
  const counts = [];
  for (const [k, exp] of Object.entries(rules.targets.expectedCounts)) {
    counts.push({ name: k, expected: exp, actual: c[k] });
    check(`Cadence: ${k}`, c[k] === exp, `expected ${exp}, got ${c[k]}`);
  }
  const carousels = rows.filter((r) => isEvergreen(r) && r.format === 'Carousel').length;
  const singles = rows.filter((r) => isEvergreen(r) && r.format === 'Single post').length;
  check('Static posts alternate Carousel/Single', Math.abs(carousels - singles) <= 1, `${carousels} carousels, ${singles} single posts`);

  // 4. Reserved slots per week
  const resByWeek = {};
  rows.filter((r) => r.reserved).forEach((r) => (resByWeek[r.week] = (resByWeek[r.week] || 0) + 1));
  const badRes = Object.entries(resByWeek).filter(([w, n]) => Number(w) <= 8 && (n < 2 || n > 3));
  check('Reserved slots 2 to 3 per week', badRes.length === 0 && Object.keys(resByWeek).length >= 8, `per week: ${JSON.stringify(resByWeek)}`);

  // 5. Pillar mix (excluding reserved)
  const eg = filled.filter(isEvergreen).length;
  const mp = filled.length - eg;
  const pm = rules.targets.pillarMix;
  const egPct = pct(eg, filled.length);
  check('Pillar mix within tolerance', Math.abs(egPct - pm['Evergreen Core']) <= pm.tolerance, `Evergreen ${egPct}%, Pulse ${pct(mp, filled.length)}% (target ${pm['Evergreen Core']}/${pm['Market Pulse']} +/-${pm.tolerance}), reserved excluded`);

  // 6. Funnel mix per 20-day phase (excluding reserved)
  const funnel = {};
  const fp = rules.targets.funnelPhases;
  fp.phases.forEach((ph, idx) => {
    const rs = filled.filter((r) => r.dayNo >= ph.from && r.dayNo <= ph.to);
    const cnt = { TOFU: 0, MOFU: 0, BOFU: 0 };
    rs.forEach((r) => cnt[r.funnel]++);
    funnel[idx + 1] = { name: ph.name, total: rs.length, counts: cnt, pct: {}, target: ph.mix };
    for (const f of ['TOFU', 'MOFU', 'BOFU']) {
      funnel[idx + 1].pct[f] = pct(cnt[f], rs.length);
      check(`Funnel ${ph.name} ${f}`, Math.abs(funnel[idx + 1].pct[f] - ph.mix[f]) <= fp.tolerance, `${funnel[idx + 1].pct[f]}% (target ${ph.mix[f]}% +/-${fp.tolerance})`);
    }
  });

  // 7. No consecutive-day same format on same channel (Evergreen only)
  const seen = new Map();
  const clashes = [];
  rows.filter((r) => !rules.exemptFromConsecutiveFormatRule.includes(r.pillar)).forEach((r) => {
    r.channels.forEach((ch) => {
      const k = `${ch}|${r.format}`;
      if (!seen.has(k)) seen.set(k, new Set());
      seen.get(k).add(r.dayNo);
    });
  });
  for (const [k, set] of seen) for (const d of set) if (set.has(d + 1)) clashes.push(`${k} days ${d},${d + 1}`);
  check('No consecutive-day same format on same channel (Evergreen)', clashes.length === 0, clashes.length ? clashes.slice(0, 5).join('; ') : 'none (Market Pulse rituals exempt)');

  // 8. Repurposing
  const rep = plan.repurposing || [];
  const badRep = rep.filter((x) => x.shorts.length < 3 || x.carousel.length < 1 || x.blog.length < 1 || x.email.length < 1);
  check('Each long video feeds 3+ shorts, 1 carousel, 1 blog, 1 email', rep.length === rules.cadence.longVideoMaxWeeks && badRep.length === 0, `${rep.length} long videos, ${badRep.length} incomplete`);

  // 9. Blogs have keywords
  const blogsNoKw = rows.filter((r) => r.format === 'Blog' && !r.targetKeyword);
  check('Every blog has a target keyword', blogsNoKw.length === 0, `${blogsNoKw.length} missing`);

  // 10. Pulse rows are fill-in templates
  const pulseNoTpl = rows.filter((r) => r.pillar === 'Market Pulse' && !r.isTemplate);
  check('Market Pulse rows are fill-in templates', pulseNoTpl.length === 0, `${pulseNoTpl.length} not templates`);

  // 11. Unique ids
  check('Unique ids', new Set(rows.map((r) => r.id)).size === rows.length, `${rows.length} rows`);

  const tally = (key) => rows.reduce((a, r) => ((a[r[key]] = (a[r[key]] || 0) + 1), a), {});
  return {
    ok: checks.every((x) => x.ok),
    checks,
    counts,
    funnel,
    totals: { rows: rows.length, filled: filled.length, reserved: rows.length - filled.length, evergreen: eg, pulse: mp },
    byFormat: tally('format'),
    byPillar: tally('pillar'),
  };
}

export function printReport(rep) {
  console.log('\n=== VALIDATION SUMMARY ===');
  console.log(`Rows: ${rep.totals.rows} (planned ${rep.totals.filled}, reserved ${rep.totals.reserved}); Evergreen ${rep.totals.evergreen}, Pulse ${rep.totals.pulse}`);
  for (const ch of rep.checks) console.log(`${ch.ok ? 'PASS' : 'FAIL'}  ${ch.name}: ${ch.detail}`);
  console.log(`\nResult: ${rep.ok ? 'ALL CHECKS PASSED' : 'SOME CHECKS FAILED'}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const plan = JSON.parse(readFileSync(join(root, 'data/plan.json'), 'utf8'));
  const rules = JSON.parse(readFileSync(join(root, 'config/rules.json'), 'utf8'));
  const rep = validatePlan(plan, rules);
  printReport(rep);
  process.exitCode = rep.ok ? 0 : 1;
}
