import { Field, FieldType, Object } from 'twenty-sdk';

@Object({
  universalIdentifier: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  nameSingular: 'postCard',
  namePlural: 'postCards',
  labelSingular: 'Post card',
})
export class PostCard {
  @Field({ type: FieldType.TEXT })
  content: string;
}
