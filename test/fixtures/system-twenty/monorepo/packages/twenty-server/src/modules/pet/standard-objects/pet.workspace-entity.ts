import { WorkspaceEntity } from 'src/engine/twenty-orm/decorators/workspace-entity.decorator';

@WorkspaceEntity({ namePlural: 'pets' })
export class PetWorkspaceEntity {}
