/** Eloquent models: which classes are models, the table each one uses and its relations. */
import type { PhpClass, Project } from './project.js';
import { type Node, arg, classRef, field, lower, shortName, stringOf, variableName } from './php.js';

const MODEL_BASES = new Set(
  [
    'Illuminate\\Database\\Eloquent\\Model',
    'Illuminate\\Foundation\\Auth\\User',
    'Illuminate\\Database\\Eloquent\\Relations\\Pivot',
    'Illuminate\\Database\\Eloquent\\Relations\\MorphPivot',
    'MongoDB\\Laravel\\Eloquent\\Model',
    'Laravel\\Jetstream\\Team',
    'Laravel\\Jetstream\\Membership',
    'Laravel\\Jetstream\\TeamInvitation',
    'Laravel\\Sanctum\\PersonalAccessToken',
    'Laravel\\Cashier\\Subscription',
    'Spatie\\Permission\\Models\\Role',
    'Spatie\\Permission\\Models\\Permission',
    'Spatie\\MediaLibrary\\MediaCollections\\Models\\Media',
  ].map(lower),
);

/** Package models whose table is not their class name's. */
const BASE_TABLES: Record<string, string> = { 'laravel\\jetstream\\membership': 'team_user' };

const RELATIONS = new Set(['hasone', 'hasmany', 'belongsto', 'belongstomany', 'morphone', 'morphmany', 'morphto', 'morphtomany', 'morphedbymany', 'hasonethrough', 'hasmanythrough']);

const IRREGULAR: Record<string, string> = { person: 'people', man: 'men', woman: 'women', child: 'children', tooth: 'teeth', foot: 'feet', mouse: 'mice', goose: 'geese', leaf: 'leaves', life: 'lives', half: 'halves', knife: 'knives', wife: 'wives', shelf: 'shelves', self: 'selves', quiz: 'quizzes', criterion: 'criteria', index: 'indices', matrix: 'matrices', vertex: 'vertices', analysis: 'analyses', axis: 'axes', basis: 'bases', crisis: 'crises', hero: 'heroes', potato: 'potatoes', tomato: 'tomatoes', echo: 'echoes' };
const UNCOUNTABLE = new Set(['audio', 'chassis', 'compensation', 'data', 'deer', 'equipment', 'evidence', 'feedback', 'firmware', 'fish', 'furniture', 'gold', 'hardware', 'information', 'jeans', 'knowledge', 'media', 'metadata', 'money', 'moose', 'news', 'nutrition', 'police', 'rice', 'series', 'sheep', 'software', 'species', 'staff', 'traffic', 'weather']);

export function plural(word: string): string {
  const w = lower(word);
  if (UNCOUNTABLE.has(w) || Object.values(IRREGULAR).includes(w)) return w;
  if (Object.hasOwn(IRREGULAR, w)) return IRREGULAR[w]!;
  // a name that is already plural stays ("products"); these singulars end in "s" and do take "es"
  if (w.endsWith('s') && !/(ss|status|alias|bus|campus|gas|iris|atlas|canvas|bonus|virus|lens)$/.test(w)) return w;
  if (/[^aeiou]y$/.test(w)) return `${w.slice(0, -1)}ies`;
  if (/(s|x|z|ch|sh)$/.test(w)) return `${w}es`;
  return `${w}s`;
}

export function singular(word: string): string {
  const w = lower(word);
  if (UNCOUNTABLE.has(w)) return w;
  const irregular = Object.keys(IRREGULAR).find((one) => IRREGULAR[one] === w);
  if (irregular) return irregular;
  if (/[^aeiou]ies$/.test(w)) return `${w.slice(0, -3)}y`;
  if (/(ss|us|x|z|ch|sh)es$/.test(w)) return w.slice(0, -2);
  if (/(ss|us|is)$/.test(w)) return w;
  return w.endsWith('s') ? w.slice(0, -1) : w;
}

/** Str::snake. */
export const snake = (name: string): string => name.replace(/(.)(?=[A-Z])/g, '$1_').toLowerCase();

/** "OrderItem" -> "order_items". */
export function tableFor(name: string): string {
  const [, head = '', last = name] = /^(.*?)([A-Z]?[a-z0-9]+|[A-Z]+)$/.exec(name) ?? [];
  const many = plural(last);
  return snake(head + many.charAt(0).toUpperCase() + many.slice(1));
}

export interface Relation {
  target: PhpClass;
  /** The table between a many-to-many pair. */
  pivot?: string;
}

export class Models {
  private readonly known = new Map<PhpClass, boolean>();
  private readonly relationCache = new Map<PhpClass, Map<string, Relation>>();

  constructor(private readonly project: Project) {}

  is(cls: PhpClass): boolean {
    let found = this.known.get(cls);
    if (found === undefined) {
      const lineage = this.project.lineage(cls);
      const top = lineage[lineage.length - 1]!.parent;
      // a class under Models whose parent is some package's is a model too
      found = cls.kind === 'class' && !!top && (MODEL_BASES.has(lower(top)) || (/\\Models\\/.test(cls.fqcn) && !this.project.isOwnName(top, cls.file.app)));
      this.known.set(cls, found);
    }
    return found;
  }

  table(cls: PhpClass): string {
    for (const at of this.project.lineage(cls)) {
      const value = stringOf(at.properties.get('table')?.value);
      if (value) return value;
    }
    const inherited = this.project.ancestors(cls).map((a) => BASE_TABLES[lower(a)]).find((t) => t !== undefined);
    if (inherited) return inherited;
    const name = shortName(cls.fqcn);
    return this.project.ancestors(cls).some((a) => /\\(Morph)?Pivot$/.test(a)) ? snake(name) : tableFor(name);
  }

  relations(cls: PhpClass): Map<string, Relation> {
    let out = this.relationCache.get(cls);
    if (out) return out;
    this.relationCache.set(cls, (out = new Map()));
    const traits = this.project.lineage(cls).flatMap((c) => [c, ...c.traits.flatMap((t) => this.project.find(t, c.file.app) ?? [])]);
    for (const at of traits) {
      for (const [name, method] of at.methods) {
        if (out.has(name)) continue;
        const body = field(method, 'body');
        if (!body) continue;
        for (const call of body.descendantsOfType('member_call_expression')) {
          const kind = lower(field(call, 'name')?.text ?? '');
          if (!RELATIONS.has(kind) || variableName(field(call, 'object')) !== 'this') continue;
          const written = classRef(arg(call, 0, 'related'));
          const target = written ? this.project.find(this.project.resolve(written, at.file), at.file.app) : undefined;
          if (!target) continue;
          const relation: Relation = { target };
          if (kind === 'belongstomany') relation.pivot = this.pivotOf(cls, target, arg(call, 1, 'table'), at);
          if (kind === 'morphtomany' || kind === 'morphedbymany') {
            const morph = stringOf(arg(call, 1, 'name'));
            const table = stringOf(arg(call, 2, 'table')) ?? (morph ? plural(morph) : undefined);
            if (table) relation.pivot = table;
          }
          out.set(name, relation);
          break;
        }
      }
    }
    return out;
  }

  private pivotOf(owner: PhpClass, target: PhpClass, given: Node | undefined, at: PhpClass): string {
    const named = stringOf(given);
    if (named) return named;
    const model = this.project.classOf(given, at.file);
    if (model) return this.table(model);
    return [snake(shortName(owner.fqcn)), snake(shortName(target.fqcn))].sort().join('_');
  }

  /** Every model of one app. */
  of(app: PhpClass['file']['app']): PhpClass[] {
    return this.project.all(app).filter((c) => !c.abstract && this.is(c));
  }
}
