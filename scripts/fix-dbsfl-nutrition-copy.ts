/**
 * Bring Dried BSF Larvae (DBSFL) copy in line with its nutrition panel:
 * protein 36%, fat 28%, fibre 10%, moisture 7%, ash 10%, calcium 1%, phosphorus 0.5%.
 *
 * The nutrition table already holds these values; the prose (short description,
 * long description, benefits, SEO description, FAQ, image alt text) still said
 * 40% protein / 30% fat. Only those figures are rewritten — nothing else.
 *
 * Refuses to run while a CMS draft is pending for the product, so an editor's
 * unpublished work is never published or overwritten by this script.
 *
 *   npx tsx scripts/fix-dbsfl-nutrition-copy.ts            # dry run, prints the diff
 *   npx tsx scripts/fix-dbsfl-nutrition-copy.ts --apply    # writes, audits, revalidates
 *
 * Bare runs use Backend/.env — that is PRODUCTION. Pass DATABASE_URL inline for local.
 */
import 'dotenv/config';
import { AuditModule } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { writeAudit } from '../src/modules/audit/audit.service';
import { revalidateStorefront } from '../src/integrations/storefront/revalidate';
import { canonicalNutrition } from '../src/modules/products/nutrition';

const SLUG = 'dried-bsf-larvae';
const APPLY = process.argv.includes('--apply');

const NUTRITION = { fat: '28', fiber: '10', moisture: '7', ash: '10', calcium: '1', phosphorus: '0.5' };
const PROTEIN = 36;

const fix = (s: string) =>
  s
    .replace(/\b40% crude protein\b/g, '36% crude protein')
    .replace(/\b40% protein\b/g, '36% protein')
    .replace(/\b30% natural fat\b/g, '28% natural fat')
    .replace(/\b30% fat\b/g, '28% fat');

function fixDeep<T>(v: T): T {
  if (typeof v === 'string') return fix(v) as T;
  if (Array.isArray(v)) return v.map(fixDeep) as T;
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fixDeep(x)])) as T;
  }
  return v;
}

async function main() {
  const fam = await prisma.productFamily.findFirstOrThrow({
    where: { slug: SLUG, deletedAt: null },
    select: {
      id: true, name: true, shortDesc: true, fullDescHtml: true, benefits: true,
      faq: true, seoTitle: true, seoDesc: true, nutrition: true, proteinPct: true,
      draft: { select: { id: true } },
    },
  });
  if (fam.draft) {
    throw new Error('A CMS draft is pending for this product. Publish or discard it in the CMS first.');
  }

  const next = {
    shortDesc: fix(fam.shortDesc),
    fullDescHtml: fix(fam.fullDescHtml),
    benefits: fam.benefits.map(fix),
    faq: fixDeep(fam.faq),
    seoTitle: fam.seoTitle ? fix(fam.seoTitle) : fam.seoTitle,
    seoDesc: fam.seoDesc ? fix(fam.seoDesc) : fam.seoDesc,
    // canonicalNutrition collapses the stale import labels ("Crude Fat (min)": "30%")
    // into short keys, which NUTRITION then overwrites; any custom nutrient survives.
    nutrition: { ...canonicalNutrition(fam.nutrition), ...NUTRITION },
    proteinPct: PROTEIN,
  };

  const changed = (Object.keys(next) as (keyof typeof next)[]).filter(
    (k) => JSON.stringify(next[k]) !== JSON.stringify(fam[k]),
  );
  for (const k of changed) {
    console.log(`\n--- ${k}\n  before: ${JSON.stringify(fam[k])}\n  after:  ${JSON.stringify(next[k])}`);
  }

  const media = await prisma.productMedia.findMany({
    where: { familyId: fam.id },
    select: { id: true, alt: true },
  });
  const mediaFixes = media.filter((m) => m.alt && fix(m.alt) !== m.alt);
  for (const m of mediaFixes) console.log(`\n--- media ${m.id} alt\n  before: ${m.alt}\n  after:  ${fix(m.alt!)}`);

  if (!changed.length && !mediaFixes.length) {
    console.log('Nothing to change.');
    return;
  }
  if (!APPLY) {
    console.log('\nDry run. Re-run with --apply to write.');
    return;
  }

  await prisma.$transaction(async (tx) => {
    await tx.productFamily.update({
      where: { id: fam.id },
      data: Object.fromEntries(changed.map((k) => [k, next[k]])),
    });
    for (const m of mediaFixes) await tx.productMedia.update({ where: { id: m.id }, data: { alt: fix(m.alt!) } });
    await writeAudit(
      { actorId: null, actorName: 'Script: fix-dbsfl-nutrition-copy', actorRole: 'SYSTEM', ip: '127.0.0.1' },
      {
        module: AuditModule.PRODUCTS,
        action: `Updated "${fam.name}" copy to match the nutrition panel (36% protein, 28% fat)`,
        recordId: SLUG,
      },
      tx,
    );
  });
  await revalidateStorefront(SLUG);
  console.log(`\nApplied: ${changed.join(', ')}${mediaFixes.length ? `, ${mediaFixes.length} media alt` : ''}. Storefront revalidated.`);
}

main()
  .catch((e) => {
    console.error(e.message ?? e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
