export type User = { id: string; name: string; email: string };

const users: User[] = [];

export function addUser(u: User): void {
  users.push(u);
}

export function findUser(id: string): User | undefined {
  return users.find((u) => u.id === id);
}
