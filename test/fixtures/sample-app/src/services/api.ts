import { UserModel } from '@/models/User';
import { Role, type User } from '@/models/types';
import { formatName } from './format';

export async function fetchUser(id: string): Promise<UserModel> {
  const data: User = { id, createdAt: new Date(0), name: 'Ada', email: 'ada@example.com', role: Role.Member };
  const model = new UserModel(data);
  console.debug(formatName(data));
  return model;
}

export function saveUser(model: UserModel): string {
  return model.serialize();
}
