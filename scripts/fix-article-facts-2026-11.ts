/**
 * Two factual corrections to published articles (26 Nov 2026), staged as CMS
 * drafts through the CMS's own saveArticle(), with the same validation and
 * audit entry as the editor's Save button.
 *
 * Publishing is done in the CMS, not here: publishing queues the storefront
 * regeneration on Redis, which is only reachable from Render. Run from
 * elsewhere, that job would wait forever and the site would never refresh.
 *
 *   1. fish-meal-vs-soy-vs-insect-protein, contentBlocks[21] (Key takeaways),
 *      item 2: "88% of 45% beats 75% of 60%" is false (39.6 < 45). Replaced by
 *      a hypothetical example whose arithmetic holds (40.5 vs 37.5).
 *   2. insect-chitin-prebiotic-fish-food-gut-health, contentBlocks[13]:
 *      Hatch'E is 48% protein (ProductFamily.proteinPct, label, product copy),
 *      not 50%. Only that phrase changes; the 88% wording is left alone.
 *
 * Safe by construction:
 *   - Dry run unless --confirm.
 *   - Refuses to run if the article has a pending draft (it would be replaced).
 *   - Each old string must still be present exactly; otherwise nothing is done.
 *   - The body is rebuilt from the live record and validated with the API's own
 *     schema; if validation changes anything other than the target block, it
 *     stops before saving.
 *
 *   npx tsx scripts/fix-article-facts-2026-11.ts
 *   npx tsx scripts/fix-article-facts-2026-11.ts --confirm --actor <cms email>
 */
import 'dotenv/config';
import { isDeepStrictEqual } from 'node:util';
import { prisma } from '@/lib/prisma';
import { ROLE_LABELS } from '@/rbac/permissions';
import { articleBodySchema } from '@/modules/content/content.schemas';
import { articleExtrasSchema } from '@/modules/site/site.schemas';
import { saveArticle } from '@/modules/content/content.service';

const args = process.argv.slice(2);
const confirm = args.includes('--confirm');
const actorEmail = args.includes('--actor') ? args[args.indexOf('--actor') + 1] : undefined;

type Fix = {
  slug: string;
  block: number;
  /** Applies the change to a copy of the block; returns null if the old text is not there exactly. */
  apply: (b: any) => any | null;
  before: string;
  after: string;
};

const TAKEAWAY_OLD =
  'Digestibility often matters more than headline crude protein: 88% of 45% beats 75% of 60% in absorbed terms.';
const TAKEAWAY_NEW =
  'Digestibility matters as much as headline crude protein: digestible protein is roughly crude protein × digestibility. For example, 45% protein at 90% digestibility supplies about 40.5%, while 50% at 75% supplies 37.5%. Compare both figures, measured the same way.';

const HATCHE_OLD = "from Betta Bites at 46% protein to Hatch'E hatchery feed at 50% protein,";
const HATCHE_NEW = "including Betta Bites (46% protein) and Hatch'E hatchery feed (48%),";

const FIXES: Fix[] = [
  {
    slug: 'fish-meal-vs-soy-vs-insect-protein',
    block: 21,
    before: TAKEAWAY_OLD,
    after: TAKEAWAY_NEW,
    apply: (b) => {
      if (b?.type !== 'takeaways' || b.items?.[1] !== TAKEAWAY_OLD) return null;
      const items = [...b.items];
      items[1] = TAKEAWAY_NEW;
      return { ...b, items };
    },
  },
  {
    slug: 'insect-chitin-prebiotic-fish-food-gut-health',
    block: 13,
    before: HATCHE_OLD,
    after: HATCHE_NEW,
    apply: (b) => {
      if (b?.type !== 'p' || typeof b.text !== 'string') return null;
      if (b.text.split(HATCHE_OLD).length !== 2) return null; // exactly one occurrence
      return { ...b, text: b.text.replace(HATCHE_OLD, HATCHE_NEW) };
    },
  },
];

/** Every column articleData() writes, read from the live record. */
const BODY_FIELDS = [
  'title', 'tag', 'readMinutes', 'excerpt', 'bodyHtml', 'contentBlocks', 'coverImageUrl', 'coverImageId',
  'seoTitle', 'seoDesc', 'authorName', ...Object.keys(articleExtrasSchema.shape).filter((k) => k !== 'blocks'),
] as const;

async function main() {
  let actor: { id: string; name: string; role: keyof typeof ROLE_LABELS } | null = null;
  if (confirm) {
    if (!actorEmail) throw new Error('--confirm needs --actor <cms email>, so every change is attributed.');
    actor = await prisma.cmsUser.findFirst({
      where: { email: actorEmail.toLowerCase() },
      select: { id: true, name: true, role: true },
    }) as typeof actor;
    if (!actor) throw new Error(`No CMS user ${actorEmail}`);
  }
  console.log(confirm ? `▸ APPLYING as ${actor!.name}\n` : '▸ DRY RUN (add --confirm --actor <email> to apply)\n');

  // Validate everything first; save nothing unless every fix is clean.
  const ready: { slug: string; body: any }[] = [];
  for (const fix of FIXES) {
    const rec: any = await prisma.article.findFirst({ where: { slug: fix.slug, deletedAt: null } });
    if (!rec) throw new Error(`${fix.slug}: not found`);
    if (rec.draftPayload) throw new Error(`${fix.slug}: has an unpublished draft; resolve it in the CMS first.`);
    const blocks = rec.contentBlocks as any[];
    const changed = fix.apply(blocks?.[fix.block]);
    if (!changed) throw new Error(`${fix.slug}: block ${fix.block} no longer holds the expected text; nothing changed.`);

    const raw: Record<string, unknown> = {};
    for (const k of BODY_FIELDS) if (rec[k] !== undefined && rec[k] !== null) raw[k] = rec[k];
    raw.contentBlocks = blocks.map((b, i) => (i === fix.block ? changed : b));
    const body = articleBodySchema.parse(raw);

    // Validation must not alter anything else.
    for (const k of BODY_FIELDS) {
      const want = k === 'contentBlocks' ? raw.contentBlocks : rec[k] ?? undefined;
      const got = (body as any)[k] ?? undefined;
      const same = isDeepStrictEqual(want ?? undefined, got ?? undefined)
        || (Array.isArray(want) && want.length === 0 && got === undefined)
        || (Array.isArray(got) && got.length === 0 && want === undefined);
      if (!same) throw new Error(`${fix.slug}: validation would also change "${k}"; stopping.`);
    }
    console.log(`  ${fix.slug} [block ${fix.block}]\n    - ${fix.before}\n    + ${fix.after}\n`);
    ready.push({ slug: fix.slug, body });
  }

  if (!confirm) return;
  const ctx = { actorId: actor!.id, actorName: actor!.name, actorRole: ROLE_LABELS[actor!.role], ip: 'script' };
  for (const { slug, body } of ready) {
    await saveArticle(slug, body, actor!.id, ctx);
    console.log(`  ✓ ${slug}: draft saved. Review and Publish it in the CMS.`);
  }
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  // The service modules open queue connections on import that would keep the
  // process alive; every awaited write has finished by now.
  .finally(async () => {
    await prisma.$disconnect();
    process.exit(process.exitCode ?? 0);
  });
