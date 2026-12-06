/**
 * Apply the Product SEO Metadata Proposal (26 Nov 2026) with Nik's review comments.
 *
 * For each of the 13 products: new SEO title + meta description, plus the copy
 * corrections Nik asked for (species lists, "exclusively", dicalcium phosphate,
 * medium pellets, crumbles, digestibility, etc.). Every text edit is an exact
 * phrase that must occur exactly once in its field, or the whole run aborts.
 *
 * Refuses to touch a product with a pending CMS draft. Writes one audit row per
 * product and purges the storefront cache for it.
 *
 *   npx tsx scripts/apply-seo-proposal-2026-11.ts           # dry run
 *   STOREFRONT_ORIGIN=https://zewafeeds.com npx tsx scripts/apply-seo-proposal-2026-11.ts --apply
 *
 * Bare runs use Backend/.env — that is PRODUCTION.
 */
import 'dotenv/config';
import { AuditModule } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { writeAudit } from '../src/modules/audit/audit.service';
import { revalidateStorefront } from '../src/integrations/storefront/revalidate';
import { plainText } from '../src/lib/sanitize';

const APPLY = process.argv.includes('--apply');

type TextField = 'shortDesc' | 'fullDescHtml' | 'benefits' | 'feedNotesHtml';
type Edit = [TextField, string, string];
interface Spec {
  seoTitle: string;
  seoDesc: string;
  edits?: Edit[];
  tags?: (old: string[]) => string[];
}

const SPECS: Record<string, Spec> = {
  'dried-bsf-larvae': {
    seoTitle: 'Dried Black Soldier Fly Larvae for Fish | Zewa Feeds',
    seoDesc: '100% whole dried black soldier fly larvae with 36% protein: a single-ingredient treat for Arowana, Oscar, Flowerhorn and other large fish. 25g and 75g.',
    edits: [['fullDescHtml', 'Red Tail Catfish, Discus, Arowana, Carp, Goldfish, Alligator Gar', 'Red Tail Catfish, Arowana, Alligator Gar']],
    tags: (t) => t.filter((x) => !['discus', 'goldfish', 'carp'].includes(x)),
  },
  'betta-bites': {
    seoTitle: 'Betta Bites F3 — Betta Fish Food Pellets | Zewa Feeds',
    seoDesc: '0.6–0.8 mm slow-sinking pellets for Betta splendens — Halfmoon, Crowntail, Plakat and more. 46% insect protein; spirulina and carotenoids for colour.',
    edits: [
      ['shortDesc', 'built exclusively for Betta splendens', 'built for Betta splendens'],
      ['fullDescHtml', 'formulated exclusively for Betta splendens', 'formulated for Betta splendens'],
      ['fullDescHtml', 'Giant Betta. At 46%', 'Giant Betta. It also suits fish with similar dietary needs, such as gouramis and paradise fish. At 46%'],
    ],
  },
  'shrimp-grazers': {
    seoTitle: 'Shrimp Grazers S5 — Cherry & Amano Shrimp Food | Zewa Feeds',
    seoDesc: '1.2–2 mm sinking granules for Neocaridina, Caridina and Amano shrimp, with calcium and phosphorus for healthy moults. Holds shape 20+ min without clouding.',
    edits: [
      ['shortDesc', 'Dicalcium carbonate supports successful moulting', 'Dicalcium phosphate supports successful moulting'],
      ['fullDescHtml', 'formulated exclusively for ornamental freshwater shrimps', 'formulated for ornamental freshwater shrimps'],
      ['fullDescHtml', 'Amano, Tiger, and Ghost Shrimp.</p>', 'Amano, Tiger, and Ghost Shrimp. It also suits freshwater snails such as Nerite and Mystery snails.</p>'],
      ['fullDescHtml', 'Dicalcium carbonate provides a bioavailable calcium source, paired with 2.5% calcium and 2% phosphorus.', 'Dicalcium phosphate provides a bioavailable source of both, and the feed contains 2.5% calcium and 2% phosphorus.'],
      ['fullDescHtml', '— the leading cause of shrimp mortality in hobbyist aquariums.', '— a common cause of shrimp losses in home aquariums.'],
      ['benefits', 'Dicalcium carbonate supports healthy moulting cycles', 'Dicalcium phosphate supports healthy moulting cycles'],
    ],
  },
  'hatchery-feeds': {
    seoTitle: "Baby Fish Food — Hatch'E Fry Feed, H1 H2 H3 | Zewa Feeds",
    seoDesc: 'Food for baby fish from first feed to juvenile, in three sizes: H1 0.175–0.3 mm, H2 0.3–0.5 mm, H3 0.5–0.7 mm. 48% insect protein for guppy, betta and more.',
    edits: [['shortDesc', 'is a three-stage ornamental fish hatchery feed with 48% insect protein', 'is a three-stage food for baby fish (fry) with 48% insect protein, for home breeders and hatcheries']],
  },
  'cichlid-bites-c5': {
    seoTitle: 'Oscar & Flowerhorn Food — Cichlid Bites C5 | Zewa Feeds',
    seoDesc: 'Medium 1.2–2 mm pellets with 44% insect protein for Oscar, Flowerhorn, Jaguar Cichlid, Jack Dempsey and Green Terror. Spirulina and carotenoids for colour.',
    edits: [
      ['shortDesc', 'the large-pellet (1.2–2 mm) variant', 'the medium-pellet (1.2–2 mm) variant'],
      ['fullDescHtml', 'the large-pellet (1.2–2 mm) variant', 'the medium-pellet (1.2–2 mm) variant'],
      ['fullDescHtml', 'require a correspondingly large, dense pellet', 'require a dense pellet'],
      ['benefits', '1.2–2 mm large dense pellet for vigorous feeders', '1.2–2 mm medium, dense pellet for vigorous feeders'],
    ],
  },
  'guppy-bites': {
    seoTitle: 'Guppy Bites G2 — Guppy Food Micro Pellets | Zewa Feeds',
    seoDesc: 'Slow-sinking 0.3–0.6 mm micro pellets for guppies: 38% insect protein, spirulina and carotenoids for colour and breeding. Fancy, Endler and wild guppies.',
    edits: [[
      'fullDescHtml',
      'formulated exclusively for guppies (Poecilia reticulata) — Fancy, Endler, and Wild Guppy varieties.',
      'formulated for guppies (Poecilia reticulata) — Fancy, Endler, and Wild Guppy varieties — and also suits similar livebearers such as mollies, platies and swordtails.',
    ]],
  },
  'goldfish-bites': {
    seoTitle: 'Goldfish Bites K4 — Goldfish Food Pellets, 3 mm | Zewa Feeds',
    seoDesc: '3 mm slow-sinking goldfish pellets, 28% protein. Anti-bloat formula with krill for colour and prebiotics for digestion. For Oranda, Ryukin, Ranchu, Comet.',
  },
  'pleco-bites': {
    seoTitle: 'Pleco Bites P5 — High-Fibre Pleco Food | Zewa Feeds',
    seoDesc: 'High-fibre sinking crumbles for plecos, otocinclus, loaches and bottom-feeding catfish. 15% fibre, 36% insect protein; softens slowly for natural rasping.',
    edits: [
      ['shortDesc', '1.2–2 mm sinking pellets formulated', '1.2–2 mm sinking crumbles formulated'],
      ['fullDescHtml', 'one of the highest levels available in ornamental fish feeds', 'one of the highest levels within our range of ornamental fish feeds'],
      ['benefits', '15% fibre — one of the highest in ornamental fish feeds', '15% fibre — one of the highest within our range'],
      ['feedNotesHtml', 'Offer 1–2 pellets per 10 cm', 'Offer 1–2 crumbles per 10 cm'],
      ['feedNotesHtml', 'The pellet softens over', 'The crumble softens over'],
    ],
  },
  'cichlid-bites-c4': {
    seoTitle: 'Angelfish & Discus Food — Cichlid Bites C4 | Zewa Feeds',
    seoDesc: '0.8–1.4 mm slow-sinking pellets, 44% insect protein, for Angelfish, Discus, Parrot fish and mid-sized cichlids such as Mbuna and Peacocks. Colour support.',
    edits: [
      ['fullDescHtml', 'For African Mbuna, Peacock Cichlids, Angelfish, and Discus —', 'For Angelfish, Discus, Parrot Fish, African Mbuna and Peacock Cichlids —'],
      ['benefits', 'Suits Mbuna, Peacock, Angelfish, Discus and more', 'Suits Angelfish, Discus, Parrot Fish, Mbuna, Peacocks and more'],
    ],
    tags: (t) => {
      const rest = t.filter((x) => !['african-cichlids-mbuna', 'hap-angelfish-discus'].includes(x));
      return ['angelfish', 'discus', 'parrot-fish', 'african-cichlids', 'mbuna', 'haplochromis', ...rest.filter((x) => !['angelfish', 'discus', 'parrot-fish'].includes(x))];
    },
  },
  'micro-pellets': {
    seoTitle: 'Micro Pellets M3 — Community Fish Food | Zewa Feeds',
    seoDesc: 'One staple for mixed tanks: 0.5–1 mm slow-sinking pellets with 42% insect protein for guppies, bettas, barbs, rasboras and danios. Spirulina for colour.',
    edits: [['fullDescHtml', 'significantly higher bioavailability than', 'significantly higher digestibility than']],
  },
  'tetra-pellets': {
    seoTitle: 'Tetra Fish Food — Tetra Pellets F2, 46% Protein | Zewa Feeds',
    seoDesc: '0.4–0.6 mm slow-sinking pellets for Neon, Cardinal, Ember and Rummy Nose tetras. 46% insect protein with natural carotenoids for vivid colour.',
  },
  'monster-sticks': {
    seoTitle: 'Monster Sticks A10 — Arowana & Oscar Food | Zewa Feeds',
    seoDesc: '4×10 mm floating sticks with 36% insect protein for Arowana, Oscar, Flowerhorn and other large predatory fish. Natural astaxanthin from krill for colour.',
  },
  'koi-bites': {
    seoTitle: 'Koi Bites K7 — Floating Koi Food Pellets, 4 mm | Zewa Feeds',
    seoDesc: '4 mm floating koi food with 32% insect protein, krill astaxanthin, spirulina and probiotics for colour and gut health. For Kohaku, Sanke, Showa and more.',
  },
};

function applyEdit(value: string | string[], from: string, to: string): { next: string | string[]; hits: number } {
  if (Array.isArray(value)) {
    let hits = 0;
    const next = value.map((v) => {
      const n = v.split(from).length - 1;
      hits += n;
      return n ? v.split(from).join(to) : v;
    });
    return { next, hits };
  }
  const hits = value.split(from).length - 1;
  return { next: value.split(from).join(to), hits };
}

async function main() {
  const problems: string[] = [];
  const plans: { id: string; name: string; slug: string; data: Record<string, unknown>; summary: string[] }[] = [];

  for (const [slug, spec] of Object.entries(SPECS)) {
    const fam = await prisma.productFamily.findFirst({
      where: { slug, deletedAt: null },
      select: {
        id: true, name: true, shortDesc: true, fullDescHtml: true, benefits: true, feedNotesHtml: true,
        tags: true, seoTitle: true, seoDesc: true, draft: { select: { id: true } },
      },
    });
    if (!fam) { problems.push(`${slug}: not found`); continue; }
    if (fam.draft) { problems.push(`${slug}: pending CMS draft, publish or discard it first`); continue; }

    const seoTitle = plainText(spec.seoTitle);
    const seoDesc = plainText(spec.seoDesc);
    // plainText stores "&" as "&amp;" (as the CMS does); limits apply to what Google shows.
    const shown = (s: string) => s.replace(/&amp;/g, '&').length;
    if (shown(seoTitle) > 60) problems.push(`${slug}: title ${shown(seoTitle)} chars`);
    if (shown(seoDesc) > 160) problems.push(`${slug}: description ${shown(seoDesc)} chars`);

    const cur: Record<TextField, string | string[]> = {
      shortDesc: fam.shortDesc, fullDescHtml: fam.fullDescHtml, benefits: fam.benefits, feedNotesHtml: fam.feedNotesHtml ?? '',
    };
    const data: Record<string, unknown> = { seoTitle, seoDesc };
    const summary = [`title (${seoTitle.length}): ${fam.seoTitle} → ${seoTitle}`, `desc (${seoDesc.length}): ${seoDesc}`];
    for (const [field, from, to] of spec.edits ?? []) {
      const { next, hits } = applyEdit(cur[field], from, to);
      if (hits !== 1) { problems.push(`${slug}: "${from}" found ${hits}× in ${field}`); continue; }
      cur[field] = next;
      data[field] = next;
      summary.push(`${field}: "${from}" → "${to}"`);
    }
    if (spec.tags) {
      data.tags = spec.tags(fam.tags);
      summary.push(`tags: ${JSON.stringify(fam.tags)} → ${JSON.stringify(data.tags)}`);
    }
    if ((data.shortDesc as string | undefined)?.length && (data.shortDesc as string).length > 320) {
      problems.push(`${slug}: shortDesc over 320`);
    }
    plans.push({ id: fam.id, name: fam.name, slug, data, summary });
  }

  for (const p of plans) console.log(`\n=== ${p.slug}\n  ${p.summary.join('\n  ')}`);
  if (problems.length) {
    console.error(`\nABORTED, nothing written:\n  ${problems.join('\n  ')}`);
    process.exitCode = 1;
    return;
  }
  if (!APPLY) { console.log('\nDry run. Re-run with --apply to write.'); return; }

  for (const p of plans) {
    await prisma.$transaction(async (tx) => {
      await tx.productFamily.update({ where: { id: p.id }, data: p.data });
      await writeAudit(
        { actorId: null, actorName: 'Script: apply-seo-proposal-2026-11', actorRole: 'SYSTEM', ip: '127.0.0.1' },
        { module: AuditModule.PRODUCTS, action: `Applied approved SEO metadata and copy corrections to "${p.name}" (Nik review, 26 Nov 2026)`, recordId: p.slug },
        tx,
      );
    });
    await revalidateStorefront(p.slug);
    console.log(`applied ${p.slug}`);
  }
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
