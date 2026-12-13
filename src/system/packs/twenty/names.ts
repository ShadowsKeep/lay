/**
 * Twenty object names: the standard objects, singular/plural forms and the universal identifiers the
 * SDK exposes for them.
 */

/** nameSingular of the objects Twenty ships (server flat-object metadata + SDK STANDARD_OBJECTS). */
export const STANDARD_OBJECTS: readonly string[] = [
  'attachment',
  'blocklist',
  'calendarChannel',
  'calendarChannelEventAssociation',
  'calendarEvent',
  'calendarEventParticipant',
  'callRecording',
  'company',
  'connectedAccount',
  'dashboard',
  'favorite',
  'favoriteFolder',
  'message',
  'messageCampaign',
  'messageChannel',
  'messageChannelMessageAssociation',
  'messageChannelMessageAssociationMessageFolder',
  'messageFolder',
  'messageList',
  'messageListMember',
  'messageParticipant',
  'messageThread',
  'note',
  'noteTarget',
  'opportunity',
  'person',
  'task',
  'taskTarget',
  'timelineActivity',
  'workflow',
  'workflowAutomatedTrigger',
  'workflowRun',
  'workflowVersion',
  'workspaceMember',
];

const IRREGULAR: Readonly<Record<string, string>> = {
  company: 'companies',
  opportunity: 'opportunities',
  person: 'people',
  timelineActivity: 'timelineActivities',
};

export const pluralOf = (singular: string): string => IRREGULAR[singular] ?? `${singular}s`;

/** universalIdentifier -> standard nameSingular (old STANDARD_OBJECT_IDS and SDK 2.x identifiers). */
export const STANDARD_UNIVERSAL_IDS: Readonly<Record<string, string>> = {
  '20202020-bd3d-4c60-8dca-571c71d4447a': 'attachment',
  '20202020-0408-4f38-b8a8-4d5e3e26e24d': 'blocklist',
  '20202020-491b-4aaa-9825-afd1bae6ae00': 'calendarChannelEventAssociation',
  '20202020-a1c3-47a6-9732-27e5b1e8436d': 'calendarEventParticipant',
  '20202020-8f1d-4eef-9f85-0d1965e27221': 'calendarEvent',
  '20202020-e8f2-40e1-a39c-c0e0039c5034': 'calendarChannel',
  'ce19efb9-710f-45b2-b141-473abbeea60b': 'callRecording',
  '20202020-b374-4779-a561-80086cb2e17f': 'company',
  '20202020-977e-46b2-890b-c3002ddfd5c5': 'connectedAccount',
  '20202020-3840-4b6d-9425-0c5188b05ca8': 'dashboard',
  '20202020-ab56-4e05-92a3-e2414a499860': 'favorite',
  '20202020-7cf8-401f-8211-a9587d27fd2d': 'favoriteFolder',
  '238acb94-dd4c-4036-bc55-19b99d821efd': 'messageCampaign',
  '826561ea-4816-411c-baa0-eec5e6ca8866': 'messageList',
  '27773d24-8ce3-40f8-aa6c-1f590f2c08d2': 'messageListMember',
  '20202020-ad1e-4127-bccb-d83ae04d2ccb': 'messageChannelMessageAssociation',
  '20202020-a1b0-40b0-8ab0-5b6c7d8e9f0a': 'messageChannelMessageAssociationMessageFolder',
  '20202020-fe8c-40bc-a681-b80b771449b7': 'messageChannel',
  '20202020-4955-4fd9-8e59-2dbd373f2a46': 'messageFolder',
  '20202020-a433-4456-aa2d-fd9cb26b774a': 'messageParticipant',
  '20202020-849a-4c3e-84f5-a25a7d802271': 'messageThread',
  '20202020-3f6b-4425-80ab-e468899ab4b2': 'message',
  '20202020-0b00-45cd-b6f6-6cd806fc6804': 'note',
  '20202020-fff0-4b44-be82-bda313884400': 'noteTarget',
  '20202020-9549-49dd-b2b2-883999db8938': 'opportunity',
  '20202020-e674-48e5-a542-72570eee7213': 'person',
  '20202020-1ba1-48ba-bc83-ef7e5990ed10': 'task',
  '20202020-5a9a-44e8-95df-771cd06d0fb1': 'taskTarget',
  '20202020-6736-4337-b5c4-8b39fae325a5': 'timelineActivity',
  '20202020-62be-406c-b9ca-8caa50d51392': 'workflow',
  '20202020-3319-4234-a34c-7f3b9d2e4d1f': 'workflowAutomatedTrigger',
  '20202020-4e28-4e95-a9d7-6c00874f843c': 'workflowRun',
  '20202020-d65d-4ab9-9344-d77bfb376a3d': 'workflowVersion',
  '20202020-3319-4234-a34c-82d5c0e881a6': 'workspaceMember',
};

/**
 * Names of the metadata API: never records, even though they look like `create<Name>`. Only applied
 * to names no scanned code defines, so a custom object may reuse one of them.
 */
export const METADATA_NAMES: ReadonlySet<string> = new Set([
  'agent',
  'apiKey',
  'application',
  'applicationRegistration',
  'applicationRegistrationVariable',
  'applicationVariable',
  'commandMenuItem',
  'coreView',
  'coreViewField',
  'coreViewFilter',
  'coreViewFilterGroup',
  'coreViewGroup',
  'coreViewSort',
  'emailGroupChannel',
  'field',
  'fieldMetadata',
  'frontComponent',
  'index',
  'logicFunction',
  'navigationMenuItem',
  'object',
  'objectMetadata',
  'oneField',
  'oneLogicFunction',
  'oneObject',
  'oneRole',
  'pageLayout',
  'pageLayoutTab',
  'pageLayoutWidget',
  'role',
  'serverlessFunction',
  'skill',
  'view',
  'viewField',
  'viewFilter',
  'viewFilterGroup',
  'viewGroup',
  'viewSort',
  'webhook',
]);

/** Singular of a plural object name. Words ending in "ss", "us" or "is" are already singular. */
export function guessSingular(name: string): string {
  if (/[Pp]eople$/.test(name)) return name.replace(/eople$/, 'erson');
  if (/(ss|[^o]us|is)$/.test(name)) return name;
  if (/[^aeiou]ies$/.test(name)) return `${name.slice(0, -3)}y`;
  if (/(sses|xes|ches|shes|tuses)$/.test(name)) return name.slice(0, -2);
  if (name.endsWith('s')) return name.slice(0, -1);
  return name;
}

export interface ObjectInfo {
  nameSingular: string;
  namePlural: string;
  standard: boolean;
  universalIdentifier?: string;
  label?: string;
  /** Where scanned code defines it (custom objects, or server source for standard ones). */
  file?: string;
  line?: number;
}

/** Objects scanned code defines plus the standard ones, addressable by singular or plural name. */
export class ObjectRegistry {
  private readonly objects = new Map<string, ObjectInfo>();
  private readonly aliases = new Map<string, string>();
  private readonly byUniversalId = new Map<string, string>();

  constructor() {
    for (const name of STANDARD_OBJECTS) this.add({ nameSingular: name, namePlural: pluralOf(name), standard: true });
    for (const [uid, name] of Object.entries(STANDARD_UNIVERSAL_IDS)) this.byUniversalId.set(uid, name);
  }

  /** First definition wins, but a later one may fill in the source location. */
  add(info: ObjectInfo): void {
    const prev = this.objects.get(info.nameSingular);
    if (prev) {
      if (!prev.file && info.file) {
        prev.file = info.file;
        prev.line = info.line;
        prev.namePlural = info.namePlural;
        if (info.label) prev.label = info.label;
      }
      if (!prev.universalIdentifier && info.universalIdentifier) prev.universalIdentifier = info.universalIdentifier;
    } else this.objects.set(info.nameSingular, { ...info });
    this.aliases.set(info.nameSingular, info.nameSingular);
    if (!this.aliases.has(info.namePlural)) this.aliases.set(info.namePlural, info.nameSingular);
    if (info.universalIdentifier) this.byUniversalId.set(info.universalIdentifier, info.nameSingular);
  }

  get(nameSingular: string): ObjectInfo | undefined {
    return this.objects.get(nameSingular);
  }

  isKnown(name: string): boolean {
    return this.aliases.has(name);
  }

  /** Canonical singular name for a singular or plural spelling. */
  singular(name: string): string {
    return this.aliases.get(name) ?? this.aliases.get(guessSingular(name)) ?? guessSingular(name);
  }

  byId(universalIdentifier: string): string | undefined {
    return this.byUniversalId.get(universalIdentifier);
  }

  all(): ObjectInfo[] {
    return Array.from(this.objects.keys())
      .sort()
      .map((k) => this.objects.get(k)!);
  }
}
