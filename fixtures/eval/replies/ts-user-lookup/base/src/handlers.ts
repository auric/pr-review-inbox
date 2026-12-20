import { findUser } from "./users";

export type Reply = { status: number; body: string };

// GET /profile?id=<user id>
export function profileHandler(query: { id: string }): Reply {
  const user = findUser(query.id);
  if (!user) return { status: 404, body: "no such user" };
  return { status: 200, body: JSON.stringify(user) };
}
