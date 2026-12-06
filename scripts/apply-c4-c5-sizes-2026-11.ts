/**
 * Nik, 26 Nov 2026: C4 (0.8–1.4 mm) is the SMALL pellet, C5 (1.2–2 mm) the medium.
 * Same formula, C5 is a slightly bigger pellet. Parrot fish: young/small ones on
 * C4, adults and bigger ones on C5 (Find My Feed already splits big cichlids at 8 cm).
 *
 *   npx tsx scripts/apply-c4-c5-sizes-2026-11.ts                       # dry run
 *   STOREFRONT_ORIGIN=https://zewafeeds.com npx tsx scripts/apply-c4-c5-sizes-2026-11.ts --apply
 *
 * Bare runs use Backend/.env — that is PRODUCTION. Every phrase must occur exactly
 * once or nothing is written; products with a pending CMS draft are refused.
 */
import 'dotenv/config';
import { AuditModule } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { writeAudit } from '../src/modules/audit/audit.service';
import { revalidateStorefront } from '../src/integrations/storefront/revalidate';

const APPLY = process.argv.includes('--apply');
type Field = 'shortDesc' | 'fullDescHtml' | 'benefits' | 'seoDesc';

const EDITS: Record<string, [Field, string, string][]> = {
  'cichlid-bites-c4': [
    ['shortDesc', 'is a 0.8–1.4 mm slow-sinking pellet', 'is a small 0.8–1.4 mm slow-sinking pellet'],
    ['fullDescHtml', 'is a medium-pellet (0.8–1.4 mm)', 'is a small-pellet (0.8–1.4 mm)'],
    ['fullDescHtml', 'For Angelfish, Discus, Parrot Fish,', 'For Angelfish, Discus, young Parrot Fish,'],
    ['benefits', 'Suits Angelfish, Discus, Parrot Fish,', 'Suits Angelfish, Discus, young Parrot Fish,'],
    ['seoDesc', 'for Angelfish, Discus, Parrot fish and', 'for Angelfish, Discus, young Parrot fish and'],
  ],
  'cichlid-bites-c5': [
    ['shortDesc', 'Same core formula as C4 in a denser pellet built for vigorous, large-bodied feeders.', 'Same formula as C4 in a slightly bigger, denser pellet for vigorous, large-bodied feeders, including adult Parrot Fish.'],
    ['fullDescHtml', 'Jack Dempsey, and Green Terror.</p>', 'Jack Dempsey, Green Terror, and adult Parrot Fish.</p>'],
    ['fullDescHtml', 'Sharing the same 44% insect protein core as C4 with 88% digestibility,', 'Sharing the same formula as C4 in a slightly bigger pellet, with 44% insect protein and 88% digestibility,'],
  ],
};

async function main() {
  const problems: string[] = [];
  const plans: { id: string; name: string; slug: string; data: Record<string, unknown> }[] = [];
  for (const [slug, edits] of Object.entries(EDITS)) {
    const fam = await prisma.productFamily.findFirstOrThrow({
      where: { slug, deletedAt: null },
      select: { id: true, name: true, shortDesc: true, fullDescHtml: true, benefits: true, seoDesc: true, draft: { select: { id: true } } },
    });
    if (fam.draft) { problems.push(`${slug}: pending CMS draft`); continue; }
    const cur: Record<Field, string | string[]> = { shortDesc: fam.shortDesc, fullDescHtml: fam.fullDescHtml, benefits: fam.benefits, seoDesc: fam.seoDesc ?? '' };
    const data: Record<string, unknown> = {};
    for (const [f, from, to] of edits) {
      const vals = Array.isArray(cur[f]) ? (cur[f] as string[]) : [cur[f] as string];
      const hits = vals.reduce((n, v) => n + v.split(from).length - 1, 0);
      if (hits !== 1) { problems.push(`${slug}: "${from}" found ${hits}× in ${f}`); continue; }
      const next = vals.map((v) => v.split(from).join(to));
      cur[f] = Array.isArray(cur[f]) ? next : next[0]!;
      data[f] = cur[f];
      console.log(`${slug} ${f}: "${from}" → "${to}"`);
    }
    if (typeof data.seoDesc === 'string' && data.seoDesc.replace(/&amp;/g, '&').length > 160) problems.push(`${slug}: seoDesc too long`);
    if (typeof data.shortDesc === 'string' && data.shortDesc.length > 320) problems.push(`${slug}: shortDesc too long`);
    plans.push({ id: fam.id, name: fam.name, slug, data });
  }
  if (problems.length) { console.error(`ABORTED:\n  ${problems.join('\n  ')}`); process.exitCode = 1; return; }
  if (!APPLY) { console.log('Dry run. Re-run with --apply.'); return; }
  for (const p of plans) {
    await prisma.$transaction(async (tx) => {
      await tx.productFamily.update({ where: { id: p.id }, data: p.data });
      await writeAudit(
        { actorId: null, actorName: 'Script: apply-c4-c5-sizes-2026-11', actorRole: 'SYSTEM', ip: '127.0.0.1' },
        { module: AuditModule.PRODUCTS, action: `Updated "${p.name}" pellet size and parrot fish wording (Nik, 26 Nov 2026)`, recordId: p.slug },
        tx,
      );
    });
    await revalidateStorefront(p.slug);
    console.log(`applied ${p.slug}`);
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
