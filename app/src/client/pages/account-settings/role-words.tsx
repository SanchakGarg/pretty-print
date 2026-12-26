import type { Role } from "@shared/api";
import { Tag } from "@client/ui/badge";

/** What each role can do, said about someone. */
export const ROLE_CAN: Record<Role, string> = {
  member: "Sends prints for review. An admin slices and prints them.",
  maker: "Slices and prints their own plates, no review needed.",
  admin: "Does everything: reviews prints, runs the printers and sets roles.",
};

/** What your role lets you do, said to you. */
export const YOU_CAN: Record<Role, string> = {
  member: "You send prints for review, and an admin slices and prints them.",
  maker: "You slice and print your own plates, with no review.",
  admin: "You can do everything: review prints, run the printers and set roles.",
};

export const ROLE_NAME: Record<Role, string> = { member: "Member", maker: "Maker", admin: "Admin" };

/** A role as a sticker: admins in marker yellow, makers in ink, members plain. */
export function RoleTag({ role }: { role: Role }) {
  return <Tag tone={role === "admin" ? "flame" : role === "maker" ? "dark" : "plain"}>{ROLE_NAME[role]}</Tag>;
}
