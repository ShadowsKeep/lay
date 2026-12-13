export class UserService {
  fetchUser(id: string): string {
    return id;
  }
}

export interface User {
  id: string;
}
