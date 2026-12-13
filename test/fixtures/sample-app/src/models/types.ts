/** Base shape shared by persisted records. Every record has an id. */
export interface Entity {
  id: string;
  createdAt: Date;
}

/** A registered user. */
export interface User extends Entity {
  name: string;
  email: string;
  role: Role;
}

export type UserId = User['id'];

export type Maybe<T> = T | undefined;

export enum Role {
  Admin = 'admin',
  Member = 'member',
}
