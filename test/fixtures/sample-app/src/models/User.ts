import type { Entity, User } from './types';
import { Role } from './types';

export interface Serializable {
  serialize(): string;
}

export class BaseModel implements Entity {
  constructor(
    public id: string,
    public createdAt: Date,
  ) {}

  touch(): void {
    this.createdAt = new Date();
  }
}

export class UserModel extends BaseModel implements Serializable {
  constructor(private readonly data: User) {
    super(data.id, data.createdAt);
  }

  get isAdmin(): boolean {
    return this.data.role === Role.Admin;
  }

  serialize(): string {
    this.touch();
    return JSON.stringify(this.data);
  }
}
